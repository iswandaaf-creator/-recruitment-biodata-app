/**
 * CCTV Monitoring Routes (Hik-Connect Cloud Integration, WireGuard VPN & go2rtc Live Gateway)
 */
const express = require('express');
const { requireRoles, getSessionRole } = require('../middleware/auth');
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
  isGo2rtcAvailable,
  saveStreamConfig,
  saveNvrBulkChannels,
  deleteStreamConfig,
  getSanitizedStreamConfigs,
  getStreamConfig,
  buildRtspUrl,
  syncAllSavedStreamsToGo2rtc,
  streamRtspAsMjpeg
} = require('../services/cctvStreamService');
const {
  getNetworkInventory,
  saveNetworkInventoryItem,
  deleteNetworkInventoryItem,
  probeAllNatEndpoints
} = require('../services/networkInventoryService');
const {
  getWireGuardStatus,
  getClientConfig
} = require('../services/wireguardService');

const router = express.Router();

const CCTV_ALLOWED_ROLES = ['superadmin', 'admin', 'it', 'operasional', 'admin_operasional'];
// Accessible by Superadmin, Admin, IT, and Operasional
const requireCctvAuth = requireRoles(CCTV_ALLOWED_ROLES);
// Strict RBAC: WireGuard private keys may only be retrieved by Superadmin or IT
const requireWgConfigAdmin = requireRoles(['superadmin', 'it']);

// GET /admin/cctv/api/auth-check — Nginx auth_request endpoint for /admin/cctv/rtc/ (returns 200/401/403, never 302)
router.get('/admin/cctv/api/auth-check', (req, res) => {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  const role = getSessionRole(req);
  if (!CCTV_ALLOWED_ROLES.includes(role)) {
    return res.status(403).json({ ok: false, error: 'Forbidden' });
  }
  return res.status(200).json({ ok: true, role });
});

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

    const [streamConfigs, networkInventory, go2rtcAvailable, wgStatus] = await Promise.all([
      getSanitizedStreamConfigs(),
      getNetworkInventory(),
      isGo2rtcAvailable(),
      getWireGuardStatus()
    ]);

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
      go2rtcAvailable,
      wgStatus,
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
      go2rtcAvailable: false,
      wgStatus: { available: false, connectedCount: 0, totalCount: 5, peers: [] },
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
    const [configs, go2rtcAvailable] = await Promise.all([
      getSanitizedStreamConfigs(),
      isGo2rtcAvailable()
    ]);
    return res.json({ success: true, configs, ffmpegAvailable: isFfmpegAvailable(), go2rtcAvailable });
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

// POST /admin/cctv/api/nvr-setup — Save multiple RTSP channels for an NVR and sync to go2rtc
router.post('/admin/cctv/api/nvr-setup', requireCctvAuth, async (req, res) => {
  try {
    const result = await saveNvrBulkChannels(req.body || {});
    const configs = await getSanitizedStreamConfigs();
    return res.json({
      success: true,
      message: `${result.channels.length} channel live stream tersimpan (${result.go2rtcSynced} tersinkron ke go2rtc).`,
      result,
      configs
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// DELETE /admin/cctv/api/stream-config/:serial/:channel — Remove a saved stream config
router.delete('/admin/cctv/api/stream-config/:serial/:channel', requireCctvAuth, async (req, res) => {
  try {
    const out = await deleteStreamConfig(req.params.serial, req.params.channel);
    return res.json({ success: true, ...out });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// POST /admin/cctv/api/go2rtc/sync — Re-sync all saved streams into local go2rtc gateway
router.post('/admin/cctv/api/go2rtc/sync', requireCctvAuth, async (req, res) => {
  try {
    const result = await syncAllSavedStreamsToGo2rtc();
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /admin/cctv/api/wireguard/status — Return WireGuard peer handshake & tunnel status
router.get('/admin/cctv/api/wireguard/status', requireCctvAuth, async (req, res) => {
  try {
    const wgStatus = await getWireGuardStatus();
    return res.json({ success: true, wgStatus });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /admin/cctv/api/wireguard/client-config/:peerId — Superadmin/IT only: download/view Ruijie WG config
router.get('/admin/cctv/api/wireguard/client-config/:peerId', requireWgConfigAdmin, (req, res) => {
  try {
    const { peer, config } = getClientConfig(req.params.peerId);
    if (req.query.download === '1') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="kov_wg_${peer.id}.conf"`);
      return res.send(config);
    }
    return res.json({ success: true, peer, config });
  } catch (err) {
    return res.status(404).json({ success: false, error: err.message });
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
