const crypto = require('crypto');
const db = require('../db');
const { encryptSecret, decryptSecret } = require('../utils/securityHelpers');

const DEFAULT_API_HOST = 'api.hik-connect.com';
const DEFAULT_WEB_DOMAIN = 'isgp.hik-connect.com';

// Optional env seed (credentials are stored encrypted in system_settings once configured)
const SEED_ACCOUNT = process.env.HIK_CONNECT_ACCOUNT || '';
const SEED_PASSWORD = process.env.HIK_CONNECT_PASSWORD || '';

const HIK_HEADERS = {
  appId: 'HikConnect',
  appChannel: 'hikvision',
  clientType: '55',
  clientVersion: '4.14.1.0407',
  osVersion: '5.1.1',
  netType: 'WIFI',
  lang: 'en-US',
  featureCode: 'deadbeef'
};

// In-memory session & device cache
const sessionCache = {
  account: null,
  sessionId: null,
  rfSessionId: null,
  apiDomain: DEFAULT_API_HOST,
  webDomain: DEFAULT_WEB_DOMAIN,
  loginUser: null,
  expiresAt: 0
};

const deviceCache = {
  data: null,
  fetchedAt: 0
};

const DEVICE_CACHE_TTL_MS = 60 * 1000; // 60 seconds

/**
 * Normalize Indonesian/international phone number or email for Hik-Connect login.
 * Hik-Connect expects country code without '+' or '-' (e.g. +628562721889 -> 628562721889, 0856... -> 62856...).
 */
function normalizeHikAccount(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return trimmed; // email login

  let digits = trimmed.replace(/[\s\-()]/g, '');
  if (digits.startsWith('+')) {
    digits = digits.slice(1);
  }
  if (digits.startsWith('0')) {
    digits = '62' + digits.slice(1);
  }
  return digits;
}

function getSetting(key) {
  return new Promise((resolve) => {
    db.get('SELECT value FROM system_settings WHERE key = ?', [key], (err, row) => {
      if (err || !row || !row.value) return resolve('');
      resolve(row.value);
    });
  });
}

function setSetting(key, value) {
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
      [key, value],
      (err) => (err ? reject(err) : resolve())
    );
  });
}

/**
 * Retrieve Hik-Connect credentials from DB (encrypted) or seed defaults on first run.
 */
async function getHikConnectConfig() {
  let account = await getSetting('hik_connect_account');
  let encPass = await getSetting('hik_connect_password');

  if (!account && SEED_ACCOUNT) {
    account = normalizeHikAccount(SEED_ACCOUNT);
    await setSetting('hik_connect_account', account).catch(() => {});
  }
  if (!encPass && SEED_PASSWORD) {
    encPass = encryptSecret(SEED_PASSWORD);
    await setSetting('hik_connect_password', encPass).catch(() => {});
  }

  return {
    account: normalizeHikAccount(account),
    password: encPass ? decryptSecret(encPass) : ''
  };
}

/**
 * Save new Hik-Connect credentials (encrypted password) and invalidate caches.
 */
async function saveHikConnectConfig(account, password) {
  const normalized = normalizeHikAccount(account);
  if (!normalized) throw new Error('Akun Hik-Connect (Nomor HP / Email) wajib diisi.');

  await setSetting('hik_connect_account', normalized);
  if (password && password.trim() !== '') {
    await setSetting('hik_connect_password', encryptSecret(password.trim()));
  }

  sessionCache.sessionId = null;
  sessionCache.expiresAt = 0;
  deviceCache.data = null;
  deviceCache.fetchedAt = 0;

  return { account: normalized };
}

/**
 * Authenticate against Hik-Connect Cloud v3 API.
 */
