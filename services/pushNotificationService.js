/**
 * Self-Hosted Multi-Channel Push Notification Service
 * Delivers notifications directly to KOV's own app & PWA without third-party apps:
 * - Android Native APK: Direct FCM HTTP v1 API (OAuth 2.0 Service Account)
 * - iOS Native IPA (signed): Direct APNs HTTP/2 API (.p8 ES256 JWT)
 * - iOS Safari PWA / Desktop Web: W3C Web Push (VAPID RFC 8292 + aes128gcm RFC 8291)
 * - Expo Push API fallback if ExponentPushToken[...] tokens exist
 */
const fs = require('fs');
const http = require('http');
const https = require('https');
const http2 = require('http2');
const crypto = require('crypto');
const db = require('../db');
const { encryptSecret, decryptSecret } = require('../utils/securityHelpers');

const VAPID_SETTINGS_KEY = 'web_push_vapid_keys';
const FCM_SETTINGS_KEY = 'fcm_service_account_json';
const MAX_PUSH_PAYLOAD_BYTES = 3800; // Leave headroom under 4096-byte APNs/FCM/WebPush ceiling
const APNS_JWT_TTL_MS = 40 * 60 * 1000; // Refresh every 40 min (Apple requires 20-60 min window)

let cachedApnsJwt = { token: '', issuedAtMs: 0, cacheKey: '' };
let cachedFcmAuth = { accessToken: '', expiresAtMs: 0, cacheKey: '' };
let cachedVapid = null;

function ensurePushTables() {
  db.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS mobile_push_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      push_token TEXT NOT NULL UNIQUE,
      platform TEXT DEFAULT '',
      token_type TEXT DEFAULT 'auto',
      app_env TEXT DEFAULT 'production',
      app_version TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_mobile_push_user ON mobile_push_tokens(user_id);

    CREATE TABLE IF NOT EXISTS web_push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_web_push_user ON web_push_subscriptions(user_id);

    CREATE TABLE IF NOT EXISTS push_delivery_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL,
      user_id INTEGER DEFAULT NULL,
      target_preview TEXT DEFAULT '',
      title TEXT DEFAULT '',
      priority TEXT DEFAULT 'normal',
      status TEXT NOT NULL,
      http_status INTEGER DEFAULT NULL,
      error_code TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_push_logs_created ON push_delivery_logs(created_at DESC);
  `);

  // Safe schema evolution for pre-existing tables
  try { db.sqlite.exec("ALTER TABLE mobile_push_tokens ADD COLUMN token_type TEXT DEFAULT 'auto';"); } catch {}
  try { db.sqlite.exec("ALTER TABLE mobile_push_tokens ADD COLUMN app_env TEXT DEFAULT 'production';"); } catch {}
  try { db.sqlite.exec("ALTER TABLE mobile_push_tokens ADD COLUMN app_version TEXT DEFAULT '';"); } catch {}
  try { db.sqlite.exec("ALTER TABLE web_push_subscriptions ADD COLUMN app_scope TEXT DEFAULT 'mobile';"); } catch {}
}

ensurePushTables();

function b64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64url');
}

function b64UrlDecode(str) {
  return Buffer.from(String(str || '').trim(), 'base64url');
}

function maskTarget(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const tail = u.pathname.slice(-8);
      return `${u.host}/...${tail}`;
    } catch {
      return s.slice(0, 32);
    }
  }
  if (s.length <= 14) return s;
  return `${s.slice(0, 8)}...${s.slice(-6)}`;
}

function inferTokenType(token, platform = '', explicitType = '') {
  const t = String(token || '').trim();
  const expType = String(explicitType || '').toLowerCase().trim();
  if (/^ExponentPushToken\[|^ExpoPushToken\[/.test(t)) return 'expo';
  if (expType === 'apns' || expType === 'fcm' || expType === 'expo') return expType;
  const plat = String(platform || '').toLowerCase().trim();
  if (plat === 'ios') return 'apns';
  return 'fcm';
}

function normalizePriority(priority) {
  const p = String(priority || 'normal').toLowerCase().trim();
  if (p === 'high' || p === 'urgent' || p === 'critical') return 'high';
  if (p === 'low' || p === 'silent') return p;
  return 'normal';
}

function truncateTextBytes(str, maxBytes) {
  const s = String(str || '');
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  let out = s;
  while (out.length > 0 && Buffer.byteLength(out + '...', 'utf8') > maxBytes) {
    out = out.slice(0, -Math.max(1, Math.floor((Buffer.byteLength(out, 'utf8') - maxBytes) / 2)));
  }
  return `${out}...`;
}

function stringifyDataMap(data = {}) {
  const out = {};
  if (!data || typeof data !== 'object') return out;
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue;
    out[String(k)] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return out;
}

function recordDeliveryLog({ channel, userId = null, target = '', title = '', priority = 'normal', status, httpStatus = null, errorCode = '' }) {
  try {
    db.sqlite.prepare(
      `INSERT INTO push_delivery_logs (channel, user_id, target_preview, title, priority, status, http_status, error_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      String(channel || ''),
      Number.isFinite(Number(userId)) ? Number(userId) : null,
      maskTarget(target),
      String(title || '').slice(0, 140),
      String(priority || 'normal'),
      String(status || 'unknown'),
      Number.isFinite(Number(httpStatus)) ? Number(httpStatus) : null,
      String(errorCode || '').slice(0, 160)
    );
  } catch {
    // Logging must never break notification flow
  }
}

