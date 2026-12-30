const User = require('../models/User');
const Crop = require('../models/Crop');
const Order = require('../models/Order');
const Product = require('../models/Product');
const LoanApplication = require('../models/LoanApplication');
const FarmerGroup = require('../models/FarmerGroup');
const NewsArticle = require('../models/NewsArticle');
const AdviceArticle = require('../models/AdviceArticle');
const Supplier = require('../models/Supplier');
const Notification = require('../models/Notification');
const Broadcast = require('../models/Broadcast');
const AuditLog = require('../models/AuditLog');
const MarketPrice = require('../models/MarketPrice');
const Rating = require('../models/Rating');
const PlatformSetting = require('../models/PlatformSetting');
const { refundPaidOrder } = require('../services/paymentFlow.service');
const { restoreOrderStock } = require('../services/order.stock.service');
const { orderAmount } = require('../services/order.service');
const { searchRegex } = require('../utils/safeRegex');
const { pagination } = require('../utils/pagination');

const SWAHILI_MONTHS = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ago', 'Sep', 'Okt', 'Nov', 'Des'];

exports.getStats = async (req, res) => {
  try {
    const [farmers, buyers, sellers, experts, admins, totalUsers, totalCrops, totalOrders, totalProducts, totalLoans, totalGroups, totalNotifications, totalRatings] =
      await Promise.all([
        User.countDocuments({ role: 'farmer' }),
        User.countDocuments({ role: 'buyer' }),
        User.countDocuments({ role: 'seller' }),
        User.countDocuments({ role: 'expert' }),
        User.countDocuments({ role: 'admin' }),
        User.countDocuments({}),
        Crop.countDocuments({}),
        Order.countDocuments({}),
        Product.countDocuments({}),
        LoanApplication.countDocuments({}),
        FarmerGroup.countDocuments({}),
        Notification.countDocuments({}),
        Rating.countDocuments({}),
      ]);

    const now = new Date();
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({ label: SWAHILI_MONTHS[d.getMonth()], start: d });
    }
    const monthlyUsers = [];
    const monthlyCounts = await Promise.all(
      months.map((month, i) => {
        const end = i + 1 < months.length ? months[i + 1].start : new Date();
        return User.countDocuments({ createdAt: { $gte: month.start, $lt: end } });
      })
    );
    months.forEach((month, i) => {
      monthlyUsers.push({ month: month.label, users: monthlyCounts[i] });
    });

    const recentUsers = await User.find().select('-password').sort({ createdAt: -1 }).limit(6).lean();

    const [valuedOrders, activeDisputes, pendingLoans] = await Promise.all([
      Order.find({ status: { $nin: ['rejected', 'cancelled', 'expired'] } })
        .select('price requestedQuantity approvedQuantity deliveryFee status')
        .lean(),
      Order.countDocuments({ status: 'disputed' }),
      LoanApplication.countDocuments({ status: 'pending' }),
    ]);
    const totalOrderValue = valuedOrders.reduce((sum, order) => sum + orderAmount(order), 0);

    res.json({
      farmers, buyers, sellers, experts, admins, totalUsers,
      totalCrops, totalOrders, totalProducts, totalLoans, totalGroups,
      totalNotifications, totalRatings,
      totalOrderValue, activeDisputes, pendingLoans,
      monthlyUsers, recentUsers,
    });
  } catch (error) {
    console.error('Admin stats error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getUsers = async (req, res) => {
  try {
    const { role, search } = req.query;
    const { page, limit, skip } = pagination(req.query);
    const filter = {};
    if (role && role !== 'all') filter.role = role;
    if (search) {
      const term = searchRegex(search);
      if (!term) {
        return res.json({ users: [], total: 0, page, pages: 0 });
      }
      filter.$or = [
        { name: term },
        { email: term },
        { phone: term },
      ];
    }

    const total = await User.countDocuments(filter);
    const users = await User.find(filter)
      .select('-password')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ users, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin list users error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('-password');
    if (!user) return res.status(404).json({ message: 'Mtumiaji haupatikani' });
    res.json(user);
  } catch (error) {
    console.error('Admin get user error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.updateUserRole = async (req, res) => {
  try {
    const { role } = req.body;
    const validRoles = ['farmer', 'buyer', 'seller', 'expert', 'logistics', 'admin', 'support', 'content_moderator', 'finance_officer'];
    if (!validRoles.includes(role)) {
      return res.status(400).json({ message: 'Jukumu siyo sahihi' });
    }

    const staffRoles = ['admin', 'support', 'content_moderator', 'finance_officer'];
    if (req.user.role !== 'admin' && staffRoles.includes(role)) {
      return res.status(403).json({ message: 'Wewe pekee unaweza kubadilisha majukumu ya wafanyakazi' });
    }

    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'Mtumiaji haupatikani' });

    if (user.role === 'admin' && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Huwezi kubadilisha akaunti ya msimamizi mkuu' });
    }

    if (user._id.toString() === req.user._id.toString() && role !== 'admin') {
      return res.status(400).json({ message: 'Huwezi kubadilisha jukumu lako mwenyewe' });
    }

    const oldRole = user.role;
    user.role = role;
    await user.save();

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'change_user_role', category: 'user',
      targetType: 'User', targetId: user._id,
      details: { oldRole, newRole: role, targetUser: user.name },
      ipAddress: req.ip,
    });

    res.json({ message: 'Jukumu limebadilishwa kikamilifu', user: { _id: user._id, name: user.name, email: user.email, role: user.role } });
  } catch (error) {
    console.error('Admin change role error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.updateUser = async (req, res) => {
  try {
    const { name, phone, location, district, ward, village, businessType, expertise } = req.body;
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'Mtumiaji haupatikani' });

    if (user.role === 'admin' && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Huwezi kubadilisha akaunti ya msimamizi mkuu' });
    }

    if (name !== undefined) user.name = name;
    if (phone !== undefined) user.phone = phone;
    if (location !== undefined) user.location = location;
    if (district !== undefined) user.district = district;
    if (ward !== undefined) user.ward = ward;
    if (village !== undefined) user.village = village;
    if (businessType !== undefined) user.businessType = businessType;
    if (expertise !== undefined) user.expertise = expertise;

    await user.save();
    res.json({ message: 'Mtumiaji amesasishwa kikamilifu' });
  } catch (error) {
    console.error('Admin update user error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.deleteUser = async (req, res) => {
  try {
    if (req.params.id === req.user._id.toString()) {
      return res.status(400).json({ message: 'Huwezi kujifuta mwenyewe' });
    }

    const user = await User.findByIdAndDelete(req.params.id);
    if (!user) return res.status(404).json({ message: 'Mtumiaji haupatikani' });

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'delete_user', category: 'user',
      targetType: 'User', targetId: req.params.id,
      details: { deletedUser: user.name, deletedRole: user.role },
      ipAddress: req.ip,
    });

    res.json({ message: 'Mtumiaji amefutwa kikamilifu' });
  } catch (error) {
    console.error('Admin delete user error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.createUser = async (req, res) => {
  try {
    const { name, email, phone, password, role, location, district, ward, village, businessType, expertise } = req.body;

    if (!name || !email || !phone || !password) {
      return res.status(400).json({ message: 'Taarifa zote muhimu zinahitajika' });
    }

    const existing = await User.findOne({ email });
    if (existing) {
      return res.status(400).json({ message: 'Barua pepe hii tayari imesajiliwa' });
    }

    const validRoles = ['farmer', 'buyer', 'seller', 'expert', 'logistics', 'admin', 'support', 'content_moderator', 'finance_officer'];
    const userRole = validRoles.includes(role) ? role : 'farmer';

    const user = await User.create({
      name, email, phone, password, role: userRole,
      location: location || district || '',
      district, ward, village, businessType, expertise,
    });

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'create_user', category: 'user',
      targetType: 'User', targetId: user._id,
      details: { newUser: user.name, role: user.role },
      ipAddress: req.ip,
    });

    res.status(201).json({
      _id: user._id, name: user.name, email: user.email,
      phone: user.phone, role: user.role, location: user.location,
    });
  } catch (error) {
    console.error('Admin create user error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.suspendUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'Mtumiaji haupatikani' });
    if (user._id.toString() === req.user._id.toString()) {
      return res.status(400).json({ message: 'Huwezi kusimamisha mwenyewe' });
    }
    if (user.role === 'admin' && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Huwezi kusimamisha akaunti ya msimamizi mkuu' });
    }

    user.isActive = req.body.suspend !== false ? false : true;
    await user.save();

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: user.isActive ? 'activate_user' : 'suspend_user', category: 'user',
      targetType: 'User', targetId: user._id,
      details: { targetUser: user.name, isActive: user.isActive },
      ipAddress: req.ip,
    });

    res.json({ message: user.isActive ? 'Mtumiaji amewashwa' : 'Mtumiaji amesimamishwa', user });
  } catch (error) {
    console.error('Admin suspend user error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getCrops = async (req, res) => {
  try {
    const { status, category } = req.query;
    const { page, limit, skip } = pagination(req.query);
    const filter = {};
    if (status && status !== 'all') filter.status = status;
    if (category && category !== 'all') filter.category = category;

    const total = await Crop.countDocuments(filter);
    const crops = await Crop.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ crops, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin list crops error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.moderateCrop = async (req, res) => {
  try {
    const { status } = req.body;
    if (!['available', 'sold', 'reserved', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Hali siyo sahihi' });
    }

    const crop = await Crop.findById(req.params.id);
    if (!crop) return res.status(404).json({ message: 'Zao hili halipatikani' });

    crop.status = status;
    await crop.save();

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'moderate_crop', category: 'product',
      targetType: 'Crop', targetId: crop._id,
      details: { cropName: crop.name, newStatus: status },
      ipAddress: req.ip,
    });

    res.json({ message: 'Zao limerekebishwa', crop });
  } catch (error) {
    console.error('Admin moderate crop error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getMarketPrices = async (req, res) => {
  try {
    const { cropName, region } = req.query;
    const { page, limit, skip } = pagination(req.query);
    const filter = {};
    if (cropName) {
      const term = searchRegex(cropName);
      if (!term) {
        return res.json({ prices: [], total: 0, page, pages: 0 });
      }
      filter.cropName = term;
    }
    if (region) filter.region = region;

    const total = await MarketPrice.countDocuments(filter);
    const prices = await MarketPrice.find(filter)
      .sort({ dateRecorded: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ prices, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin list market prices error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.createMarketPrice = async (req, res) => {
  try {
    const { cropName, category, region, district, pricePerUnit, unit, season, isBaseline, notes } = req.body;

    if (!cropName || !category || !region || pricePerUnit === undefined) {
      return res.status(400).json({ message: 'Taarifa zote muhimu zinahitajika' });
    }

    const price = await MarketPrice.create({
      cropName, category, region, district,
      pricePerUnit, unit, season, isBaseline, notes,
      recordedBy: req.user._id,
    });

    try {
      const { checkPriceAlerts } = require('../services/priceAlert.service');
      await checkPriceAlerts(price);
    } catch (alertErr) {
      console.error('[PriceAlert] trigger error:', alertErr.message);
    }

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'create_market_price', category: 'content',
      targetType: 'MarketPrice', targetId: price._id,
      details: { cropName, region, pricePerUnit },
      ipAddress: req.ip,
    });

    const cache = require('../services/cache.service');
    await cache.delByPrefix('market-prices');

    res.status(201).json(price);
  } catch (error) {
    console.error('Admin create market price error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

const MARKET_PRICE_FIELDS = [
  'cropName', 'category', 'region', 'district', 'pricePerUnit', 'unit',
  'season', 'isBaseline', 'notes', 'dateRecorded',
];

exports.updateMarketPrice = async (req, res) => {
  try {
    const price = await MarketPrice.findById(req.params.id);
    if (!price) return res.status(404).json({ message: 'Bei hii haipatikani' });

    const updates = {};
    MARKET_PRICE_FIELDS.forEach((field) => {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    });
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ message: 'Hakuna taarifa za kusasisha' });
    }
    if (updates.pricePerUnit !== undefined) {
      const value = Number(updates.pricePerUnit);
      if (!Number.isFinite(value) || value < 0) {
        return res.status(400).json({ message: 'Bei kwa kipimo si sahihi' });
      }
      updates.pricePerUnit = value;
    }

    Object.assign(price, updates);
    await price.save();
    res.json(price);
  } catch (error) {
    console.error('Admin update market price error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.deleteMarketPrice = async (req, res) => {
  try {
    const price = await MarketPrice.findByIdAndDelete(req.params.id);
    if (!price) return res.status(404).json({ message: 'Bei hii haipatikani' });
    res.json({ message: 'Bei imefutwa' });
  } catch (error) {
    console.error('Admin delete market price error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getLoanApplications = async (req, res) => {
  try {
    const { status } = req.query;
    const { page, limit, skip } = pagination(req.query);
    const filter = {};
    if (status && status !== 'all') filter.status = status;

    const total = await LoanApplication.countDocuments(filter);
    const applications = await LoanApplication.find(filter)
      .populate('user', 'name email phone creditScore trustScore isVerified')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ applications, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin list loan applications error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.moderateLoan = async (req, res) => {
  try {
    const { status } = req.body;
    if (!['approved', 'rejected', 'info_requested'].includes(status)) {
      return res.status(400).json({ message: 'Hali siyo sahihi' });
    }

    const application = await LoanApplication.findById(req.params.id);
    if (!application) return res.status(404).json({ message: 'Maombi haya hayapatikani' });
    if (application.disbursedAt) {
      return res.status(400).json({ message: 'Mkopo huu umetolewa; hali yake haiwezi kubadilishwa' });
    }

    const infoRequestNote = String(req.body.infoRequestNote || '').trim().slice(0, 500);
    if (status === 'info_requested' && infoRequestNote.length < 3) {
      return res.status(400).json({ message: 'Toa maelezo ya taarifa zinazohitajika' });
    }

    application.status = status;
    application.infoRequestNote = status === 'info_requested' ? infoRequestNote : '';
    application.reviewedBy = req.user._id;
    application.reviewedAt = new Date();
    await application.save();

    if (application.user) {
      const { sendNotification } = require('../services/notification.service');
      const isApproved = status === 'approved';
      const title = isApproved
        ? 'Maombi yako yamekubaliwa'
        : status === 'rejected'
          ? 'Maombi yako yamekataliwa'
          : 'Taarifa zaidi zinahitajika';
      const message = status === 'info_requested'
        ? `Maombi ya mkopo "${application.loanName}" yanahitaji taarifa zaidi: ${infoRequestNote}`
        : `Maombi ya mkopo "${application.loanName}" yame${isApproved ? 'kubaliwa' : 'kataliwa'}.`;
      try {
        await sendNotification(application.user, {
          title,
          message,
          type: 'loan',
          metadata: { applicationId: String(application._id) },
        });
      } catch (e) { /* best effort */ }
    }

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'moderate_loan', category: 'loan',
      targetType: 'LoanApplication', targetId: application._id,
      details: { loanName: application.loanName, newStatus: status, infoRequestNote },
      ipAddress: req.ip,
    });

    const label = status === 'approved' ? 'kukubaliwa' : status === 'rejected' ? 'kukataliwa' : 'kuombwa taarifa zaidi';
    res.json({ message: `Maombi yame${label}`, application });
  } catch (error) {
    console.error('Admin moderate loan error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.recordLoanAgreement = async (req, res) => {
  try {
    const application = await LoanApplication.findById(req.params.id);
    if (!application) return res.status(404).json({ message: 'Maombi haya hayapatikani' });
    if (application.status !== 'approved') {
      return res.status(400).json({ message: 'Mkataba unaweza kusajiliwa kwa mkopo ulioidhinishwa tu' });
    }
    if (application.disbursedAt) {
      return res.status(400).json({ message: 'Mkopo huu umetolewa tayari' });
    }
    if (application.agreementSignedAt) {
      return res.status(400).json({ message: 'Mkataba wa mkopo huu umesajiliwa tayari' });
    }

    const reference = String(req.body.reference || '').trim().slice(0, 80)
      || `AGR-${String(application._id).slice(-6).toUpperCase()}`;
    application.agreementSignedAt = new Date();
    application.agreementReference = reference;
    await application.save();

    if (application.user) {
      try {
        const { sendNotification } = require('../services/notification.service');
        await sendNotification(application.user, {
          title: 'Mkataba wa mkopo umesajiliwa',
          message: `Mkataba wa mkopo "${application.loanName}" umesajiliwa (${reference}). Subiri kutolewa kwa fedha.`,
          type: 'loan',
          metadata: { applicationId: String(application._id) },
        });
      } catch (e) { /* best effort */ }
    }

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'record_loan_agreement', category: 'loan',
      targetType: 'LoanApplication', targetId: application._id,
      details: { loanName: application.loanName, reference },
      ipAddress: req.ip,
    });

    res.json({ message: 'Mkataba umesajiliwa', application });
  } catch (error) {
    console.error('Admin record loan agreement error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getAuditLogs = async (req, res) => {
  try {
    const { category, user } = req.query;
    const { page, limit, skip } = pagination(req.query);
    const filter = {};
    if (category && category !== 'all') filter.category = category;
    if (user) filter.user = user;

    const total = await AuditLog.countDocuments(filter);
    const logs = await AuditLog.find(filter)
      .populate('user', 'name email role')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ logs, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin audit logs error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getNotifications = async (req, res) => {
  try {
    const { page, limit, skip } = pagination(req.query);
    const total = await Notification.countDocuments();
    const notifications = await Notification.find()
      .populate('user', 'name role')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ notifications, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin list notifications error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

const broadcastAudiences = ['all', 'farmer', 'buyer', 'expert', 'seller', 'logistics'];

const serializeBroadcast = (broadcast) => ({
  id: broadcast._id.toString(),
  title: broadcast.title,
  message: broadcast.message,
  type: broadcast.type,
  audience: broadcast.audience,
  district: broadcast.district || '',
  channels: broadcast.channels,
  recipientCount: broadcast.recipientCount,
  sentBy: broadcast.sentBy,
  createdAt: broadcast.createdAt,
  updatedAt: broadcast.updatedAt,
});

exports.getBroadcasts = async (req, res) => {
  try {
    const { page, limit, skip } = pagination(req.query, { defaultLimit: 50 });
    const total = await Broadcast.countDocuments();
    const broadcasts = await Broadcast.find()
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({
      broadcasts: broadcasts.map(serializeBroadcast),
      total,
      page,
      pages: Math.ceil(total / limit),
    });
  } catch (error) {
    console.error('Admin list broadcasts error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.deleteBroadcast = async (req, res) => {
  try {
    const broadcast = await Broadcast.findById(req.params.id);
    if (!broadcast) return res.status(404).json({ message: 'Push haipatikani' });

    await broadcast.deleteOne();
    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'delete_broadcast', category: 'system',
      targetType: 'Broadcast', targetId: broadcast._id,
      details: { title: broadcast.title, recipientCount: broadcast.recipientCount },
      ipAddress: req.ip,
    });

    res.json({ message: 'Push imefutwa kwenye historia' });
  } catch (error) {
    console.error('Admin delete broadcast error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.broadcastNotification = async (req, res) => {
  try {
    const { type, targetDistrict, sendVia } = req.body;
    const title = String(req.body.title || '').trim().slice(0, 120);
    const message = String(req.body.message || '').trim().slice(0, 500);
    const audienceInput = req.body.audience || req.body.targetRole || 'all';
    const audience = broadcastAudiences.includes(audienceInput) ? audienceInput : 'all';
    const allowedChannels = ['in_app', 'sms', 'push'];
    const requestedChannels = Array.isArray(sendVia)
      ? sendVia.filter((channel) => allowedChannels.includes(channel))
      : [];
    const channels = requestedChannels.length ? requestedChannels : ['in_app', 'sms'];
    const district = String(targetDistrict || '').trim().slice(0, 60);

    if (!title || !message) {
      return res.status(400).json({ message: 'Kichwa na ujumbe vinahitajika' });
    }

    const filter = {};
    if (audience !== 'all') filter.role = audience;
    if (district) filter.district = district;

    const users = await User.find(filter).select('_id phone');
    const userIds = users.map(u => u._id);

    if (userIds.length === 0) {
      return res.status(400).json({ message: 'Hakuna walengwa waliofaulisha vigezo' });
    }

    const broadcast = await Broadcast.create({
      title,
      message,
      type: type || 'system',
      audience,
      district,
      channels,
      recipientCount: userIds.length,
      sentBy: req.user._id,
    });

    const { sendBulkNotifications } = require('../services/notification.service');
    const notifications = await sendBulkNotifications(userIds, {
      title, message, type: type || 'system',
      metadata: { broadcastId: broadcast._id.toString(), targetRole: audience },
      sentVia: channels.filter(c => c !== 'sms'),
    });

    let smsResult = null;
    if (channels.includes('sms')) {
      const { sendBulkSms } = require('../services/sms.service');
      smsResult = await sendBulkSms(
        users.map(u => u.phone),
        `${title}\n${message}`
      );
    }

    let pushResult = null;
    if (channels.includes('push')) {
      const { sendPushToUsers } = require('../services/push.service');
      pushResult = await sendPushToUsers(userIds, { title, message, type: type || 'system' });
    }

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'broadcast_notification', category: 'system',
      details: { title, recipientCount: userIds.length, audience, targetDistrict: district, channels, sms: smsResult, push: pushResult },
      ipAddress: req.ip,
    });

    res.status(201).json({
      message: `Ujumbe umetumwa kwa watumiaji ${userIds.length}`,
      count: notifications.length,
      broadcast: serializeBroadcast(broadcast),
      sms: smsResult ? { attempted: smsResult.attempted, successCount: smsResult.successCount, mock: smsResult.mock } : null,
      push: pushResult ? { attempted: pushResult.attempted, successCount: pushResult.successCount, mock: pushResult.mock } : null,
    });
  } catch (error) {
    console.error('Admin broadcast error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getDisputes = async (req, res) => {
  try {
    const { status } = req.query;
    const { page, limit, skip } = pagination(req.query);
    const statuses = ['disputed', 'cancelled'];
    const query = {
      status: statuses.includes(status) ? status : { $in: statuses },
    };

    const total = await Order.countDocuments(query);
    const disputes = await Order.find(query)
      .populate('buyer', 'name email phone')
      .populate('farmer', 'name email phone')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ disputes, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin disputes error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getGroups = async (req, res) => {
  try {
    const { page, limit, skip } = pagination(req.query);
    const total = await FarmerGroup.countDocuments();
    const groups = await FarmerGroup.find()
      .populate('createdBy', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ groups, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin groups error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getRatings = async (req, res) => {
  try {
    const { page, limit, skip } = pagination(req.query);
    const total = await Rating.countDocuments();
    const ratings = await Rating.find()
      .populate('rater', 'name role')
      .populate('ratedUser', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ ratings, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin ratings error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.verifyUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'Mtumiaji haupatikani' });

    user.isVerified = req.body.verify !== false ? true : false;
    await user.save();

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: user.isVerified ? 'verify_user' : 'unverify_user', category: 'user',
      targetType: 'User', targetId: user._id,
      details: { targetUser: user.name, isVerified: user.isVerified },
      ipAddress: req.ip,
    });

    res.json({ message: user.isVerified ? 'Mtumiaji amethibitishwa (verified)' : 'Uthibitisho umeondolewa', user });
  } catch (error) {
    console.error('Admin verify user error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getAdvice = async (req, res) => {
  try {
    const { status } = req.query;
    const { page, limit, skip } = pagination(req.query);
    const filter = {};
    if (status && status !== 'all') filter.status = status;

    const total = await AdviceArticle.countDocuments(filter);
    const articles = await AdviceArticle.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean();

    res.json({ articles, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin list advice error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.moderateAdvice = async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Hali siyo sahihi' });
    }

    const article = await AdviceArticle.findById(req.params.id);
    if (!article) return res.status(404).json({ message: 'Makala haipatikani' });

    article.status = status;
    await article.save();

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'moderate_advice', category: 'content',
      targetType: 'AdviceArticle', targetId: article._id,
      details: { title: article.title, newStatus: status },
      ipAddress: req.ip,
    });

    res.json({ message: 'Makala imerekebishwa', article });
  } catch (error) {
    console.error('Admin moderate advice error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getNewsAdmin = async (req, res) => {
  try {
    const { status } = req.query;
    const { page, limit, skip } = pagination(req.query);
    const filter = {};
    if (status && status !== 'all') filter.status = status;

    const total = await NewsArticle.countDocuments(filter);
    const articles = await NewsArticle.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean();

    res.json({ news: articles, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error('Admin list news error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.moderateNews = async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Hali siyo sahihi' });
    }

    const article = await NewsArticle.findById(req.params.id);
    if (!article) return res.status(404).json({ message: 'Makala haipatikani' });

    article.status = status;
    await article.save();

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'moderate_news', category: 'content',
      targetType: 'NewsArticle', targetId: article._id,
      details: { title: article.title, newStatus: status },
      ipAddress: req.ip,
    });

    res.json({ message: 'Makala imerekebishwa', article });
  } catch (error) {
    console.error('Admin moderate news error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.updateLoanRepayment = async (req, res) => {
  try {
    const { repaymentStatus, remaining, nextPayment, repayments } = req.body;
    const application = await LoanApplication.findById(req.params.id);
    if (!application) return res.status(404).json({ message: 'Maombi ya mkopo hayapatikani' });

    if (repaymentStatus) {
      if (!['none', 'partial', 'paid', 'overdue'].includes(repaymentStatus)) {
        return res.status(400).json({ message: 'Hali ya marejesho siyo sahihi' });
      }
      application.repaymentStatus = repaymentStatus;
    }
    if (remaining !== undefined) application.remaining = String(remaining);
    if (nextPayment !== undefined) application.nextPayment = String(nextPayment);
    if (Array.isArray(repayments)) application.repayments = repayments;
    if (application.repaymentStatus === 'paid' && application.disbursedAt) {
      application.remaining = '0';
      application.status = 'completed';
    } else if (application.repaymentStatus === 'overdue' && application.status === 'completed') {
      application.status = 'approved';
    }
    await application.save();

    if (application.user) {
      try {
        const { refreshCreditData } = require('../services/creditScore.service');
        await refreshCreditData(application.user);
      } catch (e) {
        console.error('Credit refresh error:', e.message);
      }
    }

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'update_loan_repayment', category: 'loan',
      targetType: 'LoanApplication', targetId: application._id,
      details: { loanName: application.loanName, repaymentStatus: application.repaymentStatus },
      ipAddress: req.ip,
    });

    res.json({ message: 'Malipo ya mkopo yamerekebishwa', application });
  } catch (error) {
    console.error('Admin update loan repayment error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.resolveDispute = async (req, res) => {
  try {
    const { status, resolution } = req.body;
    if (!['completed', 'cancelled'].includes(status)) {
      return res.status(400).json({ message: 'Hali siyo sahihi' });
    }

    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Agizo halipatikani' });
    if (order.status !== 'disputed') {
      return res.status(400).json({ message: 'Agizo hili haliko kwenye mgogoro' });
    }

    const fromStatus = order.disputeFromStatus || '';
    order.status = status;
    order.resolution = String(resolution || '').trim().slice(0, 500);
    order.respondedAt = new Date();
    if (['delivery', 'tr'].includes(order.deliveryMethod)) {
      if (status === 'cancelled') {
        order.deliveryStatus = 'cancelled';
      } else if (['pending', 'accepted', 'in_transit'].includes(order.deliveryStatus)) {
        order.deliveryStatus = 'delivered';
      }
    }
    await order.save();

    if (status === 'cancelled') {
      await restoreOrderStock(order, fromStatus);
      await refundPaidOrder({
        order,
        kind: 'order',
        reason: resolution || 'Mgogoro umetatuliwa kwa kughairi agizo',
      });
    } else if (fromStatus === 'pending') {
      // Nothing was approved, so only the reservation has to be released.
      await restoreOrderStock(order, 'pending');
    }

    try {
      const { sendNotification } = require('../services/notification.service');
      const reason = String(resolution || '').trim();
      const outcome = status === 'cancelled'
        ? `Mgogoro wa agizo la ${order.cropName} umetatuliwa: agizo limeghairiwa.`
        : `Mgogoro wa agizo la ${order.cropName} umetatuliwa: agizo limekamilika.`;
      const message = reason ? `${outcome} Uamuzi: ${reason}` : outcome;
      if (order.buyer) {
        await sendNotification(order.buyer, {
          title: 'Mgogoro Umetatuliwa',
          message,
          type: 'dispute',
          link: '/buyer/orders',
          metadata: { orderId: order._id, status },
        });
      }
      if (order.farmer) {
        await sendNotification(order.farmer, {
          title: 'Mgogoro Umetatuliwa',
          message,
          type: 'dispute',
          link: '/farmer/orders',
          metadata: { orderId: order._id, status },
        });
      }
    } catch (e) { /* best effort */ }

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'resolve_dispute', category: 'order',
      targetType: 'Order', targetId: order._id,
      details: { cropName: order.cropName, newStatus: status, resolution: order.resolution, evidenceCount: (order.disputeEvidence || []).length },
      ipAddress: req.ip,
    });

    res.json({ message: 'Mgogoro umetatuliwa', order });
  } catch (error) {
    console.error('Admin resolve dispute error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.getSettings = async (req, res) => {
  try {
    let setting = await PlatformSetting.findOne({ key: 'platform' });
    if (!setting) {
      setting = await PlatformSetting.create({ key: 'platform' });
    }
    res.json({
      commissionRate: setting.commissionRate,
      featuredListingsEnabled: setting.featuredListingsEnabled,
      bannerMessage: setting.bannerMessage,
      bannerImage: setting.bannerImage || '',
      bannerActive: setting.bannerActive,
      appVersion: setting.appVersion || '',
      appBuildNumber: setting.appBuildNumber || 0,
      appApkUrl: setting.appApkUrl || '',
      appReleaseNotes: setting.appReleaseNotes || '',
    });
  } catch (error) {
    console.error('Admin get settings error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.updateSettings = async (req, res) => {
  try {
    const {
      commissionRate, featuredListingsEnabled, bannerMessage, bannerImage, bannerActive,
      appVersion, appBuildNumber, appApkUrl, appReleaseNotes,
    } = req.body;

    let setting = await PlatformSetting.findOne({ key: 'platform' });
    if (!setting) {
      setting = await PlatformSetting.create({ key: 'platform' });
    }

    if (commissionRate !== undefined) {
      const rate = Number(commissionRate);
      if (isNaN(rate) || rate < 0 || rate > 100) {
        return res.status(400).json({ message: 'Asilimia ya tume iwe kati ya 0 na 100' });
      }
      setting.commissionRate = rate;
    }
    if (featuredListingsEnabled !== undefined) setting.featuredListingsEnabled = Boolean(featuredListingsEnabled);
    if (bannerMessage !== undefined) setting.bannerMessage = String(bannerMessage).slice(0, 500);
    if (bannerImage !== undefined) setting.bannerImage = String(bannerImage).slice(0, 1000);
    if (bannerActive !== undefined) setting.bannerActive = Boolean(bannerActive);
    if (appVersion !== undefined) {
      setting.appVersion = String(appVersion).trim().slice(0, 20);
    }
    if (appBuildNumber !== undefined) {
      const build = Number(appBuildNumber);
      if (!Number.isInteger(build) || build < 0) {
        return res.status(400).json({ message: 'Namba ya toleo iwe namba kamili' });
      }
      setting.appBuildNumber = build;
    }
    if (appApkUrl !== undefined) {
      const url = String(appApkUrl).trim();
      if (url && !/^https?:\/\//i.test(url)) {
        return res.status(400).json({ message: 'Kiungo cha APK si sahihi' });
      }
      setting.appApkUrl = url.slice(0, 1000);
    }
    if (appReleaseNotes !== undefined) {
      setting.appReleaseNotes = String(appReleaseNotes).slice(0, 1000);
    }

    setting.updatedBy = req.user._id;
    await setting.save();

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'update_settings', category: 'settings',
      targetType: 'PlatformSetting', targetId: setting._id,
      details: {
        commissionRate: setting.commissionRate,
        featuredListingsEnabled: setting.featuredListingsEnabled,
        bannerActive: setting.bannerActive,
        appVersion: setting.appVersion,
        appBuildNumber: setting.appBuildNumber,
      },
      ipAddress: req.ip,
    });

    res.json({
      message: 'Mipangilio imehifadhiwa',
      settings: {
        commissionRate: setting.commissionRate,
        featuredListingsEnabled: setting.featuredListingsEnabled,
        bannerMessage: setting.bannerMessage,
        bannerImage: setting.bannerImage || '',
        bannerActive: setting.bannerActive,
        appVersion: setting.appVersion || '',
        appBuildNumber: setting.appBuildNumber || 0,
        appApkUrl: setting.appApkUrl || '',
        appReleaseNotes: setting.appReleaseNotes || '',
      },
    });
  } catch (error) {
    console.error('Admin update settings error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

// Upload a promotional banner image (stored on Cloudinary) and attach it to the
// platform settings so the mobile app can render a real banner.
exports.uploadBannerImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'Picha ya bango inahitajika' });
    }
    const cloudinary = require('../config/cloudinary');
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: 'katavi-ekilimo/banners', resource_type: 'image' },
        (error, uploaded) => (error ? reject(error) : resolve(uploaded)),
      );
      stream.end(req.file.buffer);
    });

    let setting = await PlatformSetting.findOne({ key: 'platform' });
    if (!setting) setting = await PlatformSetting.create({ key: 'platform' });
    setting.bannerImage = result.secure_url;
    setting.updatedBy = req.user._id;
    await setting.save();

    res.json({ message: 'Picha ya bango imepakiwa', bannerImage: setting.bannerImage });
  } catch (error) {
    console.error('Admin upload banner error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

// Publish a new Android release: either upload the APK (Cloudinary raw file) or
// register a direct download URL, then store the release metadata that the
// in-app "check for updates" flow reads from `/settings/app-version`.
exports.publishAppRelease = async (req, res) => {
  try {
    const version = String(req.body.version || '').trim().slice(0, 20);
    const build = Number(req.body.buildNumber);
    const releaseNotes = String(req.body.releaseNotes || '').slice(0, 1000);
    let apkUrl = String(req.body.apkUrl || '').trim();

    if (!version) {
      return res.status(400).json({ message: 'Weka namba ya toleo (mfano 0.2.0)' });
    }
    if (!Number.isInteger(build) || build < 1) {
      return res.status(400).json({ message: 'Namba ya toleo iwe namba kamili kuanzia 1' });
    }
    if (!req.file && !apkUrl) {
      return res.status(400).json({ message: 'Pakia faili la APK au weka kiungo cha kupakua' });
    }
    if (apkUrl && !/^https?:\/\//i.test(apkUrl)) {
      return res.status(400).json({ message: 'Kiungo cha APK si sahihi' });
    }

    if (req.file) {
      const cloudinary = require('../config/cloudinary');
      const safeVersion = version.replace(/[^a-zA-Z0-9._-]/g, '-');
      let result;
      try {
        result = await new Promise((resolve, reject) => {
          const stream = cloudinary.uploader.upload_stream(
            {
              folder: 'katavi-ekilimo/app',
              resource_type: 'raw',
              public_id: `katavi-ekilimo-v${safeVersion}-b${build}.apk`,
              overwrite: true,
              invalidate: true,
            },
            (error, uploaded) => (error ? reject(error) : resolve(uploaded)),
          );
          stream.end(req.file.buffer);
        });
      } catch (uploadError) {
        console.error('Cloudinary APK upload error:', uploadError);
        return res.status(502).json({
          message: 'Imeshindwa kupakia APK. Angalia ukubwa wa faili au jaribu tena.',
        });
      }
      apkUrl = result.secure_url;
    }

    let setting = await PlatformSetting.findOne({ key: 'platform' });
    if (!setting) setting = await PlatformSetting.create({ key: 'platform' });
    setting.appVersion = version;
    setting.appBuildNumber = build;
    setting.appApkUrl = apkUrl.slice(0, 1000);
    setting.appReleaseNotes = releaseNotes;
    setting.updatedBy = req.user._id;
    await setting.save();

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'publish_app_release', category: 'settings',
      targetType: 'PlatformSetting', targetId: setting._id,
      details: {
        appVersion: setting.appVersion,
        appBuildNumber: setting.appBuildNumber,
        uploaded: Boolean(req.file),
      },
      ipAddress: req.ip,
    });

    res.status(201).json({
      message: 'Toleo jipya la App limechapishwa',
      settings: {
        appVersion: setting.appVersion,
        appBuildNumber: setting.appBuildNumber,
        appApkUrl: setting.appApkUrl,
        appReleaseNotes: setting.appReleaseNotes,
      },
    });
  } catch (error) {
    console.error('Admin publish app release error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

// ---------------- Staff management (web portal admin) ----------------
const STAFF_ROLE_KEYS = ['admin', 'support', 'content_moderator', 'finance_officer', 'logistics'];

const staffRoleLabel = {
  admin: 'Msimamizi mkuu', support: 'Mhudumu wa msaada',
  content_moderator: 'Msimamizi wa maudhui', finance_officer: 'Afisa fedha',
  logistics: 'Afisa usafirishaji',
};

const serializeStaff = (u) => ({
  _id: u._id, name: u.name, email: u.email, phone: u.phone || '',
  role: u.role, roleLabel: staffRoleLabel[u.role] || u.role,
  isActive: u.isActive !== false, isVerified: Boolean(u.isVerified),
  twoFactorEnabled: Boolean(u.twoFactorEnabled),
  lastLogin: u.lastLogin || null, createdAt: u.createdAt,
});

exports.getStaff = async (req, res) => {
  try {
    const staff = await User.find({ role: { $in: STAFF_ROLE_KEYS } })
      .select('-password').sort({ role: 1, createdAt: 1 }).lean();
    const counts = {};
    STAFF_ROLE_KEYS.forEach((role) => { counts[role] = 0; });
    staff.forEach((u) => { counts[u.role] = (counts[u.role] || 0) + 1; });
    res.json({ staff: staff.map(serializeStaff), counts, roles: STAFF_ROLE_KEYS.map((role) => ({ key: role, label: staffRoleLabel[role] })) });
  } catch (error) {
    console.error('Admin get staff error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.createStaff = async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 100);
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '');
    const role = String(req.body.role || '');

    if (!name || !email || !phone || !password) {
      return res.status(400).json({ message: 'Jina, barua pepe, simu na nenosiri vinahitajika' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ message: 'Barua pepe si sahihi' });
    }
    if (password.length < 6) {
      return res.status(400).json({ message: 'Nenosiri liwe na herufi 6 au zaidi' });
    }
    if (!STAFF_ROLE_KEYS.includes(role)) {
      return res.status(400).json({ message: 'Jukumu la mfanyakazi si sahihi' });
    }
    const existing = await User.findOne({ email });
    if (existing) return res.status(400).json({ message: 'Barua pepe hii tayari imesajiliwa' });

    const user = await User.create({ name, email, phone, password, role, isVerified: true });
    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'create_staff', category: 'user', targetType: 'User', targetId: user._id,
      details: { newStaff: user.name, role: user.role }, ipAddress: req.ip,
    });
    res.status(201).json({ message: 'Mfanyakazi ameongezwa', staff: serializeStaff(user) });
  } catch (error) {
    console.error('Admin create staff error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.updateStaff = async (req, res) => {
  try {
    const staff = await User.findById(req.params.id);
    if (!staff || !STAFF_ROLE_KEYS.includes(staff.role)) {
      return res.status(404).json({ message: 'Mfanyakazi hapatikani' });
    }
    const isSelf = staff._id.toString() === req.user._id.toString();
    const { name, phone, role, isActive, password } = req.body;

    if (name !== undefined) {
      const value = String(name).trim().slice(0, 100);
      if (!value) return res.status(400).json({ message: 'Jina linahitajika' });
      staff.name = value;
    }
    if (phone !== undefined) staff.phone = String(phone).trim();
    if (role !== undefined && role !== staff.role) {
      if (isSelf) return res.status(400).json({ message: 'Huwezi kubadilisha jukumu lako mwenyewe' });
      if (!STAFF_ROLE_KEYS.includes(role)) return res.status(400).json({ message: 'Jukumu la mfanyakazi si sahihi' });
      if (staff.role === 'admin' && req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Huwezi kubadilisha akaunti ya msimamizi mkuu' });
      }
      staff.role = role;
    }
    if (isActive !== undefined && Boolean(isActive) !== (staff.isActive !== false)) {
      if (isSelf) return res.status(400).json({ message: 'Huwezi kusimamisha akaunti yako mwenyewe' });
      staff.isActive = Boolean(isActive);
    }
    if (password !== undefined && password !== '') {
      if (String(password).length < 6) return res.status(400).json({ message: 'Nenosiri liwe na herufi 6 au zaidi' });
      staff.password = String(password);
    }

    await staff.save();
    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: 'update_staff', category: 'user', targetType: 'User', targetId: staff._id,
      details: { staff: staff.name, role: staff.role, isActive: staff.isActive !== false, passwordReset: Boolean(password) },
      ipAddress: req.ip,
    });
    res.json({ message: 'Taarifa za mfanyakazi zimehifadhiwa', staff: serializeStaff(staff) });
  } catch (error) {
    console.error('Admin update staff error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

// ---------------- Role permissions ----------------
exports.getPermissions = async (req, res) => {
  try {
    const rbac = require('../services/rbac.service');
    const { getPermissions } = require('../middleware/roleCheck');
    const setting = await PlatformSetting.findOne({ key: 'platform' }).select('rolePermissions').lean();
    res.json({
      permissions: await getPermissions(),
      defaults: rbac.DEFAULT_ROLE_PERMISSIONS,
      allPermissions: rbac.ALL_PERMISSIONS,
      labels: rbac.PERMISSION_LABELS,
      staffRoles: rbac.STAFF_ROLES,
      custom: Boolean(setting && setting.rolePermissions),
    });
  } catch (error) {
    console.error('Admin get permissions error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

exports.updatePermissions = async (req, res) => {
  try {
    const rbac = require('../services/rbac.service');
    const { clearPermissionCache, getPermissions } = require('../middleware/roleCheck');
    const reset = req.body.reset === true;
    const clean = reset ? null : rbac.sanitizeOverrides(req.body.permissions);
    if (!reset && Object.keys(clean).length === 0) {
      return res.status(400).json({ message: 'Hakuna ruhusa za kuhifadhi' });
    }

    let setting = await PlatformSetting.findOne({ key: 'platform' });
    if (!setting) setting = await PlatformSetting.create({ key: 'platform' });
    setting.rolePermissions = clean;
    setting.updatedBy = req.user._id;
    await setting.save();
    clearPermissionCache();

    await AuditLog.create({
      user: req.user._id, userName: req.user.name, userRole: req.user.role,
      action: reset ? 'reset_role_permissions' : 'update_role_permissions', category: 'settings',
      targetType: 'PlatformSetting', targetId: setting._id,
      details: { reset, permissions: clean }, ipAddress: req.ip,
    });
    res.json({ message: reset ? 'Ruhusa zimerejeshwa kwenye chaguo la msingi' : 'Ruhusa zimehifadhiwa', permissions: await getPermissions(), custom: Boolean(clean) });
  } catch (error) {
    console.error('Admin update permissions error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};

// ---------------- System health ----------------
exports.getSystemHealth = async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const states = ['imekatika', 'imeunganishwa', 'inaunganisha', 'inaachana'];
    const state = mongoose.connection.readyState;
    const memory = process.memoryUsage();
    res.json({
      status: state === 1 ? 'healthy' : 'degraded',
      database: {
        state: states[state] || 'haijulikani',
        connected: state === 1,
        name: mongoose.connection.name || '',
        host: mongoose.connection.host || '',
      },
      server: {
        uptimeSeconds: Math.round(process.uptime()),
        nodeVersion: process.version,
        environment: process.env.NODE_ENV || 'development',
        memoryRssMb: Math.round(memory.rss / 1048576),
        memoryHeapMb: Math.round(memory.heapUsed / 1048576),
      },
      checkedAt: new Date(),
    });
  } catch (error) {
    console.error('Admin system health error:', error);
    res.status(500).json({ message: 'Hitilafu imetokea' });
  }
};
