const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Opportunity = require('../models/Opportunity');
const OpportunityApplication = require('../models/OpportunityApplication');
const Rating = require('../models/Rating');
const User = require('../models/User');
const WorkerProfile = require('../models/WorkerProfile');
const { auth, optionalAuth } = require('../middleware/auth');
const { STAFF_ROLES, requirePermission } = require('../middleware/roleCheck');
const { auditRoute } = require('../services/audit.service');
const { sendNotification } = require('../services/notification.service');
const { recalcUserRating } = require('../services/rating.service');
const cache = require('../services/cache.service');
const { buildListEnvelope, addListMeta } = require('../services/listResponse.service');
const {
  buildListFilter,
  isExpired,
  ageFromDateOfBirth,
  canTransition,
  canApplicantTransition,
  canRateApplication,
  paymentError,
  nextOpportunityStatus,
  PAYMENT_METHODS,
} = require('../services/opportunity.service');
const {
  vacancyFields,
  applicationFields,
  workerProfileFields,
  isHired,
  canSeeWorkerPhone,
  hiredDelta,
} = require('../services/job.service');

const LIST_PREFIX = 'opportunities:list:';
const PAGE_LIMIT = 30;

const listKey = (query) => {
  const signature = JSON.stringify({
    kind: query.kind || '',
    category: query.category || '',
    employmentType: query.employmentType || '',
    district: query.district || '',
    q: query.q || '',
    page: query.page || '',
  });
  const digest = crypto.createHash('md5').update(signature).digest('hex');
  return `${LIST_PREFIX}${digest}`;
};

const notify = async (userId, payload) => {
  if (!userId) return;
  try {
    await sendNotification(userId, { type: 'system', ...payload });
  } catch (e) { /* best effort */ }
};

const isOwnerOrStaff = (opportunity, user) => (
  String(opportunity.owner) === String(user._id) || STAFF_ROLES.includes(user.role)
);

const numberOr = (value, fallback = 0) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
};

