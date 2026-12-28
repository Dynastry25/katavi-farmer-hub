const mongoose = require('mongoose');
const { auth } = require('./auth');
const {
  STAFF_ROLES,
  DEFAULT_ROLE_PERMISSIONS,
  effectivePermissions,
} = require('../services/rbac.service');

// Sub-admin roles (RBAC): support, content_moderator, finance_officer.
// 'admin' (super) always wins and always has every permission.
const ROLE_PERMISSIONS = DEFAULT_ROLE_PERMISSIONS;

// Cache the effective permission map so every request does not hit the database.
let cache = { at: 0, permissions: null };
const CACHE_MS = 15000;

function clearPermissionCache() {
  cache = { at: 0, permissions: null };
}

async function loadPermissions() {
  if (mongoose.connection.readyState !== 1) return effectivePermissions(null);
  const PlatformSetting = require('../models/PlatformSetting');
  const setting = await PlatformSetting.findOne({ key: 'platform' }).select('rolePermissions').lean();
  return effectivePermissions(setting && setting.rolePermissions);
}

async function getPermissions() {
  const now = Date.now();
  if (cache.permissions && now - cache.at < CACHE_MS) return cache.permissions;
  try {
    cache.permissions = await loadPermissions();
    cache.at = now;
    return cache.permissions;
  } catch (error) {
    return effectivePermissions(null);
  }
}

const requireRole = (...roles) => {
  return async (req, res, next) => {
    try {
      await auth(req, res, () => {
        if (!roles.includes(req.user.role)) {
          return res.status(403).json({ message: 'Huna ruhusa ya kufanya kitendo hiki' });
        }
        next();
      });
    } catch (error) {
      res.status(401).json({ message: 'Tokeni siyo sahihi' });
    }
  };
};

const requirePermission = (permission) => {
  return async (req, res, next) => {
    const permissions = await getPermissions();
    const allowed = permissions[permission] || DEFAULT_ROLE_PERMISSIONS[permission] || [];
    return requireRole(...allowed)(req, res, next);
  };
};

const requireOwnershipOrAdmin = (getResourceOwnerId) => {
  return (req, res, next) => {
    auth(req, res, async () => {
      try {
        if (req.user.role === 'admin') return next();

        const ownerId = await getResourceOwnerId(req);
        if (!ownerId) {
          return res.status(404).json({ message: 'Rasilimali haipatikani' });
        }
        if (ownerId.toString() !== req.user._id.toString()) {
          return res.status(403).json({ message: 'Huna ruhusa ya kufanya kitendo hiki' });
        }
        next();
      } catch (error) {
        if (error?.name === 'CastError') {
          return res.status(400).json({ message: 'Kitambulisho si sahihi' });
        }
        console.error('Ownership check error:', error);
        res.status(500).json({ message: 'Hitilafu imetokea' });
      }
    }).catch(() => res.status(401).json({ message: 'Tokeni siyo sahihi' }));
  };
};

module.exports = {
  requireRole,
  requirePermission,
  requireOwnershipOrAdmin,
  ROLE_PERMISSIONS,
  STAFF_ROLES,
  clearPermissionCache,
  getPermissions,
};
