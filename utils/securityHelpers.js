/**
 * Shared security and sanitization helpers for server, PDF, and Excel exports.
 */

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

module.exports = {
  safeJsonParse,
  safeExcelCell,
  safeExcelRow,
  isSafeImg,
  safeHttpUrl
};
