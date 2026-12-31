const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Conversation = require('../models/Conversation');
const Crop = require('../models/Crop');
const CropOffer = require('../models/CropOffer');
const Message = require('../models/Message');
const Order = require('../models/Order');
const User = require('../models/User');
const { auth } = require('../middleware/auth');
const { auditRoute } = require('../services/audit.service');
const { sendNotification } = require('../services/notification.service');
const { availableStock } = require('../services/order.service');
const { ensureStockPersisted } = require('../services/crop.stock.service');
const { refreshCropStatus } = require('../services/order.stock.service');
const {
  MAX_ROUNDS,
  offerExpiry,
  sideOf,
  otherSide,
  termsError,
  answerError,
  effectiveStatus,
  normalizeFulfilment,
} = require('../services/cropOffer.service');

const fail = (res, label, error) => {
  console.error(`${label} error:`, error);
  res.status(500).json({ message: 'Hitilafu imetokea' });
};

const tzs = (value) => `TZS ${Math.round(Number(value) || 0).toLocaleString('en-US')}`;

const clock = () =>
  new Date().toLocaleTimeString('sw-TZ', { hour: '2-digit', minute: '2-digit' });

const notify = async (req, userId, { title, message, metadata, link = '/crop-offers' }) => {
  const payload = { title, message, type: 'order', link, metadata };
  await sendNotification(userId, payload);
  try {
    const io = req.app.get('io');
    if (io) io.to(`user_${userId}`).emit('new_notification', { userId, ...payload, read: false });
  } catch (e) { /* best effort */ }
};

// Negotiation happens inside the normal 1:1 thread between buyer and seller.
const threadFor = async (offer) => {
  const participants = [offer.buyer, offer.seller];
  const existing = await Conversation.findOne({
    participants: { $all: participants, $size: 2 },
  });
  if (existing) return existing;
  return Conversation.create({
    participants,
    participantNames: [offer.buyerName, offer.sellerName],
    type: 'farmer',
    name: '',
    members: 2,
  });
};

const postToThread = async (offer, { sender, senderName, type, text, meta, preview }) => {
  try {
    const conversation = offer.conversation
      ? await Conversation.findById(offer.conversation)
      : await threadFor(offer);
    if (!conversation) return null;
    const time = clock();
    await Message.create({
      conversation: conversation._id, sender, senderName, type, text, meta, time,
    });
    const peer = String(sender) === String(offer.buyer) ? offer.seller : offer.buyer;
    await Conversation.updateOne({ _id: conversation._id }, {
      $set: { lastMessage: preview || text, lastTime: time },
      $inc: { [`unreadBy.${peer}`]: 1 },
    });
    return conversation._id;
  } catch (error) {
    // The offer itself is already stored; the chat copy is a convenience.
    console.error('Offer thread error:', error.message);
    return null;
  }
};

const postRound = async (offer, side) => {
  const round = offer.rounds[offer.rounds.length - 1];
  // Older bubbles stay as history but stop looking answerable.
  await Message.updateMany(
    { 'meta.offer.cropOfferId': String(offer._id), 'meta.offer.status': 'pending' },
    { $set: { 'meta.offer.status': 'countered' } }
  );
  return postToThread(offer, {
    sender: offer[side],
    senderName: offer[`${side}Name`],
    type: 'offer',
    text: round.message || offer.cropName,
    preview: `🏷️ ${offer.cropName}: ${tzs(round.price)}/${offer.unit}`,
    meta: {
      offer: {
        cropOfferId: String(offer._id),
        title: offer.cropName,
        unitPrice: round.price,
        quantity: round.quantity,
        unit: offer.unit,
        total: round.price * round.quantity,
        message: round.message,
        status: 'pending',
      },
    },
  });
};

const closeThreadOffers = (offerId, status) => Message.updateMany(
  { 'meta.offer.cropOfferId': String(offerId), 'meta.offer.status': 'pending' },
  { $set: { 'meta.offer.status': status } }
);

const view = (offer, userId, people = new Map()) => {
  const raw = offer.toObject ? offer.toObject() : offer;
  const side = sideOf(raw, userId);
  const peer = people.get(String(raw[otherSide(side)])) || {};
  const status = effectiveStatus(raw);
  return {
    ...raw,
    status,
    side,
    myTurn: status === 'pending' && raw.turn === side,
    total: raw.price * raw.quantity,
    peer: {
      id: String(raw[otherSide(side)] || ''),
      name: peer.name || raw[`${otherSide(side)}Name`] || '',
      photo: peer.profilePicture || '',
      place: [peer.ward, peer.district].filter(Boolean).join(', '),
      verified: Boolean(peer.isVerified),
    },
  };
};

