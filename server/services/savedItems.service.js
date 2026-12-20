const Favorite = require('../models/Favorite');
const SavedItem = require('../models/SavedItem');
const Crop = require('../models/Crop');
const InputProduct = require('../models/InputProduct');
const { BulkRequest } = require('../models/BulkRequest');
const FarmServiceOffer = require('../models/FarmServiceOffer');
const TrainingCourse = require('../models/TrainingCourse');
const Opportunity = require('../models/Opportunity');

const SAVED_KINDS = ['crop', 'input', 'buyer', 'service', 'job', 'training'];

const SERVICE_UNITS = {
  per_acre: '/ekari',
  per_hour: '/saa',
  per_day: '/siku',
  per_trip: '/safari',
  fixed: '',
};

const PAY_UNITS = {
  day: '/siku',
  week: '/wiki',
  month: '/mwezi',
  task: '/kazi',
  total: '',
};

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const formatTzs = (value) => `TZS ${Math.round(num(value)).toLocaleString('en-US')}`;

const durationText = (hours) => {
  const minutes = Math.round(num(hours) * 60);
  if (minutes <= 0) return '';
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m > 0 ? `Saa ${h} dak. ${m}` : `Saa ${h}`;
  }
  return `Dak. ${minutes}`;
};

// Price stored when the user saves an item, used to detect price drops later.
const sourcePrice = (kind, doc) => {
  if (!doc) return 0;
  switch (kind) {
    case 'input':
      return num(doc.price);
    case 'buyer':
      return num(doc.pricePerKg);
    case 'service':
      return num(doc.priceAmount);
    case 'job':
      return num(doc.payAmount);
    case 'training':
      return num(doc.price);
    default:
      return 0;
  }
};

const loadSavedSource = async (kind, itemId) => {
  if (!SAVED_KINDS.includes(kind) || kind === 'crop') return null;
  if (kind === 'job') {
    return Opportunity.findOne({ _id: itemId, kind: 'job' }).lean();
  }
  const model = {
    input: InputProduct,
    buyer: BulkRequest,
    service: FarmServiceOffer,
    training: TrainingCourse,
  }[kind];
  if (!model) return null;
  return model.findById(itemId).lean();
};

const buildEntry = ({
  kind,
  id,
  title,
  subtitle = '',
  price = 0,
  savedPrice = 0,
  unit = '',
  extra = '',
  available = true,
  rating = 0,
  route = '',
  savedAt,
}) => {
  const current = num(price);
  const previous = num(savedPrice);
  const dropped = previous > 0 && current > 0 && current < previous;
  return {
    kind,
    id: String(id),
    title,
    subtitle,
    price: current,
    savedPrice: previous,
    oldPrice: dropped ? previous : 0,
    priceDropped: dropped,
    unit,
    extra,
    available: Boolean(available),
    rating: num(rating),
    route,
    savedAt: savedAt || new Date(),
  };
};

