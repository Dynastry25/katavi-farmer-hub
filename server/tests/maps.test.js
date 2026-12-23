const { test } = require('node:test');
const assert = require('node:assert');

const {
  decodePolyline,
  straightRoute,
  routeBetween,
} = require('../services/maps.service');

test('decodePolyline reads the Google reference polyline', () => {
  const points = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.strictEqual(points.length, 3);
  assert.deepStrictEqual(points[0], [38.5, -120.2]);
  assert.deepStrictEqual(points[1], [40.7, -120.95]);
  assert.deepStrictEqual(points[2], [43.252, -126.453]);
});

test('straightRoute returns both endpoints and a duration estimate', () => {
  const route = straightRoute({ lat: -6.3439, lng: 31.0694 }, { lat: -6.7167, lng: 32.0667 });
  assert.strictEqual(route.provider, 'straight');
  assert.strictEqual(route.points.length, 2);
  assert.ok(route.distanceKm > 100);
  assert.ok(route.durationMin > 60);
});

test('routeBetween uses the Google Routes API when it succeeds', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      json: async () => ({
        routes: [
          {
            distanceMeters: 129949,
            duration: '6405s',
            polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' },
          },
        ],
      }),
    };
  };
  const route = await routeBetween(
    { lat: -6.3439, lng: 31.0694 },
    { lat: -6.7167, lng: 32.0667 },
    { googleKey: 'test-google-key', geoKey: 'test-geo-key', fetchFn },
  );
  assert.strictEqual(route.provider, 'google');
  assert.strictEqual(route.points.length, 3);
  assert.strictEqual(route.distanceKm, 129.95);
  assert.strictEqual(route.durationMin, 107);
  assert.strictEqual(calls.length, 1);
  assert.ok(calls[0].url.includes('routes.googleapis.com'));
  assert.strictEqual(calls[0].init.headers['X-Goog-Api-Key'], 'test-google-key');
});

test('routeBetween falls back to Geoapify when Google is not enabled', async () => {
  const fetchFn = async (url) => {
    if (url.includes('googleapis.com')) return { ok: false, status: 403, json: async () => ({}) };
    return {
      ok: true,
      json: async () => ({
        features: [
          {
            properties: { distance: 129949, time: 6404.9 },
            geometry: {
              coordinates: [
                [31.0694, -6.3439],
                [31.5, -6.5],
                [32.0667, -6.7167],
              ],
            },
          },
        ],
      }),
    };
  };
  const route = await routeBetween(
    { lat: -6.3439, lng: 31.0694 },
    { lat: -6.7167, lng: 32.0667 },
    { googleKey: 'test-google-key', geoKey: 'test-geo-key', fetchFn },
  );
  assert.strictEqual(route.provider, 'geoapify');
  assert.strictEqual(route.points.length, 3);
  assert.strictEqual(route.distanceKm, 129.95);
  assert.strictEqual(route.durationMin, 107);
});

test('routeBetween returns a straight line when providers fail', async () => {
  const fetchFn = async () => {
    throw new Error('network down');
  };
  const route = await routeBetween(
    { lat: -6.3439, lng: 31.0694 },
    { lat: -6.7167, lng: 32.0667 },
    { googleKey: 'test-google-key', geoKey: 'test-geo-key', fetchFn },
  );
  assert.strictEqual(route.provider, 'straight');
  assert.strictEqual(route.points.length, 2);
});