const withPeople = async (offers, userId) => {
  const ids = [...new Set(offers.flatMap((row) => [String(row.buyer), String(row.seller)]))];
  const users = await User.find({ _id: { $in: ids } })
    .select('name profilePicture district ward isVerified').lean();
  const people = new Map(users.map((row) => [String(row._id), row]));
  return offers.map((row) => view(row, userId, people));
};

const sendOne = async (res, offer, userId, status = 200) => {
  const [out] = await withPeople([offer], userId);
  res.status(status).json(out);
};

// Loads the offer and checks that the caller may answer it right now.
const loadForAnswer = async (req, res) => {
  const offer = mongoose.isValidObjectId(req.params.id)
    ? await CropOffer.findById(req.params.id)
    : null;
  const side = offer ? sideOf(offer, req.user._id) : '';
  if (!offer || !side) {
    res.status(404).json({ message: 'Ofa haipatikani' });
    return null;
  }
  const problem = answerError(offer, side);
  if (problem) {
    res.status(409).json({ message: problem, status: effectiveStatus(offer) });
    return null;
  }
  return { offer, side };
};

// Applies `update` only if nobody answered since the offer was read.
const claim = (offer, update) => CropOffer.findOneAndUpdate(
  {
    _id: offer._id,
    status: 'pending',
    turn: offer.turn,
    updatedAt: offer.updatedAt,
    expiresAt: { $gt: new Date() },
  },
  update,
  { new: true }
);

const RACED = 'Ofa hii imebadilika hivi punde. Fungua tena.';

// GET /api/v1/crop-offers?role=seller|buyer&crop=&conversation=
router.get('/', auth, async (req, res) => {
  try {
    const { role, crop, conversation } = req.query;
    const filter = role === 'seller'
      ? { seller: req.user._id }
      : role === 'buyer'
        ? { buyer: req.user._id }
        : { $or: [{ seller: req.user._id }, { buyer: req.user._id }] };
    if (mongoose.isValidObjectId(crop)) filter.crop = crop;
    if (mongoose.isValidObjectId(conversation)) filter.conversation = conversation;
    const offers = await CropOffer.find(filter).sort({ updatedAt: -1 }).limit(200).lean();
    res.json(await withPeople(offers, req.user._id));
  } catch (error) {
    fail(res, 'List crop offers', error);
  }
});

// GET /api/v1/crop-offers/:id
router.get('/:id', auth, async (req, res) => {
  try {
    const offer = mongoose.isValidObjectId(req.params.id)
      ? await CropOffer.findById(req.params.id).lean()
      : null;
    if (!offer || !sideOf(offer, req.user._id)) {
      return res.status(404).json({ message: 'Ofa haipatikani' });
    }
    const crop = await Crop.findById(offer.crop).select('location ward deliveryOptions').lean();
    const [out] = await withPeople([offer], req.user._id);
    res.json({
      ...out,
      pickupLocation: crop ? [crop.ward, crop.location].filter(Boolean).join(', ') : '',
      deliveryOptions: (crop && crop.deliveryOptions) || [],
    });
  } catch (error) {
    fail(res, 'Get crop offer', error);
  }
});

