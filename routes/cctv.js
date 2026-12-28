/**
 * CCTV Monitoring Routes (Hik-Connect Cloud Integration)
 */
const express = require('express');
const { requireRoles } = require('../middleware/auth');
const {
  getHikConnectConfig,
  saveHikConnectConfig,
  loginHikConnect,
  fetchHikConnectDevices,
  fetchCameraDetail,
  getLastSnapshotFromDb
} = require('../services/hikConnectService');

const router = express.Router();

// Accessible by Superadmin, Admin, IT, and Operasional
const requireCctvAuth = requireRoles(['superadmin', 'admin', 'it', 'operasional', 'admin_operasional']);

// GET /admin/cctv — Render CCTV Monitoring Dashboard
router.get('/admin/cctv', requireCctvAuth, async (req, res) => {
  try {
    const cfg = await getHikConnectConfig();
    let snapshot = null;
    let liveError = null;

    try {
      snapshot = await fetchHikConnectDevices({ forceRefresh: req.query.refresh === '1' });
    } catch (err) {
      liveError = err.message;
      snapshot = await getLastSnapshotFromDb();
    }

    res.render('cctv_admin', {
      active: 'cctv',
      user: req.session.user,
      hikAccount: cfg.account,
      hasPassword: Boolean(cfg.password),
      snapshot,
      liveError,
      success: req.query.success || null,
      error: req.query.error || null
    });
  } catch (err) {
    res.status(500).render('cctv_admin', {
      active: 'cctv',
      user: req.session.user,
      hikAccount: '',
      hasPassword: false,
      snapshot: null,
      liveError: err.message,
      success: null,
      error: 'Gagal memuat dashboard monitoring CCTV: ' + err.message
    });
  }
});

// GET /admin/cctv/api/devices — Fetch latest Hik-Connect devices & channels
router.get('/admin/cctv/api/devices', requireCctvAuth, async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const data = await fetchHikConnectDevices({ forceRefresh });
    return res.json({ success: true, data });
  } catch (err) {
    const fallback = await getLastSnapshotFromDb();
    return res.status(502).json({
      success: false,
      error: err.message,
      fallback
    });
  }
});

// GET /admin/cctv/api/camera-detail — Fetch videoQualityInfos for a camera channel
router.get('/admin/cctv/api/camera-detail', requireCctvAuth, async (req, res) => {
  const { serial, channel } = req.query;
  if (!serial) {
    return res.status(400).json({ success: false, error: 'Parameter serial wajib diisi.' });
  }
  try {
    const detail = await fetchCameraDetail(String(serial), Number(channel) || 1);
    return res.json({ success: true, detail });
  } catch (err) {
    return res.status(502).json({ success: false, error: err.message });
  }
});

// POST /admin/cctv/api/test — Test Hik-Connect credentials without saving
router.post('/admin/cctv/api/test', requireCctvAuth, async (req, res) => {
  try {
    const { account, password } = req.body || {};
    const cfg = await getHikConnectConfig();
    const targetAccount = (account || cfg.account || '').trim();
    const targetPassword = (password && password.trim() !== '') ? password.trim() : cfg.password;

    const sess = await loginHikConnect(targetAccount, targetPassword);
    return res.json({
      success: true,
      message: `Koneksi berhasil! Akun ${sess.account} (${sess.areaName} / ${sess.apiDomain}) terautentikasi.`
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// POST /admin/cctv/api/config — Save Hik-Connect credentials & sync immediately
router.post('/admin/cctv/api/config', requireCctvAuth, async (req, res) => {
  try {
    const { account, password } = req.body || {};
    const cfg = await getHikConnectConfig();
    const targetAccount = (account || cfg.account || '').trim();
    const targetPassword = (password && password.trim() !== '') ? password.trim() : cfg.password;

    // Verify login before persisting
    await loginHikConnect(targetAccount, targetPassword);
    await saveHikConnectConfig(targetAccount, targetPassword);
    const data = await fetchHikConnectDevices({ forceRefresh: true });

    return res.json({
      success: true,
      message: `Akun Hik-Connect (${data.account}) berhasil disimpan & disinkronkan (${data.summary.totalDevices} perangkat).`,
      data
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