function pruneMobilePushToken(token) {
  try {
    db.sqlite.prepare('DELETE FROM mobile_push_tokens WHERE push_token = ?').run(String(token || ''));
  } catch {}
}

function pruneWebPushSubscription(endpoint) {
  try {
    db.sqlite.prepare('DELETE FROM web_push_subscriptions WHERE endpoint = ?').run(String(endpoint || ''));
  } catch {}
}

function unregisterPushForUser(user, { push_token = '', endpoint = '' } = {}) {
  if (!user || !user.id) return { removed: 0 };
  let removed = 0;
  const tok = String(push_token || '').trim();
  const ep = String(endpoint || '').trim();
  if (tok) {
    removed += db.sqlite.prepare('DELETE FROM mobile_push_tokens WHERE user_id = ? AND push_token = ?').run(user.id, tok).changes || 0;
  }
  if (ep) {
    removed += db.sqlite.prepare('DELETE FROM web_push_subscriptions WHERE user_id = ? AND endpoint = ?').run(user.id, ep).changes || 0;
  }
  return { removed };
}

/**
 * Register or refresh a native FCM/APNs/Expo device push token for an authenticated user.
 */
function registerPushToken(user, { push_token, platform = '', token_type = '', app_env = 'production', app_version = '' } = {}) {
  const token = String(push_token || '').trim();
  if (!user || !user.id || !token) {
    throw new Error('User dan push_token wajib diisi.');
  }
  const cleanPlatform = String(platform || '').toLowerCase().trim();
  const resolvedType = inferTokenType(token, cleanPlatform, token_type);
  const cleanEnv = String(app_env || 'production').toLowerCase() === 'sandbox' ? 'sandbox' : 'production';
  const cleanVer = String(app_version || '').trim().slice(0, 32);

  db.sqlite.prepare(
    `INSERT INTO mobile_push_tokens (user_id, username, push_token, platform, token_type, app_env, app_version, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(push_token) DO UPDATE SET
       user_id = excluded.user_id,
       username = excluded.username,
       platform = excluded.platform,
       token_type = excluded.token_type,
       app_env = excluded.app_env,
       app_version = excluded.app_version,
       updated_at = CURRENT_TIMESTAMP`
  ).run(user.id, String(user.username || ''), token, cleanPlatform, resolvedType, cleanEnv, cleanVer);

  return {
    user_id: user.id,
    push_token: token,
    platform: cleanPlatform,
    token_type: resolvedType,
    app_env: cleanEnv
  };
}

/**
 * Register or update a W3C Web Push (VAPID) subscription for Safari iOS PWA / Web browsers.
 */
function registerWebPushSubscription(user, subscription = {}, userAgent = '', appScope = 'mobile') {
  if (!user || !user.id) {
    throw new Error('User wajib terautentikasi.');
  }
  const endpoint = String(subscription.endpoint || '').trim();
  const p256dh = String(subscription.keys?.p256dh || '').trim();
  const auth = String(subscription.keys?.auth || '').trim();
  const cleanScope = String(appScope || '').toLowerCase().trim() === 'portal' ? 'portal' : 'mobile';
  if (!endpoint || !/^https:\/\//i.test(endpoint) || !p256dh || !auth) {
    throw new Error('Subscription Web Push tidak lengkap (endpoint https, p256dh, auth wajib diisi).');
  }
  db.sqlite.prepare(
    `INSERT INTO web_push_subscriptions (user_id, username, endpoint, p256dh, auth, user_agent, app_scope, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(endpoint) DO UPDATE SET
       user_id = excluded.user_id,
       username = excluded.username,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       user_agent = excluded.user_agent,
       app_scope = excluded.app_scope,
       updated_at = CURRENT_TIMESTAMP`
  ).run(user.id, String(user.username || ''), endpoint, p256dh, auth, String(userAgent || '').slice(0, 200), cleanScope);

  return { user_id: user.id, endpoint: maskTarget(endpoint), app_scope: cleanScope };
}

// =============================================================================
// W3C Web Push (VAPID RFC 8292 + aes128gcm RFC 8291) — Zero External Packages
// =============================================================================

