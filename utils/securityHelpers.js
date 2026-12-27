/**
 * Shared security and sanitization helpers for server, PDF, and Excel exports.
 */
const crypto = require('crypto');

/**
 * AES-256-GCM encryption for secrets stored in DB (device passwords, API keys).
 * Key derived from ENCRYPTION_KEY env, falling back to SESSION_SECRET.
 * Format: enc:v1:<iv b64>:<tag b64>:<ciphertext b64>. Legacy plaintext
 * values (no prefix) are returned as-is by decryptSecret for migration.
 */
function getEncryptionKey() {
  const seed = process.env.ENCRYPTION_KEY || process.env.SESSION_SECRET || 'kov-dev-fallback-change-in-production';
  return crypto.createHash('sha256').update(String(seed)).digest();
}

function encryptSecret(plain) {
  const value = String(plain == null ? '' : plain);
  if (!value) return '';
  if (value.startsWith('enc:v1:')) return value;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

function decryptSecret(stored) {
  const value = String(stored == null ? '' : stored);
  if (!value) return '';
  if (!value.startsWith('enc:v1:')) return value; // legacy plaintext
  try {
    const [, , ivB64, tagB64, ctB64] = value.split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
  } catch (e) {
    return '';
  }
}

/**
 * Timing-safe string comparison to prevent timing side-channel leaks.
 */
function safeCompare(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const BLOCKED_DEVICE_HOSTS = new Set([
  '169.254.169.254', '100.100.100.200', 'metadata.google.internal', 'metadata', 'instance-data', '0.0.0.0', '::', '[::]'
]);

const LOOPBACK_DEVICE_HOSTS = new Set([
  'localhost', 'localhost.localdomain', '::1', '0:0:0:0:0:0:0:1'
]);

/**
 * SSRF guard for attendance-device endpoints: block cloud-metadata /
 * link-local targets unconditionally. Also block loopback hosts unless
 * explicitly allowed via DEVICE_HOST_ALLOWLIST.
 */
function assertSafeDeviceHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) throw new Error('Host perangkat kosong.');
  if (BLOCKED_DEVICE_HOSTS.has(h)) throw new Error(`Host perangkat diblokir (metadata/link-local): ${h}`);
  if (/^169\.254\./.test(h) || /^fe80:/i.test(h)) throw new Error(`Host perangkat diblokir (link-local): ${h}`);
  const allow = String(process.env.DEVICE_HOST_ALLOWLIST || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (allow.length > 0) {
    const ok = allow.some(a => a === h || (a.startsWith('.') && h.endsWith(a)) || h === a.replace(/^\*\./, ''));
    if (!ok) throw new Error(`Host perangkat "${h}" tidak ada di DEVICE_HOST_ALLOWLIST.`);
    return h;
  }
  if (LOOPBACK_DEVICE_HOSTS.has(h) || /^127\./.test(h) || /^(0x[0-9a-f]+|\d+)$/i.test(h)) {
    throw new Error(`Host perangkat diblokir (loopback/lokal): ${h}`);
  }
  return h;
}

function safeJsonParse(val, fallback) {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val !== 'string') return val;
  try {
    return JSON.parse(val);
  } catch (e) {
    return fallback;
  }
}

/**
 * Neutralize Excel/CSV formula injection by prefixing dangerous leading characters.
 */
function safeExcelCell(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  const str = String(val);
  if (str === '-') return str;
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

/**
 * Sanitize an entire row object for ExcelJS addRow(), neutralizing string cells.
 */
function safeExcelRow(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = safeExcelCell(v);
  }
  return out;
}

/**
 * Allow only safe image sources (raster data URIs or local relative paths) to prevent SSRF/XSS.
 */
function isSafeImg(src) {
  if (!src || typeof src !== 'string') return false;
  const s = src.trim();
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(s)) {
    return true;
  }
  if (s.startsWith('/') && !s.startsWith('//') && !s.includes('..')) {
    return true;
  }
  return false;
}

/**
 * Allow only http(s) URLs for external links in templates.
 */
function safeHttpUrl(url) {
  if (!url || typeof url !== 'string') return '#';
  const s = url.trim();
  if (/^https?:\/\//i.test(s)) {
    return s;
  }
  return '#';
}

/**
 * Detect real file type from magic bytes (not client-supplied name/mimetype).
 * Returns 'jpeg' | 'png' | 'webp' | 'pdf' | null.
 */
function detectFileKind(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'png';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('ascii', 0, 4) === '%PDF') return 'pdf';
  return null;
}

module.exports = {
  safeCompare,
  detectFileKind,
  safeJsonParse,
  safeExcelCell,
  safeExcelRow,
  isSafeImg,
  safeHttpUrl,
  encryptSecret,
  decryptSecret,
  assertSafeDeviceHost
};
