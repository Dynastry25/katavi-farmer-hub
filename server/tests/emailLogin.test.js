const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const authRoutes = require('../routes/auth');

// These checks hit the real auth router. Invalid input is rejected before any
// database query, so no database connection is needed.
let server;
let baseUrl;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', authRoutes);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/auth`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

const post = (path, body) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('email OTP login request rejects a missing or invalid email', async () => {
  const empty = await post('/email/login/request', {});
  assert.equal(empty.status, 400);
  const emptyBody = await empty.json();
  assert.match(emptyBody.message, /barua pepe sahihi/i);

  const bad = await post('/email/login/request', { email: 'not-an-email' });
  assert.equal(bad.status, 400);

  const placeholder = await post('/email/login/request', { email: '255712345678@phone.katavi.tz' });
  assert.equal(placeholder.status, 400);
});

test('email OTP login verify validates email and code before any lookup', async () => {
  const noEmail = await post('/email/login/verify', { email: 'nope', code: '123456' });
  assert.equal(noEmail.status, 400);
  assert.match((await noEmail.json()).message, /barua pepe sahihi/i);

  const noCode = await post('/email/login/verify', { email: 'juma@example.co.tz' });
  assert.equal(noCode.status, 400);
  assert.match((await noCode.json()).message, /namba ya uthibitisho/i);
});

test('email OTP login accepts the email case-insensitively on validation', async () => {
  // Uppercase email is a valid address; the request must pass validation and
  // only fail later in the lookup (no database here, so the server answers 500).
  const res = await post('/email/login/request', { email: '  Juma@Example.CO.TZ ' });
  assert.notEqual(res.status, 400);
});