// POST /api/v1/crop-offers — a buyer opens a negotiation on a listing
router.post('/', auth, auditRoute({
  action: 'create_crop_offer', category: 'order', targetType: 'CropOffer',
}), async (req, res) => {
  try {
    const { cropId, quantity, price } = req.body;
    const cropDoc = mongoose.isValidObjectId(cropId) ? await Crop.findById(cropId) : null;
    if (!cropDoc || cropDoc.published === false || !cropDoc.farmer) {
      return res.status(404).json({ message: 'Tangazo halipatikani' });
    }
    if (String(cropDoc.farmer) === String(req.user._id)) {
      return res.status(400).json({ message: 'Hauwezi kutoa ofa kwa tangazo lako' });
    }
    const crop = await ensureStockPersisted(Crop, cropDoc);
    const problem = termsError({
      quantity,
      price,
      available: availableStock(crop),
      minOrder: crop.minOrder,
      unit: crop.unit,
    });
    if (problem) return res.status(400).json({ message: problem });

    // Free the "one live offer" slot held by an offer that ran out of time.
    await CropOffer.updateMany(
      { crop: crop._id, buyer: req.user._id, status: 'pending', expiresAt: { $lte: new Date() } },
      { $set: { status: 'expired' } }
    );

    const message = String(req.body.message || '').trim().slice(0, 500);
    let offer;
    try {
      offer = await CropOffer.create({
        crop: crop._id,
        cropName: crop.title || crop.name,
        cropImage: crop.image || '',
        unit: crop.unit || 'kg',
        listingPrice: crop.price,
        buyer: req.user._id,
        buyerName: req.user.name || '',
        seller: crop.farmer,
        sellerName: crop.farmerName || '',
        quantity: Number(quantity),
        price: Number(price),
        turn: 'seller',
        rounds: [{ by: 'buyer', quantity: Number(quantity), price: Number(price), message }],
        expiresAt: offerExpiry(),
      });
    } catch (error) {
      if (error.code === 11000) {
        return res.status(409).json({ message: 'Tayari una ofa inayosubiri jibu kwa tangazo hili' });
      }
      throw error;
    }

    const conversation = await postRound(offer, 'buyer');
    if (conversation) {
      offer.conversation = conversation;
      await offer.save();
    }
    await notify(req, offer.seller, {
      title: 'Ofa Mpya',
      message: `${offer.buyerName} ametoa ofa ya ${tzs(offer.price)}/${offer.unit} kwa ${offer.quantity} ${offer.unit} ya ${offer.cropName}.`,
      metadata: { cropOfferId: offer._id },
    });
    await sendOne(res, offer, req.user._id, 201);
  } catch (error) {
    fail(res, 'Create crop offer', error);
  }
});

// POST /api/v1/crop-offers/:id/counter — answer with another price or quantity
router.post('/:id/counter', auth, auditRoute({
  action: 'counter_crop_offer', category: 'order', targetType: 'CropOffer',
}), async (req, res) => {
  try {
    const loaded = await loadForAnswer(req, res);
    if (!loaded) return;
    const { offer, side } = loaded;
    if (offer.rounds.length >= MAX_ROUNDS) {
      return res.status(400).json({ message: 'Mmefikia kikomo cha kubadilishana bei. Kubali au kataa.' });
    }
    const crop = await Crop.findById(offer.crop).lean();
    if (!crop) return res.status(404).json({ message: 'Tangazo halipatikani' });
    const quantity = Number(req.body.quantity ?? offer.quantity);
    const price = Number(req.body.price);
    const problem = termsError({
      quantity, price, available: availableStock(crop), minOrder: crop.minOrder, unit: offer.unit,
    });
    if (problem) return res.status(400).json({ message: problem });

    const message = String(req.body.message || '').trim().slice(0, 500);
    const updated = await claim(offer, {
      $set: { quantity, price, turn: otherSide(side), expiresAt: offerExpiry(), respondedAt: new Date() },
      $push: { rounds: { by: side, quantity, price, message, at: new Date() } },
    });
    if (!updated) return res.status(409).json({ message: RACED });

    await postRound(updated, side);
    await notify(req, updated[otherSide(side)], {
      title: 'Bei Nyingine',
      message: `${updated[`${side}Name`]} amependekeza ${tzs(price)}/${updated.unit} kwa ${quantity} ${updated.unit} ya ${updated.cropName}.`,
      metadata: { cropOfferId: updated._id },
    });
    await sendOne(res, updated, req.user._id);
  } catch (error) {
    fail(res, 'Counter crop offer', error);
  }
});

// POST /api/v1/crop-offers/:id/reject
router.post('/:id/reject', auth, auditRoute({
  action: 'reject_crop_offer', category: 'order', targetType: 'CropOffer',
}), async (req, res) => {
  try {
    const loaded = await loadForAnswer(req, res);
    if (!loaded) return;
    const { offer, side } = loaded;
    const updated = await claim(offer, { $set: { status: 'rejected', respondedAt: new Date() } });
    if (!updated) return res.status(409).json({ message: RACED });
    await closeThreadOffers(updated._id, 'rejected');
    await notify(req, updated[otherSide(side)], {
      title: 'Ofa Imekataliwa',
      message: `${updated[`${side}Name`]} amekataa ofa ya ${updated.cropName}.`,
      metadata: { cropOfferId: updated._id },
    });
    await sendOne(res, updated, req.user._id);
  } catch (error) {
    fail(res, 'Reject crop offer', error);
  }
});

