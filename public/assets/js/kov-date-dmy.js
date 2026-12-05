/**
 * KOV Management Portal - Shared DD/MM/YYYY Date Input & Native Calendar Bridge
 * Ensures Indonesian dd/mm/yyyy display/typing regardless of browser OS locale,
 * while preserving a native calendar picker trigger and canonical YYYY-MM-DD output.
 */
(function (window) {
  'use strict';

  function isValidDateParts(day, month, year) {
    if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) return false;
    if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const dt = new Date(year, month - 1, day);
    return dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day;
  }

  function formatIsoToDmy(iso) {
    if (!iso) return '';
    const str = String(iso).trim();
    const dmyMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (dmyMatch) {
      return isValidDateParts(+dmyMatch[1], +dmyMatch[2], +dmyMatch[3]) ? str : '';
    }
    const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!isoMatch) return '';
    const year = +isoMatch[1];
    const month = +isoMatch[2];
    const day = +isoMatch[3];
    if (!isValidDateParts(day, month, year)) return '';
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }

  function parseDmyToIso(dmy) {
    if (!dmy) return '';
    const str = String(dmy).trim();
    if (!str) return '';

    const dmyMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (dmyMatch) {
      const day = +dmyMatch[1];
      const month = +dmyMatch[2];
      const year = +dmyMatch[3];
      return isValidDateParts(day, month, year) ? `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}` : '';
    }

    const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
      const year = +isoMatch[1];
      const month = +isoMatch[2];
      const day = +isoMatch[3];
      return isValidDateParts(day, month, year) ? str : '';
    }

    return '';
  }

  function parseDmyToLocalDate(dmy) {
    const iso = parseDmyToIso(dmy);
    if (!iso) return null;
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function todayDmy() {
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }

  function resolveInput(target) {
    return typeof target === 'string' ? document.getElementById(target) : target;
  }

  function setIsoValue(target, iso) {
    const el = resolveInput(target);
    if (!el) return;
    const dmy = formatIsoToDmy(iso);
    el.value = dmy;
    el.setCustomValidity('');
    const group = el.closest('.kov-dmy-group');
    const nativeEl = group ? group.querySelector('.kov-dmy-native') : null;
    if (nativeEl) nativeEl.value = parseDmyToIso(dmy);
  }

  function setDmyValue(target, dmy) {
    const el = resolveInput(target);
    if (!el) return;
    el.value = dmy || '';
    validateInput(el);
    const group = el.closest('.kov-dmy-group');
    const nativeEl = group ? group.querySelector('.kov-dmy-native') : null;
    if (nativeEl) nativeEl.value = parseDmyToIso(el.value);
  }

  function getIsoValue(target) {
    const el = resolveInput(target);
    return el ? parseDmyToIso(el.value) : '';
  }

  function validateInput(el) {
    if (!el) return true;
    const raw = el.value.trim();
    if (!raw) {
      el.setCustomValidity('');
      return !el.required;
    }
    const iso = parseDmyToIso(raw);
    if (!iso) {
      el.setCustomValidity('Gunakan format tanggal yang valid (dd/mm/yyyy)');
      return false;
    }
    el.setCustomValidity('');
    return true;
  }

  function formatDigitsToDmyMask(raw) {
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const converted = formatIsoToDmy(trimmed);
      if (converted) return converted;
    }
    const digits = raw.replace(/\D/g, '').slice(0, 8);
    const parts = [];
    if (digits.length > 0) parts.push(digits.slice(0, 2));
    if (digits.length > 2) parts.push(digits.slice(2, 4));
    if (digits.length > 4) parts.push(digits.slice(4, 8));
    return parts.join('/');
  }

  function ensureStyles() {
    if (document.getElementById('kov-date-dmy-styles')) return;
    const style = document.createElement('style');
    style.id = 'kov-date-dmy-styles';
    style.textContent = `
      .kov-dmy-group {
        position: relative;
      }
      .kov-dmy-group .kov-dmy-input {
        font-variant-numeric: tabular-nums;
      }
      .kov-dmy-group .kov-dmy-picker-btn {
        border-color: #cbd5e1;
        color: #475569;
        background-color: #f8fafc;
        border-radius: 0 10px 10px 0;
        padding-left: 0.7rem;
        padding-right: 0.7rem;
      }
      .kov-dmy-group .kov-dmy-picker-btn:hover {
        background-color: #ecfdf5;
        color: #065f46;
        border-color: #059669;
      }
      [data-theme="dark"] .kov-dmy-group .kov-dmy-picker-btn {
        background-color: #1e293b;
        border-color: #334155;
        color: #cbd5e1;
      }
      .kov-dmy-native {
        position: absolute;
        right: 0;
        top: 0;
        width: 38px;
        height: 100%;
        opacity: 0;
        pointer-events: none;
        border: 0;
        padding: 0;
      }
    `;
    document.head.appendChild(style);
  }

  function bindGroup(group) {
    if (group.dataset.kovDmyBound === '1') return;
    const textInput = group.querySelector('.kov-dmy-input');
    const pickerBtn = group.querySelector('.kov-dmy-picker-btn');
    const nativeInput = group.querySelector('.kov-dmy-native');
    if (!textInput) return;

    group.dataset.kovDmyBound = '1';

    if (/^\d{4}-\d{2}-\d{2}/.test(textInput.value.trim())) {
      const converted = formatIsoToDmy(textInput.value.trim());
      if (converted) textInput.value = converted;
    }
    if (nativeInput && textInput.value) {
      nativeInput.value = parseDmyToIso(textInput.value);
    }

    textInput.addEventListener('input', () => {
      const prevVal = textInput.value;
      const selStart = textInput.selectionStart || 0;
      const digitsBeforeCursor = prevVal.slice(0, selStart).replace(/\D/g, '').length;

      const formatted = formatDigitsToDmyMask(prevVal);
      textInput.value = formatted;

      if (document.activeElement === textInput && typeof textInput.setSelectionRange === 'function') {
        let newCursor = 0;
        let seenDigits = 0;
        while (newCursor < formatted.length && seenDigits < digitsBeforeCursor) {
          if (/\d/.test(formatted[newCursor])) seenDigits++;
          newCursor++;
        }
        textInput.setSelectionRange(newCursor, newCursor);
      }

      const iso = parseDmyToIso(formatted);
      if (nativeInput) nativeInput.value = iso;
      if (formatted.length === 10) {
        validateInput(textInput);
      } else {
        textInput.setCustomValidity('');
      }
    });

    textInput.addEventListener('blur', () => {
      validateInput(textInput);
    });

    textInput.addEventListener('change', () => {
      validateInput(textInput);
      if (nativeInput) nativeInput.value = parseDmyToIso(textInput.value);
    });

    if (pickerBtn && nativeInput) {
      pickerBtn.addEventListener('click', () => {
        const currentIso = parseDmyToIso(textInput.value);
        if (currentIso) nativeInput.value = currentIso;
        try {
          if (typeof nativeInput.showPicker === 'function') {
            nativeInput.showPicker();
            return;
          }
        } catch (err) {
          // Fallback below for browsers restricting showPicker
        }
        nativeInput.focus();
        nativeInput.click();
      });

      nativeInput.addEventListener('change', () => {
        const dmy = formatIsoToDmy(nativeInput.value);
        if (dmy) {
          textInput.value = dmy;
          textInput.setCustomValidity('');
          textInput.dispatchEvent(new Event('input', { bubbles: true }));
          textInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
    }
  }

  function init(root = document) {
    ensureStyles();
    root.querySelectorAll('.kov-dmy-group').forEach(bindGroup);
  }

  window.KovDateDmy = {
    formatIsoToDmy,
    parseDmyToIso,
    parseDmyToLocalDate,
    todayDmy,
    setIsoValue,
    setDmyValue,
    getIsoValue,
    validateInput,
    init
  };
})(window);
