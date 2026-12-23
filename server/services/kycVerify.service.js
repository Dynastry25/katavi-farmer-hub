// Automatic KYC checks. The platform verifies the national ID (NIDA/NIN)
// locally (format, duplicates, required profile fields) and, when a
// verification provider is configured (KYC_VERIFY_URL + KYC_VERIFY_API_KEY),
// asks that provider to confirm the identity before approving the role.

const normalizeNin = (value) => String(value || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();

// Tanzania NIN is 20 digits. Dashes and spaces are allowed in input.
const isValidNin = (value) => /^\d{20}$/.test(normalizeNin(value));

const providerConfigured = () => Boolean(process.env.KYC_VERIFY_URL && process.env.KYC_VERIFY_API_KEY);

const callProvider = async ({ nin, fullName, dateOfBirth }) => {
  if (!providerConfigured()) return { configured: false, verified: false };
  try {
    const response = await fetch(process.env.KYC_VERIFY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.KYC_VERIFY_API_KEY}`,
      },
      body: JSON.stringify({ nationalId: nin, fullName: fullName || '', dateOfBirth: dateOfBirth || '' }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { configured: true, verified: false, message: data.message || `HTTP ${response.status}` };
    }
    return {
      configured: true,
      verified: data.verified === true || data.status === 'verified' || data.status === 'VERIFIED',
      reference: String(data.reference || data.requestId || '').slice(0, 80),
      message: String(data.message || '').slice(0, 200),
    };
  } catch (error) {
    return { configured: true, verified: false, message: error.message };
  }
};

const nationalIdDoc = (request) => (Array.isArray(request?.documents) ? request.documents : [])
  .find((doc) => doc?.type === 'national_id');

const runAutoKyc = async ({ request, user, VerificationRequest }) => {
  const checks = [];
  const doc = nationalIdDoc(request);
  const ninRaw = doc?.number ? String(doc.number).trim() : '';
  const nin = normalizeNin(ninRaw);

  if (doc) {
    const formatOk = isValidNin(ninRaw);
    checks.push({
      name: 'national_id_format',
      passed: formatOk,
      note: formatOk
        ? 'Namba ya NIDA ina tarakimu 20.'
        : 'Namba ya NIDA iwe tarakimu 20.',
    });
  }

  if (doc && isValidNin(ninRaw)) {
    let duplicate = false;
    try {
      const others = await VerificationRequest.find({
        _id: { $ne: request._id },
        user: { $ne: request.user?._id || request.user },
        status: { $in: ['submitted', 'under_review', 'approved'] },
        'documents.type': 'national_id',
      }).select('documents').lean();
      duplicate = others.some((row) => (Array.isArray(row.documents) ? row.documents : [])
        .some((item) => item?.type === 'national_id' && normalizeNin(item?.number) === nin));
    } catch (error) {
      console.error('KYC duplicate check error:', error.message);
    }
    checks.push({
      name: 'national_id_unique',
      passed: !duplicate,
      note: duplicate
        ? 'Namba hii ya NIDA inatumika kwenye ombi lingine.'
        : 'Namba ya NIDA haijatumika kwenye ombi lingine.',
    });
  }

  const hasName = String(user?.name || request.userName || '').trim().length >= 2;
  checks.push({
    name: 'profile_name',
    passed: hasName,
    note: hasName ? 'Jina la akaunti lipo.' : 'Jina la akaunti linahitajika.',
  });

  const localPassed = checks.every((item) => item.passed);
  const checkedAt = new Date();

  if (!localPassed) {
    return {
      status: 'failed',
      provider: 'local',
      checks,
      checkedAt,
      message: checks.find((item) => !item.passed)?.note || 'Ukaguzi wa awali haukufaulu.',
    };
  }

  let provider = 'local';
  let reference = '';
  if (providerConfigured()) {
    provider = new URL(process.env.KYC_VERIFY_URL).hostname;
    const result = await callProvider({
      nin,
      fullName: user?.name || request.userName || '',
      dateOfBirth: '',
    });
    checks.push({
      name: 'identity_provider',
      passed: result.verified === true,
      note: result.verified
        ? 'Mtoa huduma wa uthibitisho amethibitisha kitambulisho.'
        : (result.message || 'Mtoa huduma hakuthibitisha kitambulisho.'),
    });
    reference = result.reference || '';
    if (!result.verified) {
      return {
        status: 'manual',
        provider,
        reference,
        checks,
        checkedAt,
        message: result.message || 'Uthibitisho wa kitambulisho unahitaji ukaguzi wa mkono.',
      };
    }
  }

  return {
    status: 'verified',
    provider,
    reference,
    checks,
    checkedAt,
    message: provider === 'local'
      ? 'Imethibitishwa kiotomatiki kwa ukaguzi wa NIDA wa ndani.'
      : 'Imethibitishwa kiotomatiki na mtoa huduma wa uthibitisho.',
  };
};

module.exports = {
  normalizeNin,
  isValidNin,
  providerConfigured,
  runAutoKyc,
};
