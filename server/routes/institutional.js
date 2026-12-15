const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { requirePermission } = require('../middleware/roleCheck');
const cache = require('../services/cache.service');
const { buildListEnvelope } = require('../services/listResponse.service');
const { auditRoute } = require('../services/audit.service');
const InstitutionalProgram = require('../models/InstitutionalProgram');
const { PROGRAM_STATUSES } = require('../models/InstitutionalProgram');
const {
  clampDays,
  getOverview,
  getDistricts,
  getMonthly,
} = require('../services/institutional.service');

// GET /api/v1/institutional/overview — public impact snapshot (counts only).
router.get('/overview', async (req, res) => {
  try {
    const days = clampDays(req.query.days);
    const report = await cache.remember(
      `institutional:overview:${days}`,
      cache.TTL.REFERENCE,
      () => getOverview({ days }),
    );
    res.json(report);
  } catch (error) {
    console.error('Institutional overview error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/institutional/districts — staff view of district performance.
router.get('/districts', auth, requirePermission('stats.view'), async (req, res) => {
  try {
    const districts = await getDistricts({
      days: clampDays(req.query.days),
      limit: req.query.limit,
    });
    res.json(buildListEnvelope(districts, req.query));
  } catch (error) {
    console.error('Institutional districts error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/institutional/report — staff report for ministry/partner
// reviews: overview, per-district rows and a monthly series in one payload.
router.get('/report', auth, requirePermission('stats.view'), async (req, res) => {
  try {
    const days = clampDays(req.query.days);
    const months = Math.min(Math.max(Number(req.query.months) || 12, 1), 24);
    const [overview, districts, monthly] = await Promise.all([
      getOverview({ days }),
      getDistricts({ days, limit: req.query.limit }),
      getMonthly({ months }),
    ]);
    res.json({ ...overview, districts, monthly });
  } catch (error) {
    console.error('Institutional report error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

const dateOrNull = (value) => {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const programPayload = (body = {}) => {
  const payload = {};
  if (body.name !== undefined) payload.name = String(body.name).trim().slice(0, 160);
  if (body.description !== undefined) payload.description = String(body.description).slice(0, 1000);
  if (body.targetAreas !== undefined) {
    const areas = Array.isArray(body.targetAreas)
      ? body.targetAreas
      : String(body.targetAreas).split(',');
    payload.targetAreas = areas
      .map((area) => String(area).trim())
      .filter(Boolean)
      .slice(0, 30);
  }
  if (body.goals !== undefined) payload.goals = String(body.goals).slice(0, 1000);
  if (body.beneficiaries !== undefined) {
    payload.beneficiaries = Math.max(0, Number(body.beneficiaries) || 0);
  }
  if (body.startDate !== undefined) payload.startDate = dateOrNull(body.startDate);
  if (body.endDate !== undefined) payload.endDate = dateOrNull(body.endDate);
  if (body.status !== undefined && PROGRAM_STATUSES.includes(body.status)) {
    payload.status = body.status;
  }
  if (body.progress !== undefined) {
    payload.progress = Math.min(100, Math.max(0, Number(body.progress) || 0));
  }
  return payload;
};

// GET /api/v1/institutional/programs — programmes run with districts/partners.
router.get('/programs', auth, requirePermission('stats.view'), async (req, res) => {
  try {
    const filter = {};
    if (req.query.status && PROGRAM_STATUSES.includes(String(req.query.status))) {
      filter.status = String(req.query.status);
    }
    const programs = await InstitutionalProgram.find(filter)
      .sort({ startDate: -1, createdAt: -1 })
      .limit(200)
      .lean();
    res.json(buildListEnvelope(programs, req.query));
  } catch (error) {
    console.error('Institutional programs error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/institutional/programs
router.post('/programs', auth, requirePermission('stats.view'), auditRoute({
  action: 'create_institutional_program',
  category: 'content',
  targetType: 'InstitutionalProgram',
}), async (req, res) => {
  try {
    const payload = programPayload(req.body || {});
    if (!payload.name) {
      return res.status(400).json({ message: 'Jina la programu linahitajika' });
    }
    const program = await InstitutionalProgram.create({
      ...payload,
      createdBy: req.user._id,
    });
    res.status(201).json(program);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Taarifa za programu si sahihi' });
    }
    console.error('Create institutional program error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PATCH /api/v1/institutional/programs/:id
router.patch('/programs/:id', auth, requirePermission('stats.view'), auditRoute({
  action: 'update_institutional_program',
  category: 'content',
  targetType: 'InstitutionalProgram',
}), async (req, res) => {
  try {
    const program = await InstitutionalProgram.findById(req.params.id);
    if (!program) return res.status(404).json({ message: 'Programu haipatikani' });
    Object.assign(program, programPayload(req.body || {}));
    await program.save();
    res.json(program);
  } catch (error) {
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ message: 'Taarifa za programu si sahihi' });
    }
    console.error('Update institutional program error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// DELETE /api/v1/institutional/programs/:id
router.delete('/programs/:id', auth, requirePermission('stats.view'), auditRoute({
  action: 'delete_institutional_program',
  category: 'content',
  targetType: 'InstitutionalProgram',
}), async (req, res) => {
  try {
    const deleted = await InstitutionalProgram.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Programu haipatikani' });
    res.json({ message: 'Programu imeondolewa' });
  } catch (error) {
    console.error('Delete institutional program error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

module.exports = router;
