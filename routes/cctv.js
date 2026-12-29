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
const {
  isFfmpegAvailable,
  saveStreamConfig,
  getSanitizedStreamConfigs,
  getStreamConfig,
  buildRtspUrl,
  streamRtspAsMjpeg
} = require('../services/cctvStreamService');
const {
  getNetworkInventory,
  saveNetworkInventoryItem,
  deleteNetworkInventoryItem,
  probeAllNatEndpoints
} = require('../services/networkInventoryService');

const router = express.Router();

// Accessible by Superadmin, Admin, IT, and Operasional
const requireCctvAuth = requireRoles(['superadmin', 'admin', 'it', 'operasional', 'admin_operasional']);

// GET /admin/cctv — Render CCTV Monitoring Dashboard immediately from snapshot/cache
router.get('/admin/cctv', requireCctvAuth, async (req, res) => {
  try {
    const cfg = await getHikConnectConfig();
    let snapshot = await getLastSnapshotFromDb();
    let liveError = null;

    if (!snapshot || req.query.refresh === '1') {
      try {
        snapshot = await fetchHikConnectDevices({ forceRefresh: req.query.refresh === '1' });
      } catch (err) {
        liveError = err.message;
      }
    }

    const streamConfigs = await getSanitizedStreamConfigs();
    const networkInventory = await getNetworkInventory();

    res.render('cctv_admin', {
      active: 'cctv',
      user: req.session.user,
      hikAccount: cfg.account,
      hasPassword: Boolean(cfg.password),
      snapshot,
      liveError,
      streamConfigs,
      networkInventory,
      ffmpegAvailable: isFfmpegAvailable(),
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
      streamConfigs: {},
      networkInventory: await getNetworkInventory().catch(() => []),
      ffmpegAvailable: false,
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

// GET /admin/cctv/api/stream-configs — List sanitized stream configs
router.get('/admin/cctv/api/stream-configs', requireCctvAuth, async (req, res) => {
  try {
    const configs = await getSanitizedStreamConfigs();
    return res.json({ success: true, configs, ffmpegAvailable: isFfmpegAvailable() });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /admin/cctv/api/stream-config — Save stream config for a device channel
router.post('/admin/cctv/api/stream-config', requireCctvAuth, async (req, res) => {
  try {
    const saved = await saveStreamConfig(req.body || {});
    return res.json({ success: true, config: saved });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// GET /admin/cctv/api/stream/:serial/:channel — Live MJPEG relay (for RTSP) or redirect (for HTTP/HLS)
router.get('/admin/cctv/api/stream/:serial/:channel', requireCctvAuth, async (req, res) => {
  const { serial, channel } = req.params;
  const chNo = Number(channel) || 1;
  try {
    const cfg = await getStreamConfig(serial, chNo);
    if (!cfg) {
      return res.status(404).json({ success: false, error: 'Konfigurasi stream kamera belum diatur.' });
    }

    if (cfg.mode === 'custom_url' && cfg.customUrl && !cfg.customUrl.startsWith('rtsp://')) {
      return res.redirect(cfg.customUrl);
    }

    let device = null;
    try {
      const snap = await fetchHikConnectDevices({ forceRefresh: false });
      device = snap.devices.find(d => d.deviceSerial === serial) || null;
    } catch {
      const snap = await getLastSnapshotFromDb();
      device = snap?.devices?.find(d => d.deviceSerial === serial) || null;
    }

    const rtspUrl = buildRtspUrl(cfg, device);
    if (!rtspUrl) {
      return res.status(400).json({ success: false, error: 'URL RTSP tidak lengkap (isi Verification Code / Password kamera dan IP/Host).' });
    }

    if (!isFfmpegAvailable()) {
      return res.status(503).json({
        success: false,
        error: 'FFmpeg tidak terpasang di server ini untuk transcode RTSP ke MJPEG. Gunakan URL HLS/go2rtc/MediaMTX atau pasang FFmpeg di server.'
      });
    }

    return streamRtspAsMjpeg(rtspUrl, req, res);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /admin/cctv/api/network-inventory — Return local IP, MAC, NVR, and NAT inventory
router.get('/admin/cctv/api/network-inventory', requireCctvAuth, async (req, res) => {
  try {
    const devices = await getNetworkInventory();
    return res.json({ success: true, devices });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /admin/cctv/api/network-inventory/save — Create or update an inventory device entry
router.post('/admin/cctv/api/network-inventory/save', requireCctvAuth, async (req, res) => {
  try {
    const result = await saveNetworkInventoryItem(req.body || {});
    return res.json({
      success: true,
      message: `Perangkat "${result.item.device}" (${result.item.project}) berhasil disimpan.`,
      item: result.item,
      devices: result.list
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// POST /admin/cctv/api/network-inventory/delete/:id — Delete an inventory device entry
router.post('/admin/cctv/api/network-inventory/delete/:id', requireCctvAuth, async (req, res) => {
  try {
    const devices = await deleteNetworkInventoryItem(req.params.id);
    return res.json({ success: true, message: 'Perangkat berhasil dihapus dari inventaris.', devices });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// POST /admin/cctv/api/network-inventory/probe — Probe all public NAT endpoints
router.post('/admin/cctv/api/network-inventory/probe', requireCctvAuth, async (req, res) => {
  try {
    const results = await probeAllNatEndpoints(4000);
    return res.json({ success: true, results });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
