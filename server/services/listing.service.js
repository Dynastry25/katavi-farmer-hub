// Listing rules shared by the crops routes. Pure functions only.

const MAX_LISTING_IMAGES = 5;
// Sellers who have not completed KYC may keep this many live listings.
const UNVERIFIED_LISTING_LIMIT = 3;
const DELIVERY_OPTIONS = ['buyer_pickup', 'seller_delivery', 'platform_transport'];
const GRADES = ['A', 'B', 'C'];

const isWebUrl = (value) => /^https?:\/\/\S+$/i.test(value);

const normalizeImages = (images) => {
  if (!Array.isArray(images)) return [];
  const urls = images
    .filter((url) => typeof url === 'string')
    .map((url) => url.trim())
    .filter((url) => url.length <= 500 && isWebUrl(url));
  return [...new Set(urls)].slice(0, MAX_LISTING_IMAGES);
};

const normalizeDeliveryOptions = (options) => (
  Array.isArray(options)
    ? DELIVERY_OPTIONS.filter((option) => options.includes(option))
    : []
);

const normalizeGrade = (grade) => (GRADES.includes(grade) ? grade : '');

// Collects the optional listing fields present in a request body, so the create
// and update routes accept exactly the same shape.
const listingFields = (body = {}) => {
  const out = {};
  if (body.title !== undefined) out.title = String(body.title || '').trim().slice(0, 120);
  if (body.ward !== undefined) out.ward = String(body.ward || '').trim().slice(0, 80);
  if (body.qualityNotes !== undefined) {
    out.qualityNotes = String(body.qualityNotes || '').trim().slice(0, 500);
  }
  if (body.minOrder !== undefined) out.minOrder = Math.max(0, Number(body.minOrder) || 0);
  if (body.deliveryOptions !== undefined) {
    out.deliveryOptions = normalizeDeliveryOptions(body.deliveryOptions);
  }
  if (body.availableFrom !== undefined) {
    const date = body.availableFrom ? new Date(body.availableFrom) : null;
    out.availableFrom = date && !Number.isNaN(date.getTime()) ? date : null;
  }
  if (body.images !== undefined) out.images = normalizeImages(body.images);
  return out;
};

const canAddListing = ({ verified, used, limit = UNVERIFIED_LISTING_LIMIT }) =>
  Boolean(verified) || used < limit;

module.exports = {
  MAX_LISTING_IMAGES,
  UNVERIFIED_LISTING_LIMIT,
  DELIVERY_OPTIONS,
  normalizeImages,
  normalizeDeliveryOptions,
  normalizeGrade,
  listingFields,
  canAddListing,
};
