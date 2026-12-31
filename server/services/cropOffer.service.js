// Pure rules for price offers on listings. No DB access, so they are testable
// without Mongo; routes/cropOffers.js applies them with atomic updates.

const OFFER_HOURS = 72;
const MAX_ROUNDS = 20;
const FULFILMENT_METHODS = ['self', 'seller', 'delivery'];

const offerExpiry = (now = new Date()) =>
  new Date(now.getTime() + OFFER_HOURS * 60 * 60 * 1000);

const sideOf = (offer, userId) => {
  const id = String(userId || '');
  if (!id) return '';
  if (String(offer.buyer) === id) return 'buyer';
  if (String(offer.seller) === id) return 'seller';
  return '';
};

const otherSide = (side) => (side === 'buyer' ? 'seller' : 'buyer');

const isOfferLive = (offer, now = new Date()) =>
  offer.status === 'pending' && new Date(offer.expiresAt).getTime() > now.getTime();

// Validates one round (first offer or counter). Returns a message or null.
const termsError = ({ quantity, price, available, minOrder = 0, unit = 'kg' }) => {
  const qty = Number(quantity);
  const unitPrice = Number(price);
  if (!Number.isFinite(qty) || qty < 1) return 'Weka kiasi halali';
  if (!Number.isInteger(unitPrice) || unitPrice < 1) return 'Weka bei halali kwa shilingi kamili';
  if (qty > available) return `Hakuna kiasi cha kutosha. Inapatikana: ${available} ${unit}`;
  if (minOrder > 0 && qty < Math.min(minOrder, available)) {
    return `Oda ndogo zaidi ni ${minOrder} ${unit}`;
  }
  return null;
};

// Returns a message when `side` may not answer the offer now, otherwise null.
const answerError = (offer, side, now = new Date()) => {
  if (!side) return 'Huna ruhusa kwenye ofa hii';
  if (offer.status !== 'pending') return 'Ofa hii imekwisha jibiwa';
  if (!isOfferLive(offer, now)) return 'Muda wa ofa hii umekwisha';
  if (offer.turn !== side) return 'Subiri jibu la upande wa pili';
  return null;
};

// A stored offer keeps status `pending` until something touches it, so readers
// always see the effective status.
const effectiveStatus = (offer, now = new Date()) =>
  (offer.status === 'pending' && !isOfferLive(offer, now) ? 'expired' : offer.status);

const normalizeFulfilment = (method) =>
  (FULFILMENT_METHODS.includes(method) ? method : '');

module.exports = {
  OFFER_HOURS,
  MAX_ROUNDS,
  FULFILMENT_METHODS,
  offerExpiry,
  sideOf,
  otherSide,
  isOfferLive,
  termsError,
  answerError,
  effectiveStatus,
  normalizeFulfilment,
};
