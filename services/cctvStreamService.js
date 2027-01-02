const { spawn, execFileSync } = require('child_process');
const db = require('../db');
const { encryptSecret, decryptSecret, assertSafeDeviceHost } = require('../utils/securityHelpers');

const SETTINGS_KEY = 'cctv_stream_configs';
const GO2RTC_API_BASE = (process.env.GO2RTC_API_URL || 'http://127.0.0.1:1984').replace(/\/+$/, '');
const GO2RTC_PUBLIC_PREFIX = '/admin/cctv/rtc';

let ffmpegCached = null;

function isFfmpegAvailable() {
  if (ffmpegCached !== null) return ffmpegCached;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 3000 });
    ffmpegCached = true;
  } catch {
    ffmpegCached = false;
  }
  return ffmpegCached;
}

function getAllStreamConfigsRaw() {
  return new Promise((resolve) => {
    db.get('SELECT value FROM system_settings WHERE key = ?', [SETTINGS_KEY], (err, row) => {
      if (err || !row || !row.value) return resolve({});
      try {
        const plain = decryptSecret(row.value);
        const parsed = JSON.parse(plain);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        resolve({});
      }
    });
  });
}

function saveAllStreamConfigsRaw(map) {
  return new Promise((resolve, reject) => {
    const encrypted = encryptSecret(JSON.stringify(map || {}));
    db.run(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
      [SETTINGS_KEY, encrypted],
      (err) => (err ? reject(err) : resolve())
    );
  });
}

function makeConfigKey(serial, channelNo = 1) {
  return `${String(serial || '').trim()}_${Number(channelNo) || 1}`;
}

