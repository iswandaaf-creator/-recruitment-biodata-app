/**
 * Mobile HR Hub & Team Monitoring API Routes (/api/mobile/hr/*)
 * Strict Bearer auth + role isolation (`superadmin`, `admin`, `hr`, `admin_lv2`).
 * Account approval/rejection remains strictly guarded by `canApproveAccounts` (`superadmin`, `admin_lv2`).
 */
const express = require('express');
const { getUserByMobileToken } = require('../services/selfieAttendanceService');
const {
  getHrPermissions,
  getHrOverview,
  getHrTeamAttendance,
  listHrEmployees,
  getHrEmployeeDetail,
  submitEmployeeAccountRequest,
  reviewEmployeeAccountRequest,
  createHrMemo,
  toggleHrMemo
} = require('../services/mobileHrService');

function requireMobileBearer(req, res, next) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const user = getUserByMobileToken(token);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Sesi mobile tidak valid atau telah berakhir. Silakan login ulang.' });
  }
  req.mobileUser = user;
  next();
}

function requireMobileHr(req, res, next) {
  const perms = getHrPermissions(req.mobileUser);
  if (!perms.hasHrAccess) {
    return res.status(403).json({
      success: false,
      error: 'Akses ditolak: Fitur HR Hub hanya tersedia untuk akun HRD, Admin, atau Super Admin.'
    });
  }
  req.hrPermissions = perms;
  next();
}

function handleError(res, err) {
  const status = err?.statusCode || 400;
  return res.status(status).json({ success: false, error: err?.message || 'Terjadi kesalahan pada server.' });
}

module.exports = function createMobileHrRoutes() {
  const router = express.Router();

  router.get('/api/mobile/hr/overview', requireMobileBearer, requireMobileHr, (req, res) => {
    try {
      const overview = getHrOverview({
        outlet: req.query.outlet || '',
        date: req.query.date || ''
      });
      res.json({
        success: true,
        permissions: req.hrPermissions,
        ...overview
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/api/mobile/hr/attendance-monitor', requireMobileBearer, requireMobileHr, (req, res) => {
    try {
      const data = getHrTeamAttendance({
        outlet: req.query.outlet || '',
        date: req.query.date || '',
        source: req.query.source || 'ALL',
        status: req.query.status || '',
        search: req.query.search || '',
        limit: req.query.limit || 150
      });
      res.json({
        success: true,
        permissions: req.hrPermissions,
        ...data
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/api/mobile/hr/employees', requireMobileBearer, requireMobileHr, (req, res) => {
    try {
      const data = listHrEmployees({
        outlet: req.query.outlet || '',
        filter: req.query.filter || 'ALL',
        search: req.query.search || '',
        limit: req.query.limit || 250
      });
      res.json({
        success: true,
        permissions: req.hrPermissions,
        ...data
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/api/mobile/hr/employees/:id', requireMobileBearer, requireMobileHr, (req, res) => {
    try {
      const detail = getHrEmployeeDetail(req.params.id);
      res.json({
        success: true,
        permissions: req.hrPermissions,
        ...detail
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/hr/account-requests', requireMobileBearer, requireMobileHr, async (req, res) => {
    try {
      const result = await submitEmployeeAccountRequest(req.mobileUser, req.body || {});
      res.json({ success: true, ...result });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/hr/account-requests/:id/approve', requireMobileBearer, requireMobileHr, (req, res) => {
    try {
      const result = reviewEmployeeAccountRequest(req.mobileUser, req.params.id, 'approve');
      res.json({ success: true, ...result });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/hr/account-requests/:id/reject', requireMobileBearer, requireMobileHr, (req, res) => {
    try {
      const result = reviewEmployeeAccountRequest(req.mobileUser, req.params.id, 'reject');
      res.json({ success: true, ...result });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/hr/memos', requireMobileBearer, requireMobileHr, (req, res) => {
    try {
      const memo = createHrMemo(req.mobileUser, req.body || {});
      res.json({ success: true, memo });
    } catch (err) {
      handleError(res, err);
    }
  });

  const handleToggleMemo = (req, res) => {
    try {
      const memo = toggleHrMemo(req.mobileUser, req.params.id);
      res.json({ success: true, memo });
    } catch (err) {
      handleError(res, err);
    }
  };

  router.patch('/api/mobile/hr/memos/:id/toggle', requireMobileBearer, requireMobileHr, handleToggleMemo);
  router.post('/api/mobile/hr/memos/:id/toggle', requireMobileBearer, requireMobileHr, handleToggleMemo);

  return router;
};
