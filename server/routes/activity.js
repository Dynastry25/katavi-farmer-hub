const express = require('express');
const router = express.Router();
const AuditLog = require('../models/AuditLog');
const { auth } = require('../middleware/auth');
const { buildListEnvelope } = require('../services/listResponse.service');

const CATEGORIES = [
  'user',
  'product',
  'order',
  'payment',
  'booking',
  'transport',
  'warehouse',
  'farm',
  'contract',
  'employment',
  'loan',
  'insurance',
  'content',
  'settings',
  'system',
  'auth',
];

// GET /api/v1/activity/my — the signed-in user's own recent actions.
router.get('/my', auth, async (req, res) => {
  try {
    const filter = { user: req.user._id };
    const category = String(req.query.category || '');
    if (category && CATEGORIES.includes(category)) filter.category = category;

    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);
    const logs = await AuditLog.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .select('action category targetType targetId details createdAt')
      .lean();

    res.json(buildListEnvelope(logs, req.query));
  } catch (error) {
    console.error('My activity error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

module.exports = router;
