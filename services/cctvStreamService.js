const { spawn, execFileSync } = require('child_process');
const db = require('../db');
const { encryptSecret, decryptSecret } = require('../utils/securityHelpers');

const SETTINGS_KEY = 'cctv_stream_configs';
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

async function saveStreamConfig({ serial, channelNo = 1, mode = 'auto_rtsp', rtspUsername = 'admin', rtspPassword = '', rtspHost = '', rtspPort = 554, streamType = '02', customUrl = '' }) {
  const cleanSerial = String(serial || '').trim();
  if (!cleanSerial) throw new Error('Serial perangkat wajib diisi.');

  const key = makeConfigKey(cleanSerial, channelNo);
  const all = await getAllStreamConfigsRaw();
  const prev = all[key] || {};

  const next = {
    serial: cleanSerial,
    channelNo: Number(channelNo) || 1,
    mode: mode === 'custom_url' ? 'custom_url' : 'auto_rtsp',
    rtspUsername: String(rtspUsername || 'admin').trim(),
    rtspPassword: (rtspPassword && String(rtspPassword).trim() !== '') ? String(rtspPassword).trim() : (prev.rtspPassword || ''),
    rtspHost: String(rtspHost || '').trim(),
    rtspPort: Number(rtspPort) || 554,
    streamType: streamType === '01' ? '01' : '02',
    customUrl: String(customUrl || '').trim(),
    updatedAt: new Date().toISOString()
  };

  all[key] = next;
  await saveAllStreamConfigsRaw(all);
  return sanitizeConfig(next);
}

function sanitizeConfig(cfg) {
  if (!cfg) return null;
  return {
    serial: cfg.serial,
    channelNo: cfg.channelNo,
    mode: cfg.mode,
    rtspUsername: cfg.rtspUsername,
    hasPassword: Boolean(cfg.rtspPassword),
    rtspHost: cfg.rtspHost,
    rtspPort: cfg.rtspPort,
    streamType: cfg.streamType,
    customUrl: cfg.customUrl,
    updatedAt: cfg.updatedAt
  };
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
 * Build RTSP URL for a Hikvision/EZVIZ camera or NVR channel.
 */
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
  makeConfigKey,
  saveStreamConfig,
  getSanitizedStreamConfigs,
  getStreamConfig,
  buildRtspUrl,
  streamRtspAsMjpeg
};
