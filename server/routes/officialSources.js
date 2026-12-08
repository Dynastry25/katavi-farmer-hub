const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { requireRole } = require('../middleware/roleCheck');
const cache = require('../services/cache.service');
const officialSources = require('../services/officialSources.service');

const REFERENCE_KEY = 'official-sources:reference';
const STATUS_KEY = 'official-sources:status';

// GET /api/v1/official-sources — parsed snapshot of the current Ministry
// bulletin plus the official reference registry, in the shape the mobile app
// consumes. Served from the stored snapshot so it works when kilimo.go.tz is
// unreachable; `document.url` always names the source PDF.
router.get('/', async (req, res) => {
  try {
    const payload = await cache.remember(REFERENCE_KEY, cache.TTL.REFERENCE, () =>
      officialSources.getReference(),
    );

    if (payload) return res.json(payload);

    // Nothing stored yet (fresh deployment): fetch now instead of returning
    // invented prices.
    const result = await officialSources.syncOfficialPrices({ reason: 'first-request' });
    const fresh = await officialSources.getReference();
    if (!fresh) {
      return res.status(503).json({
        message: 'Taarifa za Wizara ya Kilimo hazijapatikana bado',
        detail: result,
      });
    }
    return res.json(fresh);
  } catch (error) {
    console.error('Official sources error:', error);
    const payload = await officialSources.getReference().catch(() => null);
    if (payload) {
      return res.json({ ...payload, stale: true, error: error.message });
    }
    res.status(503).json({ message: 'Taarifa za Wizara ya Kilimo hazijapatikana', detail: error.message });
  }
});

// GET /api/v1/official-sources/status — when the bulletin was fetched and from
// which document. Used by the app's Vyanzo Rasmi screen and admin dashboards.
router.get('/status', async (req, res) => {
  try {
    const status = await cache.remember(STATUS_KEY, cache.TTL.LISTING, () =>
      officialSources.getStatus(),
    );
    res.json(status);
  } catch (error) {
    console.error('Official sources status error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/official-sources/prices?cropName=Mahindi&region=Katavi
router.get('/prices', async (req, res) => {
  try {
    const payload = await cache.remember(REFERENCE_KEY, cache.TTL.REFERENCE, () =>
      officialSources.getReference(),
    );
    if (!payload) return res.json({ period: '', national: [], regional: [], cooperative: [] });

    const cropFilter = (req.query.cropName || '').toString().trim().toLowerCase();
    const regionFilter = (req.query.region || '').toString().trim().toLowerCase();
    const matches = (value) => !cropFilter || String(value || '').toLowerCase() === cropFilter;

    res.json({
      period: payload.priceContext,
      national: payload.nationalPrices.filter((row) => matches(row.crop)),
      regional: payload.regionalPrices
        .filter((row) => !regionFilter || row.region.toLowerCase() === regionFilter)
        .map((row) => ({
          region: row.region,
          prices: Object.fromEntries(
            Object.entries(row.prices).filter(([crop]) => matches(crop)),
          ),
        })),
      cooperative: payload.cooperativeSales.filter(
        (row) => matches(row.crop) && (!regionFilter || String(row.region).toLowerCase() === regionFilter),
      ),
      document: payload.document,
    });
  } catch (error) {
    console.error('Official prices error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/official-sources/sync — force a fetch of the newest bulletin.
// Admin only: it downloads a PDF from the Ministry site.
router.post('/sync', auth, requireRole('admin'), async (req, res) => {
  try {
    const result = await officialSources.syncOfficialPrices({ force: true, reason: 'api' });
    await cache.del(REFERENCE_KEY, STATUS_KEY);
    res.json(result);
  } catch (error) {
    res.status(502).json({ message: 'Imeshindwa kuvuta taarifa za Wizara', detail: error.message });
  }
});

module.exports = router;
