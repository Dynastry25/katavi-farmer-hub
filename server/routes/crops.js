const express = require('express');
const router = express.Router();
const Crop = require('../models/Crop');
const { optionalAuth } = require('../middleware/auth');
const { requireRole, requireOwnershipOrAdmin } = require('../middleware/roleCheck');
const upload = require('../middleware/upload');
const cloudinary = require('../config/cloudinary');
const { normalizeStock, ensureStockPersisted } = require('../services/crop.stock.service');
const { searchRegex, literalRegex } = require('../utils/safeRegex');
const User = require('../models/User');
const Order = require('../models/Order');
const CropOffer = require('../models/CropOffer');
const { auth } = require('../middleware/auth');
const { STAFF_ROLES } = require('../middleware/roleCheck');
const {
  MAX_LISTING_IMAGES,
  UNVERIFIED_LISTING_LIMIT,
  listingFields,
  normalizeGrade,
  canAddListing,
} = require('../services/listing.service');
const { normalizeUnit, normalizeAnimal, lowStockThreshold } = require('../config/livestock');

const uploadToCloudinary = (file) => {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: 'katavi-ekilimo', resource_type: 'image', allowed_formats: ['jpg', 'jpeg', 'png', 'gif', 'webp'], transformation: [{ width: 800, height: 800, crop: 'limit' }] },
      (error, result) => { if (error) reject(error); else resolve(result); }
    );
    stream.end(file.buffer);
  });
};

// Resolve the owner (farmer) of a crop for ownership-guarded writes.
const cropOwnerId = async (req) => {
  const crop = await Crop.findById(req.params.id).select('farmer').lean();
  return crop && crop.farmer;
};

const validatePriceLimit = async ({ name, price }) => {
  if (!name || price == null || isNaN(price)) return null;
  const cropName = literalRegex(name);
  if (!cropName) return null;
  const limit = await require('../models/PriceLimit').findOne({ cropName, active: true });
  if (!limit) return null;
  if (price < limit.minPrice || price > limit.maxPrice) {
    return `Umeweka bei ya ${name} kwa shilingi ${price}. Wanunuzi tunapendekeza bei iwe kati ya TZS ${limit.minPrice.toLocaleString()} na TZS ${limit.maxPrice.toLocaleString()} kwa ${limit.unit} ili kudhibiti mfumuko wa bei.`;
  }
  return null;
};

// Statuses in which buyer and seller already have a deal together.
const DEAL_STATUSES = ['approved', 'partially_approved', 'delivered', 'completed'];

const liveListingCount = (userId) => Crop.countDocuments({
  farmer: userId,
  status: { $nin: ['sold', 'rejected', 'out_of_stock'] },
});

const isSellerVerified = (user) => Boolean(user.isVerified) || STAFF_ROLES.includes(user.role);

// Buyers judge a listing by who sells it, so every listing carries the seller's
// real verification state instead of a decorative badge.
const withSellers = async (views) => {
  const ids = [...new Set(views.map((view) => String(view.farmer || '')).filter(Boolean))];
  if (!ids.length) return views;
  const sellers = await User.find({ _id: { $in: ids } }).select('isVerified').lean();
  const verified = new Map(sellers.map((row) => [String(row._id), Boolean(row.isVerified)]));
  return views.map((view) => ({
    ...view,
    sellerVerified: verified.get(String(view.farmer)) || false,
  }));
};

// Detail-only facts. The phone number stays hidden until the two sides have an
// agreed order.
const sellerDetails = async (crop, viewer) => {
  if (!crop.farmer) return null;
  const seller = await User.findById(crop.farmer)
    .select('name profilePicture phone isVerified').lean();
  if (!seller) return null;
  const [sales, ratings, deal] = await Promise.all([
    Order.countDocuments({ farmer: crop.farmer, status: { $in: ['delivered', 'completed'] } }),
    require('../models/Rating').aggregate([
      { $match: { ratedUser: crop.farmer } },
      { $group: { _id: null, average: { $avg: '$rating' }, count: { $sum: 1 } } },
    ]),
    viewer
      ? Order.exists({ farmer: crop.farmer, buyer: viewer._id, status: { $in: DEAL_STATUSES } })
      : null,
  ]);
  return {
    id: String(crop.farmer),
    name: seller.name || crop.farmerName,
    photo: seller.profilePicture || '',
    verified: Boolean(seller.isVerified),
    sales,
    rating: ratings.length ? Math.round(ratings[0].average * 10) / 10 : 0,
    ratingCount: ratings.length ? ratings[0].count : 0,
    phone: deal ? seller.phone || '' : '',
  };
};