// POST /api/v1/crop-offers/:id/withdraw — the side that is waiting takes it back
router.post('/:id/withdraw', auth, auditRoute({
  action: 'withdraw_crop_offer', category: 'order', targetType: 'CropOffer',
}), async (req, res) => {
  try {
    const offer = mongoose.isValidObjectId(req.params.id)
      ? await CropOffer.findById(req.params.id)
      : null;
    if (!offer || String(offer.buyer) !== String(req.user._id)) {
      return res.status(404).json({ message: 'Ofa haipatikani' });
    }
    const updated = await claim(offer, { $set: { status: 'withdrawn', respondedAt: new Date() } });
    if (!updated) return res.status(409).json({ message: 'Ofa hii haiwezi kuondolewa sasa' });
    await closeThreadOffers(updated._id, 'withdrawn');
    await sendOne(res, updated, req.user._id);
  } catch (error) {
    fail(res, 'Withdraw crop offer', error);
  }
});

// POST /api/v1/crop-offers/:id/accept — closes the deal and creates the order.
// Both sides agreed on price and quantity, so the order starts as `approved`.
router.post('/:id/accept', auth, auditRoute({
  action: 'accept_crop_offer', category: 'order', targetType: 'CropOffer',
}), async (req, res) => {
  try {
    const method = normalizeFulfilment(req.body.deliveryMethod);
    if (!method) return res.status(400).json({ message: 'Chagua mazao yatafikaje' });
    if (req.body.termsAccepted !== true) {
      return res.status(400).json({ message: 'Kubali masharti ya oda kwanza' });
    }
    const loaded = await loadForAnswer(req, res);
    if (!loaded) return;
    const { offer, side } = loaded;

    const accepted = await claim(offer, { $set: { status: 'accepted', respondedAt: new Date() } });
    if (!accepted) return res.status(409).json({ message: RACED });
    const reopen = () => CropOffer.updateOne({ _id: accepted._id }, { $set: { status: 'pending' } });

    // Goods held for other pending orders are not ours to sell.
    const crop = await Crop.findOneAndUpdate(
      {
        _id: accepted.crop,
        $expr: {
          $gte: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, accepted.quantity],
        },
      },
      { $inc: { stockQuantity: -accepted.quantity } },
      { new: true }
    );
    if (!crop) {
      await reopen();
      return res.status(409).json({ message: 'Kiasi kilichobaki hakitoshi kwa ofa hii' });
    }

    let order;
    try {
      order = await Order.create({
        crop: crop._id,
        cropName: accepted.cropName,
        farmer: accepted.seller,
        farmerName: accepted.sellerName,
        buyer: accepted.buyer,
        buyerName: accepted.buyerName,
        unit: accepted.unit,
        quantity: `${accepted.quantity} ${accepted.unit}`,
        price: String(accepted.price),
        requestedQuantity: accepted.quantity,
        approvedQuantity: accepted.quantity,
        status: 'approved',
        respondedAt: new Date(),
        expiresAt: accepted.expiresAt,
        deliveryDate: String(req.body.deliveryDate || '').slice(0, 30),
        note: String(req.body.note || '').slice(0, 500),
        deliveryMethod: method,
        paymentMethod: req.body.paymentMethod === 'mm' ? 'mm' : 'cod',
        pickupLocation: [crop.ward, crop.location].filter(Boolean).join(', '),
        deliveryLocation: String(req.body.deliveryLocation || '').slice(0, 200),
        // The carrier is picked afterwards on the order's tracking screen.
        deliveryStatus: method === 'delivery' ? 'requested' : 'none',
        offer: accepted._id,
      });
    } catch (error) {
      await Crop.updateOne({ _id: crop._id }, { $inc: { stockQuantity: accepted.quantity } });
      await reopen();
      throw error;
    }

    await CropOffer.updateOne({ _id: accepted._id }, { $set: { order: order._id } });
    accepted.order = order._id;
    await refreshCropStatus(crop._id);
    await closeThreadOffers(accepted._id, 'accepted');
    await postToThread(accepted, {
      sender: req.user._id,
      senderName: req.user.name,
      type: 'system',
      text: `${req.user.name} amekubali ofa: ${accepted.quantity} ${accepted.unit} kwa ${tzs(accepted.price)}/${accepted.unit}`,
      meta: { cropOfferId: String(accepted._id), orderId: String(order._id) },
    });
    await notify(req, accepted[otherSide(side)], {
      title: 'Ofa Imekubaliwa',
      message: `${accepted[`${side}Name`]} amekubali ofa ya ${accepted.cropName}. Oda imetengenezwa.`,
      link: '/orders',
      metadata: { cropOfferId: accepted._id, orderId: order._id },
    });

    const [out] = await withPeople([accepted], req.user._id);
    res.status(201).json({ offer: out, order });
  } catch (error) {
    fail(res, 'Accept crop offer', error);
  }
});

module.exports = router;
