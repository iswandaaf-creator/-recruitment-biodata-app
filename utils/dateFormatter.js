/**
 * Helper to format date strings/objects into DD/MM/YYYY format
 * @param {string|Date|number} dateVal 
 * @param {boolean} includeTime 
 * @returns {string}
 */
function formatDate(dateVal, includeTime = false) {
  if (!dateVal) return '-';

  const str = String(dateVal).trim();
  if (str === '' || str === '-' || str === 'null' || str === 'undefined') return '-';

  // If already in DD/MM/YYYY
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) {
    return str;
  }
  if (/^\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}/.test(str)) {
    return includeTime ? str : str.split(' ')[0];
  }

  // Pure YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const [y, m, d] = str.split('-');
    return `${d}/${m}/${y}`;
  }

  // Handle standard Date object or SQLite timestamp / ISO string
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) {
    // If it contains YYYY-MM-DD pattern
    const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      return `${match[3]}/${match[2]}/${match[1]}`;
    }
    return str;
  }

  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();

  if (includeTime) {
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${day}/${month}/${year} ${hours}:${minutes}`;
  }

  return `${day}/${month}/${year}`;
}

function formatDateTime(dateVal) {
  return formatDate(dateVal, true);
}

/**
 * Normalize DD/MM/YYYY or YYYY-MM-DD input into canonical YYYY-MM-DD for storage.
 * @param {string} dateVal
 * @returns {string}
 */
function normalizeDateToIso(dateVal) {
  if (!dateVal) return '';
  const str = String(dateVal).trim();
  if (!str || str === '-' || str === 'null' || str === 'undefined') return '';

  const dmyMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10);
    const year = parseInt(dmyMatch[3], 10);
    const dt = new Date(year, month - 1, day);
    if (dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day) {
      return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
    }
    return '';
  }

  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10);
    const day = parseInt(isoMatch[3], 10);
    const dt = new Date(year, month - 1, day);
    if (dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day) {
      return str;
    }
    return '';
  }

  return str;
}

module.exports = {
  formatDate,
  formatDateTime,
  normalizeDateToIso
};
