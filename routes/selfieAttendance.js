/**
 * Selfie & Location Attendance Routes (/absen-selfie & /api/absen-selfie/*)
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { requireAuth, requireRoles, requireSuperAdmin } = require('../middleware/auth');
const requireAttendanceRole = requireRoles(['superadmin', 'admin', 'operasional', 'admin_operasional', 'it']);
const {
  SELFIE_DIR,
  getSelfieSettings,
  saveSelfieSettings,
  createSelfieLog,
  listSelfieLogs,
  updateSelfieLog,
  deleteSelfieLog
} = require('../services/selfieAttendanceService');

module.exports = function () {
  const router = express.Router();

  // GET /absen-selfie — Selfie Attendance Page (Karyawan & Admin)
  router.get('/absen-selfie', requireAuth, async (req, res) => {
    try {
      const user = req.session.user;
      const role = String(user.role || '').toLowerCase();
      const isAdminRole = ['superadmin', 'admin', 'operasional', 'admin_operasional', 'it'].includes(role);
      const settings = await getSelfieSettings();
      const logs = await listSelfieLogs({
        limit: 100,
        username: isAdminRole ? '' : user.username
      });
      const outlets = await new Promise((resolve) => {
        db.all('SELECT nama_outlet FROM companies ORDER BY is_holding DESC, nama_outlet ASC', [], (err, rows) => {
          resolve(err ? [] : (rows || []).map(r => r.nama_outlet));
        });
      });

      res.render('absen_selfie', {
        active: 'absen_selfie',
        user,
        isAdminRole,
        settings,
        logs,
        outlets,
        success: req.query.success || null,
        error: req.query.error || null
      });
    } catch (err) {
      res.status(500).send('Gagal memuat halaman absen selfie.');
    }
  });

  // GET /api/absen-selfie/settings
  router.get('/api/absen-selfie/settings', requireAuth, async (req, res) => {
    const settings = await getSelfieSettings();
    res.json({ success: true, settings });
  });

  // POST /api/absen-selfie/settings — Admin toggles allow_location_edit / allow_time_edit
  router.post('/api/absen-selfie/settings', requireAuth, requireAttendanceRole, async (req, res) => {
    try {
      const body = req.body || {};
      const saved = await saveSelfieSettings({
        allow_location_edit: body.allow_location_edit === true || body.allow_location_edit === 'true' || body.allow_location_edit === '1' || body.allow_location_edit === 'on',
        allow_time_edit: body.allow_time_edit === true || body.allow_time_edit === 'true' || body.allow_time_edit === '1' || body.allow_time_edit === 'on',
        default_location: body.default_location
      });
      res.json({ success: true, message: 'Pengaturan absen selfie berhasil disimpan.', settings: saved });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // POST /api/absen-selfie/submit — Submit selfie check-in / check-out
  router.post('/api/absen-selfie/submit', requireAuth, async (req, res) => {
    try {
      const row = await createSelfieLog(req.body || {}, req.session.user);
      res.json({
        success: true,
        message: `${row.status_absen} selfie berhasil dicatat pada ${row.tanggal} ${row.waktu} di ${row.lokasi}.`,
        log: row
      });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // POST /api/absen-selfie/update/:id — Admin edits recorded date, time, or location
  router.post('/api/absen-selfie/update/:id', requireAuth, requireAttendanceRole, async (req, res) => {
    try {
      const updated = await updateSelfieLog(req.params.id, req.body || {}, req.session.user.username);
      res.json({ success: true, message: 'Data absen selfie berhasil diperbarui.', log: updated });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // POST /api/absen-selfie/delete/:id — Superadmin deletes a selfie log
  router.post('/api/absen-selfie/delete/:id', requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      await deleteSelfieLog(req.params.id);
      res.json({ success: true, message: 'Data absen selfie berhasil dihapus.' });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // GET /api/absen-selfie/photo/:filename — Authenticated selfie image delivery
  router.get('/api/absen-selfie/photo/:filename', requireAuth, (req, res) => {
    const clean = path.basename(String(req.params.filename || ''));
    if (!/^selfie-\d+-[a-f0-9]+\.(jpg|png|webp)$/i.test(clean)) {
      return res.status(404).send('Not found');
    }
    const fullPath = path.join(SELFIE_DIR, clean);
    if (!fs.existsSync(fullPath)) {
      return res.status(404).send('Not found');
    }
    res.sendFile(fullPath);
  });

  return router;
};