const resolveSavedItems = async (userId) => {
  const [favs, saved] = await Promise.all([
    Favorite.find({ user: userId }).sort({ createdAt: -1 }).limit(500).lean(),
    SavedItem.find({ user: userId }).sort({ savedAt: -1, createdAt: -1 }).limit(500).lean(),
  ]);

  const cropIds = favs.map((f) => f.crop);
  const idsByKind = { input: [], buyer: [], service: [], job: [], training: [] };
  saved.forEach((s) => {
    if (idsByKind[s.kind]) idsByKind[s.kind].push(s.itemId);
  });

  const [crops, inputs, buyers, services, jobs, trainings] = await Promise.all([
    cropIds.length ? Crop.find({ _id: { $in: cropIds } }).lean() : [],
    idsByKind.input.length ? InputProduct.find({ _id: { $in: idsByKind.input } }).lean() : [],
    idsByKind.buyer.length ? BulkRequest.find({ _id: { $in: idsByKind.buyer } }).lean() : [],
    idsByKind.service.length ? FarmServiceOffer.find({ _id: { $in: idsByKind.service } }).lean() : [],
    idsByKind.job.length ? Opportunity.find({ _id: { $in: idsByKind.job }, kind: 'job' }).lean() : [],
    idsByKind.training.length ? TrainingCourse.find({ _id: { $in: idsByKind.training } }).lean() : [],
  ]);

  const indexById = (rows) => new Map(rows.map((row) => [String(row._id), row]));
  const cropMap = indexById(crops);
  const inputMap = indexById(inputs);
  const buyerMap = indexById(buyers);
  const serviceMap = indexById(services);
  const jobMap = indexById(jobs);
  const trainingMap = indexById(trainings);

  const entries = [];

  for (const fav of favs) {
    const crop = cropMap.get(String(fav.crop));
    if (!crop) continue;
    entries.push(buildEntry({
      kind: 'crop',
      id: crop._id,
      title: crop.name || 'Zao',
      subtitle: crop.location || crop.farmerName || '',
      price: crop.price,
      savedPrice: fav.savedPrice,
      unit: `/${crop.unit || 'kg'}`,
      available: ['available', 'low_stock'].includes(crop.status) && num(crop.stockQuantity) > 0,
      rating: crop.rating,
      route: `/crop/${crop._id}`,
      savedAt: fav.createdAt,
    }));
  }

  for (const item of saved) {
    const id = String(item.itemId);
    const savedAt = item.savedAt || item.createdAt;
    if (item.kind === 'input') {
      const product = inputMap.get(id);
      if (!product) continue;
      entries.push(buildEntry({
        kind: 'input',
        id: product._id,
        title: product.name || 'Pembejeo',
        subtitle: [product.supplierName, product.location].filter(Boolean).join(', '),
        price: product.price,
        savedPrice: item.savedPrice,
        unit: '',
        available: product.status === 'available',
        rating: product.averageRating,
        route: `/input/${product._id}`,
        savedAt,
      }));
    } else if (item.kind === 'buyer') {
      const buyer = buyerMap.get(id);
      if (!buyer) continue;
      const open = buyer.status === 'open' && (!buyer.deadline || new Date(buyer.deadline) >= new Date());
      entries.push(buildEntry({
        kind: 'buyer',
        id: buyer._id,
        title: `${buyer.buyerName} — wanunuzi wa ${String(buyer.cropName || '').toLowerCase()}`,
        subtitle: buyer.district || '',
        price: buyer.pricePerKg,
        savedPrice: item.savedPrice,
        unit: num(buyer.pricePerKg) > 0 ? '/kg' : '',
        extra: `Ananunua ${Math.round(num(buyer.quantityKg))} kg+`,
        available: open,
        route: `/bulk/${buyer._id}`,
        savedAt,
      }));
    } else if (item.kind === 'service') {
      const offer = serviceMap.get(id);
      if (!offer) continue;
      const rating = num(offer.ratingCount) > 0 ? num(offer.ratingSum) / num(offer.ratingCount) : 0;
      entries.push(buildEntry({
        kind: 'service',
        id: offer._id,
        title: offer.title || offer.providerName || 'Huduma',
        subtitle: [offer.ward, offer.district].filter(Boolean).join(', '),
        price: offer.priceAmount,
        savedPrice: item.savedPrice,
        unit: SERVICE_UNITS[offer.priceUnit] || '',
        available: offer.status === 'active',
        rating,
        route: `/services/${offer._id}`,
        savedAt,
      }));
    } else if (item.kind === 'job') {
      const job = jobMap.get(id);
      if (!job) continue;
      const open = job.status === 'open' && (!job.deadline || new Date(job.deadline) >= new Date());
      entries.push(buildEntry({
        kind: 'job',
        id: job._id,
        title: job.title || 'Ajira',
        subtitle: [job.village || job.ward, job.district].filter(Boolean).join(', '),
        price: job.payAmount,
        savedPrice: item.savedPrice,
        unit: PAY_UNITS[job.payUnit] || '',
        available: open,
        route: `/opportunities/${job._id}`,
        savedAt,
      }));
    } else if (item.kind === 'training') {
      const course = trainingMap.get(id);
      if (!course) continue;
      const price = num(course.price);
      const lessons = Array.isArray(course.lessons) ? course.lessons.length : 0;
      entries.push(buildEntry({
        kind: 'training',
        id: course._id,
        title: course.title || 'Kozi',
        subtitle: `Kozi · masomo ${lessons} · ${price > 0 ? formatTzs(price) : 'bure'}`,
        price,
        savedPrice: item.savedPrice,
        unit: '',
        extra: durationText(course.durationHours),
        available: course.status === 'published',
        route: `/training/${course._id}`,
        savedAt,
      }));
    }
  }

  entries.sort((a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime());

  const counts = { crop: 0, input: 0, buyer: 0, service: 0, job: 0, training: 0 };
  entries.forEach((entry) => {
    counts[entry.kind] = (counts[entry.kind] || 0) + 1;
  });

  return {
    items: entries,
    total: entries.length,
    priceDrops: entries.filter((entry) => entry.priceDropped).length,
    counts,
  };
};

module.exports = {
  SAVED_KINDS,
  sourcePrice,
  loadSavedSource,
  resolveSavedItems,
};