function makeGo2rtcStreamName(serial, channelNo = 1) {
  const slug = String(serial || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'cam';
  return `kov_${slug}_ch${Number(channelNo) || 1}`;
}

function buildGo2rtcUrls(streamName) {
  const encoded = encodeURIComponent(streamName);
  return {
    streamName,
    webrtcUrl: `${GO2RTC_PUBLIC_PREFIX}/stream.html?src=${encoded}`,
    hlsUrl: `${GO2RTC_PUBLIC_PREFIX}/api/stream.m3u8?src=${encoded}`,
    mp4Url: `${GO2RTC_PUBLIC_PREFIX}/api/stream.mp4?src=${encoded}`,
    wsUrl: `${GO2RTC_PUBLIC_PREFIX}/api/ws?src=${encoded}`,
    frameUrl: `${GO2RTC_PUBLIC_PREFIX}/api/frame.jpeg?src=${encoded}`
  };
}

async function isGo2rtcAvailable() {
  try {
    const res = await fetch(`${GO2RTC_API_BASE}/api`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function getGo2rtcActiveStreams() {
  try {
    const res = await fetch(`${GO2RTC_API_BASE}/api/streams`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return {};
    return await res.json();
  } catch {
    return {};
  }
}

async function syncStreamToGo2rtc(streamName, rtspUrl) {
  if (!streamName || !rtspUrl) return { synced: false, error: 'Stream/RTSP kosong.' };
  try {
    const url = `${GO2RTC_API_BASE}/api/streams?name=${encodeURIComponent(streamName)}&src=${encodeURIComponent(rtspUrl)}`;
    const res = await fetch(url, { method: 'PUT', signal: AbortSignal.timeout(2500) });
    return { synced: res.ok, status: res.status };
  } catch (err) {
    return { synced: false, error: err.message };
  }
}

async function removeStreamFromGo2rtc(streamName) {
  if (!streamName) return false;
  try {
    const url = `${GO2RTC_API_BASE}/api/streams?src=${encodeURIComponent(streamName)}`;
    const res = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

function buildRtspUrl(cfg, device) {
  if (!cfg) return '';
  if (cfg.mode === 'custom_url' && cfg.customUrl && cfg.customUrl.startsWith('rtsp://')) {
    return cfg.customUrl;
  }
  const host = cfg.rtspHost || device?.connection?.localIp || device?.connection?.wanIp || '';
  if (!host || !cfg.rtspPassword) return '';
  const user = encodeURIComponent(cfg.rtspUsername || 'admin');
  const pass = encodeURIComponent(cfg.rtspPassword);
  const port = Number(cfg.rtspPort) || 554;
  const ch = Number(cfg.channelNo) || 1;
  const st = cfg.streamType === '01' ? '01' : '02';
  return `rtsp://${user}:${pass}@${host}:${port}/Streaming/channels/${ch}${st}`;
}

async function syncConfigEntryToGo2rtc(cfg, device = null) {
  if (!cfg) return { synced: false };
  const rtspUrl = buildRtspUrl(cfg, device);
  if (!rtspUrl || !rtspUrl.startsWith('rtsp://')) return { synced: false };
  const streamName = makeGo2rtcStreamName(cfg.serial, cfg.channelNo);
  return syncStreamToGo2rtc(streamName, rtspUrl);
}

async function syncAllSavedStreamsToGo2rtc() {
  const available = await isGo2rtcAvailable();
  if (!available) return { available: false, count: 0 };
  const all = await getAllStreamConfigsRaw();
  let count = 0;
  for (const cfg of Object.values(all)) {
    const res = await syncConfigEntryToGo2rtc(cfg);
    if (res.synced) count++;
  }
  return { available: true, count };
}

function sanitizeConfig(cfg) {
  if (!cfg) return null;
  const streamName = makeGo2rtcStreamName(cfg.serial, cfg.channelNo);
  const hasRtsp = (cfg.mode === 'auto_rtsp' && Boolean(cfg.rtspPassword) && Boolean(cfg.rtspHost)) ||
    (cfg.mode === 'custom_url' && String(cfg.customUrl || '').startsWith('rtsp://'));
  return {
    serial: cfg.serial,
    label: cfg.label || '',
    channelNo: cfg.channelNo,
    mode: cfg.mode,
    rtspUsername: cfg.rtspUsername,
    hasPassword: Boolean(cfg.rtspPassword),
    rtspHost: cfg.rtspHost,
    rtspPort: cfg.rtspPort,
    streamType: cfg.streamType,
    customUrl: cfg.customUrl,
    go2rtcName: hasRtsp ? streamName : '',
    playerUrls: hasRtsp ? buildGo2rtcUrls(streamName) : null,
    updatedAt: cfg.updatedAt
  };
}

async function saveStreamConfig({ serial, label = '', channelNo = 1, mode = 'auto_rtsp', rtspUsername = 'admin', rtspPassword = '', rtspHost = '', rtspPort = 554, streamType = '02', customUrl = '' }) {
  const cleanSerial = String(serial || '').trim();
  if (!cleanSerial) throw new Error('Serial perangkat wajib diisi.');

  const cleanHost = String(rtspHost || '').trim();
  if (cleanHost) {
    assertSafeDeviceHost(cleanHost);
  }

  const key = makeConfigKey(cleanSerial, channelNo);
  const all = await getAllStreamConfigsRaw();
  const prev = all[key] || {};

  const next = {
    serial: cleanSerial,
    label: String(label || prev.label || '').trim(),
    channelNo: Number(channelNo) || 1,
    mode: mode === 'custom_url' ? 'custom_url' : 'auto_rtsp',
    rtspUsername: String(rtspUsername || 'admin').trim(),
    rtspPassword: (rtspPassword && String(rtspPassword).trim() !== '') ? String(rtspPassword).trim() : (prev.rtspPassword || ''),
    rtspHost: cleanHost,
    rtspPort: Number(rtspPort) || 554,
    streamType: streamType === '01' ? '01' : '02',
    customUrl: String(customUrl || '').trim(),
    updatedAt: new Date().toISOString()
  };

  all[key] = next;
  await saveAllStreamConfigsRaw(all);
  await syncConfigEntryToGo2rtc(next).catch(() => {});
  return sanitizeConfig(next);
}

/**
 * Parse channel list/range input (e.g. "1-4", "1,2,5", or [1,2,3]) into sorted unique channel numbers (1..64).
 */
function parseChannelSpec(input) {
  if (Array.isArray(input)) {
    const nums = input.map((n) => parseInt(n, 10)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 64);
    return Array.from(new Set(nums)).sort((a, b) => a - b).slice(0, 32);
  }
  const str = String(input || '1').trim();
  const set = new Set();
  for (const part of str.split(',')) {
    const seg = part.trim();
    const range = seg.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const a = Math.max(1, parseInt(range[1], 10));
      const b = Math.min(64, parseInt(range[2], 10));
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
        set.add(i);
        if (set.size >= 32) break;
      }
    } else if (/^\d+$/.test(seg)) {
      const n = parseInt(seg, 10);
      if (n >= 1 && n <= 64) set.add(n);
    }
    if (set.size >= 32) break;
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Bulk save RTSP configurations for multiple NVR channels and register them in go2rtc.
 */
async function saveNvrBulkChannels({ serial, label = '', host = '', port = 554, username = 'admin', password = '', streamType = '02', channels = '1-4' }) {
  const cleanSerial = String(serial || '').trim();
  const cleanHost = String(host || '').trim();
  if (!cleanSerial) throw new Error('ID / Serial NVR wajib diisi.');
  if (!cleanHost) throw new Error('IP / Host NVR wajib diisi.');
  assertSafeDeviceHost(cleanHost);

  const numPort = parseInt(port, 10);
  if (!Number.isInteger(numPort) || numPort < 1 || numPort > 65535) {
    throw new Error('Port RTSP tidak valid (1 - 65535).');
  }

  const channelList = parseChannelSpec(channels);
  if (!channelList.length) {
    throw new Error('Pilih minimal 1 channel (contoh: 1-4 atau 1,2,3).');
  }

  const all = await getAllStreamConfigsRaw();
  // Reuse password from any previously saved channel of the same NVR if omitted on update
  const existingForNvr = Object.values(all).find((c) => c.serial === cleanSerial && c.rtspPassword);
  const effectivePass = String(password || '').trim() || (existingForNvr ? existingForNvr.rtspPassword : '');
  if (!effectivePass) {
    throw new Error('Password / Verification Code NVR wajib diisi pada pengaturan awal.');
  }

  const savedConfigs = [];
  const go2rtcAvailable = await isGo2rtcAvailable();
  let go2rtcSynced = 0;

  for (const ch of channelList) {
    const key = makeConfigKey(cleanSerial, ch);
    const next = {
      serial: cleanSerial,
      label: String(label || '').trim(),
      channelNo: ch,
      mode: 'auto_rtsp',
      rtspUsername: String(username || 'admin').trim(),
      rtspPassword: effectivePass,
      rtspHost: cleanHost,
      rtspPort: numPort,
      streamType: streamType === '01' ? '01' : '02',
      customUrl: '',
      updatedAt: new Date().toISOString()
    };
    all[key] = next;
    savedConfigs.push(sanitizeConfig(next));
    if (go2rtcAvailable) {
      const syncRes = await syncConfigEntryToGo2rtc(next).catch(() => ({ synced: false }));
      if (syncRes.synced) go2rtcSynced++;
    }
  }

  await saveAllStreamConfigsRaw(all);
  return {
    serial: cleanSerial,
    channels: channelList,
    configs: savedConfigs,
    go2rtcAvailable,
    go2rtcSynced
  };
}

async function deleteStreamConfig(serial, channelNo = 1) {
  const cleanSerial = String(serial || '').trim();
  const ch = Number(channelNo) || 1;
  const key = makeConfigKey(cleanSerial, ch);
  const all = await getAllStreamConfigsRaw();
  if (!all[key]) return { deleted: false };
  delete all[key];
  await saveAllStreamConfigsRaw(all);
  await removeStreamFromGo2rtc(makeGo2rtcStreamName(cleanSerial, ch)).catch(() => {});
  return { deleted: true, key };
}

async function getSanitizedStreamConfigs() {
  const all = await getAllStreamConfigsRaw();
  const out = {};
  for (const [k, v] of Object.entries(all)) {
    out[k] = sanitizeConfig(v);
  }
  return out;
}

async function getStreamConfig(serial, channelNo = 1) {
  const all = await getAllStreamConfigsRaw();
  return all[makeConfigKey(serial, channelNo)] || null;
}

/**
 * Transcode RTSP stream to MJPEG over HTTP multipart/x-mixed-replace using ffmpeg.
 */
function streamRtspAsMjpeg(rtspUrl, req, res) {
  const boundary = 'ffmpegmjpegboundary';
  res.writeHead(200, {
    'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Pragma: 'no-cache',
    Connection: 'close'
  });

  const ff = spawn('ffmpeg', [
    '-rtsp_transport', 'tcp',
    '-stimeout', '8000000',
    '-i', rtspUrl,
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-q:v', '6',
    '-r', '8',
    '-vf', 'scale=960:-1',
    'pipe:1'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let buf = Buffer.alloc(0);
  const SOI = Buffer.from([0xff, 0xd8]);
  const EOI = Buffer.from([0xff, 0xd9]);

  ff.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const start = buf.indexOf(SOI);
      if (start === -1) {
        buf = Buffer.alloc(0);
        break;
      }
      const end = buf.indexOf(EOI, start + 2);
      if (end === -1) {
        if (start > 0) buf = buf.subarray(start);
        break;
      }
      const frame = buf.subarray(start, end + 2);
      buf = buf.subarray(end + 2);
      if (!res.writableEnded) {
        res.write(`--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
        res.write(frame);
        res.write('\r\n');
      }
    }
  });

  ff.on('error', () => {
    if (!res.writableEnded) res.end();
  });

  ff.on('close', () => {
    if (!res.writableEnded) res.end();
  });

  req.on('close', () => {
    if (!ff.killed) ff.kill('SIGKILL');
  });
}

module.exports = {
  isFfmpegAvailable,
  isGo2rtcAvailable,
  getGo2rtcActiveStreams,
  makeConfigKey,
  makeGo2rtcStreamName,
  buildGo2rtcUrls,
  parseChannelSpec,
  saveStreamConfig,
  saveNvrBulkChannels,
  deleteStreamConfig,
  getSanitizedStreamConfigs,
  getStreamConfig,
  buildRtspUrl,
  syncStreamToGo2rtc,
  syncAllSavedStreamsToGo2rtc,
  streamRtspAsMjpeg
};
