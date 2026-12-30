const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { auth } = require('../middleware/auth');
const { requireRole } = require('../middleware/roleCheck');
const { sendNotification } = require('../services/notification.service');
const { Warehouse, StorageBooking } = require('../models/Warehouse');
const cache = require('../services/cache.service');
const { auditRoute } = require('../services/audit.service');
const { buildListEnvelope } = require('../services/listResponse.service');
const { freeSpaceBags, storageFee, reservedBagsFor } = require('../services/warehouse.service');
const upload = require('../middleware/upload');
const cloudinary = require('../config/cloudinary');

const LIST_KEY = 'warehouses:list';

const BOOKING_STATUSES = ['pending', 'active', 'completed', 'cancelled'];

const BOOKING_TRANSITIONS = {
  pending: ['active', 'cancelled'],
  active: ['completed'],
  completed: [],
  cancelled: [],
};

const canTransitionBooking = (from, to) =>
  Boolean(BOOKING_TRANSITIONS[from]?.includes(to));

const STATUS_MESSAGES = {
  active: 'Uhifadhi wako umeanza',
  completed: 'Uhifadhi umekamilika',
  cancelled: 'Uhifadhi umeghairiwa',
};

const numeric = (value, fallback) => {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
};

const warehouseFields = (body) => {
  const data = {};
  if (body.name !== undefined) data.name = String(body.name).trim().slice(0, 120);
  if (body.location !== undefined) data.location = String(body.location).trim().slice(0, 120);
  if (body.sizeSqm !== undefined) data.sizeSqm = numeric(body.sizeSqm, 0);
  if (body.feePerBagPerDay !== undefined) data.feePerBagPerDay = numeric(body.feePerBagPerDay, 0);
  if (body.feePerBagPerMonth !== undefined) data.feePerBagPerMonth = numeric(body.feePerBagPerMonth, 0);
  if (body.capacityBags !== undefined) data.capacityBags = numeric(body.capacityBags, 0);
  if (body.available !== undefined) data.available = Boolean(body.available);
  if (body.imageUrl !== undefined) data.imageUrl = String(body.imageUrl).trim().slice(0, 500);
  if (body.wrsLicensed !== undefined) data.wrsLicensed = Boolean(body.wrsLicensed);
  if (body.wrsLicenseNumber !== undefined) {
    data.wrsLicenseNumber = String(body.wrsLicenseNumber).trim().slice(0, 60);
  }
  return data;
};

const canManageWarehouse = (warehouse, user) =>
  user.role === 'admin' ||
  (warehouse.owner && String(warehouse.owner) === String(user._id));