// Normalize stock fields for display. Crops created before the stock-management
// schema store legacy quantities (e.g. "500" instead of "500 kg") with a defaulted
// stockQuantity of 0. Backfill source stock from the legacy quantity and persist
// it so old listings remain orderable and consistent with what is shown.
router.get('/', optionalAuth, async (req, res) => {
  try {
    const { category, location, search, sort, owner } = req.query;
    let query = {};

    if (owner === 'me') {
      if (!req.user) {
        return res.status(401).json({ message: 'Unahitaji kuingia kuona mazao yako' });
      }
      query.farmer = req.user._id;
    } else {
      query.published = { $ne: false };
    }

    if (category && category !== 'all') query.category = category;
    if (location && location !== 'all') query.location = location;
    const searchFilter = searchRegex(search);
    if (searchFilter) {
      query.$or = [
        { name: searchFilter },
        { title: searchFilter },
        { description: searchFilter },
        { farmerName: searchFilter },
        { animal: searchFilter },
      ];
    }

    let sortObj = { createdAt: -1 };
    if (sort === 'price-low') sortObj = { price: 1 };
    if (sort === 'price-high') sortObj = { price: -1 };
    if (sort === 'name') sortObj = { name: 1 };
    if (sort === 'rating') sortObj = { rating: -1 };

    const crops = await Crop.find(query).sort(sortObj).limit(300);
    const out = [];
    for (const crop of crops) {
      const view = await ensureStockPersisted(Crop, crop);
      out.push(view);
    }
    res.json(await withSellers(out));
  } catch (error) {
    console.error('Get crops error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/crops/limits — how many listings the seller may still publish
router.get('/limits', auth, async (req, res) => {
  try {
    const verified = isSellerVerified(req.user);
    res.json({
      verified,
      used: await liveListingCount(req.user._id),
      limit: verified ? 0 : UNVERIFIED_LISTING_LIMIT,
      maxImages: MAX_LISTING_IMAGES,
    });
  } catch (error) {
    console.error('Listing limits error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// GET /api/crops/:id
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const crop = await Crop.findById(req.params.id);
    if (!crop) return res.status(404).json({ message: 'Zao hili halipatikani' });
    const view = await ensureStockPersisted(Crop, crop);
    const seller = await sellerDetails(crop, req.user);
    const myOffer = req.user
      ? await CropOffer.findOne({
        crop: crop._id,
        buyer: req.user._id,
        status: 'pending',
        expiresAt: { $gt: new Date() },
      }).select('_id').lean()
      : null;
    res.json({
      ...view,
      seller,
      sellerVerified: Boolean(seller && seller.verified),
      myOfferId: myOffer ? String(myOffer._id) : '',
    });
  } catch (error) {
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/crops — only farmers (and admins) may list crops for sale
router.post('/', requireRole('farmer', 'admin'), async (req, res) => {
  try {
    const priceError = await validatePriceLimit({ name: req.body.name, price: req.body.price });
    if (priceError) return res.status(400).json({ message: priceError });

    const used = await liveListingCount(req.user._id);
    if (!canAddListing({ verified: isSellerVerified(req.user), used })) {
      return res.status(403).json({
        code: 'LISTING_LIMIT',
        message: `Umefikia kikomo cha matangazo ${UNVERIFIED_LISTING_LIMIT}. Kamilisha uhakiki kuweka zaidi.`,
      });
    }

    const extra = listingFields(req.body);
    const cover = (extra.images && extra.images[0]) || req.body.image || '';
    const grade = normalizeGrade(req.body.grade);

    const unit = normalizeUnit(req.body.unit);
    const stockQuantity = Math.max(0, Number(req.body.stockQuantity) || Number(req.body.quantity) || 0);
    const lowStock = lowStockThreshold(req.body.category);
    const crop = await Crop.create({
      name: req.body.name,
      category: req.body.category,
      animal: normalizeAnimal(req.body.animal),
      price: req.body.price,
      description: req.body.description,
      ...extra,
      image: cover,
      images: extra.images && extra.images.length ? extra.images : (cover ? [cover] : []),
      // No photo yet: stays a draft until one is uploaded.
      published: Boolean(cover),
      ...(grade ? { quality: { grade, declaredAt: new Date() } } : {}),
      location: req.body.location,
      harvestDate: req.body.harvestDate,
      fallback: req.body.fallback,
      unit,
      stockQuantity,
      quantity: `${stockQuantity} ${unit}`,
      status: stockQuantity > 0 ? (stockQuantity < lowStock ? 'low_stock' : 'available') : 'out_of_stock',
      farmer: req.user._id,
      farmerName: req.user.name,
    });
    res.status(201).json(crop);
  } catch (error) {
    console.error('Create crop error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// PUT /api/crops/:id — owner (or admin) only
router.put('/:id', requireOwnershipOrAdmin(cropOwnerId), async (req, res) => {
  try {
    const crop = await Crop.findById(req.params.id);
    if (!crop) return res.status(404).json({ message: 'Zao hili halipatikani' });

    if (req.body.stockQuantity !== undefined) {
      const stockQuantity = Math.max(0, Number(req.body.stockQuantity) || 0);
      const unit = normalizeUnit(req.body.unit, crop.unit || 'kg');
      crop.stockQuantity = stockQuantity;
      crop.unit = unit;
      crop.quantity = `${stockQuantity} ${unit}`;
      const lowStock = lowStockThreshold(crop.category);
      crop.status = stockQuantity <= 0 ? 'out_of_stock' : (stockQuantity < lowStock ? 'low_stock' : 'available');
    }
    if (req.body.name !== undefined || req.body.price !== undefined) {
      const priceError = await validatePriceLimit({
        name: req.body.name !== undefined ? req.body.name : crop.name,
        price: req.body.price !== undefined ? req.body.price : crop.price,
      });
      if (priceError) return res.status(400).json({ message: priceError });
    }
    if (req.body.name !== undefined) crop.name = req.body.name;
    if (req.body.category !== undefined) crop.category = req.body.category;
    if (req.body.animal !== undefined) crop.animal = normalizeAnimal(req.body.animal);
    if (req.body.price !== undefined) crop.price = req.body.price;
    if (req.body.description !== undefined) crop.description = req.body.description;
    if (req.body.harvestDate !== undefined) crop.harvestDate = req.body.harvestDate;
    if (req.body.location !== undefined) crop.location = req.body.location;
    const extra = listingFields(req.body);
    Object.assign(crop, extra);
    if (extra.images && extra.images.length) {
      [crop.image] = extra.images;
    } else if (req.body.image !== undefined) {
      crop.image = req.body.image;
      const rest = (crop.images || []).slice(1);
      crop.images = [req.body.image, ...rest].filter(Boolean);
    }
    if (crop.image) crop.published = true;
    const grade = normalizeGrade(req.body.grade);
    if (grade && grade !== crop.quality?.grade) {
      crop.set('quality.grade', grade);
      crop.set('quality.declaredAt', new Date());
    }

    await crop.save();
    res.json(crop);
  } catch (error) {
    console.error('Update crop error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// DELETE /api/crops/:id — owner (or admin) only
router.delete('/:id', requireOwnershipOrAdmin(cropOwnerId), async (req, res) => {
  try {
    const crop = await Crop.findByIdAndDelete(req.params.id);
    if (!crop) return res.status(404).json({ message: 'Zao hili halipatikani' });
    res.json({ message: 'Zao limefutwa' });
  } catch (error) {
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

// POST /api/crops/:id/image — owner (or admin) only
router.post('/:id/image', requireOwnershipOrAdmin(cropOwnerId), upload.single('image'), async (req, res) => {
  try {
    const crop = await Crop.findById(req.params.id);
    if (!crop) return res.status(404).json({ message: 'Zao hili halipatikani' });

    const result = await uploadToCloudinary(req.file);
    crop.image = result.secure_url;
    crop.images = [result.secure_url, ...(crop.images || []).slice(1)];
    crop.published = true;
    await crop.save();
    res.json(crop);
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
});

module.exports = router;
