/**
 * routes/attendanceLeave.js
 * Attendance Permissions (Izin / Sakit / Acara Keluarga / Terlambat + mandatory doc photo),
 * Real-time SSE stream, Filterable Recap API, RBAC Remark Overrides, and PDF Export.
 */
const express = require('express');
const multer = require('multer');
const db = require('../db');
const {
  requireAuth,
  canManageAttendanceRemarks,
  requireAttendanceRemarkManager
} = require('../middleware/auth');
const {
  getUserByMobileToken,
  findMatchingEmployee,
  validateSelfieLog,
  batchValidateSelfieLogs,
  listSelfieLogsForValidation
} = require('../services/selfieAttendanceService');
const {
  ALLOWED_OVERRIDE_REMARKS,
  subscribeAttendanceStream,
  getPermissionDocumentAccess,
  submitAttendancePermission,
  listAttendancePermissions,
  reviewAttendancePermission,
  upsertAttendanceRecapOverride,
  getUnifiedAutoAttendanceRecap,
  buildRecapPdfBuffer
} = require('../services/attendanceLeaveService');

const uploadIzinDoc = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }
});

function getMobileOrSessionUser(req) {
  if (req.session && req.session.user) return req.session.user;
  const auth = String(req.headers.authorization || '');
  if (auth.startsWith('Bearer ')) {
    return getUserByMobileToken(auth.slice(7).trim());
  }
  return null;
}

function requireDualAuth(req, res, next) {
  const user = getMobileOrSessionUser(req);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Sesi tidak valid atau belum login.' });
  }
  req.actorUser = user;
  next();
}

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

function requireMobileRemarkManager(req, res, next) {
  if (!canManageAttendanceRemarks(req.mobileUser)) {
    return res.status(403).json({
      success: false,
      error: 'Akses ditolak: Hanya HRD, Manager, atau Super Admin yang berhak menyetujui ijin atau mengubah keterangan absensi.'
    });
  }
  next();
}

function handleErr(res, err) {
  const status = err?.statusCode || 400;
  return res.status(status).json({ success: false, error: err?.message || 'Terjadi kesalahan pada server.' });
}