// GET /api/v1/warehouses — public list of storage spaces.
router.get('/', async (req, res) => {
  try {
    const warehouses = await cache.remember(LIST_KEY, cache.TTL.LISTING, () =>
      Warehouse.find().sort({ createdAt: -1 }).limit(200).lean());
    res.json(buildListEnvelope(warehouses, req.query));
  } catch (error) {
    console.error('Get warehouses error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/warehouses/mine — warehouses registered by the caller.
router.get('/mine', auth, async (req, res) => {
  try {
    const warehouses = await Warehouse.find({ owner: req.user._id }).sort({ createdAt: -1 }).limit(100).lean();
    res.json(buildListEnvelope(warehouses, req.query));
  } catch (error) {
    console.error('Get my warehouses error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/warehouses — register a warehouse (logistics partner or admin).
router.post('/', requireRole('logistics', 'warehouse', 'admin'), auditRoute({ action: 'create_warehouse', category: 'warehouse', targetType: 'Warehouse', targetId: () => undefined }), async (req, res) => {
  try {
    const data = warehouseFields(req.body);
    if (!data.name) {
      return res.status(400).json({ message: 'Jina la ghala linahitajika' });
    }
    if (!data.location) {
      return res.status(400).json({ message: 'Mahali pa ghala linahitajika' });
    }
    if (!(data.feePerBagPerDay > 0) && !(data.feePerBagPerMonth > 0)) {
      return res.status(400).json({ message: 'Weka bei ya siku au ya mwezi' });
    }
    const warehouse = await Warehouse.create({ ...data, owner: req.user._id });
    await cache.del(LIST_KEY);
    res.status(201).json(warehouse);
  } catch (error) {
    console.error('Create warehouse error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PATCH /api/v1/warehouses/:id — owner or admin.
router.patch('/:id', auth, auditRoute({ action: 'update_warehouse', category: 'warehouse', targetType: 'Warehouse' }), async (req, res) => {
  try {
    const warehouse = await Warehouse.findById(req.params.id);
    if (!warehouse) return res.status(404).json({ message: 'Ghala halipo' });
    if (!canManageWarehouse(warehouse, req.user)) {
      return res.status(403).json({ message: 'Huna ruhusa ya kubadilisha ghala hili' });
    }
    Object.assign(warehouse, warehouseFields(req.body));
    if (!(warehouse.feePerBagPerDay > 0) && !(warehouse.feePerBagPerMonth > 0)) {
      return res.status(400).json({ message: 'Weka bei ya siku au ya mwezi' });
    }
    await warehouse.save();
    await cache.del(LIST_KEY);
    res.json(warehouse);
  } catch (error) {
    console.error('Update warehouse error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// DELETE /api/v1/warehouses/:id — owner or admin.
router.delete('/:id', auth, auditRoute({ action: 'delete_warehouse', category: 'warehouse', targetType: 'Warehouse' }), async (req, res) => {
  try {
    const warehouse = await Warehouse.findById(req.params.id);
    if (!warehouse) return res.status(404).json({ message: 'Ghala halipo' });
    if (!canManageWarehouse(warehouse, req.user)) {
      return res.status(403).json({ message: 'Huna ruhusa ya kuondoa ghala hili' });
    }
    await Warehouse.deleteOne({ _id: warehouse._id });
    await cache.del(LIST_KEY);
    res.json({ message: 'Ghala limeondolewa' });
  } catch (error) {
    console.error('Delete warehouse error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/warehouses/:id/image — owner or admin uploads a warehouse photo.
router.post('/:id/image', auth, upload.single('image'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: 'Ghala halipo' });
    }
    const warehouse = await Warehouse.findById(req.params.id);
    if (!warehouse) return res.status(404).json({ message: 'Ghala halipo' });
    if (!canManageWarehouse(warehouse, req.user)) {
      return res.status(403).json({ message: 'Huna ruhusa ya kubadilisha ghala hili' });
    }
    if (!req.file) {
      return res.status(400).json({ message: 'Hakuna picha iliyopakiwa' });
    }
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: 'katavi-ekilimo/warehouses',
          resource_type: 'image',
          allowed_formats: ['jpg', 'jpeg', 'png', 'gif', 'webp'],
          transformation: [{ width: 1200, height: 675, crop: 'fill' }],
        },
        (error, uploaded) => (error ? reject(error) : resolve(uploaded)),
      );
      stream.end(req.file.buffer);
    });
    warehouse.imageUrl = result.secure_url;
    await warehouse.save();
    await cache.del(LIST_KEY);
    res.json({ imageUrl: warehouse.imageUrl, warehouse });
  } catch (error) {
    console.error('Warehouse image upload error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea wakati wa kupakia picha' });
  }
});

// GET /api/v1/warehouses/bookings — the caller's own storage requests.
router.get('/bookings', auth, async (req, res) => {
  try {
    const bookings = await StorageBooking.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ bookings });
  } catch (error) {
    console.error('Get storage bookings error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/warehouses/bookings/all — requests for the caller's warehouses
// (logistics), or everything for an admin.
router.get('/bookings/all', auth, async (req, res) => {
  try {
    let filter = {};
    if (req.user.role !== 'admin') {
      const owned = await Warehouse.find({ owner: req.user._id })
        .select('_id')
        .lean();
      if (owned.length === 0 && !['logistics', 'warehouse'].includes(req.user.role)) {
        return res.status(403).json({
          message: 'Dashibodi ya ghala inahitaji akaunti yenye ghala lililosajiliwa',
        });
      }
      filter = { warehouse: { $in: owned.map((w) => w._id) } };
    }
    const bookings = await StorageBooking.find(filter)
      .populate('user', 'name phone location district')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    res.json({ bookings });
  } catch (error) {
    console.error('Get all storage bookings error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/v1/warehouses/bookings
router.post('/bookings', auth, auditRoute({
  action: 'create_storage_booking',
  category: 'booking',
  targetType: 'StorageBooking',
  targetId: () => undefined,
  details: (req) => ({ bags: Number(req.body?.bags) || 0 }),
}), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.body.warehouse)) {
      return res.status(400).json({ message: 'Chagua ghala' });
    }
    const warehouse = await Warehouse.findById(req.body.warehouse);
    if (!warehouse) return res.status(404).json({ message: 'Ghala halipo' });
    if (warehouse.available === false) {
      return res.status(400).json({ message: 'Ghala hili halipatikani kwa sasa' });
    }

    const bags = Math.max(0, Math.round(numeric(req.body.bags, 0)));
    if (bags <= 0) {
      return res.status(400).json({ message: 'Weka idadi ya gunia' });
    }
    const days = Math.max(0, Math.round(numeric(req.body.days, 0)));
    const months = Math.max(0, Math.round(numeric(req.body.months, 0)));

    const reserved = await reservedBagsFor(warehouse._id);
    const free = freeSpaceBags(warehouse, reserved);
    if (bags > free) {
      return res.status(400).json({
        message: `Ghala lina nafasi ya gunia ${Number.isFinite(free) ? free : 'zisizo na kikomo'} pekee`,
      });
    }

    const fee = storageFee(warehouse, { bags, days, months });
    if (!fee) {
      return res.status(400).json({ message: 'Ghala hili halina bei iliyowekwa' });
    }

    const booking = await StorageBooking.create({
      user: req.user._id,
      warehouse: warehouse._id,
      warehouseName: warehouse.name,
      bags,
      months: fee.months,
      days: fee.days,
      totalFee: fee.totalFee,
      status: 'pending',
    });

    if (warehouse.owner && String(warehouse.owner) !== String(req.user._id)) {
      await sendNotification(warehouse.owner, {
        title: 'Ombi Jipya la Ghala',
        message: `${req.user.name || 'Mteja'}: ${warehouse.name} · gunia ${bags}` +
          (days > 0 ? ` kwa siku ${days}` : ` kwa miezi ${Math.max(months, 1)}`),
        type: 'order',
        link: '/logistics?tab=wh',
        metadata: { bookingId: String(booking._id) },
      });
    }

    res.status(201).json({ booking });
  } catch (error) {
    console.error('Create storage booking error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PATCH /api/v1/warehouses/bookings/:id/status — warehouse owner or admin.
router.patch('/bookings/:id/status', auth, auditRoute({
  action: 'update_storage_booking_status',
  category: 'booking',
  targetType: 'StorageBooking',
  details: (req) => ({ status: String(req.body?.status || '') }),
}), async (req, res) => {
  try {
    const { status } = req.body;
    if (!BOOKING_STATUSES.includes(status)) {
      return res.status(400).json({ message: 'Hali ya uhifadhi si sahihi' });
    }

    const booking = await StorageBooking.findById(req.params.id);
    if (!booking) return res.status(404).json({ message: 'Uhifadhi haupo' });

    if (req.user.role !== 'admin') {
      const warehouse = await Warehouse.findById(booking.warehouse);
      if (!warehouse || !warehouse.owner || String(warehouse.owner) !== String(req.user._id)) {
        return res.status(403).json({ message: 'Uhifadhi huu si wa ghala lako' });
      }
    }

    if (!canTransitionBooking(booking.status, status)) {
      return res.status(400).json({
        message: `Uhifadhi huu hauwezi kubadilishwa kutoka "${booking.status}" kwenda "${status}"`,
      });
    }

    const reason = String(req.body.reason || '').trim().slice(0, 200);
    booking.status = status;
    await booking.save();

    const title = STATUS_MESSAGES[status];
    if (title) {
      await sendNotification(booking.user, {
        title,
        message: `${booking.warehouseName || 'Ghala'} · gunia ${booking.bags}` +
          (booking.days > 0 ? ` kwa siku ${booking.days}` : ` kwa miezi ${booking.months}`) +
          (status === 'cancelled' && reason ? `. Sababu: ${reason}` : ''),
        type: 'order',
        link: '/transport?tab=warehouse',
        metadata: { bookingId: String(booking._id) },
      });
    }

    res.json({ booking });
  } catch (error) {
    console.error('Update storage booking status error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// DELETE /api/v1/warehouses/bookings/:id — the customer cancels before the
// goods are in storage; the warehouse owner is told so they can free space.
router.delete('/bookings/:id', auth, auditRoute({ action: 'cancel_storage_booking', category: 'booking', targetType: 'StorageBooking' }), async (req, res) => {
  try {
    const booking = await StorageBooking.findOne({
      _id: req.params.id,
      user: req.user._id,
    });
    if (!booking) return res.status(404).json({ message: 'Uhifadhi haupo' });
    if (booking.status === 'active') {
      return res.status(400).json({
        message: 'Mzigo umeanza kuhifadhiwa; wasiliana na mmiliki wa ghala',
      });
    }
    if (booking.status === 'completed') {
      return res.status(400).json({ message: 'Uhifadhi umekamilika; huwezi kughairi' });
    }
    if (booking.status === 'cancelled') {
      return res.json({ message: 'Uhifadhi umeghairiwa', booking });
    }

    const reason = String(req.body.reason || '').trim().slice(0, 200);
    booking.status = 'cancelled';
    await booking.save();

    const warehouse = booking.warehouse
      ? await Warehouse.findById(booking.warehouse).select('owner')
      : null;
    if (warehouse?.owner && String(warehouse.owner) !== String(req.user._id)) {
      await sendNotification(warehouse.owner, {
        title: 'Ombi la Ghala Limeghairiwa',
        message: `${req.user.name || 'Mteja'}: ${booking.warehouseName || 'Ghala'} · gunia ${booking.bags}` +
          (reason ? `. Sababu: ${reason}` : ''),
        type: 'order',
        link: '/logistics?tab=wh',
        metadata: { bookingId: String(booking._id) },
      });
    }

    res.json({ message: 'Uhifadhi umeghairiwa', booking });
  } catch (error) {
    console.error('Cancel storage booking error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/v1/warehouses/:id — one warehouse plus its free space in bags.
// Declared after the /bookings routes so "bookings" is not taken as an id.
router.get('/:id', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: 'Ghala halipo' });
    }
    const warehouse = await Warehouse.findById(req.params.id).lean();
    if (!warehouse) return res.status(404).json({ message: 'Ghala halipo' });

    const reserved = await reservedBagsFor(warehouse._id);
    const free = freeSpaceBags(warehouse, reserved);
    res.json({
      ...warehouse,
      reservedBags: reserved,
      availableBags: Number.isFinite(free) ? free : null,
    });
  } catch (error) {
    console.error('Get warehouse error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

module.exports = router;
module.exports.expirePendingOrders = async () => 0;
module.exports.canTransitionBooking = canTransitionBooking;