function getOrCreateVapidKeys() {
  const envPub = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(process.env.VAPID_SUBJECT || 'mailto:it@kovgroups.com').trim();
  if (envPub && envPriv) {
    const privateKeyPem = envPriv.includes('BEGIN ') ? envPriv.replace(/\\n/g, '\n') : null;
    return { publicKey: envPub, privateKeyPem, privateKeyRaw: privateKeyPem ? null : envPriv, subject };
  }
  if (cachedVapid) return cachedVapid;

  try {
    const row = db.sqlite.prepare('SELECT value FROM system_settings WHERE key = ?').get(VAPID_SETTINGS_KEY);
    if (row && row.value) {
      const parsed = JSON.parse(row.value);
      if (parsed.publicKey && parsed.privateKeyPem) {
        cachedVapid = { ...parsed, subject };
        return cachedVapid;
      }
    }
  } catch {}

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const uncompressedPub = Buffer.concat([
    Buffer.from([0x04]),
    b64UrlDecode(pubJwk.x),
    b64UrlDecode(pubJwk.y)
  ]);
  const publicKeyB64Url = b64UrlEncode(uncompressedPub);
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const generated = { publicKey: publicKeyB64Url, privateKeyPem, subject };

  try {
    db.sqlite.prepare(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
    ).run(VAPID_SETTINGS_KEY, JSON.stringify({ publicKey: publicKeyB64Url, privateKeyPem }));
  } catch {}

  cachedVapid = generated;
  return generated;
}

function getVapidPublicKey() {
  return getOrCreateVapidKeys().publicKey;
}

function buildVapidAuthHeader(endpoint, vapidKeys = getOrCreateVapidKeys()) {
  const origin = new URL(endpoint).origin;
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64UrlEncode(JSON.stringify({
    aud: origin,
    exp: nowSec + 12 * 3600,
    sub: vapidKeys.subject || 'mailto:it@kovgroups.com'
  }));
  const signingInput = `${header}.${payload}`;
  const keyObj = vapidKeys.privateKeyPem
    ? crypto.createPrivateKey(vapidKeys.privateKeyPem)
    : crypto.createPrivateKey({
        key: {
          kty: 'EC',
          crv: 'P-256',
          d: vapidKeys.privateKeyRaw,
          x: b64UrlEncode(b64UrlDecode(vapidKeys.publicKey).subarray(1, 33)),
          y: b64UrlEncode(b64UrlDecode(vapidKeys.publicKey).subarray(33, 65))
        },
        format: 'jwk'
      });
  const sig = crypto.sign('sha256', Buffer.from(signingInput), { key: keyObj, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${signingInput}.${b64UrlEncode(sig)}, k=${vapidKeys.publicKey}`;
}

/**
 * Encrypt a Web Push payload per RFC 8291 (aes128gcm content encoding).
 */
function encryptWebPushPayload(plaintext, p256dhBase64Url, authBase64Url) {
  const uaPublic = b64UrlDecode(p256dhBase64Url);
  const authSecret = b64UrlDecode(authBase64Url);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Kunci publik p256dh subscriber tidak valid.');
  }
  if (authSecret.length !== 16) {
    throw new Error('Auth secret subscriber harus 16 byte.');
  }

  const serverEcdh = crypto.createECDH('prime256v1');
  serverEcdh.generateKeys();
  const asPublic = serverEcdh.getPublicKey();
  const sharedSecret = serverEcdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12));

  const plainBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const padded = Buffer.concat([plainBuf, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(4096, 0);
  const idLenBuf = Buffer.from([asPublic.length]);
  return Buffer.concat([salt, rsBuf, idLenBuf, asPublic, encrypted]);
}

function sendHttpsRequest(targetUrl, { method = 'POST', headers = {}, body = null, timeoutMs = 10000 } = {}) {
  const parsed = new URL(targetUrl);
  const client = parsed.protocol === 'http:' ? http : https;
  return new Promise((resolve) => {
    const req = client.request(
      parsed,
      { method, family: 4, timeout: timeoutMs, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Request timeout')));
    req.on('error', (err) => resolve({ status: 0, error: err?.message || 'Network error', body: '' }));
    if (body) req.write(body);
    req.end();
  });
}

async function sendWebPushMessage(subRow, msg) {
  const prio = normalizePriority(msg.priority);
  const resolvedUrl = (subRow.app_scope === 'portal' && msg.webUrl)
    ? String(msg.webUrl)
    : String(msg.url || '/absen-app/');
  const payloadObj = {
    title: String(msg.title || 'Internal KOV').slice(0, 140),
    body: truncateTextBytes(msg.body || '', 1800),
    url: resolvedUrl,
    tag: String(msg.tag || msg.channelId || 'kov-notif'),
    priority: prio,
    data: msg.data || {}
  };
  const encrypted = encryptWebPushPayload(JSON.stringify(payloadObj), subRow.p256dh, subRow.auth);
  const authHeader = buildVapidAuthHeader(subRow.endpoint);

  const res = await sendHttpsRequest(subRow.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(encrypted.length),
      TTL: '86400',
      Urgency: prio === 'high' || prio === 'normal' ? 'high' : 'low'
    },
    body: encrypted
  });

  if (res.status >= 200 && res.status < 300) {
    recordDeliveryLog({
      channel: 'webpush',
      userId: subRow.user_id,
      target: subRow.endpoint,
      title: payloadObj.title,
      priority: prio,
      status: 'sent',
      httpStatus: res.status
    });
    return { status: 'sent' };
  }

  if (res.status === 404 || res.status === 410) {
    pruneWebPushSubscription(subRow.endpoint);
    recordDeliveryLog({
      channel: 'webpush',
      userId: subRow.user_id,
      target: subRow.endpoint,
      title: payloadObj.title,
      priority: prio,
      status: 'pruned',
      httpStatus: res.status,
      errorCode: 'SUBSCRIPTION_GONE'
    });
    return { status: 'pruned' };
  }

  recordDeliveryLog({
    channel: 'webpush',
    userId: subRow.user_id,
    target: subRow.endpoint,
    title: payloadObj.title,
    priority: prio,
    status: 'failed',
    httpStatus: res.status,
    errorCode: res.error || res.body.slice(0, 120)
  });
  return { status: 'failed' };
}

// =============================================================================
// Direct FCM HTTP v1 API (Android Native APK — Free & Self-Hosted)
// =============================================================================

function parseAndValidateFirebaseServiceAccount(rawInput) {
  let obj = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      throw new Error('JSON Firebase Service Account wajib diisi.');
    }
    const decoded = trimmed.startsWith('{') ? trimmed : Buffer.from(trimmed, 'base64').toString('utf8');
    try {
      obj = JSON.parse(decoded);
    } catch {
      throw new Error('Format JSON Firebase Service Account tidak valid.');
    }
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('Payload Service Account harus berupa objek JSON.');
  }
  const projectId = String(obj.project_id || '').trim();
  const clientEmail = String(obj.client_email || '').trim();
  const privateKey = String(obj.private_key || '').replace(/\\n/g, '\n').trim();
  const tokenUri = String(obj.token_uri || 'https://oauth2.googleapis.com/token').trim();

  if (!projectId || !clientEmail.includes('@') || !privateKey.includes('PRIVATE KEY')) {
    throw new Error('JSON Service Account wajib memiliki project_id, client_email, dan private_key yang valid.');
  }
  try {
    crypto.createPrivateKey(privateKey);
  } catch {
    throw new Error('Format private_key RSA pada Firebase Service Account tidak valid.');
  }

  return {
    type: 'service_account',
    project_id: projectId,
    client_email: clientEmail,
    private_key: privateKey,
    token_uri: tokenUri
  };
}

function saveFirebaseServiceAccount(rawInput) {
  const normalized = parseAndValidateFirebaseServiceAccount(rawInput);
  const encrypted = encryptSecret(JSON.stringify(normalized));
  db.sqlite.prepare(
    `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
  ).run(FCM_SETTINGS_KEY, encrypted);
  cachedFcmAuth = { accessToken: '', expiresAtMs: 0, cacheKey: '' };
  return { project_id: normalized.project_id, client_email: normalized.client_email };
}

function clearFirebaseServiceAccount() {
  db.sqlite.prepare('DELETE FROM system_settings WHERE key = ?').run(FCM_SETTINGS_KEY);
  cachedFcmAuth = { accessToken: '', expiresAtMs: 0, cacheKey: '' };
  return { cleared: true };
}

function loadFirebaseServiceAccount() {
  const inlineRaw = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (inlineRaw) {
    try {
      const jsonStr = inlineRaw.startsWith('{') ? inlineRaw : Buffer.from(inlineRaw, 'base64').toString('utf8');
      const parsed = JSON.parse(jsonStr);
      if (parsed.project_id && parsed.client_email && parsed.private_key) return parsed;
    } catch {}
  }
  const filePath = String(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '').trim();
  if (filePath && fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed.project_id && parsed.client_email && parsed.private_key) return parsed;
    } catch {}
  }
  try {
    const row = db.sqlite.prepare('SELECT value FROM system_settings WHERE key = ?').get(FCM_SETTINGS_KEY);
    if (row && row.value) {
      const decrypted = decryptSecret(row.value);
      const parsed = JSON.parse(decrypted);
      if (parsed.project_id && parsed.client_email && parsed.private_key) return parsed;
    }
  } catch {}
  return null;
}