module.exports = function ({ requireAttendanceAuth, verifyCsrfMiddleware, pdfExportLimiter } = {}) {
  const router = express.Router();
  const guardView = requireAttendanceAuth || requireAuth;
  const csrfCheck = verifyCsrfMiddleware || ((_req, _res, next) => next());
  const pdfLimit = pdfExportLimiter || ((_req, _res, next) => next());

  // =========================================================================
  // 1. WEB SELF-SERVICE PAGE (/absensi/izin)
  // =========================================================================
  router.get('/absensi/izin', requireAuth, (req, res) => {
    const user = req.session.user;
    const emp = findMatchingEmployee({
      employee_id: user.employee_id,
      employee_no: user.employee_no,
      nama: user.nama
    });
    const myPermissions = listAttendancePermissions({
      actorUser: user,
      mineOnly: true,
      limit: 80
    });
    const outlets = db.sqlite.prepare('SELECT nama_outlet FROM companies ORDER BY is_holding DESC, nama_outlet ASC').all().map(c => c.nama_outlet);
    const todayWib = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);

    res.render('absensi_izin', {
      active: 'absensi_izin',
      user,
      currentEmp: emp,
      myPermissions,
      outlets,
      todayWib,
      canManageRemarks: canManageAttendanceRemarks(user),
      success: req.query.success || null,
      error: req.query.error || null
    });
  });

  // =========================================================================
  // 2. SHARED PHOTO DOCUMENT STREAM & SSE REALTIME STREAM
  // =========================================================================
  router.get('/api/absensi/izin/photo/:filename', (req, res) => {
    try {
      const actor = getMobileOrSessionUser(req);
      const filePath = getPermissionDocumentAccess(req.params.filename, actor);
      res.sendFile(filePath);
    } catch (err) {
      const status = err?.statusCode || 403;
      res.status(status).send(err?.message || 'Akses ditolak');
    }
  });

  router.get('/api/absensi/stream', requireDualAuth, (req, res) => {
    subscribeAttendanceStream(req, res);
  });

  // =========================================================================
  // 3. FILTERABLE AUTO-RECAP JSON, EXPORT PDF, PERMISSIONS & OVERRIDES (WEB)
  // =========================================================================
  router.get('/api/absensi/recap', guardView, (req, res) => {
    try {
      const data = getUnifiedAutoAttendanceRecap({
        startDate: req.query.start_date || req.query.startDate || '',
        endDate: req.query.end_date || req.query.endDate || '',
        month: req.query.month || '',
        preset: req.query.preset || '',
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || req.query.employeeId || '',
        merk: req.query.merk || '',
        status: req.query.status || '',
        search: req.query.search || '',
        limit: req.query.limit || 3000
      });
      const permissions = listAttendancePermissions({
        actorUser: req.session.user,
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || '',
        startDate: data.startDate,
        endDate: data.endDate,
        limit: 200
      });
      const selfieValidation = listSelfieLogsForValidation({
        startDate: data.startDate,
        endDate: data.endDate,
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || '',
        validationStatus: req.query.validation_status || '',
        radiusFilter: req.query.radius_filter || '',
        search: req.query.search || '',
        limit: 400
      });
      res.json({
        success: true,
        can_manage_remarks: canManageAttendanceRemarks(req.session.user),
        remark_options: [...ALLOWED_OVERRIDE_REMARKS],
        ...data,
        permissions,
        selfieValidation
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/api/absensi/export/pdf', pdfLimit, guardView, async (req, res) => {
    try {
      const filters = {
        startDate: req.query.start_date || req.query.startDate || '',
        endDate: req.query.end_date || req.query.endDate || '',
        month: req.query.month || '',
        preset: req.query.preset || '',
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || req.query.employeeId || '',
        merk: req.query.merk || '',
        status: req.query.status || '',
        search: req.query.search || '',
        viewMode: req.query.view_mode || '',
        limit: 500
      };
      const recapData = getUnifiedAutoAttendanceRecap(filters);
      const buf = await buildRecapPdfBuffer({
        recapData,
        filters,
        printedBy: `${req.session.user.nama || req.session.user.username} (${req.session.user.role})`
      });
      const dateTag = `${recapData.startDate}_${recapData.endDate}`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Rekap_Absensi_${dateTag}.pdf"`);
      res.send(buf);
    } catch (err) {
      console.error('[ABSENSI PDF EXPORT ERROR]', err);
      res.status(500).send('Gagal menghasilkan file PDF rekap absensi.');
    }
  });

  router.get('/api/absensi/izin', requireAuth, (req, res) => {
    try {
      const mineOnly = req.query.mine === '1' || req.query.mine === 'true';
      const rows = listAttendancePermissions({
        actorUser: req.session.user,
        mineOnly,
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || '',
        jenis: req.query.jenis || '',
        status: req.query.status || '',
        startDate: req.query.start_date || '',
        endDate: req.query.end_date || '',
        search: req.query.search || '',
        limit: req.query.limit || 200
      });
      res.json({
        success: true,
        can_manage_remarks: canManageAttendanceRemarks(req.session.user),
        permissions: rows
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post(
    '/api/absensi/izin',
    requireAuth,
    (req, res, next) => {
      if (req.is('multipart/form-data')) {
        return uploadIzinDoc.single('dokumen_foto')(req, res, (err) => {
          if (err) return res.status(400).json({ success: false, error: err.message });
          next();
        });
      }
      next();
    },
    csrfCheck,
    (req, res) => {
      try {
        const created = submitAttendancePermission(req.session.user, req.body || {}, req.file || null);
        res.json({
          success: true,
          message: `Pengajuan ${created.jenis_ijin} berhasil dikirim dengan bukti dokumen dan tersambung ke rekap absensi.`,
          permission: {
            ...created,
            dokumen_url: `/api/absensi/izin/photo/${encodeURIComponent(created.dokumen_foto)}`
          }
        });
      } catch (err) {
        handleErr(res, err);
      }
    }
  );

  router.post('/api/absensi/izin/:id/review', requireAttendanceRemarkManager, (req, res) => {
    try {
      const updated = reviewAttendancePermission(req.session.user, req.params.id, req.body || {});
      res.json({
        success: true,
        message: `Pengajuan ${updated.jenis_ijin} (${updated.nama_karyawan}) berhasil ${updated.status === 'Disetujui' ? 'disetujui' : 'ditolak'}.`,
        permission: updated
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/api/absensi/selfie-validation', guardView, (req, res) => {
    try {
      const data = listSelfieLogsForValidation({
        startDate: req.query.start_date || req.query.startDate || '',
        endDate: req.query.end_date || req.query.endDate || '',
        month: req.query.month || '',
        preset: req.query.preset || '',
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || req.query.employeeId || '',
        validationStatus: req.query.validation_status || '',
        radiusFilter: req.query.radius_filter || '',
        search: req.query.search || '',
        limit: req.query.limit || 400
      });
      res.json({
        success: true,
        can_manage_remarks: canManageAttendanceRemarks(req.session.user),
        ...data
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/api/absensi/selfie/:id/validate', requireAttendanceRemarkManager, (req, res) => {
    try {
      const updated = validateSelfieLog(req.session.user, req.params.id, req.body || {});
      res.json({
        success: true,
        message: `Absen selfie (${updated.nama_karyawan}) ditandai ${updated.validation_status}.`,
        log: updated
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/api/absensi/selfie/validate-batch', requireAttendanceRemarkManager, (req, res) => {
    try {
      const result = batchValidateSelfieLogs(req.session.user, req.body || {});
      res.json({
        success: true,
        message: result.updated_count > 0
          ? `${result.updated_count} absen selfie berhasil divalidasi.`
          : 'Tidak ada data absen selfie pending yang cocok untuk divalidasi.',
        ...result
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/api/absensi/keterangan/override', requireAttendanceRemarkManager, (req, res) => {
    try {
      const result = upsertAttendanceRecapOverride(req.session.user, req.body || {});
      res.json({
        success: true,
        message: result.cleared
          ? 'Keterangan dikembalikan ke perhitungan otomatis.'
          : `Keterangan absensi tanggal ${result.tanggal} diubah menjadi "${result.keterangan}".`,
        override: result
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // =========================================================================
  // 4. MOBILE NATIVE API ROUTES (/api/mobile/absensi/* & /api/mobile/hr/absensi/*)
  // =========================================================================
  router.get('/api/mobile/absensi/izin', requireMobileBearer, (req, res) => {
    try {
      const permissions = listAttendancePermissions({
        actorUser: req.mobileUser,
        mineOnly: true,
        limit: 80
      });
      res.json({
        success: true,
        can_manage_remarks: canManageAttendanceRemarks(req.mobileUser),
        permissions
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/api/mobile/absensi/izin', requireMobileBearer, (req, res) => {
    try {
      const created = submitAttendancePermission(req.mobileUser, req.body || {}, null);
      res.json({
        success: true,
        message: `Pengajuan ${created.jenis_ijin} berhasil dikirim dan tersambung ke database absensi.`,
        permission: {
          ...created,
          dokumen_url: `/api/absensi/izin/photo/${encodeURIComponent(created.dokumen_foto)}`
        }
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/api/mobile/hr/absensi/recap', requireMobileBearer, requireMobileRemarkManager, (req, res) => {
    try {
      const data = getUnifiedAutoAttendanceRecap({
        startDate: req.query.start_date || '',
        endDate: req.query.end_date || '',
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || '',
        status: req.query.status || '',
        search: req.query.search || '',
        limit: req.query.limit || 200
      });
      const permissions = listAttendancePermissions({
        actorUser: req.mobileUser,
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || '',
        status: req.query.perm_status || '',
        search: req.query.search || '',
        limit: 120
      });
      res.json({
        success: true,
        can_manage_remarks: true,
        remark_options: [...ALLOWED_OVERRIDE_REMARKS],
        ...data,
        permissions
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/api/mobile/hr/absensi/izin', requireMobileBearer, requireMobileRemarkManager, (req, res) => {
    try {
      const permissions = listAttendancePermissions({
        actorUser: req.mobileUser,
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || '',
        status: req.query.status || '',
        search: req.query.search || '',
        limit: req.query.limit || 150
      });
      res.json({ success: true, permissions });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/api/mobile/hr/absensi/izin/:id/review', requireMobileBearer, requireMobileRemarkManager, (req, res) => {
    try {
      const updated = reviewAttendancePermission(req.mobileUser, req.params.id, req.body || {});
      res.json({
        success: true,
        message: `Pengajuan ${updated.jenis_ijin} berhasil ${updated.status === 'Disetujui' ? 'disetujui' : 'ditolak'}.`,
        permission: updated
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/api/mobile/hr/absensi/selfie-validation', requireMobileBearer, requireMobileRemarkManager, (req, res) => {
    try {
      const data = listSelfieLogsForValidation({
        startDate: req.query.start_date || '',
        endDate: req.query.end_date || '',
        month: req.query.month || '',
        preset: req.query.preset || '',
        outlet: req.query.outlet || '',
        divisi: req.query.divisi || '',
        employeeId: req.query.employee_id || '',
        validationStatus: req.query.validation_status || '',
        radiusFilter: req.query.radius_filter || '',
        search: req.query.search || '',
        limit: req.query.limit || 200
      });
      res.json({
        success: true,
        can_manage_remarks: true,
        ...data
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/api/mobile/hr/absensi/selfie/:id/validate', requireMobileBearer, requireMobileRemarkManager, (req, res) => {
    try {
      const updated = validateSelfieLog(req.mobileUser, req.params.id, req.body || {});
      res.json({
        success: true,
        message: `Absen selfie (${updated.nama_karyawan}) ditandai ${updated.validation_status}.`,
        log: updated
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/api/mobile/hr/absensi/selfie/validate-batch', requireMobileBearer, requireMobileRemarkManager, (req, res) => {
    try {
      const result = batchValidateSelfieLogs(req.mobileUser, req.body || {});
      res.json({
        success: true,
        message: `${result.updated_count} absen selfie berhasil divalidasi.`,
        ...result
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/api/mobile/hr/absensi/keterangan', requireMobileBearer, requireMobileRemarkManager, (req, res) => {
    try {
      const result = upsertAttendanceRecapOverride(req.mobileUser, req.body || {});
      res.json({
        success: true,
        message: result.cleared
          ? 'Keterangan dikembalikan ke perhitungan otomatis.'
          : `Keterangan absensi diubah menjadi "${result.keterangan}".`,
        override: result
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  return router;
};