async function loginHikConnect(account, password) {
  const normAccount = normalizeHikAccount(account);
  if (!normAccount || !password) {
    throw new Error('Kredensial Hik-Connect belum dikonfigurasi.');
  }

  const passwordMd5 = crypto.createHash('md5').update(password).digest('hex');
  const body = new URLSearchParams({
    account: normAccount,
    password: passwordMd5
  }).toString();

  const res = await fetch(`https://${DEFAULT_API_HOST}/v3/users/login/v2`, {
    method: 'POST',
    headers: {
      ...HIK_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });

  if (!res.ok) {
    throw new Error(`Hik-Connect login HTTP ${res.status}`);
  }

  const data = await res.json();
  if (!data || !data.meta || data.meta.code !== 200 || !data.loginSession?.sessionId) {
    const code = data?.meta?.code ?? 'UNKNOWN';
    const msg = data?.meta?.message || 'Login Hik-Connect gagal';
    throw new Error(`Hik-Connect error (${code}): ${msg}`);
  }

  const apiDomain = data.loginArea?.apiDomain || DEFAULT_API_HOST;
  const webDomain = data.loginArea?.webDomain || DEFAULT_WEB_DOMAIN;

  return {
    account: normAccount,
    sessionId: data.loginSession.sessionId,
    rfSessionId: data.loginSession.rfSessionId || null,
    apiDomain,
    webDomain,
    areaName: data.loginArea?.areaName || 'Indonesia',
    loginUser: data.loginUser || null,
    // Cache session for 12 hours (JWT exp is typically 24h)
    expiresAt: Date.now() + 12 * 60 * 60 * 1000
  };
}

async function getActiveSession(forceLogin = false) {
  if (!forceLogin && sessionCache.sessionId && Date.now() < sessionCache.expiresAt) {
    return sessionCache;
  }

  const cfg = await getHikConnectConfig();
  const sess = await loginHikConnect(cfg.account, cfg.password);
  Object.assign(sessionCache, sess);
  return sessionCache;
}

/**
 * Parse Hik-Connect comma-separated diskCapacity string (in MB) into total GB and per-disk list.
 */
function parseDiskCapacity(diskCapacityStr, diskHealthStr) {
  if (!diskCapacityStr) return { totalMB: 0, totalGB: 0, disks: [] };
  const caps = String(diskCapacityStr).split(',');
  const healths = String(diskHealthStr || '').split(',');
  const disks = [];
  let totalMB = 0;

  for (let i = 0; i < caps.length; i++) {
    const mb = Number(caps[i]);
    if (Number.isFinite(mb) && mb > 0) {
      totalMB += mb;
      disks.push({
        slot: i + 1,
        capacityMB: mb,
        capacityGB: Math.round((mb / 1024) * 10) / 10,
        healthCode: healths[i] !== undefined ? Number(healths[i]) : -1
      });
    }
  }

  return {
    totalMB,
    totalGB: Math.round((totalMB / 1024) * 10) / 10,
    disks
  };
}

/**
 * Map raw Hik-Connect pagelist payload into structured devices + channels.
 */
function mapPagelistPayload(rawDevices, rawResources, statusMap, connMap, switchMap) {
  const channelsBySerial = new Map();

  for (const r of rawResources) {
    const serial = r.deviceSerial || r.superDeviceSerial;
    if (!serial) continue;
    if (!channelsBySerial.has(serial)) channelsBySerial.set(serial, []);
    channelsBySerial.get(serial).push({
      resourceId: r.resourceId,
      name: r.resourceName || `Channel ${r.localIndex || 1}`,
      channelNo: Number(r.localIndex) || 1,
      resourceCategory: r.resourceCategory || 'Video',
      videoLevel: r.videoLevel ?? 0,
      globalState: r.globalState ?? 0,
      isShow: r.isShow ?? 1
    });
  }

  // Sort channels per device by channelNo
  for (const list of channelsBySerial.values()) {
    list.sort((a, b) => a.channelNo - b.channelNo);
  }

  return rawDevices.map((d) => {
    const serial = d.deviceSerial;
    const st = statusMap[serial] || {};
    const opt = st.optionals || {};
    const conn = connMap[serial] || {};
    const sw = switchMap[serial] || {};
    const disk = parseDiskCapacity(st.diskCapacity || opt.diskCapacity, st.diskHealth || opt.diskHealth);
    const channels = channelsBySerial.get(serial) || [];
    const isOnline = Number(d.status) === 1;

    return {
      deviceSerial: serial,
      fullSerial: d.fullSerial || serial,
      name: d.name || serial,
      deviceType: d.deviceType || '-',
      deviceCategory: d.deviceCategory || 'IPC',
      deviceSubCategory: d.deviceSubCategory || '',
      version: d.version || '-',
      status: isOnline ? 1 : 0,
      online: isOnline,
      offlineTime: d.offlineTime || null,
      channelNumber: Number(d.channelNumber) || channels.length || 1,
      mac: d.mac || '-',
      createdAt: d.userDeviceCreateTime || null,
      isHik: Boolean(d.hik),
      connection: {
        localIp: conn.localIp || null,
        wanIp: conn.wanIp || conn.netIp || opt.wanIp || null,
        localCmdPort: conn.localCmdPort || 0,
        localStreamPort: conn.localStreamPort || 0,
        netCmdPort: conn.netCmdPort || 0,
        netStreamPort: conn.netStreamPort || 0,
        upnp: Boolean(conn.upnp)
      },
      health: {
        isEncrypt: Number(st.isEncrypt) === 1,
        diskNum: Number(st.diskNum) || disk.disks.length,
        diskTotalGB: disk.totalGB,
        disks: disk.disks,
        storageFirstRecordTime: opt.StorageFirstRecordTime || null,
        timeZone: opt.timeZone || 'UTC+07:00',
        privacyStatus: Number(st.privacyStatus) === 1,
        upgradeAvailable: Number(st.upgradeAvailable) === 1,
        autoNightVision: opt.Auto_night_vision === '1'
      },
      switches: sw,
      channels
    };
  });
}

/**
 * Fetch all devices & channels from Hik-Connect Cloud.
 */
async function fetchHikConnectDevices({ forceRefresh = false } = {}) {
  if (!forceRefresh && deviceCache.data && Date.now() - deviceCache.fetchedAt < DEVICE_CACHE_TTL_MS) {
    return deviceCache.data;
  }

  let session = await getActiveSession(false);

  async function fetchAllPages(sess) {
    const deviceMap = new Map();
    const resourceMap = new Map();
    const statusMap = {};
    const connMap = {};
    const switchMap = {};

    let offset = 0;
    const limit = 50;
    const maxPages = 10;

    for (let page = 0; page < maxPages; page++) {
      const url = `https://${sess.apiDomain}/v3/userdevices/v1/resources/pagelist?groupId=-1&limit=${limit}&offset=${offset}&filter=TIME_PLAN,CONNECTION,STATUS,SWITCH,RESOURCE_INFO`;
      const res = await fetch(url, {
        headers: {
          ...HIK_HEADERS,
          sessionId: sess.sessionId
        }
      });

      if (res.status === 401) {
        const err = new Error('SESSION_EXPIRED');
        err.code = 'SESSION_EXPIRED';
        throw err;
      }
      if (!res.ok) {
        throw new Error(`Hik-Connect API HTTP ${res.status}`);
      }

      const json = await res.json();
      if (json?.meta?.code === 10002 || json?.meta?.code === 10001) {
        const err = new Error('SESSION_EXPIRED');
        err.code = 'SESSION_EXPIRED';
        throw err;
      }
      if (json?.meta?.code !== 200) {
        throw new Error(`Hik-Connect pagelist error (${json?.meta?.code}): ${json?.meta?.message || 'Unknown'}`);
      }

      const devs = Array.isArray(json.deviceInfos) ? json.deviceInfos : [];
      const resources = Array.isArray(json.resourceInfos) ? json.resourceInfos : [];

      let addedNew = 0;
      for (const d of devs) {
        if (d.deviceSerial && !deviceMap.has(d.deviceSerial)) {
          deviceMap.set(d.deviceSerial, d);
          addedNew++;
        }
      }
      for (const r of resources) {
        if (r.resourceId && !resourceMap.has(r.resourceId)) {
          resourceMap.set(r.resourceId, r);
          addedNew++;
        }
      }

      Object.assign(statusMap, json.STATUS || {});
      Object.assign(connMap, json.CONNECTION || {});
      Object.assign(switchMap, json.SWITCH || {});

      if (!json.page?.hasNext || resources.length < limit || addedNew === 0) {
        break;
      }
      offset += limit;
    }

    return mapPagelistPayload(
      Array.from(deviceMap.values()),
      Array.from(resourceMap.values()),
      statusMap,
      connMap,
      switchMap
    );
  }

  let devices;
  try {
    devices = await fetchAllPages(session);
  } catch (err) {
    if (err.code === 'SESSION_EXPIRED') {
      session = await getActiveSession(true);
      devices = await fetchAllPages(session);
    } else {
      throw err;
    }
  }

  const totalChannels = devices.reduce((sum, d) => sum + (d.channels.length || d.channelNumber || 1), 0);
  const onlineCount = devices.filter((d) => d.online).length;
  const offlineCount = devices.length - onlineCount;
  const encryptedCount = devices.filter((d) => d.health.isEncrypt).length;
  const totalStorageGB = Math.round(devices.reduce((sum, d) => sum + d.health.diskTotalGB, 0) * 10) / 10;

  const payload = {
    account: session.account,
    username: session.loginUser?.username || session.account,
    areaName: session.areaName || 'Indonesia',
    webDomain: session.webDomain || DEFAULT_WEB_DOMAIN,
    apiDomain: session.apiDomain || DEFAULT_API_HOST,
    syncedAt: new Date().toISOString(),
    summary: {
      totalDevices: devices.length,
      onlineDevices: onlineCount,
      offlineDevices: offlineCount,
      totalChannels,
      encryptedDevices: encryptedCount,
      totalStorageGB
    },
    devices
  };

  deviceCache.data = payload;
  deviceCache.fetchedAt = Date.now();

  // Persist last snapshot in DB for offline fallback
  setSetting('hik_connect_last_snapshot', JSON.stringify(payload)).catch(() => {});

  return payload;
}

/**
 * Fetch camera detail (videoQualityInfos) for a specific device & channel.
 */
async function fetchCameraDetail(deviceSerial, channelNo = 1) {
  let session = await getActiveSession(false);
  const url = `https://${session.apiDomain}/v3/userdevices/v1/cameras/info?deviceSerial=${encodeURIComponent(deviceSerial)}&channelNo=${encodeURIComponent(channelNo)}`;

  let res = await fetch(url, {
    headers: { ...HIK_HEADERS, sessionId: session.sessionId }
  });

  if (res.status === 401) {
    session = await getActiveSession(true);
    res = await fetch(
      `https://${session.apiDomain}/v3/userdevices/v1/cameras/info?deviceSerial=${encodeURIComponent(deviceSerial)}&channelNo=${encodeURIComponent(channelNo)}`,
      { headers: { ...HIK_HEADERS, sessionId: session.sessionId } }
    );
  }

  if (!res.ok) {
    throw new Error(`Camera info HTTP ${res.status}`);
  }
  const data = await res.json();
  return Array.isArray(data.cameraInfos) ? data.cameraInfos[0] || null : null;
}

/**
 * Get cached snapshot from DB if live sync hasn't run yet or fails.
 */
async function getLastSnapshotFromDb() {
  const raw = await getSetting('hik_connect_last_snapshot');
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

module.exports = {
  normalizeHikAccount,
  parseDiskCapacity,
  mapPagelistPayload,
  getHikConnectConfig,
  saveHikConnectConfig,
  loginHikConnect,
  fetchHikConnectDevices,
  fetchCameraDetail,
  getLastSnapshotFromDb
};
