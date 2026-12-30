const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Loan = require('../models/Loan');
const LoanApplication = require('../models/LoanApplication');
const { auth } = require('../middleware/auth');
const { requireRole, requirePermission, STAFF_ROLES } = require('../middleware/roleCheck');
const { auditRoute } = require('../services/audit.service');
const { buildListEnvelope } = require('../services/listResponse.service');
const { sendNotification } = require('../services/notification.service');
const { applyDisbursement, applyRepayment } = require('../services/loan.service');

// GET /api/loans
router.get('/', async (req, res) => {
  try {
    const loans = await Loan.find().sort({ createdAt: -1 }).limit(100).lean();
    res.json(loans);
  } catch (error) {
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/loans/my
router.get('/my', auth, async (req, res) => {
  try {
    const applications = await LoanApplication.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(100).lean();
    res.json(applications);
  } catch (error) {
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/loans/applications — loan register for finance staff deciding
// applications. Applicants read their own rows through /loans/my instead.
router.get('/applications', auth, requirePermission('loans.moderate'), async (req, res) => {
  try {
    const filter = {};
    if (['pending', 'info_requested', 'approved', 'rejected', 'completed'].includes(req.query.status)) {
      filter.status = req.query.status;
    }
    const applications = await LoanApplication.find(filter)
      .populate('user', 'name phone email')
      .sort({ createdAt: -1 })
      .limit(300)
      .lean();
    res.json(buildListEnvelope(applications, req.query));
  } catch (error) {
    console.error('List loan applications error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/loans/apply — farmers (and admins) apply for loans
router.post('/apply', requireRole('farmer', 'admin'), auditRoute({
  action: 'apply_loan',
  category: 'loan',
  targetType: 'LoanApplication',
  targetId: () => undefined,
  details: (req) => ({ loanName: String(req.body?.loanName || '').slice(0, 120) }),
}), async (req, res) => {
  try {
    const loanName = String(req.body.loanName || '').trim();
    const amount = String(req.body.amount || '').trim();
    const numericAmount = Number(amount.replace(/[^\d.]/g, ''));
    if (!loanName) {
      return res.status(400).json({ message: 'Chagua huduma ya mkopo' });
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ message: 'Weka kiasi sahihi cha mkopo' });
    }

    // Applicants never choose their own decision or repayment ledger.
    const application = await LoanApplication.create({
      user: req.user._id,
      loan: mongoose.isValidObjectId(req.body.loan) ? req.body.loan : undefined,
      loanName: loanName.slice(0, 160),
      amount,
      loanPurpose: String(req.body.loanPurpose || '').trim().slice(0, 300),
      repaymentPlan: String(req.body.repaymentPlan || '').trim().slice(0, 4000),
      status: 'pending',
      repaymentStatus: 'none',
    });

    // Refresh credit/trust data so the score reflects this new activity.
    try {
      const { refreshCreditData } = require('../services/creditScore.service');
      await refreshCreditData(req.user._id);
    } catch (e) {
      console.error('Credit refresh error:', e.message);
    }

    res.status(201).json(application);
  } catch (error) {
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// Fields only staff may change: the decision and the repayment ledger.
const STAFF_ONLY_FIELDS = ['status', 'repaymentStatus', 'remaining', 'nextPayment', 'repayments'];
// Fields an owner may still correct while the application is awaiting a decision.
const OWNER_EDITABLE_FIELDS = ['loan', 'loanName', 'amount', 'loanPurpose', 'repaymentPlan'];

// PUT /api/v1/loans/applications/:id — owner (limited fields) or staff only
router.put('/applications/:id', auth, auditRoute({
  action: 'update_loan_application',
  category: 'loan',
  targetType: 'LoanApplication',
  details: (req) => ({ fields: Object.keys(req.body || {}).slice(0, 20) }),
}), async (req, res) => {
  try {
    const existing = await LoanApplication.findById(req.params.id);
    if (!existing) return res.status(404).json({ message: 'Ombi hili halipatikani' });
    const isStaff = STAFF_ROLES.includes(req.user.role);
    const isOwner = existing.user && existing.user.toString() === req.user._id.toString();
    if (!isOwner && !isStaff) {
      return res.status(403).json({ message: 'Huna ruhusa ya kubadilisha ombi hili' });
    }

    const body = req.body || {};
    const updates = {};
    if (isStaff) {
      for (const [key, value] of Object.entries(body)) {
        if (key === 'user' || key === '_id') continue;
        updates[key] = value;
      }
    } else {
      if (!['pending', 'info_requested'].includes(existing.status)) {
        return res.status(403).json({ message: 'Ombi lililoanza kushughulikiwa haliwezi kuhaririwa' });
      }
      const blocked = Object.keys(body).filter((key) => !OWNER_EDITABLE_FIELDS.includes(key));
      if (blocked.length) {
        return res.status(403).json({
          message: `Hali ya ombi na rekodi za malipo hurekebishwa na wakala tu (${blocked.join(', ')})`,
        });
      }
      for (const key of OWNER_EDITABLE_FIELDS) {
        if (body[key] !== undefined) updates[key] = body[key];
      }
      // Supplying the requested information moves the application back into
      // the review queue.
      if (existing.status === 'info_requested') {
        updates.status = 'pending';
        updates.infoRequestNote = '';
      }
    }

    if (!Object.keys(updates).length) {
      return res.status(400).json({ message: 'Hakuna mabadiliko yaliyotolewa' });
    }

    const application = await LoanApplication.findByIdAndUpdate(req.params.id, updates, {
      new: true,
      runValidators: true,
    });
    res.json(application);
  } catch (error) {
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/loans/applications/:id/disburse — finance hands the approved
// loan to the farmer. Only an approved loan can be disbursed once.
router.post('/applications/:id/disburse', auth, requirePermission('loans.moderate'), auditRoute({
  action: 'disburse_loan',
  category: 'loan',
  targetType: 'LoanApplication',
  details: (req) => ({ method: String(req.body?.method || '').slice(0, 40) }),
}), async (req, res) => {
  try {
    const application = mongoose.isValidObjectId(req.params.id)
      ? await LoanApplication.findById(req.params.id)
      : null;
    if (!application) return res.status(404).json({ message: 'Ombi hili halipatikani' });

    const result = applyDisbursement(application, {
      method: req.body.method,
      reference: req.body.reference,
    });
    if (result.error) return res.status(400).json({ message: result.error });

    await application.save();

    if (application.user) {
      try {
        await sendNotification(application.user, {
          title: 'Mkopo umetolewa',
          message: `Mkopo wa "${application.loanName}" umetolewa. Salio la kulipa ni ${application.remaining}.`,
          type: 'loan',
          metadata: { applicationId: application._id },
        });
      } catch (e) { /* best effort */ }
    }

    res.json({ message: 'Mkopo umetolewa', application });
  } catch (error) {
    console.error('Disburse loan error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/loans/applications/:id/repay — finance records a repayment
// received from the farmer and updates the remaining balance.
router.post('/applications/:id/repay', auth, requirePermission('loans.repayment'), auditRoute({
  action: 'record_loan_repayment',
  category: 'loan',
  targetType: 'LoanApplication',
  details: (req) => ({ amount: String(req.body?.amount || '').slice(0, 40) }),
}), async (req, res) => {
  try {
    const application = mongoose.isValidObjectId(req.params.id)
      ? await LoanApplication.findById(req.params.id)
      : null;
    if (!application) return res.status(404).json({ message: 'Ombi hili halipatikani' });

    const result = applyRepayment(application, {
      amount: req.body.amount,
      method: req.body.method,
      note: req.body.note,
    });
    if (result.error) return res.status(400).json({ message: result.error });

    await application.save();

    if (application.user) {
      try {
        await sendNotification(application.user, {
          title: 'Malipo ya mkopo yamepokelewa',
          message: application.repaymentStatus === 'paid'
            ? `Mkopo wa "${application.loanName}" umelipwa kikamilifu.`
            : `Malipo yamepokelewa. Salio la mkopo wa "${application.loanName}" ni ${application.remaining}.`,
          type: 'loan',
          metadata: { applicationId: application._id },
        });
      } catch (e) { /* best effort */ }
      try {
        const { refreshCreditData } = require('../services/creditScore.service');
        await refreshCreditData(application.user);
      } catch (e) { /* optional */ }
    }

    res.json({ message: 'Malipo yamehifadhiwa', application });
  } catch (error) {
    console.error('Record loan repayment error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

module.exports = router;
