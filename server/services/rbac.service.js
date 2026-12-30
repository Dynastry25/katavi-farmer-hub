// Role-based access control (RBAC) defaults and helpers.
// Admins can change the permissions of staff roles from the web portal.
// The saved overrides live in PlatformSetting.rolePermissions.

const STAFF_ROLES = ['admin', 'support', 'content_moderator', 'finance_officer', 'lender', 'logistics'];

const DEFAULT_ROLE_PERMISSIONS = {
  'users.view': ['admin', 'support'],
  'stats.view': ['admin', 'support', 'content_moderator', 'finance_officer'],
  'users.verify': ['admin', 'support'],
  'users.suspend': ['admin', 'support'],
  'users.create': ['admin'],
  'users.edit': ['admin', 'support'],
  'users.delete': ['admin'],
  'content.moderate': ['admin', 'content_moderator'],
  'content.manage': ['admin', 'content_moderator'],
  'market.prices': ['admin', 'content_moderator', 'finance_officer'],
  'loans.moderate': ['admin', 'finance_officer', 'lender'],
  'loans.repayment': ['admin', 'finance_officer', 'lender'],
  'disputes.resolve': ['admin', 'support'],
  'verifications.review': ['admin', 'support'],
  'reports.view': ['admin', 'finance_officer', 'lender'],
  'weather.manage': ['admin'],
  'logistics.view': ['admin', 'logistics'],
  'logistics.manage': ['admin', 'logistics'],
  'admin.only': ['admin'],
};

const PERMISSION_LABELS = {
  'users.view': 'Kuona watumiaji',
  'stats.view': 'Kuona takwimu za mfumo',
  'users.verify': 'Kuthibitisha watumiaji',
  'users.suspend': 'Kusimamisha watumiaji',
  'users.create': 'Kuunda watumiaji',
  'users.edit': 'Kuhariri watumiaji',
  'users.delete': 'Kufuta watumiaji',
  'content.moderate': 'Kuhakiki maudhui',
  'content.manage': 'Kusimamia maudhui',
  'market.prices': 'Kusimamia bei za soko',
  'loans.moderate': 'Kuhakiki mikopo',
  'loans.repayment': 'Kurekodi malipo ya mikopo',
  'disputes.resolve': 'Kutatua migogoro',
  'verifications.review': 'Kuhakiki KYC',
  'reports.view': 'Kuona ripoti',
  'weather.manage': 'Kusimamia hali ya hewa',
  'logistics.view': 'Kuona usafirishaji',
  'logistics.manage': 'Kusimamia usafirishaji',
  'admin.only': 'Msimamizi mkuu tu',
};

const ALL_PERMISSIONS = Object.keys(DEFAULT_ROLE_PERMISSIONS);

// Build the full permission map from saved overrides.
// Admin always keeps every permission, and unknown keys/roles are ignored.
function effectivePermissions(overrides) {
  const result = {};
  for (const permission of ALL_PERMISSIONS) {
    let roles = DEFAULT_ROLE_PERMISSIONS[permission];
    if (overrides && Array.isArray(overrides[permission])) {
      roles = overrides[permission].filter((role) => STAFF_ROLES.includes(role));
    }
    if (!roles.includes('admin')) roles = ['admin', ...roles];
    result[permission] = [...new Set(roles)];
  }
  return result;
}

// Keep only known permissions and known staff roles from a request body.
function sanitizeOverrides(input) {
  const clean = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return clean;
  for (const permission of ALL_PERMISSIONS) {
    if (!Array.isArray(input[permission])) continue;
    clean[permission] = [...new Set(input[permission].filter((role) => STAFF_ROLES.includes(role)))];
  }
  return clean;
}

module.exports = {
  STAFF_ROLES,
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_LABELS,
  ALL_PERMISSIONS,
  effectivePermissions,
  sanitizeOverrides,
};
