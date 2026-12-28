const { test } = require('node:test');
const assert = require('node:assert/strict');
const rbac = require('../services/rbac.service');

test('default permissions keep admin with every permission', () => {
  const perms = rbac.effectivePermissions(null);
  for (const key of rbac.ALL_PERMISSIONS) {
    assert.ok(perms[key].includes('admin'), `${key} should include admin`);
  }
  assert.deepEqual(perms['users.delete'], ['admin']);
});

test('overrides replace staff roles and ignore unknown roles or permissions', () => {
  const perms = rbac.effectivePermissions({
    'disputes.resolve': ['finance_officer', 'unknown', 'finance_officer'],
    'fake.permission': ['support'],
  });
  assert.deepEqual(perms['disputes.resolve'].sort(), ['admin', 'finance_officer'].sort());
  assert.equal(perms['fake.permission'], undefined);
  // A permission without an override keeps its default roles.
  assert.deepEqual(perms['users.view'], ['admin', 'support']);
});

test('overrides cannot remove admin from a permission', () => {
  const perms = rbac.effectivePermissions({ 'admin.only': ['support'] });
  assert.deepEqual(perms['admin.only'].sort(), ['admin', 'support'].sort());
});

test('sanitizeOverrides keeps only known permissions and staff roles', () => {
  const clean = rbac.sanitizeOverrides({
    'users.view': ['support', 'farmer', 'admin'],
    'unknown.perm': ['admin'],
    'loans.moderate': 'not-an-array',
  });
  assert.deepEqual(clean, { 'users.view': ['support', 'admin'] });
  assert.deepEqual(rbac.sanitizeOverrides(null), {});
  assert.deepEqual(rbac.sanitizeOverrides(['x']), {});
});

test('every permission has a Swahili label', () => {
  for (const key of rbac.ALL_PERMISSIONS) {
    assert.ok(rbac.PERMISSION_LABELS[key], `missing label for ${key}`);
  }
});