async function getFcmAccessToken(sa) {
  const cacheKey = `${sa.project_id}:${sa.client_email}`;
  if (cachedFcmAuth.accessToken && cachedFcmAuth.cacheKey === cacheKey && Date.now() < cachedFcmAuth.expiresAtMs - 300000) {
    return cachedFcmAuth.accessToken;
  }
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64UrlEncode(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: tokenUri,
    iat: nowSec,
    exp: nowSec + 3600
  }));
  const unsigned = `${header}.${claim}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key.replace(/\\n/g, '\n'));
  const assertion = `${unsigned}.${b64UrlEncode(sig)}`;
  const body = `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(assertion)}`;

  const res = await sendHttpsRequest(tokenUri, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': String(Buffer.byteLength(body))
    },
    body
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`FCM OAuth error HTTP ${res.status}: ${res.body.slice(0, 120)}`);
  }
  const parsed = JSON.parse(res.body);
  cachedFcmAuth = {
    accessToken: parsed.access_token,
    expiresAtMs: Date.now() + (Number(parsed.expires_in || 3600) * 1000),
    cacheKey
  };
  return cachedFcmAuth.accessToken;
}

function buildFcmV1Payload(token, msg) {
  const prio = normalizePriority(msg.priority);
  const channelId = msg.channelId === 'updates'
    ? 'updates'
    : (prio === 'high' ? 'tickets_urgent' : 'tickets');
  const title = String(msg.title || 'Internal KOV Absen').slice(0, 140);
  let body = truncateTextBytes(msg.body || '', 2400);
  const data = stringifyDataMap(msg.data);

  const makePayload = (bText) => ({
    message: {
      token,
      notification: { title, body: bText },
      data,
      android: {
        priority: prio === 'low' || prio === 'silent' ? 'NORMAL' : 'HIGH',
        notification: {
          channel_id: channelId,
          sound: prio === 'silent' ? undefined : 'default',
          default_vibrate_timings: prio !== 'silent',
          notification_priority: prio === 'high' ? 'PRIORITY_MAX' : 'PRIORITY_HIGH'
        }
      }
    }
  });

  let json = JSON.stringify(makePayload(body));
  if (Buffer.byteLength(json, 'utf8') > MAX_PUSH_PAYLOAD_BYTES) {
    body = truncateTextBytes(body, 600);
    json = JSON.stringify(makePayload(body));
  }
  return json;
}

async function sendFcmV1Message(row, msg) {
  const sa = loadFirebaseServiceAccount();
  if (!sa) {
    recordDeliveryLog({
      channel: 'fcm',
      userId: row.user_id,
      target: row.push_token,
      title: msg.title,
      priority: normalizePriority(msg.priority),
      status: 'skipped',
      errorCode: 'FCM_NOT_CONFIGURED'
    });
    return { status: 'skipped' };
  }

  const accessToken = await getFcmAccessToken(sa);
  const payloadJson = buildFcmV1Payload(row.push_token, msg);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  const res = await sendHttpsRequest(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(payloadJson))
    },
    body: payloadJson
  });

  if (res.status >= 200 && res.status < 300) {
    recordDeliveryLog({
      channel: 'fcm',
      userId: row.user_id,
      target: row.push_token,
      title: msg.title,
      priority: normalizePriority(msg.priority),
      status: 'sent',
      httpStatus: res.status
    });
    return { status: 'sent' };
  }

  let errCode = res.error || '';
  if (!errCode && res.body) {
    try {
      const parsed = JSON.parse(res.body);
      const details = parsed?.error?.details || [];
      const fcmErr = details.find((d) => d.errorCode)?.errorCode;
      errCode = fcmErr || parsed?.error?.status || parsed?.error?.message || '';
    } catch {
      errCode = res.body.slice(0, 120);
    }
  }

  if (res.status === 404 || /UNREGISTERED/i.test(errCode)) {
    pruneMobilePushToken(row.push_token);
    recordDeliveryLog({
      channel: 'fcm',
      userId: row.user_id,
      target: row.push_token,
      title: msg.title,
      priority: normalizePriority(msg.priority),
      status: 'pruned',
      httpStatus: res.status,
      errorCode: errCode || 'UNREGISTERED'
    });
    return { status: 'pruned' };
  }

  recordDeliveryLog({
    channel: 'fcm',
    userId: row.user_id,
    target: row.push_token,
    title: msg.title,
    priority: normalizePriority(msg.priority),
    status: 'failed',
    httpStatus: res.status,
    errorCode: errCode
  });
  return { status: 'failed' };
}

// =============================================================================
// Direct APNs HTTP/2 API (.p8 ES256 JWT — Ready when Apple Developer added)
// =============================================================================

function loadApnsConfig() {
  const keyId = String(process.env.APNS_KEY_ID || '').trim();
  const teamId = String(process.env.APNS_TEAM_ID || '').trim();
  const bundleId = String(process.env.APNS_BUNDLE_ID || 'com.kovgroups.absen').trim();
  let privateKey = String(process.env.APNS_PRIVATE_KEY || '').trim();
  if (!privateKey && process.env.APNS_PRIVATE_KEY_B64) {
    try {
      privateKey = Buffer.from(String(process.env.APNS_PRIVATE_KEY_B64).trim(), 'base64').toString('utf8');
    } catch {}
  }
  if (!privateKey && process.env.APNS_PRIVATE_KEY_PATH && fs.existsSync(process.env.APNS_PRIVATE_KEY_PATH)) {
    try {
      privateKey = fs.readFileSync(process.env.APNS_PRIVATE_KEY_PATH, 'utf8');
    } catch {}
  }
  if (!keyId || !teamId || !privateKey) return null;
  return { keyId, teamId, bundleId, privateKey: privateKey.replace(/\\n/g, '\n') };
}

function getApnsJwt(cfg, nowMs = Date.now()) {
  const cacheKey = `${cfg.teamId}:${cfg.keyId}`;
  if (cachedApnsJwt.token && cachedApnsJwt.cacheKey === cacheKey && (nowMs - cachedApnsJwt.issuedAtMs) < APNS_JWT_TTL_MS) {
    return cachedApnsJwt.token;
  }
  const header = b64UrlEncode(JSON.stringify({ alg: 'ES256', kid: cfg.keyId }));
  const payload = b64UrlEncode(JSON.stringify({ iss: cfg.teamId, iat: Math.floor(nowMs / 1000) }));
  const unsigned = `${header}.${payload}`;
  const sig = crypto.sign('sha256', Buffer.from(unsigned), { key: cfg.privateKey, dsaEncoding: 'ieee-p1363' });
  const token = `${unsigned}.${b64UrlEncode(sig)}`;
  cachedApnsJwt = { token, issuedAtMs: nowMs, cacheKey };
  return token;
}

function buildApnsPayload(msg) {
  const prio = normalizePriority(msg.priority);
  const interruptionLevel = prio === 'high'
    ? 'time-sensitive'
    : (prio === 'low' || prio === 'silent' ? 'passive' : 'active');
  const title = String(msg.title || 'Internal KOV Absen').slice(0, 140);
  let body = truncateTextBytes(msg.body || '', 2000);
  const extraData = msg.data && typeof msg.data === 'object' ? { ...msg.data } : {};

  const serialize = (bText) => JSON.stringify({
    ...extraData,
    aps: {
      alert: { title, body: bText },
      sound: prio === 'silent' ? undefined : 'default',
      'interruption-level': interruptionLevel
    }
  });

  let json = serialize(body);
  if (Buffer.byteLength(json, 'utf8') > MAX_PUSH_PAYLOAD_BYTES) {
    body = truncateTextBytes(body, 400);
    json = serialize(body);
  }
  return json;
}

async function sendApnsMessage(row, msg) {
  const cfg = loadApnsConfig();
  if (!cfg) {
    recordDeliveryLog({
      channel: 'apns',
      userId: row.user_id,
      target: row.push_token,
      title: msg.title,
      priority: normalizePriority(msg.priority),
      status: 'skipped',
      errorCode: 'APNS_NOT_CONFIGURED'
    });
    return { status: 'skipped' };
  }

  const jwt = getApnsJwt(cfg);
  const prio = normalizePriority(msg.priority);
  const host = row.app_env === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
  const payloadJson = buildApnsPayload(msg);

  const res = await new Promise((resolve) => {
    let client;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      try { client?.close(); } catch {}
      resolve(val);
    };
    try {
      client = http2.connect(host);
      client.setTimeout(10000, () => finish({ status: 0, error: 'APNs timeout', body: '' }));
      client.on('error', (err) => finish({ status: 0, error: err?.message || 'APNs connection error', body: '' }));

      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${encodeURIComponent(row.push_token)}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': cfg.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': prio === 'low' || prio === 'silent' ? '5' : '10',
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payloadJson)
      });

      let status = 0;
      const chunks = [];
      req.on('response', (headers) => {
        status = Number(headers[':status'] || 0);
      });
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => finish({ status, body: Buffer.concat(chunks).toString('utf8') }));
      req.on('error', (err) => finish({ status: 0, error: err?.message || 'APNs request error', body: '' }));
      req.write(payloadJson);
      req.end();
    } catch (err) {
      finish({ status: 0, error: err?.message || 'APNs exception', body: '' });
    }
  });

  if (res.status >= 200 && res.status < 300) {
    recordDeliveryLog({
      channel: 'apns',
      userId: row.user_id,
      target: row.push_token,
      title: msg.title,
      priority: prio,
      status: 'sent',
      httpStatus: res.status
    });
    return { status: 'sent' };
  }

  let reason = res.error || '';
  if (!reason && res.body) {
    try { reason = JSON.parse(res.body).reason || res.body.slice(0, 120); } catch { reason = res.body.slice(0, 120); }
  }

  if (res.status === 410 || /Unregistered/i.test(reason)) {
    pruneMobilePushToken(row.push_token);
    recordDeliveryLog({
      channel: 'apns',
      userId: row.user_id,
      target: row.push_token,
      title: msg.title,
      priority: prio,
      status: 'pruned',
      httpStatus: res.status,
      errorCode: reason || 'Unregistered'
    });
    return { status: 'pruned' };
  }

  recordDeliveryLog({
    channel: 'apns',
    userId: row.user_id,
    target: row.push_token,
    title: msg.title,
    priority: prio,
    status: 'failed',
    httpStatus: res.status,
    errorCode: reason
  });
  return { status: 'failed' };
}

// =============================================================================
// Legacy Expo Push API Fallback (only if ExponentPushToken[...] is registered)
// =============================================================================

async function dispatchExpoMessages(rows, msg) {
  if (!Array.isArray(rows) || rows.length === 0) return { sent: 0, failed: 0, pruned: 0 };
  const prio = normalizePriority(msg.priority);
  const messages = rows.map((r) => ({
    to: r.push_token,
    sound: prio === 'silent' ? null : 'default',
    priority: prio === 'low' || prio === 'silent' ? 'default' : 'high',
    interruptionLevel: prio === 'high' ? 'timeSensitive' : 'active',
    channelId: msg.channelId === 'updates' ? 'updates' : (prio === 'high' ? 'tickets_urgent' : 'tickets'),
    title: String(msg.title || 'Internal KOV Absen').slice(0, 140),
    body: truncateTextBytes(msg.body || '', 2000),
    data: msg.data || {}
  }));

  let sent = 0;
  let failed = 0;
  let pruned = 0;
  for (let i = 0; i < messages.length; i += 90) {
    const chunk = messages.slice(i, i + 90);
    const chunkRows = rows.slice(i, i + 90);
    try {
      const payload = JSON.stringify(chunk);
      const res = await sendHttpsRequest('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(payload))
        },
        body: payload
      });
      if (res.status >= 200 && res.status < 300) {
        let tickets = [];
        try { tickets = JSON.parse(res.body)?.data || []; } catch {}
        chunkRows.forEach((row, idx) => {
          const item = tickets[idx];
          if (item && item.status === 'error') {
            const code = item.details?.error || item.message || 'EXPO_ERROR';
            if (code === 'DeviceNotRegistered') {
              pruneMobilePushToken(row.push_token);
              pruned += 1;
              recordDeliveryLog({ channel: 'expo', userId: row.user_id, target: row.push_token, title: msg.title, priority: prio, status: 'pruned', httpStatus: res.status, errorCode: code });
            } else {
              failed += 1;
              recordDeliveryLog({ channel: 'expo', userId: row.user_id, target: row.push_token, title: msg.title, priority: prio, status: 'failed', httpStatus: res.status, errorCode: code });
            }
          } else {
            sent += 1;
            recordDeliveryLog({ channel: 'expo', userId: row.user_id, target: row.push_token, title: msg.title, priority: prio, status: 'sent', httpStatus: res.status });
          }
        });
      } else {
        failed += chunk.length;
      }
    } catch (err) {
      failed += chunk.length;
      console.warn('[PUSH] Gagal mengirim push Expo:', err?.message || err);
    }
  }
  return { sent, failed, pruned };
}

// =============================================================================
// Unified Multi-Channel Dispatch
// =============================================================================

async function dispatchToTargets(mobileRows, webRows, msg) {
  const fcmRows = [];
  const apnsRows = [];
  const expoRows = [];

  for (const row of mobileRows || []) {
    const type = inferTokenType(row.push_token, row.platform, row.token_type);
    if (type === 'expo') expoRows.push(row);
    else if (type === 'apns') apnsRows.push(row);
    else fcmRows.push(row);
  }

  const results = await Promise.all([
    ...fcmRows.map((r) => sendFcmV1Message(r, msg).catch(() => ({ status: 'failed' }))),
    ...apnsRows.map((r) => sendApnsMessage(r, msg).catch(() => ({ status: 'failed' }))),
    ...(webRows || []).map((r) => sendWebPushMessage(r, msg).catch(() => ({ status: 'failed' }))),
    dispatchExpoMessages(expoRows, msg)
  ]);

  let sent = 0;
  let failed = 0;
  let pruned = 0;
  let skipped = 0;
  for (const r of results) {
    if (!r) continue;
    if (typeof r.sent === 'number') {
      sent += r.sent;
      failed += r.failed || 0;
      pruned += r.pruned || 0;
    } else if (r.status === 'sent') sent += 1;
    else if (r.status === 'pruned') pruned += 1;
    else if (r.status === 'skipped') skipped += 1;
    else failed += 1;
  }
  return { sent, failed, pruned, skipped };
}

async function sendPushToUsers(userIds, { title, body, data = {}, channelId = 'tickets', priority = 'normal', url = '/absen-app/', webUrl = '', tag = '' } = {}) {
  const cleanIds = Array.from(new Set((userIds || []).map((id) => parseInt(id, 10)).filter(Number.isFinite)));
  if (!cleanIds.length) return { sent: 0, failed: 0, pruned: 0, skipped: 0 };
  const placeholders = cleanIds.map(() => '?').join(',');
  const mobileRows = db.sqlite.prepare(
    `SELECT user_id, username, push_token, platform, token_type, app_env FROM mobile_push_tokens WHERE user_id IN (${placeholders})`
  ).all(...cleanIds);
  const webRows = db.sqlite.prepare(
    `SELECT user_id, username, endpoint, p256dh, auth, COALESCE(app_scope, 'mobile') AS app_scope FROM web_push_subscriptions WHERE user_id IN (${placeholders})`
  ).all(...cleanIds);

  return dispatchToTargets(mobileRows, webRows, { title, body, data, channelId, priority, url, webUrl, tag });
}

async function sendPushToAll({ title, body, data = {}, channelId = 'updates', priority = 'normal', url = '/absen-app/', webUrl = '', tag = '' } = {}) {
  const mobileRows = db.sqlite.prepare(
    'SELECT user_id, username, push_token, platform, token_type, app_env FROM mobile_push_tokens'
  ).all();
  const webRows = db.sqlite.prepare(
    "SELECT user_id, username, endpoint, p256dh, auth, COALESCE(app_scope, 'mobile') AS app_scope FROM web_push_subscriptions"
  ).all();

  return dispatchToTargets(mobileRows, webRows, { title, body, data, channelId, priority, url, webUrl, tag });
}

function getPushConfigStatus() {
  const fcmSa = loadFirebaseServiceAccount();
  const apnsCfg = loadApnsConfig();
  const vapidKeys = getOrCreateVapidKeys();
  const mobileCounts = db.sqlite.prepare(
    `SELECT COALESCE(NULLIF(token_type, 'auto'), CASE WHEN platform = 'ios' THEN 'apns' ELSE 'fcm' END) AS kind, COUNT(*) AS total
     FROM mobile_push_tokens GROUP BY kind`
  ).all();
  const webCount = db.sqlite.prepare('SELECT COUNT(*) AS total FROM web_push_subscriptions').get()?.total || 0;
  return {
    fcm_configured: Boolean(fcmSa),
    fcm_project_id: fcmSa?.project_id || null,
    apns_configured: Boolean(apnsCfg),
    apns_bundle_id: apnsCfg?.bundleId || 'com.kovgroups.absen',
    web_push_configured: Boolean(vapidKeys?.publicKey),
    registered_mobile_tokens: mobileCounts,
    registered_web_subscriptions: webCount
  };
}

function getRecentPushDeliveryLogs(limit = 30) {
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 200);
  return db.sqlite.prepare(
    'SELECT id, channel, user_id, target_preview, title, priority, status, http_status, error_code, created_at FROM push_delivery_logs ORDER BY id DESC LIMIT ?'
  ).all(safeLimit);
}

// Legacy ntfy helpers kept opt-in only (disabled by default; no extra apps required)
function getNtfyConfig() {
  const enabled = String(process.env.NTFY_ENABLED || '').toLowerCase() === 'true';
  const baseUrl = String(process.env.NTFY_BASE_URL || 'https://ntfy.sh').replace(/\/+$/, '');
  const prefix = String(process.env.NTFY_TOPIC_PREFIX || '').trim();
  return {
    enabled,
    baseUrl,
    prefix,
    topics: enabled && prefix
      ? { engineer: `${prefix}-eng`, it: `${prefix}-it`, manager: `${prefix}-mgr` }
      : { engineer: '', it: '', manager: '' }
  };
}

function getNtfyTopicsForUser(perms = {}, user = {}) {
  const cfg = getNtfyConfig();
  if (!cfg.enabled) return { baseUrl: '', topics: [] };
  const role = String(user.role || '').toLowerCase();
  const div = String(user.divisi || user.reviewer_divisions || '').toLowerCase();
  const list = [];
  if (perms.canHandleTicket && cfg.topics.it && cfg.topics.engineer) {
    if (role === 'it' || /\bit\b/.test(div)) {
      list.push({ label: 'Notif Ticket & JO IT', topic: cfg.topics.it, url: `${cfg.baseUrl}/${cfg.topics.it}` });
    } else {
      list.push({ label: 'Notif Ticket & JO Engineer', topic: cfg.topics.engineer, url: `${cfg.baseUrl}/${cfg.topics.engineer}` });
    }
  }
  if (perms.canManageTicket && cfg.topics.manager) {
    list.push({ label: 'Notif Semua Ticket (Manager)', topic: cfg.topics.manager, url: `${cfg.baseUrl}/${cfg.topics.manager}` });
  }
  return { baseUrl: cfg.baseUrl, topics: list };
}

async function sendNtfyPush(opts = {}) {
  const cfg = getNtfyConfig();
  if (!cfg.enabled || !opts.topic || !opts.message) return { skipped: true };
  const targetUrl = `${cfg.baseUrl}/${encodeURIComponent(opts.topic)}`;
  const client = targetUrl.startsWith('http://') ? http : https;
  return new Promise((resolve) => {
    try {
      const req = client.request(
        targetUrl,
        {
          method: 'POST',
          family: 4,
          timeout: 8000,
          headers: {
            Title: String(opts.title || 'KOV Internal Ticket').slice(0, 120),
            Priority: String(opts.priority || 4),
            Tags: String(opts.tags || 'wrench,bell'),
            Click: String(opts.clickUrl || 'https://internal.kovgroups.com/admin/tickets')
          }
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode }));
        }
      );
      req.on('timeout', () => req.destroy(new Error('ntfy request timeout')));
      req.on('error', () => resolve({ ok: false }));
      req.write(String(opts.message));
      req.end();
    } catch {
      resolve({ ok: false });
    }
  });
}

function resetPushCachesForTests() {
  cachedApnsJwt = { token: '', issuedAtMs: 0, cacheKey: '' };
  cachedFcmAuth = { accessToken: '', expiresAtMs: 0, cacheKey: '' };
  cachedVapid = null;
}

module.exports = {
  registerPushToken,
  registerWebPushSubscription,
  unregisterPushForUser,
  getVapidPublicKey,
  getOrCreateVapidKeys,
  encryptWebPushPayload,
  buildVapidAuthHeader,
  getApnsJwt,
  buildApnsPayload,
  buildFcmV1Payload,
  loadFirebaseServiceAccount,
  saveFirebaseServiceAccount,
  clearFirebaseServiceAccount,
  loadApnsConfig,
  sendPushToUsers,
  sendPushToAll,
  getPushConfigStatus,
  getRecentPushDeliveryLogs,
  getNtfyConfig,
  getNtfyTopicsForUser,
  sendNtfyPush,
  resetPushCachesForTests,
  _internal: {
    inferTokenType,
    normalizePriority,
    truncateTextBytes,
    maskTarget
  }
};
