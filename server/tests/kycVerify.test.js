const { test } = require('node:test');
const assert = require('node:assert');

const { normalizeNin, isValidNin, providerConfigured, runAutoKyc } = require('../services/kycVerify.service');

test('NIN check accepts 20 digits with optional separators', () => {
  assert.strictEqual(normalizeNin('1990-12345-67890-12'), '1990123456789012');
  assert.strictEqual(isValidNin('1990 12345 67890 12'), false);
  assert.strictEqual(isValidNin('19901234567890123456'), true);
  assert.strictEqual(isValidNin('12345'), false);
  assert.strictEqual(isValidNin(''), false);
});

test('provider is only configured when URL and key are both set', () => {
  const url = process.env.KYC_VERIFY_URL;
  const key = process.env.KYC_VERIFY_API_KEY;
  delete process.env.KYC_VERIFY_URL;
  delete process.env.KYC_VERIFY_API_KEY;
  try {
    assert.strictEqual(providerConfigured(), false);
  } finally {
    if (url !== undefined) process.env.KYC_VERIFY_URL = url;
    if (key !== undefined) process.env.KYC_VERIFY_API_KEY = key;
  }
});

const fakeRequestModel = (duplicates = []) => ({
  find: () => ({
    select: () => ({ lean: async () => duplicates }),
  }),
});

test('valid NIN with no provider approves the request automatically', async () => {
  const url = process.env.KYC_VERIFY_URL;
  const key = process.env.KYC_VERIFY_API_KEY;
  delete process.env.KYC_VERIFY_URL;
  delete process.env.KYC_VERIFY_API_KEY;
  try {
    const request = {
      _id: 'req-1',
      user: 'user-1',
      userName: 'Asha Juma',
      requestedRole: 'farmer',
      documents: [
        { type: 'national_id', number: '19901234567890123456', fileUrl: 'https://example.com/id.jpg' },
      ],
    };
    const result = await runAutoKyc({
      request,
      user: { _id: 'user-1', name: 'Asha Juma' },
      VerificationRequest: fakeRequestModel(),
    });
    assert.strictEqual(result.status, 'verified');
    assert.strictEqual(result.provider, 'local');
  } finally {
    if (url !== undefined) process.env.KYC_VERIFY_URL = url;
    if (key !== undefined) process.env.KYC_VERIFY_API_KEY = key;
  }
});

test('a duplicate or invalid NIN fails the local checks', async () => {
  const url = process.env.KYC_VERIFY_URL;
  const key = process.env.KYC_VERIFY_API_KEY;
  delete process.env.KYC_VERIFY_URL;
  delete process.env.KYC_VERIFY_API_KEY;
  try {
    const badFormat = await runAutoKyc({
      request: {
        _id: 'req-1',
        user: 'user-1',
        userName: 'Asha Juma',
        documents: [{ type: 'national_id', number: '123', fileUrl: 'https://example.com/id.jpg' }],
      },
      user: { _id: 'user-1', name: 'Asha Juma' },
      VerificationRequest: fakeRequestModel(),
    });
    assert.strictEqual(badFormat.status, 'failed');

    const duplicate = await runAutoKyc({
      request: {
        _id: 'req-2',
        user: 'user-2',
        userName: 'Juma Ali',
        documents: [{ type: 'national_id', number: '19901234567890123456', fileUrl: 'https://example.com/id.jpg' }],
      },
      user: { _id: 'user-2', name: 'Juma Ali' },
      VerificationRequest: fakeRequestModel([
        { documents: [{ type: 'national_id', number: '1990-12345-67890-123456' }] },
      ]),
    });
    assert.strictEqual(duplicate.status, 'failed');
    assert.ok(duplicate.checks.find((item) => item.name === 'national_id_unique' && !item.passed));
  } finally {
    if (url !== undefined) process.env.KYC_VERIFY_URL = url;
    if (key !== undefined) process.env.KYC_VERIFY_API_KEY = key;
  }
});
