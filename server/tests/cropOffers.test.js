const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('../services/cropOffer.service');
const l = require('../services/listing.service');

const now = new Date('2026-07-01T08:00:00Z');
const offer = {
  buyer: 'b1', seller: 's1', status: 'pending', turn: 'seller', expiresAt: s.offerExpiry(now),
};

test('only the side whose turn it is may answer a live offer', () => {
  assert.equal(s.answerError(offer, 'seller', now), null);
  assert.match(s.answerError(offer, 'buyer', now), /Subiri/);
  assert.match(s.answerError(offer, '', now), /ruhusa/);
  assert.match(s.answerError({ ...offer, status: 'accepted' }, 'seller', now), /jibiwa/);
});

test('an offer expires after its window even before anything updates it', () => {
  const later = new Date(now.getTime() + (s.OFFER_HOURS + 1) * 3600 * 1000);
  assert.equal(s.effectiveStatus(offer, now), 'pending');
  assert.equal(s.effectiveStatus(offer, later), 'expired');
  assert.match(s.answerError(offer, 'seller', later), /Muda/);
});

test('strangers have no side on an offer', () => {
  assert.equal(s.sideOf(offer, 'b1'), 'buyer');
  assert.equal(s.sideOf(offer, 's1'), 'seller');
  assert.equal(s.sideOf(offer, 'x'), '');
  assert.equal(s.sideOf(offer, undefined), '');
});

test('terms must fit the stock, the minimum order and whole shillings', () => {
  const base = { quantity: 100, price: 640, available: 500, minOrder: 50 };
  assert.equal(s.termsError(base), null);
  assert.match(s.termsError({ ...base, quantity: 600 }), /cha kutosha/);
  assert.match(s.termsError({ ...base, quantity: 20 }), /ndogo zaidi/);
  assert.match(s.termsError({ ...base, price: 10.5 }), /shilingi kamili/);
  assert.match(s.termsError({ ...base, price: 0 }), /bei/);
  // The last remaining bags can still be sold below the minimum order.
  assert.equal(s.termsError({ ...base, available: 30, quantity: 30 }), null);
});

test('listing images are web urls, unique and capped', () => {
  const many = Array.from({ length: 8 }, (_, i) => `https://x.test/${i}.jpg`);
  assert.equal(l.normalizeImages(many).length, l.MAX_LISTING_IMAGES);
  assert.deepEqual(l.normalizeImages(['javascript:1', 5, many[0], many[0]]), [many[0]]);
  assert.deepEqual(l.normalizeImages('x'), []);
});

test('listing fields only include what the client sent', () => {
  assert.deepEqual(l.listingFields({ name: 'Mahindi' }), {});
  assert.deepEqual(l.listingFields({ deliveryOptions: ['drone', 'seller_delivery'], minOrder: '-4' }), {
    minOrder: 0, deliveryOptions: ['seller_delivery'],
  });
});

test('unverified sellers stop at the listing limit', () => {
  assert.equal(l.canAddListing({ verified: false, used: 2 }), true);
  assert.equal(l.canAddListing({ verified: false, used: 3 }), false);
  assert.equal(l.canAddListing({ verified: true, used: 40 }), true);
});
