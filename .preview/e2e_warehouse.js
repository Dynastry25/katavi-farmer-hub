const BASE = 'http://127.0.0.1:5000/api/v1';

async function request(method, path, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let opts = { method, headers };
  if (form) {
    opts.body = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, opts);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok) {
    throw new Error(`${method} ${path} -> ${res.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

async function main() {
  const adminLogin = await request('POST', '/auth/login', { body: { email: 'admin@katavi.co.tz', password: 'Admin@1234' } });
  const adminToken = adminLogin.token || adminLogin.accessToken;
  console.log('admin token ok');

  const farmerLogin = await request('POST', '/auth/login', { body: { email: 'juma@example.com', password: 'password123' } });
  const farmerToken = farmerLogin.token || farmerLogin.accessToken;
  console.log('farmer token ok');

  const wh = await request('POST', '/warehouses', {
    token: adminToken,
    body: { name: 'Test Ghala E2E', location: 'Mpanda', feePerBagPerMonth: 500, capacityBags: 100 },
  });
  const warehouseId = wh._id || wh.id;
  console.log('warehouse created', warehouseId);

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zl0sAAAAASUVORK5CYII=',
    'base64',
  );
  const blob = new Blob([png], { type: 'image/png' });
  const form = new FormData();
  form.append('image', blob, 'test.png');
  const imgRes = await request('POST', `/warehouses/${warehouseId}/image`, { token: adminToken, form });
  console.log('image uploaded', imgRes.imageUrl);

  const booking = await request('POST', '/warehouses/bookings', {
    token: farmerToken,
    body: { warehouse: warehouseId, bags: 10, months: 1 },
  });
  const bookingId = booking.booking._id || booking.booking.id;
  console.log('booking created', bookingId, booking.booking.status);

  const movementIn = await request('POST', `/warehouse-stock/bookings/${bookingId}/movements`, {
    token: adminToken,
    body: {
      type: 'in',
      bags: 10,
      moisture: 12.5,
      impurities: 1.2,
      weightKg: 500,
      grade: 'A',
      inspectionNotes: 'Ukaguzi wa awali',
    },
  });
  console.log('movement in', movementIn.movement.receiptNumber, 'status', movementIn.bookingStatus, 'balance', movementIn.balance.balance);
  console.log('inspection fields:', {
    moisture: movementIn.movement.moisture,
    impurities: movementIn.movement.impurities,
    weightKg: movementIn.movement.weightKg,
    avgKgPerBag: movementIn.movement.avgKgPerBag,
    grade: movementIn.movement.grade,
    inspectionNotes: movementIn.movement.inspectionNotes,
  });

  const movementOut = await request('POST', `/warehouse-stock/bookings/${bookingId}/movements`, {
    token: adminToken,
    body: { type: 'out', bags: 10, note: 'Uwasilishaji wote' },
  });
  console.log('movement out', movementOut.movement.receiptNumber, 'lotClosed', movementOut.lotClosed, 'status', movementOut.bookingStatus);

  const movements = await request('GET', `/warehouse-stock/bookings/${bookingId}/movements`, { token: adminToken });
  console.log('final booking status', movements.booking.status, 'balance', movements.balance.balance);

  if (movements.booking.status !== 'completed') throw new Error('Lot did not close');
  if (movements.balance.balance !== 0) throw new Error('Balance not zero');
  console.log('E2E WAREHOUSE FLOW PASSED');
}

main().catch((err) => {
  console.error('E2E FAILED:', err.message);
  process.exit(1);
});
