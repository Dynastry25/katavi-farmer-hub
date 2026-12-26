const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Farm = require('../models/Farm');
const { OWNERSHIP_TYPES, LAND_USE_TYPES } = require('../models/Farm');
const FarmPlot = require('../models/FarmPlot');
const Planting = require('../models/Planting');
const FarmActivity = require('../models/FarmActivity');
const FarmReminder = require('../models/FarmReminder');
const { REMINDER_TYPES } = require('../models/FarmReminder');
const { auth } = require('../middleware/auth');
const { requireRole } = require('../middleware/roleCheck');
const { auditRoute } = require('../services/audit.service');
const { buildListEnvelope } = require('../services/listResponse.service');
const {
  seasonOf,
  summarizeSeason,
  activityTotals,
  upcomingHarvests,
  buildSeasonHistory,
  performanceYears,
  activityFields,
  harvestFields,
} = require('../services/farm.service');

const FARM_ROLES = ['farmer', 'seller', 'admin'];
const QUALITY_GRADES = ['', 'A', 'B', 'C'];
const HARVEST_DESTINATIONS = ['', 'storage', 'market', 'home', 'other'];

const numberOr = (value, fallback = 0) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
};

const dateOrNull = (value) => {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

// Admins may inspect another account's records on request; everyone else is
// always scoped to their own data.
const ownerFilter = (req) => (
  req.user.role === 'admin' && mongoose.isValidObjectId(req.query.userId)
    ? { user: req.query.userId }
    : { user: req.user._id }
);

const findOwned = (Model, req, id) => (
  mongoose.isValidObjectId(id) ? Model.findOne({ _id: id, ...ownerFilter(req) }) : null
);

const farmPayload = (body = {}) => {
  const payload = {};
  if (body.name !== undefined) payload.name = String(body.name).trim();
  if (body.district !== undefined) payload.district = String(body.district).trim();
  if (body.ward !== undefined) payload.ward = String(body.ward).trim();
  if (body.village !== undefined) payload.village = String(body.village).trim();
  if (body.sizeAcres !== undefined) payload.sizeAcres = numberOr(body.sizeAcres);
  if (body.soilType !== undefined) payload.soilType = body.soilType;
  if (body.ownership !== undefined && OWNERSHIP_TYPES.includes(body.ownership)) {
    payload.ownership = body.ownership;
  }
  if (body.landUse !== undefined && LAND_USE_TYPES.includes(body.landUse)) {
    payload.landUse = body.landUse;
  }
  if (body.latitude !== undefined) {
    const value = Number(body.latitude);
    payload.latitude = Number.isFinite(value) && Math.abs(value) <= 90 ? value : null;
  }
  if (body.longitude !== undefined) {
    const value = Number(body.longitude);
    payload.longitude = Number.isFinite(value) && Math.abs(value) <= 180 ? value : null;
  }
  if (body.notes !== undefined) payload.notes = String(body.notes).slice(0, 1000);
  if (body.isActive !== undefined) payload.isActive = Boolean(body.isActive);
  return payload;
};

// GET /api/v1/farms — farms with plot and active-planting counts
router.get('/', auth, requireRole(...FARM_ROLES), async (req, res) => {
  try {
    const filter = ownerFilter(req);
    const farms = await Farm.find(filter).sort({ isActive: -1, createdAt: -1 }).lean();
    if (!farms.length) return res.json(buildListEnvelope([], req.query));

    const farmIds = farms.map((farm) => farm._id);
    const [plotCounts, activePlantings] = await Promise.all([
      FarmPlot.aggregate([
        { $match: { farm: { $in: farmIds }, isActive: true } },
        { $group: { _id: '$farm', count: { $sum: 1 } } },
      ]),
      Planting.aggregate([
        {
          $match: {
            farm: { $in: farmIds },
            status: { $nin: ['harvested', 'failed'] },
          },
        },
        { $group: { _id: '$farm', count: { $sum: 1 } } },
      ]),
    ]);
    const plots = new Map(plotCounts.map((row) => [String(row._id), row.count]));
    const plantings = new Map(activePlantings.map((row) => [String(row._id), row.count]));

    res.json(buildListEnvelope(farms.map((farm) => ({
      ...farm,
      plotCount: plots.get(String(farm._id)) || 0,
      activePlantings: plantings.get(String(farm._id)) || 0,
    }))));
  } catch (error) {
    console.error('List farms error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/farms/summary — per-season cost and yield history
router.get('/summary', auth, requireRole(...FARM_ROLES), async (req, res) => {
  try {
    const filter = ownerFilter(req);
    const [plantings, activities] = await Promise.all([
      Planting.find(filter).select('cropName season acres plantingDate status estimatedYieldKg actualYieldKg pricePerKg').limit(2000).lean(),
      FarmActivity.find(filter).select('planting date type cost').limit(5000).lean(),
    ]);

    res.json({
      currentSeason: seasonOf(new Date()),
      seasons: buildSeasonHistory({ plantings, activities }),
    });
  } catch (error) {
    console.error('Farm summary error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/farms/performance — production, cost, revenue and yield per plot.
router.get('/performance', auth, requireRole(...FARM_ROLES), async (req, res) => {
  try {
    const owner = ownerFilter(req);
    const filter = { ...owner };
    if (mongoose.isValidObjectId(req.query.farmId)) filter.farm = req.query.farmId;
    const [plantings, activities, farms, plots] = await Promise.all([
      Planting.find(filter)
        .select('farm plot cropName season acres status harvestDate actualYieldKg pricePerKg qualityGrade destination')
        .limit(2000)
        .lean(),
      FarmActivity.find(filter).select('type cost date').limit(5000).lean(),
      Farm.find(owner).select('name').lean(),
      FarmPlot.find(filter).select('name sizeAcres farm').lean(),
    ]);

    const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
    const farmNames = new Map(farms.map((farm) => [String(farm._id), farm.name || '']));
    const plotNames = new Map(plots.map((plot) => [String(plot._id), plot.name || '']));

    const harvests = plantings
      .filter((row) => row.status === 'harvested')
      .map((row) => {
        const quantityKg = Number(row.actualYieldKg) || 0;
        const pricePerKg = Number(row.pricePerKg) || 0;
        return {
          plantingId: row._id,
          farmId: row.farm ? String(row.farm) : '',
          plotId: row.plot ? String(row.plot) : '',
          cropName: row.cropName,
          season: row.season || '',
          farmName: farmNames.get(String(row.farm)) || '',
          plotName: plotNames.get(String(row.plot)) || '',
          quantityKg: round2(quantityKg),
          pricePerKg: round2(pricePerKg),
          revenue: round2(quantityKg * pricePerKg),
          qualityGrade: row.qualityGrade || '',
          destination: row.destination || '',
          harvestDate: row.harvestDate || null,
        };
      })
      .sort((a, b) => new Date(b.harvestDate || 0) - new Date(a.harvestDate || 0));

    const { totalCost, byType } = activityTotals(activities);
    const revenue = harvests.reduce((sum, row) => sum + row.revenue, 0);
    const productionKg = harvests.reduce((sum, row) => sum + row.quantityKg, 0);
    const acres = plantings.reduce((sum, row) => sum + (Number(row.acres) || 0), 0);

    const yieldByPlot = plots
      .map((plot) => {
        const kg = harvests
          .filter((row) => row.plotId === String(plot._id))
          .reduce((sum, row) => sum + row.quantityKg, 0);
        const size = Number(plot.sizeAcres) || 0;
        return {
          plotId: plot._id,
          name: plot.name || '',
          sizeAcres: round2(size),
          productionKg: round2(kg),
          yieldPerAcre: size > 0 ? round2(kg / size) : 0,
        };
      })
      .filter((row) => row.productionKg > 0);

    res.json({
      generatedAt: new Date(),
      totals: {
        productionKg: round2(productionKg),
        harvests: harvests.length,
        acres: round2(acres),
        cost: round2(totalCost),
        revenue: round2(revenue),
        profit: round2(revenue - totalCost),
      },
      costByType: byType,
      yieldByPlot,
      harvests,
      years: performanceYears({ harvests, activities }),
    });
  } catch (error) {
    console.error('Farm performance error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/farms/reminders?days=14 — upcoming harvest dates
router.get('/reminders', auth, requireRole(...FARM_ROLES), async (req, res) => {
  try {
    const plantings = await Planting.find({
      ...ownerFilter(req),
      status: { $nin: ['harvested', 'failed'] },
      expectedHarvestDate: { $ne: null },
    }).select('farm cropName status expectedHarvestDate').limit(500).lean();
    res.json(upcomingHarvests(plantings, { days: req.query.days }));
  } catch (error) {
    console.error('Farm reminders error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

const ACTIVITY_LABELS = {
  land_prep: 'Kutayarisha shamba',
  planting: 'Kupanda',
  fertilizer: 'Mbolea',
  pesticide: 'Dawa ya wadudu',
  weeding: 'Kupalilia',
  irrigation: 'Umwagiliaji',
  harvest: 'Mavuno',
  transport: 'Usafirishaji',
  other: 'Shughuli',
};

// GET /api/v1/farms/calendar?from&to — everything dated on the farm calendar:
// planting and harvest dates, logged activities and custom reminders.
router.get('/calendar', auth, requireRole(...FARM_ROLES), async (req, res) => {
  try {
    const now = new Date();
    const fallbackFrom = new Date(now.getFullYear(), now.getMonth(), 1);
    const fallbackTo = new Date(now.getFullYear(), now.getMonth() + 2, 0, 23, 59, 59);
    const from = dateOrNull(req.query.from) || fallbackFrom;
    const to = dateOrNull(req.query.to) || fallbackTo;
    if (to < from) {
      return res.status(400).json({ message: 'Kipindi cha kalenda si sahihi' });
    }

    const filter = ownerFilter(req);
    const [plantings, activities, reminders, farms] = await Promise.all([
      Planting.find({
        ...filter,
        $or: [
          { plantingDate: { $gte: from, $lte: to } },
          { expectedHarvestDate: { $gte: from, $lte: to } },
        ],
      }).select('farm cropName plantingDate expectedHarvestDate status').limit(1000).lean(),
      FarmActivity.find({ ...filter, date: { $gte: from, $lte: to } })
        .select('farm type date description cost')
        .limit(2000)
        .lean(),
      FarmReminder.find({ ...filter, dueDate: { $gte: from, $lte: to } })
        .sort({ dueDate: 1 })
        .limit(1000)
        .lean(),
      Farm.find(filter).select('name').lean(),
    ]);
    const farmNames = new Map(farms.map((farm) => [String(farm._id), farm.name]));

    const events = [];
    for (const planting of plantings) {
      const farmName = farmNames.get(String(planting.farm)) || '';
      if (planting.plantingDate >= from && planting.plantingDate <= to) {
        events.push({
          id: `planting:${planting._id}`,
          kind: 'planting',
          type: 'planting',
          title: `Kupanda ${planting.cropName}`,
          date: planting.plantingDate,
          farmId: planting.farm,
          farmName,
          done: planting.status !== 'planned',
          note: '',
        });
      }
      if (
        planting.expectedHarvestDate
        && planting.expectedHarvestDate >= from
        && planting.expectedHarvestDate <= to
      ) {
        events.push({
          id: `harvest:${planting._id}`,
          kind: 'harvest',
          type: 'harvest',
          title: `Mavuno ya ${planting.cropName}`,
          date: planting.expectedHarvestDate,
          farmId: planting.farm,
          farmName,
          done: planting.status === 'harvested',
          note: '',
        });
      }
    }
    for (const activity of activities) {
      events.push({
        id: `activity:${activity._id}`,
        kind: 'activity',
        type: activity.type,
        title: activity.description || ACTIVITY_LABELS[activity.type] || ACTIVITY_LABELS.other,
        date: activity.date,
        farmId: activity.farm,
        farmName: farmNames.get(String(activity.farm)) || '',
        done: true,
        note: Number(activity.cost) > 0 ? `Gharama: TZS ${Number(activity.cost).toLocaleString('en-US')}` : '',
      });
    }
    for (const reminder of reminders) {
      events.push({
        id: `reminder:${reminder._id}`,
        kind: 'reminder',
        type: reminder.type,
        title: reminder.title,
        date: reminder.dueDate,
        farmId: reminder.farm,
        farmName: reminder.farm ? farmNames.get(String(reminder.farm)) || '' : '',
        done: reminder.done,
        note: reminder.note || '',
      });
    }

    events.sort((a, b) => new Date(a.date) - new Date(b.date));
    res.json({
      range: { from: from.toISOString(), to: to.toISOString() },
      events,
    });
  } catch (error) {
    console.error('Farm calendar error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/farms/calendar/reminders — custom calendar reminder
router.post('/calendar/reminders', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'create_farm_reminder',
  category: 'farm',
  targetType: 'FarmReminder',
}), async (req, res) => {
  try {
    const title = String(req.body.title || '').trim();
    if (title.length < 3) {
      return res.status(400).json({ message: 'Kichwa cha kikumbusho kinahitajika' });
    }
    const dueDate = dateOrNull(req.body.dueDate);
    if (!dueDate) {
      return res.status(400).json({ message: 'Chagua tarehe ya kikumbusho' });
    }
    const type = REMINDER_TYPES.includes(req.body.type) ? req.body.type : 'other';
    let farm = null;
    if (req.body.farm && mongoose.isValidObjectId(req.body.farm)) {
      const owned = await Farm.findOne({ _id: req.body.farm, ...ownerFilter(req) })
        .select('_id')
        .lean();
      if (!owned) {
        return res.status(404).json({ message: 'Shamba hilo hapatikani' });
      }
      farm = owned._id;
    }

    const reminder = await FarmReminder.create({
      user: req.user._id,
      farm,
      title: title.slice(0, 120),
      type,
      dueDate,
      note: String(req.body.note || '').slice(0, 500),
    });
    res.status(201).json(reminder);
  } catch (error) {
    console.error('Create farm reminder error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PATCH /api/v1/farms/calendar/reminders/:id — edit or tick off a reminder
router.patch('/calendar/reminders/:id', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'update_farm_reminder',
  category: 'farm',
  targetType: 'FarmReminder',
}), async (req, res) => {
  try {
    const reminder = await findOwned(FarmReminder, req, req.params.id);
    if (!reminder) return res.status(404).json({ message: 'Kikumbusho haipatikani' });

    const body = req.body || {};
    if (body.title !== undefined) {
      const title = String(body.title).trim();
      if (title.length < 3) {
        return res.status(400).json({ message: 'Kichwa cha kikumbusho kinahitajika' });
      }
      reminder.title = title.slice(0, 120);
    }
    if (body.type !== undefined && REMINDER_TYPES.includes(body.type)) {
      reminder.type = body.type;
    }
    if (body.dueDate !== undefined) {
      const dueDate = dateOrNull(body.dueDate);
      if (!dueDate) return res.status(400).json({ message: 'Tarehe si sahihi' });
      reminder.dueDate = dueDate;
    }
    if (body.note !== undefined) reminder.note = String(body.note).slice(0, 500);
    if (body.done !== undefined) {
      reminder.done = Boolean(body.done);
      reminder.completedAt = reminder.done ? new Date() : null;
    }
    await reminder.save();
    res.json(reminder);
  } catch (error) {
    console.error('Update farm reminder error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// DELETE /api/v1/farms/calendar/reminders/:id
router.delete('/calendar/reminders/:id', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'delete_farm_reminder',
  category: 'farm',
  targetType: 'FarmReminder',
}), async (req, res) => {
  try {
    const reminder = await findOwned(FarmReminder, req, req.params.id);
    if (!reminder) return res.status(404).json({ message: 'Kikumbusho haipatikani' });
    await reminder.deleteOne();
    res.json({ message: 'Kikumbusho kimeondolewa' });
  } catch (error) {
    console.error('Delete farm reminder error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/farms/plantings — planting schedule, newest first
router.get('/plantings', auth, requireRole(...FARM_ROLES), async (req, res) => {
  try {
    const filter = ownerFilter(req);
    if (mongoose.isValidObjectId(req.query.farmId)) filter.farm = req.query.farmId;
    if (req.query.status) filter.status = req.query.status;
    if (req.query.season) filter.season = req.query.season;

    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
    const plantings = await Planting.find(filter)
      .sort({ plantingDate: -1, createdAt: -1 })
      .limit(limit)
      .populate('plot', 'name')
      .lean();
    res.json(buildListEnvelope(plantings, req.query));
  } catch (error) {
    console.error('List plantings error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/farms/plantings
router.post('/plantings', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'create_planting',
  category: 'farm',
  targetType: 'Planting',
}), async (req, res) => {
  try {
    const { farmId, plotId, cropName } = req.body;
    const farm = await findOwned(Farm, req, farmId);
    if (!farm) return res.status(404).json({ message: 'Shamba halipatikani' });
    if (!String(cropName || '').trim()) {
      return res.status(400).json({ message: 'Jina la zao linahitajika' });
    }

    let plot = null;
    if (plotId) {
      plot = await findOwned(FarmPlot, req, plotId);
      if (!plot || String(plot.farm) !== String(farm._id)) {
        return res.status(400).json({ message: 'Kipande cha shamba si cha shamba hili' });
      }
    }

    const plantingDate = dateOrNull(req.body.plantingDate) || new Date();
    const planting = await Planting.create({
      user: req.user._id,
      farm: farm._id,
      plot: plot ? plot._id : null,
      cropName: String(cropName).trim().slice(0, 120),
      variety: String(req.body.variety || '').trim().slice(0, 80),
      season: String(req.body.season || seasonOf(plantingDate)).slice(0, 20),
      acres: numberOr(req.body.acres, numberOr(plot?.sizeAcres, 0)),
      plantingDate,
      expectedHarvestDate: dateOrNull(req.body.expectedHarvestDate),
      status: req.body.status || 'planned',
      estimatedYieldKg: numberOr(req.body.estimatedYieldKg),
      pricePerKg: numberOr(req.body.pricePerKg),
      qualityGrade: QUALITY_GRADES.includes(String(req.body.qualityGrade ?? ''))
        ? String(req.body.qualityGrade ?? '')
        : '',
      destination: HARVEST_DESTINATIONS.includes(String(req.body.destination ?? ''))
        ? String(req.body.destination ?? '')
        : '',
      ...harvestFields(req.body),
      notes: String(req.body.notes || '').slice(0, 1000),
    });

    res.status(201).json(planting);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za kupanda si sahihi' });
    }
    console.error('Create planting error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PUT /api/v1/farms/plantings/:id — status, harvest and yield updates
router.put('/plantings/:id', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'update_planting',
  category: 'farm',
  targetType: 'Planting',
}), async (req, res) => {
  try {
    const planting = await findOwned(Planting, req, req.params.id);
    if (!planting) return res.status(404).json({ message: 'Kipindi cha kupanda hakipatikani' });

    const body = req.body || {};
    if (body.cropName !== undefined) planting.cropName = String(body.cropName).trim().slice(0, 120);
    if (body.variety !== undefined) planting.variety = String(body.variety).trim().slice(0, 80);
    if (body.season !== undefined) planting.season = String(body.season).slice(0, 20);
    if (body.acres !== undefined) planting.acres = numberOr(body.acres, planting.acres);
    if (body.status !== undefined) planting.status = body.status;
    if (body.plantingDate !== undefined) planting.plantingDate = dateOrNull(body.plantingDate);
    if (body.expectedHarvestDate !== undefined) {
      planting.expectedHarvestDate = dateOrNull(body.expectedHarvestDate);
    }
    if (body.harvestDate !== undefined) planting.harvestDate = dateOrNull(body.harvestDate);
    if (body.estimatedYieldKg !== undefined) {
      planting.estimatedYieldKg = numberOr(body.estimatedYieldKg, planting.estimatedYieldKg);
    }
    if (body.actualYieldKg !== undefined) {
      planting.actualYieldKg = numberOr(body.actualYieldKg, planting.actualYieldKg);
    }
    if (body.pricePerKg !== undefined) {
      planting.pricePerKg = numberOr(body.pricePerKg, planting.pricePerKg);
    }
    if (body.qualityGrade !== undefined && QUALITY_GRADES.includes(String(body.qualityGrade))) {
      planting.qualityGrade = String(body.qualityGrade);
    }
    if (body.destination !== undefined && HARVEST_DESTINATIONS.includes(String(body.destination))) {
      planting.destination = String(body.destination);
    }
    const harvest = harvestFields(body);
    if (body.storageLocation !== undefined) planting.storageLocation = harvest.storageLocation;
    if (body.marketName !== undefined) planting.marketName = harvest.marketName;
    if (body.notes !== undefined) planting.notes = String(body.notes).slice(0, 1000);
    if (planting.status === 'harvested' && !planting.harvestDate) {
      planting.harvestDate = new Date();
    }

    await planting.save();
    res.json(planting);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za kupanda si sahihi' });
    }
    console.error('Update planting error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// DELETE /api/v1/farms/plantings/:id
router.delete('/plantings/:id', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'delete_planting',
  category: 'farm',
  targetType: 'Planting',
}), async (req, res) => {
  try {
    const planting = await findOwned(Planting, req, req.params.id);
    if (!planting) return res.status(404).json({ message: 'Kipindi cha kupanda hakipatikani' });

    await FarmActivity.updateMany({ planting: planting._id }, { $set: { planting: null } });
    await planting.deleteOne();
    res.json({ message: 'Kipindi cha kupanda kimeondolewa' });
  } catch (error) {
    console.error('Delete planting error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/farms/activities — input usage and production-cost log
router.get('/activities', auth, requireRole(...FARM_ROLES), async (req, res) => {
  try {
    const filter = ownerFilter(req);
    if (mongoose.isValidObjectId(req.query.farmId)) filter.farm = req.query.farmId;
    if (mongoose.isValidObjectId(req.query.plantingId)) filter.planting = req.query.plantingId;
    if (req.query.type) filter.type = req.query.type;

    const from = dateOrNull(req.query.from);
    const to = dateOrNull(req.query.to);
    if (from || to) {
      filter.date = {};
      if (from) filter.date.$gte = from;
      if (to) filter.date.$lte = to;
    }

    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const activities = await FarmActivity.find(filter)
      .sort({ date: -1, createdAt: -1 })
      .limit(limit)
      .populate('plot', 'name')
      .lean();

    res.json({
      ...buildListEnvelope(activities, req.query),
      totals: activityTotals(activities),
    });
  } catch (error) {
    console.error('List farm activities error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/farms/activities
router.post('/activities', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'create_farm_activity',
  category: 'farm',
  targetType: 'FarmActivity',
}), async (req, res) => {
  try {
    const { farmId, plotId, plantingId, type } = req.body;
    const farm = await findOwned(Farm, req, farmId);
    if (!farm) return res.status(404).json({ message: 'Shamba halipatikani' });

    let planting = null;
    if (plantingId) {
      planting = await findOwned(Planting, req, plantingId);
      if (!planting || String(planting.farm) !== String(farm._id)) {
        return res.status(400).json({ message: 'Kipindi cha kupanda si cha shamba hili' });
      }
    }

    let plot = null;
    if (plotId) {
      plot = await findOwned(FarmPlot, req, plotId);
      if (!plot || String(plot.farm) !== String(farm._id)) {
        return res.status(400).json({ message: 'Kipande cha shamba si cha shamba hili' });
      }
    }

    const activity = await FarmActivity.create({
      user: req.user._id,
      farm: farm._id,
      plot: plot ? plot._id : null,
      planting: planting ? planting._id : null,
      type: type || 'other',
      date: dateOrNull(req.body.date) || new Date(),
      description: String(req.body.description || '').slice(0, 500),
      inputName: String(req.body.inputName || '').slice(0, 120),
      quantity: numberOr(req.body.quantity),
      unit: String(req.body.unit || '').slice(0, 20),
      ...activityFields(req.body),
    });

    res.status(201).json(activity);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za shughuli si sahihi' });
    }
    console.error('Create farm activity error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// DELETE /api/v1/farms/activities/:id
router.delete('/activities/:id', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'delete_farm_activity',
  category: 'farm',
  targetType: 'FarmActivity',
}), async (req, res) => {
  try {
    const activity = await findOwned(FarmActivity, req, req.params.id);
    if (!activity) return res.status(404).json({ message: 'Shughuli haipatikani' });
    await activity.deleteOne();
    res.json({ message: 'Shughuli imeondolewa' });
  } catch (error) {
    console.error('Delete farm activity error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/farms
router.post('/', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'create_farm',
  category: 'farm',
  targetType: 'Farm',
}), async (req, res) => {
  try {
    const payload = farmPayload(req.body);
    if (!payload.name) return res.status(400).json({ message: 'Jina la shamba linahitajika' });

    const farm = await Farm.create({ ...payload, user: req.user._id });
    res.status(201).json(farm);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za shamba si sahihi' });
    }
    console.error('Create farm error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/farms/:id — farm with plots, plantings and season totals
router.get('/:id', auth, requireRole(...FARM_ROLES), async (req, res) => {
  try {
    const farm = await findOwned(Farm, req, req.params.id);
    if (!farm) return res.status(404).json({ message: 'Shamba halipatikani' });

    const [plots, plantings, activities] = await Promise.all([
      FarmPlot.find({ farm: farm._id, isActive: true }).sort({ createdAt: 1 }).lean(),
      Planting.find({ farm: farm._id }).sort({ plantingDate: -1, createdAt: -1 }).limit(200).lean(),
      FarmActivity.find({ farm: farm._id }).sort({ date: -1 }).limit(500).lean(),
    ]);

    const currentSeason = seasonOf(new Date());
    const seasonPlantings = plantings.filter(
      (planting) => (planting.season || seasonOf(planting.plantingDate)) === currentSeason
    );
    const seasonPlantingIds = new Set(seasonPlantings.map((planting) => String(planting._id)));

    res.json({
      farm,
      plots,
      plantings,
      currentSeason,
      seasonSummary: summarizeSeason({
        plantings: seasonPlantings,
        activities: activities.filter(
          (activity) => activity.planting && seasonPlantingIds.has(String(activity.planting))
        ),
      }),
    });
  } catch (error) {
    console.error('Farm detail error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PUT /api/v1/farms/:id
router.put('/:id', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'update_farm',
  category: 'farm',
  targetType: 'Farm',
}), async (req, res) => {
  try {
    const farm = await findOwned(Farm, req, req.params.id);
    if (!farm) return res.status(404).json({ message: 'Shamba halipatikani' });

    Object.assign(farm, farmPayload(req.body));
    await farm.save();
    res.json(farm);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za shamba si sahihi' });
    }
    console.error('Update farm error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// DELETE /api/v1/farms/:id — archived so planting history stays intact
router.delete('/:id', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'archive_farm',
  category: 'farm',
  targetType: 'Farm',
}), async (req, res) => {
  try {
    const farm = await findOwned(Farm, req, req.params.id);
    if (!farm) return res.status(404).json({ message: 'Shamba halipatikani' });

    farm.isActive = false;
    await farm.save();
    await FarmPlot.updateMany({ farm: farm._id }, { $set: { isActive: false } });
    res.json({ message: 'Shamba limewekwa kwenye kumbukumbu' });
  } catch (error) {
    console.error('Archive farm error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/farms/:id/plots
router.post('/:id/plots', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'create_farm_plot',
  category: 'farm',
  targetType: 'FarmPlot',
}), async (req, res) => {
  try {
    const farm = await findOwned(Farm, req, req.params.id);
    if (!farm) return res.status(404).json({ message: 'Shamba halipatikani' });

    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ message: 'Jina la kipande linahitajika' });

    const plot = await FarmPlot.create({
      farm: farm._id,
      user: req.user._id,
      name: name.slice(0, 120),
      sizeAcres: numberOr(req.body.sizeAcres),
      soilType: req.body.soilType || '',
      waterSource: String(req.body.waterSource || '').trim().slice(0, 60),
      notes: String(req.body.notes || '').slice(0, 500),
    });

    res.status(201).json(plot);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za kipande si sahihi' });
    }
    console.error('Create farm plot error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PUT /api/v1/farms/:id/plots/:plotId
router.put('/:id/plots/:plotId', auth, requireRole(...FARM_ROLES), auditRoute({
  action: 'update_farm_plot',
  category: 'farm',
  targetType: 'FarmPlot',
}), async (req, res) => {
  try {
    const farm = await findOwned(Farm, req, req.params.id);
    if (!farm) return res.status(404).json({ message: 'Shamba halipatikani' });
    const plot = await findOwned(FarmPlot, req, req.params.plotId);
    if (!plot || String(plot.farm) !== String(farm._id)) {
      return res.status(404).json({ message: 'Kipande cha shamba hakipatikani' });
    }

    const body = req.body || {};
    if (body.name !== undefined) plot.name = String(body.name).trim().slice(0, 120);
    if (body.sizeAcres !== undefined) plot.sizeAcres = numberOr(body.sizeAcres, plot.sizeAcres);
    if (body.soilType !== undefined) plot.soilType = body.soilType;
    if (body.waterSource !== undefined) plot.waterSource = String(body.waterSource).trim().slice(0, 60);
    if (body.notes !== undefined) plot.notes = String(body.notes).slice(0, 500);
    if (body.isActive !== undefined) plot.isActive = Boolean(body.isActive);
    await plot.save();

    res.json(plot);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za kipande si sahihi' });
    }
    console.error('Update farm plot error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

module.exports = router;
