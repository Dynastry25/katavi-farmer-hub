// Route between two coordinates for the Flutter map widgets.
//
// Provider order:
//   1. Google Routes API (`GOOGLE_MAPS_API_KEY`) — used when the key has the
//      Routes API enabled on its Google Cloud project.
//   2. Geoapify routing (`GEOAPIFY_API_KEY`) — current fallback that works with
//      the existing key.
//   3. Straight line with a simple speed estimate — keeps the app usable when
//      neither provider is reachable.

const GOOGLE_ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const GEOAPIFY_ROUTING_URL = 'https://api.geoapify.com/v1/routing';

const round = (value, digits = 5) => Number(value.toFixed(digits));

// Decodes an encoded polyline (Google default precision 5) into [lat, lng].
function decodePolyline(encoded, precision = 5) {
  if (typeof encoded !== 'string' || encoded.length === 0) return [];
  const factor = 10 ** precision;
  const points = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index <= encoded.length);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index <= encoded.length);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    points.push([round(lat / factor), round(lng / factor)]);
  }
  return points;
}

function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lng - a.lng) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) *
      Math.cos((b.lat * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Assumes an average rural road speed of 45 km/h.
function straightRoute(from, to) {
  const distanceKm = haversineKm(from, to);
  return {
    provider: 'straight',
    points: [
      { lat: from.lat, lng: from.lng },
      { lat: to.lat, lng: to.lng },
    ],
    distanceKm: round(distanceKm, 2),
    durationMin: Math.max(1, Math.round((distanceKm / 45) * 60)),
  };
}

function parseDurationSeconds(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const match = value.match(/^([\d.]+)s$/);
    if (match) return Number(match[1]);
  }
  return null;
}

async function fetchGoogleRoute(from, to, key, fetchFn = fetch) {
  if (!key) return null;
  const response = await fetchFn(GOOGLE_ROUTES_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask':
        'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline',
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
      destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
      travelMode: 'DRIVE',
      units: 'METRIC',
    }),
  });
  if (!response.ok) return null;
  const data = await response.json();
  const route = data.routes && data.routes[0];
  const encoded = route && route.polyline && route.polyline.encodedPolyline;
  if (!route || !encoded) return null;
  const points = decodePolyline(encoded).map(([lat, lng]) => ({ lat, lng }));
  if (points.length < 2) return null;
  const seconds = parseDurationSeconds(route.duration);
  return {
    provider: 'google',
    points,
    distanceKm: route.distanceMeters ? round(route.distanceMeters / 1000, 2) : round(haversineKm(from, to), 2),
    durationMin: seconds != null ? Math.max(1, Math.round(seconds / 60)) : null,
  };
}

async function fetchGeoapifyRoute(from, to, key, fetchFn = fetch) {
  if (!key) return null;
  const url =
    `${GEOAPIFY_ROUTING_URL}?waypoints=${from.lat},${from.lng}|${to.lat},${to.lng}` +
    `&mode=drive&apiKey=${encodeURIComponent(key)}`;
  const response = await fetchFn(url);
  if (!response.ok) return null;
  const data = await response.json();
  const feature = data.features && data.features[0];
  const raw = feature && feature.geometry && feature.geometry.coordinates;
  if (!raw) return null;
  // LineString → [[lon, lat], ...]; MultiLineString → [[[lon, lat], ...], ...]
  const list = Array.isArray(raw[0][0]) ? raw.flat() : raw;
  const points = list.map(([lon, lat]) => ({ lat: round(Number(lat)), lng: round(Number(lon)) }));
  if (points.length < 2) return null;
  const distanceKm = feature.properties && feature.properties.distance
    ? feature.properties.distance / 1000
    : haversineKm(from, to);
  const timeSec = feature.properties && feature.properties.time
    ? feature.properties.time
    : null;
  return {
    provider: 'geoapify',
    points,
    distanceKm: round(distanceKm, 2),
    durationMin: timeSec != null ? Math.max(1, Math.round(timeSec / 60)) : null,
  };
}

// Resolves a driving route between two points, falling back in order:
// Google Routes API → Geoapify → straight line.
async function routeBetween(from, to, options = {}) {
  const fetchFn = options.fetchFn || fetch;
  const googleKey = options.googleKey !== undefined
    ? options.googleKey
    : process.env.GOOGLE_MAPS_API_KEY || '';
  const geoKey = options.geoKey !== undefined
    ? options.geoKey
    : process.env.GEOAPIFY_API_KEY || '';

  if (googleKey) {
    try {
      const route = await fetchGoogleRoute(from, to, googleKey, fetchFn);
      if (route) return route;
    } catch (error) {
      console.error('Google route error:', error.message);
    }
  }

  if (geoKey) {
    try {
      const route = await fetchGeoapifyRoute(from, to, geoKey, fetchFn);
      if (route) return route;
    } catch (error) {
      console.error('Geoapify route error:', error.message);
    }
  }

  return straightRoute(from, to);
}

module.exports = {
  decodePolyline,
  haversineKm,
  straightRoute,
  routeBetween,
};