const dateOrNull = (value) => {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

// Employers' numbers are for hired workers, not for the public feed.
const withoutPhone = ({ contactPhone, ...posting }) => posting;

// A posting's badge follows the owner's KYC state today, not the day it was posted.
const withOwners = async (items) => {
  const owners = await User.find({ _id: { $in: items.map((item) => item.owner) } })
    .select('isVerified').lean();
  const verified = new Map(owners.map((row) => [String(row._id), Boolean(row.isVerified)]));
  return items.map((item) => ({
    ...item,
    ownerVerified: verified.get(String(item.owner)) || false,
  }));
};

const workerRatings = async (userId) => {
  const ratings = await Rating.find({ ratedUser: userId, type: 'employer_to_worker' })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();
  const average = ratings.length
    ? Math.round((ratings.reduce((sum, row) => sum + row.rating, 0) / ratings.length) * 10) / 10
    : 0;
  return { ratings, average };
};

// Jobs finished through the platform, each with the employer's rating.
const platformJobs = async (userId, ratings) => {
  const done = await OpportunityApplication.find({ applicant: userId, status: 'completed' })
    .sort({ completedAt: -1 })
    .limit(10)
    .lean();
  const postings = await Opportunity.find({ _id: { $in: done.map((row) => row.opportunity) } })
    .select('title ownerName').lean();
  const byId = new Map(postings.map((row) => [String(row._id), row]));
  const rated = new Map(ratings.map((row) => [String(row.ratedApplication), row]));
  return done.map((row) => {
    const posting = byId.get(String(row.opportunity)) || {};
    const rating = rated.get(String(row._id));
    return {
      id: row._id,
      title: posting.title || '',
      employer: posting.ownerName || '',
      completedAt: row.completedAt,
      rating: rating ? rating.rating : 0,
      comment: rating ? rating.comment || '' : '',
    };
  });
};

const workView = (profile, { withPhones }) => {
  const row = profile || {};
  return {
    available: row.available !== false,
    days: row.days || [],
    skillYears: row.skillYears || [],
    history: row.history || [],
    referees: (row.referees || []).map((item) => ({
      ...item, phone: withPhones ? item.phone : '',
    })),
    certificates: row.certificates || [],
  };
};

const ownWorkerProfile = async (userId) => {
  const [user, profile, { ratings, average }, completedJobs] = await Promise.all([
    User.findById(userId)
      .select('name profilePicture phone district ward village bio skills availability isVerified phoneVerified createdAt')
      .lean(),
    WorkerProfile.findOne({ user: userId }).lean(),
    workerRatings(userId),
    OpportunityApplication.countDocuments({ applicant: userId, status: 'completed' }),
  ]);
  return {
    worker: { id: userId, ...user, _id: undefined, memberSince: user.createdAt },
    work: workView(profile, { withPhones: true }),
    jobs: await platformJobs(userId, ratings),
    stats: { completedJobs, ratingAverage: average, ratingCount: ratings.length },
  };
};

// GET /api/v1/opportunities — public job and business feed
router.get('/', optionalAuth, async (req, res) => {
  try {
    const filter = buildListFilter(req.query);
    filter.$and = [{
      $or: [{ deadline: null }, { deadline: { $gte: new Date() } }],
    }];
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || PAGE_LIMIT, 1), 50);

    const load = async () => {
      const [items, total] = await Promise.all([
        Opportunity.find(filter)
          .sort({ posterVerified: -1, createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Opportunity.countDocuments(filter),
      ]);
      return { items: (await withOwners(items)).map(withoutPhone), total, page, pages: Math.ceil(total / limit) || 1 };
    };

    // Anonymous feeds are cached; a signed-in response carries per-user flags.
    const result = req.user ? await load() : await cache.remember(listKey(req.query), cache.TTL.LISTING, load);

    if (!req.user || !result.items.length) return res.json(addListMeta(result, { limit }));

    const applied = await OpportunityApplication.find({
      applicant: req.user._id,
      opportunity: { $in: result.items.map((item) => item._id) },
    }).select('opportunity status').lean();
    const byOpportunity = new Map(applied.map((row) => [String(row.opportunity), row.status]));

    res.json(addListMeta({
      ...result,
      items: result.items.map((item) => ({
        ...item,
        applied: byOpportunity.get(String(item._id)) || '',
        isOwner: String(item.owner) === String(req.user._id),
      })),
    }, { limit }));
  } catch (error) {
    console.error('List opportunities error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/opportunities/my — postings created by the caller
router.get('/my', auth, async (req, res) => {
  try {
    const items = await Opportunity.find({ owner: req.user._id })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json(buildListEnvelope(items, req.query));
  } catch (error) {
    console.error('My opportunities error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/opportunities/worker-profile — the caller's own work profile
router.get('/worker-profile', auth, async (req, res) => {
  try {
    res.json(await ownWorkerProfile(req.user._id));
  } catch (error) {
    console.error('Own worker profile error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PUT /api/v1/opportunities/worker-profile
router.put('/worker-profile', auth, auditRoute({
  action: 'update_worker_profile',
  category: 'employment',
  targetType: 'WorkerProfile',
}), async (req, res) => {
  try {
    const current = await WorkerProfile.findOne({ user: req.user._id }).lean();
    const fields = workerProfileFields(req.body, current || {});
    await WorkerProfile.updateOne(
      { user: req.user._id },
      { $set: fields },
      { upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );
    const account = {};
    if (fields.skillYears) account.skills = fields.skillYears.map((row) => row.name);
    if (req.body.bio !== undefined) account.bio = String(req.body.bio || '').trim().slice(0, 600);
    if (req.body.availability !== undefined) {
      account.availability = String(req.body.availability || '').trim().slice(0, 200);
    }
    if (Object.keys(account).length) {
      await User.updateOne({ _id: req.user._id }, { $set: account });
    }
    res.json(await ownWorkerProfile(req.user._id));
  } catch (error) {
    console.error('Update worker profile error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/opportunities/applications/my — applications the caller sent
router.get('/applications/my', auth, async (req, res) => {
  try {
    const applications = await OpportunityApplication.find({ applicant: req.user._id })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    if (!applications.length) return res.json(buildListEnvelope([], req.query));

    const opportunities = await Opportunity.find({
      _id: { $in: applications.map((row) => row.opportunity) },
    }).select('title kind category status district ward village payAmount payUnit ownerName owner startDate contactPhone').lean();
    const byId = new Map(opportunities.map((row) => [String(row._id), row]));

    res.json(buildListEnvelope(applications.map((row) => ({
      ...row,
      opportunity: byId.has(String(row.opportunity))
        ? (isHired(row.status) ? (posting) => posting : withoutPhone)(byId.get(String(row.opportunity)))
        : null,
    })), req.query));
  } catch (error) {
    console.error('My applications error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/opportunities/applications/:id/profile — the employer's view of
// a worker (screen 45): identity, skills, availability, history and ratings.
router.get('/applications/:id/profile', auth, async (req, res) => {
  try {
    const application = mongoose.isValidObjectId(req.params.id)
      ? await OpportunityApplication.findById(req.params.id).lean()
      : null;
    if (!application) return res.status(404).json({ message: 'Maombi hayapatikani' });

    const opportunity = await Opportunity.findById(application.opportunity).lean();
    if (!opportunity) return res.status(404).json({ message: 'Fursa haipatikani' });

    const isOwner = String(opportunity.owner) === String(req.user._id);
    const isApplicant = String(application.applicant) === String(req.user._id);
    if (!isOwner && !isApplicant && !STAFF_ROLES.includes(req.user.role)) {
      return res.status(403).json({ message: 'Huna ruhusa kuona wasifu huu' });
    }

    const worker = await User.findById(application.applicant)
      .select('name profilePicture phone district ward village bio skills availability isVerified phoneVerified trustScore createdAt')
      .lean();

    if (isOwner && !application.viewedAt) {
      await OpportunityApplication.updateOne(
        { _id: application._id }, { $set: { viewedAt: new Date() } }
      );
    }
    const showPhone = canSeeWorkerPhone({ status: application.status, isApplicant });

    const [{ ratings, average: ratingAverage }, work, completedJobs] = await Promise.all([
      workerRatings(application.applicant),
      WorkerProfile.findOne({ user: application.applicant }).lean(),
      OpportunityApplication.countDocuments({
        applicant: application.applicant,
        status: 'completed',
      }),
    ]);

    res.json({
      application: {
        id: application._id,
        status: application.status,
        experience: application.experience || '',
        message: application.message || '',
        skills: application.skills || [],
        experienceYears: application.experienceYears || 0,
        availableFrom: application.availableFrom,
        documents: application.documents || [],
        interviewAt: application.interviewAt,
        interviewPlace: application.interviewPlace || '',
        createdAt: application.createdAt,
        opportunityId: opportunity._id,
        opportunityTitle: opportunity.title,
        canHire: isOwner || STAFF_ROLES.includes(req.user.role),
        isApplicant,
      },
      worker: {
        id: application.applicant,
        name: (worker && worker.name) || application.applicantName,
        profilePicture: (worker && worker.profilePicture) || '',
        phone: (showPhone && worker && worker.phone) || '',
        district: (worker && worker.district) || '',
        ward: (worker && worker.ward) || '',
        village: (worker && worker.village) || '',
        bio: (worker && worker.bio) || '',
        skills: (worker && worker.skills) || [],
        availability: (worker && worker.availability) || '',
        isVerified: Boolean(worker && worker.isVerified),
        phoneVerified: Boolean(worker && worker.phoneVerified),
        trustScore: (worker && worker.trustScore) || 0,
        memberSince: worker ? worker.createdAt : application.createdAt,
      },
      work: workView(work, { withPhones: showPhone }),
      jobs: await platformJobs(application.applicant, ratings),
      stats: {
        completedJobs,
        ratingAverage,
        ratingCount: ratings.length,
      },
      ratings: ratings.map((row) => ({
        id: row._id,
        raterName: row.raterName || 'Mteja',
        rating: row.rating,
        comment: row.comment || '',
        date: row.createdAt,
      })),
    });
  } catch (error) {
    console.error('Worker profile error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/opportunities — verified accounts post jobs or business needs
router.post('/', auth, auditRoute({
  action: 'create_opportunity',
  category: 'employment',
  targetType: 'Opportunity',
}), async (req, res) => {
  try {
    const user = req.user;
    const body = req.body || {};
    const isJob = body.kind !== 'business';
    const kycVerified = user.isVerified || STAFF_ROLES.includes(user.role);
    // Vacancies need a verified employer; other business posts a verified phone.
    const verified = kycVerified || (!isJob && user.phoneVerified);
    if (!verified) {
      return res.status(403).json({
        code: isJob ? 'EMPLOYER_NOT_VERIFIED' : 'PHONE_NOT_VERIFIED',
        message: isJob
          ? 'Kamilisha uhakiki wa akaunti yako kabla ya kutangaza kazi'
          : 'Thibitisha namba yako ya simu kabla ya kutangaza fursa',
      });
    }

    const title = String(body.title || '').trim();
    const description = String(body.description || '').trim();
    if (title.length < 6) {
      return res.status(400).json({ message: 'Kichwa cha fursa kifafanue kazi kwa ufasaha' });
    }
    if (description.length < 20) {
      return res.status(400).json({ message: 'Maelezo ya fursa yahitaji angalau herufi 20' });
    }
    const deadline = dateOrNull(body.deadline);
    if (deadline && isExpired(deadline)) {
      return res.status(400).json({ message: 'Tarehe ya mwisho imekwisha' });
    }

    const opportunity = await Opportunity.create({
      owner: user._id,
      ownerName: user.name || '',
      ownerRole: user.role || '',
      kind: body.kind === 'business' ? 'business' : 'job',
      category: body.category || 'other',
      title: title.slice(0, 160),
      description: description.slice(0, 3000),
      employmentType: body.employmentType || 'seasonal',
      district: String(body.district || user.district || 'Katavi'),
      ward: String(body.ward || user.ward || ''),
      village: String(body.village || user.village || ''),
      payAmount: numberOr(body.payAmount),
      payUnit: body.payUnit || 'task',
      positions: Math.min(Math.max(Number(body.positions) || 1, 1), 1000),
      requirements: String(body.requirements || '').slice(0, 1000),
      contactPhone: String(body.contactPhone || user.phone || '').slice(0, 20),
      startDate: dateOrNull(body.startDate),
      ...vacancyFields(body),
      deadline,
      posterVerified: verified,
      posterVerifiedAt: verified ? new Date() : null,
    });

    await cache.delByPrefix(LIST_PREFIX);
    res.status(201).json(opportunity);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za fursa si sahihi' });
    }
    console.error('Create opportunity error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/opportunities/:id
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: 'Fursa haipatikani' });
    }
    const opportunity = await Opportunity.findById(req.params.id).lean();
    if (!opportunity) return res.status(404).json({ message: 'Fursa haipatikani' });

    const [owner, ownerRatings, postings] = await Promise.all([
      User.findById(opportunity.owner).select('name profilePicture isVerified createdAt').lean(),
      Rating.find({ ratedUser: opportunity.owner, type: 'worker_to_employer' }).select('rating').lean(),
      Opportunity.countDocuments({ owner: opportunity.owner, kind: 'job' }),
    ]);
    const payload = {
      ...withoutPhone(opportunity),
      ownerVerified: Boolean(owner && owner.isVerified),
      employer: {
        name: (owner && owner.name) || opportunity.ownerName,
        photo: (owner && owner.profilePicture) || '',
        verified: Boolean(owner && owner.isVerified),
        memberSince: owner ? owner.createdAt : null,
        postings,
        ratingCount: ownerRatings.length,
        rating: ownerRatings.length
          ? Math.round((ownerRatings.reduce((sum, row) => sum + row.rating, 0) / ownerRatings.length) * 10) / 10
          : 0,
      },
    };
    if (req.user) {
      payload.isOwner = String(opportunity.owner) === String(req.user._id);
      const application = await OpportunityApplication.findOne({
        opportunity: opportunity._id,
        applicant: req.user._id,
      }).select('status createdAt').lean();
      payload.myApplication = application || null;
      if (payload.isOwner || (application && isHired(application.status))) {
        payload.contactPhone = opportunity.contactPhone;
      }
    }
    res.json(payload);
  } catch (error) {
    console.error('Opportunity detail error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PUT /api/v1/opportunities/:id — owner edits or opens/closes a posting
router.put('/:id', auth, auditRoute({
  action: 'update_opportunity',
  category: 'employment',
  targetType: 'Opportunity',
}), async (req, res) => {
  try {
    const opportunity = mongoose.isValidObjectId(req.params.id)
      ? await Opportunity.findById(req.params.id)
      : null;
    if (!opportunity) return res.status(404).json({ message: 'Fursa haipatikani' });
    if (!isOwnerOrStaff(opportunity, req.user)) {
      return res.status(403).json({ message: 'Huna ruhusa kubadilisha fursa hii' });
    }

    const body = req.body || {};
    if (body.title !== undefined) opportunity.title = String(body.title).trim().slice(0, 160);
    if (body.description !== undefined) {
      opportunity.description = String(body.description).trim().slice(0, 3000);
    }
    if (body.category !== undefined) opportunity.category = body.category;
    if (body.employmentType !== undefined) opportunity.employmentType = body.employmentType;
    if (body.district !== undefined) opportunity.district = String(body.district);
    if (body.ward !== undefined) opportunity.ward = String(body.ward);
    if (body.village !== undefined) opportunity.village = String(body.village);
    if (body.payAmount !== undefined) opportunity.payAmount = numberOr(body.payAmount, opportunity.payAmount);
    if (body.payUnit !== undefined) opportunity.payUnit = body.payUnit;
    if (body.positions !== undefined) {
      opportunity.positions = Math.min(Math.max(Number(body.positions) || 1, 1), 1000);
    }
    if (body.requirements !== undefined) {
      opportunity.requirements = String(body.requirements).slice(0, 1000);
    }
    if (body.contactPhone !== undefined) {
      opportunity.contactPhone = String(body.contactPhone).slice(0, 20);
    }
    Object.assign(opportunity, vacancyFields(body));
    if (body.startDate !== undefined) opportunity.startDate = dateOrNull(body.startDate);
    if (body.deadline !== undefined) opportunity.deadline = dateOrNull(body.deadline);
    if (body.status !== undefined) {
      if (!['open', 'filled', 'closed'].includes(body.status)) {
        return res.status(400).json({ message: 'Hali ya fursa si sahihi' });
      }
      opportunity.status = body.status;
    }

    await opportunity.save();
    await cache.delByPrefix(LIST_PREFIX);
    res.json(opportunity);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za fursa si sahihi' });
    }
    console.error('Update opportunity error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// DELETE /api/v1/opportunities/:id — closes the posting, keeps applications
router.delete('/:id', auth, auditRoute({
  action: 'close_opportunity',
  category: 'employment',
  targetType: 'Opportunity',
}), async (req, res) => {
  try {
    const opportunity = mongoose.isValidObjectId(req.params.id)
      ? await Opportunity.findById(req.params.id)
      : null;
    if (!opportunity) return res.status(404).json({ message: 'Fursa haipatikani' });
    if (!isOwnerOrStaff(opportunity, req.user)) {
      return res.status(403).json({ message: 'Huna ruhusa kufunga fursa hii' });
    }

    opportunity.status = 'closed';
    await opportunity.save();
    await cache.delByPrefix(LIST_PREFIX);
    res.json({ message: 'Fursa imefungwa' });
  } catch (error) {
    console.error('Close opportunity error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/opportunities/:id/apply
router.post('/:id/apply', auth, auditRoute({
  action: 'apply_opportunity',
  category: 'employment',
  targetType: 'Opportunity',
}), async (req, res) => {
  try {
    const opportunity = mongoose.isValidObjectId(req.params.id)
      ? await Opportunity.findById(req.params.id)
      : null;
    if (!opportunity) return res.status(404).json({ message: 'Fursa haipatikani' });
    if (String(opportunity.owner) === String(req.user._id)) {
      return res.status(400).json({ message: 'Hauwezi kuomba fursa yako mwenyewe' });
    }
    if (opportunity.status !== 'open') {
      return res.status(400).json({ message: 'Fursa hii haifunguliwa kwa maombi' });
    }
    if (isExpired(opportunity.deadline)) {
      return res.status(400).json({ message: 'Muda wa maombi umekwisha' });
    }

    if (opportunity.kind === 'job' && req.body.consent !== true) {
      return res.status(400).json({
        code: 'CONSENT_REQUIRED',
        message: 'Kubali mwajiri aone wasifu na ombi lako kabla ya kutuma',
      });
    }

    const age = ageFromDateOfBirth(req.user.dateOfBirth);
    if (age !== null && age < (opportunity.minimumAge || 18)) {
      return res.status(403).json({
        message: `Fursa hii inahitaji umri wa miaka ${opportunity.minimumAge || 18} au zaidi`,
      });
    }

    const existing = await OpportunityApplication.findOne({
      opportunity: opportunity._id,
      applicant: req.user._id,
    });
    if (existing) {
      return res.status(409).json({ message: 'Tayari umetuma maombi kwa fursa hii' });
    }

    let application;
    try {
      application = await OpportunityApplication.create({
        opportunity: opportunity._id,
        applicant: req.user._id,
        applicantName: req.user.name || '',
        ...applicationFields(req.body),
        consentAt: req.body.consent === true ? new Date() : null,
      });
    } catch (error) {
      if (error.code === 11000) {
        return res.status(409).json({ message: 'Tayari umetuma maombi kwa fursa hii' });
      }
      throw error;
    }

    await Opportunity.updateOne({ _id: opportunity._id }, { $inc: { applicationsCount: 1 } });
    await notify(opportunity.owner, {
      title: 'Maombi Mapya ya Fursa',
      message: `${application.applicantName} ameomba "${opportunity.title}".`,
      link: '/opportunities',
      metadata: { opportunityId: opportunity._id, applicationId: application._id },
    });

    res.status(201).json(application);
  } catch (error) {
    console.error('Apply opportunity error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/opportunities/:id/applications — owner or staff review
router.get('/:id/applications', auth, async (req, res) => {
  try {
    const opportunity = mongoose.isValidObjectId(req.params.id)
      ? await Opportunity.findById(req.params.id).lean()
      : null;
    if (!opportunity) return res.status(404).json({ message: 'Fursa haipatikani' });
    if (!isOwnerOrStaff(opportunity, req.user)) {
      return res.status(403).json({ message: 'Huna ruhusa kuona maombi haya' });
    }

    const applications = await OpportunityApplication.find({ opportunity: opportunity._id })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    if (!applications.length) return res.json(buildListEnvelope([], req.query));

    const applicants = await User.find({
      _id: { $in: applications.map((row) => row.applicant) },
    }).select('name phone profilePicture district ward village phoneVerified isVerified trustScore').lean();
    const byId = new Map(applicants.map((row) => [String(row._id), row]));

    const ratings = await Rating.find({
      ratedApplication: { $in: applications.map((row) => row._id) },
    }).select('ratedApplication type rating comment rater raterName createdAt').lean();
    const averages = await Rating.aggregate([
      {
        $match: {
          ratedUser: { $in: applications.map((row) => row.applicant) },
          type: 'employer_to_worker',
        },
      },
      { $group: { _id: '$ratedUser', average: { $avg: '$rating' }, count: { $sum: 1 } } },
    ]);
    const averageByUser = new Map(averages.map((row) => [String(row._id), row]));
    const ratingsByApplication = new Map();
    for (const rating of ratings) {
      const key = String(rating.ratedApplication);
      if (!ratingsByApplication.has(key)) ratingsByApplication.set(key, []);
      ratingsByApplication.get(key).push(rating);
    }

    res.json(buildListEnvelope(applications.map((row) => {
      const profile = byId.get(String(row.applicant)) || {};
      const score = averageByUser.get(String(row.applicant));
      return {
        ...row,
        applicantProfile: {
          name: profile.name || row.applicantName,
          phone: isHired(row.status) ? profile.phone || '' : '',
          photo: profile.profilePicture || '',
          rating: score ? Math.round(score.average * 10) / 10 : 0,
          ratingCount: score ? score.count : 0,
          district: profile.district || '',
          ward: profile.ward || '',
          village: profile.village || '',
          phoneVerified: Boolean(profile.phoneVerified),
          isVerified: Boolean(profile.isVerified),
          trustScore: profile.trustScore || 0,
        },
        ratings: ratingsByApplication.get(String(row._id)) || [],
      };
    }), req.query));
  } catch (error) {
    console.error('Opportunity applications error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PUT /api/v1/opportunities/applications/:id — owner moves the application,
// applicant may only withdraw.
router.put('/applications/:id', auth, auditRoute({
  action: 'update_opportunity_application',
  category: 'employment',
  targetType: 'OpportunityApplication',
}), async (req, res) => {
  try {
    const application = mongoose.isValidObjectId(req.params.id)
      ? await OpportunityApplication.findById(req.params.id)
      : null;
    if (!application) return res.status(404).json({ message: 'Maombi hayapatikani' });

    const opportunity = await Opportunity.findById(application.opportunity);
    if (!opportunity) return res.status(404).json({ message: 'Fursa haipatikani' });

    const next = String(req.body.status || '');
    const isApplicant = String(application.applicant) === String(req.user._id);
    const isOwner = String(opportunity.owner) === String(req.user._id) || STAFF_ROLES.includes(req.user.role);
    if (!isApplicant && !isOwner) {
      return res.status(403).json({ message: 'Huna ruhusa kubadilisha maombi haya' });
    }
    if (isApplicant && !isOwner && !canApplicantTransition(application.status, next)) {
      return res.status(403).json({
        message: 'Mwombaji anaweza tu kuondoa maombi au kuwasilisha kukamilika kwa kazi',
      });
    }
    if (!canTransition(application.status, next)) {
      return res.status(400).json({
        message: `Maombi yenye hali "${application.status}" hayawezi kuwa "${next}"`,
      });
    }

    const previous = application.status;
    if (hiredDelta(previous, next) > 0 && opportunity.acceptedCount >= opportunity.positions) {
      return res.status(400).json({ message: 'Nafasi zote za kazi hii zimejaa' });
    }
    if (next === 'shortlisted') {
      application.interviewAt = dateOrNull(req.body.interviewAt);
      application.interviewPlace = String(req.body.interviewPlace || '').trim().slice(0, 160);
    }

    application.status = next;
    application.statusUpdatedAt = new Date();
    if (next === 'completion_requested') application.completionRequestedAt = new Date();
    if (next === 'completed') application.completedAt = new Date();
    await application.save();

    const delta = hiredDelta(previous, next);
    if (delta !== 0) {
      opportunity.acceptedCount = Math.max(0, opportunity.acceptedCount + delta);
      opportunity.status = nextOpportunityStatus({
        status: opportunity.status,
        positions: opportunity.positions,
        acceptedCount: opportunity.acceptedCount,
      });
      await opportunity.save();
    }

    if (next === 'completed') {
      opportunity.completedCount += 1;
      await opportunity.save();
    }

    if (next === 'completion_requested') {
      await notify(opportunity.owner, {
        title: 'Kazi Yawasilishwa Kukamilika',
        message: `${application.applicantName} amewasilisha kuwa kazi ya "${opportunity.title}" imekamilika. Thibitisha na rekodi malipo.`,
        link: '/opportunities',
        metadata: { opportunityId: opportunity._id, applicationId: application._id, status: next },
      });
    } else if (next !== 'withdrawn') {
      const labels = {
        shortlisted: application.interviewAt
          ? `umeorodheshwa kwa mahojiano ${application.interviewAt.toLocaleString('sw-TZ', { timeZone: 'Africa/Dar_es_Salaam', dateStyle: 'medium', timeStyle: 'short' })}`
          : 'umeorodheshwa kwa mahojiano',
        accepted: 'umekubaliwa',
        rejected: 'haukufanikiwa',
        completed: 'umekamilisha kazi',
      };
      await notify(application.applicant, {
        title: 'Hali ya Maombi Yako Imebadilika',
        message: `Maombi yako ya "${opportunity.title}": ${labels[next] || next}.`,
        link: '/opportunities',
        metadata: { opportunityId: opportunity._id, applicationId: application._id, status: next },
      });
    }

    res.json({
      application,
      opportunity: {
        status: opportunity.status,
        acceptedCount: opportunity.acceptedCount,
        completedCount: opportunity.completedCount,
      },
    });
  } catch (error) {
    console.error('Update opportunity application error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/opportunities/applications/:id/payment — employer settles the job
router.post('/applications/:id/payment', auth, auditRoute({
  action: 'record_job_payment',
  category: 'payment',
  targetType: 'OpportunityApplication',
}), async (req, res) => {
  try {
    const application = mongoose.isValidObjectId(req.params.id)
      ? await OpportunityApplication.findById(req.params.id)
      : null;
    if (!application) return res.status(404).json({ message: 'Maombi hayapatikani' });

    const opportunity = await Opportunity.findById(application.opportunity);
    if (!opportunity) return res.status(404).json({ message: 'Fursa haipatikani' });

    const isOwner = String(opportunity.owner) === String(req.user._id) || STAFF_ROLES.includes(req.user.role);
    if (!isOwner) {
      return res.status(403).json({ message: 'Mmiliki wa fursa pekee anaweza kurekodi malipo' });
    }
    if (application.status !== 'completed') {
      return res.status(400).json({ message: 'Thibitisha kukamilika kwa kazi kabla ya malipo' });
    }
    if (application.paymentStatus !== 'unpaid') {
      return res.status(409).json({ message: 'Malipo ya kazi hii yamerekodiwa' });
    }

    const body = req.body || {};
    const waived = Boolean(body.waived);
    const problem = paymentError({ waived, amount: body.amount, payAmount: opportunity.payAmount });
    if (problem) return res.status(400).json({ message: problem });

    const method = String(body.method || 'cash').toLowerCase();
    if (!waived && !PAYMENT_METHODS.includes(method)) {
      return res.status(400).json({ message: 'Njia ya malipo si sahihi' });
    }

    application.paymentStatus = waived ? 'waived' : 'paid';
    application.paidAmount = waived ? 0 : Math.round(Number(body.amount));
    application.paymentMethod = waived ? '' : method;
    application.paymentReference = String(body.reference || '').slice(0, 120);
    application.paidAt = new Date();
    await application.save();

    await notify(application.applicant, {
      title: 'Malipo ya Kazi',
      message: waived
        ? `Kazi ya "${opportunity.title}" imerekodiwa kama bila malipo.`
        : `Umerekodiwa malipo ya TZS ${application.paidAmount.toLocaleString('en-US')} kwa kazi ya "${opportunity.title}".`,
      link: '/opportunities',
      metadata: {
        opportunityId: opportunity._id,
        applicationId: application._id,
        paymentStatus: application.paymentStatus,
      },
    });

    res.json(application);
  } catch (error) {
    console.error('Record job payment error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/opportunities/applications/:id/rate — either side rates the other
router.post('/applications/:id/rate', auth, auditRoute({
  action: 'rate_job_application',
  category: 'employment',
  targetType: 'OpportunityApplication',
}), async (req, res) => {
  try {
    const application = mongoose.isValidObjectId(req.params.id)
      ? await OpportunityApplication.findById(req.params.id)
      : null;
    if (!application) return res.status(404).json({ message: 'Maombi hayapatikani' });

    const opportunity = await Opportunity.findById(application.opportunity);
    if (!opportunity) return res.status(404).json({ message: 'Fursa haipatikani' });

    const isWorker = String(application.applicant) === String(req.user._id);
    const isEmployer = String(opportunity.owner) === String(req.user._id);
    if (!isWorker && !isEmployer) {
      return res.status(403).json({ message: 'Huna ruhusa kukadiria kazi hii' });
    }
    if (!canRateApplication(application)) {
      return res.status(400).json({
        message: 'Unaweza kukadiria baada ya kazi kukamilika na malipo kurekodiwa',
      });
    }

    const rating = Number(req.body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ message: 'Ukadiriaji lazima uwe kati ya 1 na 5' });
    }
    const type = isEmployer ? 'employer_to_worker' : 'worker_to_employer';
    const ratedUser = isEmployer ? application.applicant : opportunity.owner;

    const existing = await Rating.findOne({
      rater: req.user._id,
      ratedApplication: application._id,
      type,
    });
    if (existing) return res.status(409).json({ message: 'Umeshakadiria kazi hii' });

    const created = await Rating.create({
      rater: req.user._id,
      raterName: req.user.name || '',
      ratedUser,
      ratedApplication: application._id,
      rating,
      comment: String(req.body.comment || '').slice(0, 500),
      type,
    });
    await recalcUserRating(ratedUser);

    await notify(ratedUser, {
      title: 'Ukadiriaji Mpya',
      message: `Umepokea ukadiriaji wa ${rating}/5 kwa kazi ya "${opportunity.title}".`,
      link: '/opportunities',
      metadata: { opportunityId: opportunity._id, applicationId: application._id, rating },
    });

    res.status(201).json(created);
  } catch (error) {
    console.error('Rate job application error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

module.exports = router;
