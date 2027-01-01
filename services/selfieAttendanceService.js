/**
 * Selfie & Location Attendance Service
 * Supports camera selfie capture, GPS coordinates, date/time recording,
 * and admin-configurable editability for location & time.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const { canManageAttendanceRemarks } = require('../middleware/auth');
const { normalizeDateToIso } = require('../utils/dateFormatter');
const { pushEmployeeProfileToAttendApp } = require('./attendAppSyncService');
const { getDayColumnForDate, resolveShiftForEmployee } = require('./attendanceRecapService');
const { resolveRecapDateRange } = require('./attendanceSummaryService');
const { isDummyOrTestOutlet, normalizeOutletName } = require('./outletRegistry');

const SELFIE_DIR = path.join(__dirname, '..', 'storage', 'selfies');
const OTA_BUNDLES_DIR = path.join(__dirname, '..', 'public', 'ota-bundles');
const SETTINGS_KEY = 'selfie_attendance_settings';
const MOBILE_VERSION_KEY = 'mobile_app_version';

const KOV_WHIMS_OUTLETS = [
  { brand: 'KOV', nama_outlet: 'KOV Koffie Sula / Holding', alamat: 'Jl. Sultan Agung No.135, Kaliwiru, Kec. Candisari, Semarang', lat: -7.023690, lng: 110.421010, radius_m: 350 },
  { brand: 'KOV', nama_outlet: 'KOV Heritage Kota Lama', alamat: 'Jl. Letjen Suprapto No.3, Tj. Mas, Kec. Semarang Utara, Semarang', lat: -6.968746, lng: 110.425976, radius_m: 350 },
  { brand: 'KOV', nama_outlet: 'KOV Motion Soeta', alamat: 'Jl. Soekarno Hatta No.37, Sambirejo, Kec. Gayamsari, Semarang', lat: -6.981300, lng: 110.452700, radius_m: 350 },
  { brand: 'KOV', nama_outlet: 'KOV Factory Rinjani', alamat: 'Jl. Rinjani No.9, Bendungan, Kec. Gajahmungkur, Semarang', lat: -6.999740, lng: 110.407550, radius_m: 350 },
  { brand: 'KOV', nama_outlet: 'KOV Lab Ngaliyan', alamat: 'Jl. Prof. Dr. Hamka No.3 a, Bringin, Kec. Ngaliyan, Semarang', lat: -7.009070, lng: 110.337895, radius_m: 400 },
  { brand: 'WHIMS', nama_outlet: 'WHIMS Sula', alamat: 'Jl. Sultan Agung No.1, Gajahmungkur, Semarang', lat: -7.009800, lng: 110.415800, radius_m: 350 },
  { brand: 'WHIMS', nama_outlet: 'WHIMS Solo', alamat: 'Jl. Slamet Riyadi No.191, Kemlayan, Serengan, Surakarta', lat: -7.568600, lng: 110.816300, radius_m: 350 },
  { brand: 'KOV', nama_outlet: 'KOV Montre Salatiga', alamat: 'Jl. Diponegoro No.24, Kec. Sidorejo, Salatiga', lat: -7.322500, lng: 110.501200, radius_m: 350 },
  { brand: 'KOV', nama_outlet: 'KOV Yard Solo', alamat: 'Jl. Dr. Rajiman No.301, Panularan, Laweyan, Surakarta', lat: -7.572400, lng: 110.819500, radius_m: 350 }
];

function inferOutletBrand(namaOutlet = '', explicitBrand = '') {
  const cleanBrand = String(explicitBrand || '').trim().toUpperCase();
  if (cleanBrand === 'WHIMS') return 'WHIMS';
  if (/\bwhims\b/i.test(String(namaOutlet || ''))) return 'WHIMS';
  return cleanBrand === 'KOV' ? 'KOV' : 'KOV';
}

function normalizeOutletAliasTokens(name = '') {
  const raw = String(name || '').toLowerCase()
    .replace(/\b(kov|koffie|whims|pt|cv|cabang|holding)\b/g, ' ')
    .replace(/sultan\s+agung/g, 'sula')
    .replace(/soekarno[\s-]+hatta/g, 'soeta')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return raw ? raw.split(/\s+/).filter((t) => t.length >= 2) : [];
}

function getPreferredOutletScore(outletName = '', preferredOutlet = '') {
  const pref = String(preferredOutlet || '').trim();
  const cand = String(outletName || '').trim();
  if (!pref || !cand) return 0;
  if (cand.toLowerCase() === pref.toLowerCase()) return 100;
  if (inferOutletBrand(cand) !== inferOutletBrand(pref)) return 0;

  const aTokens = normalizeOutletAliasTokens(cand);
  const bTokens = normalizeOutletAliasTokens(pref);
  if (!aTokens.length || !bTokens.length) return 0;
  const overlap = aTokens.filter((t) => bTokens.includes(t)).length;
  return overlap;
}

function getKovWhimsOutletsGeo() {
  const byKey = new Map();
  const keyOf = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  for (const fallback of KOV_WHIMS_OUTLETS) {
    byKey.set(keyOf(fallback.nama_outlet), { ...fallback });
  }
  try {
    const rows = db.sqlite.prepare(
      `SELECT nama_outlet, alamat, brand, lat, lng, radius_m, status
       FROM companies
       WHERE (status IS NULL OR LOWER(status) = 'aktif')`
    ).all();
    for (const r of rows) {
      const nLat = Number(r.lat);
      const nLng = Number(r.lng);
      if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || (nLat === 0 && nLng === 0)) continue;
      if (Math.abs(nLat) > 90 || Math.abs(nLng) > 180) continue;
      const key = keyOf(r.nama_outlet);
      const radiusM = Math.min(Math.max(parseInt(r.radius_m, 10) || 350, 50), 5000);
      byKey.set(key, {
        brand: inferOutletBrand(r.nama_outlet, r.brand),
        nama_outlet: String(r.nama_outlet || '').trim(),
        alamat: String(r.alamat || '').trim(),
        lat: nLat,
        lng: nLng,
        radius_m: radiusM
      });
    }
  } catch {
    // Fallback cleanly to KOV_WHIMS_OUTLETS if companies columns not ready
  }
  return Array.from(byKey.values());
}

function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function detectKovWhimsLocation(lat, lng, options = {}) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
  const accuracyPad = Math.min(Math.max(Number(options.accuracyM) || 0, 0), 80);
  const preferredOutlet = String(options.preferredOutlet || '').trim();
  const outlets = Array.isArray(options.outlets) && options.outlets.length ? options.outlets : getKovWhimsOutletsGeo();

  const matches = [];
  for (const outlet of outlets) {
    const dist = Math.round(haversineDistanceMeters(nLat, nLng, outlet.lat, outlet.lng));
    const effectiveRadius = Number(outlet.radius_m || 350) + accuracyPad;
    if (dist <= effectiveRadius) {
      matches.push({
        ...outlet,
        distance_m: dist,
        prefScore: getPreferredOutletScore(outlet.nama_outlet, preferredOutlet),
        label: `${outlet.nama_outlet} (${dist} m)`
      });
    }
  }
  if (!matches.length) return null;
  matches.sort((a, b) => {
    const diff = a.distance_m - b.distance_m;
    if (Math.abs(diff) <= 60 && a.prefScore !== b.prefScore) {
      return b.prefScore - a.prefScore;
    }
    return diff;
  });
  const best = matches[0];
  delete best.prefScore;
  return best;
}

function findNearestKovWhimsOutlet(lat, lng, options = {}) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
  const preferredOutlet = String(options.preferredOutlet || '').trim();
  const outlets = Array.isArray(options.outlets) && options.outlets.length ? options.outlets : getKovWhimsOutletsGeo();
  if (!outlets.length) return null;

  const ranked = outlets.map((outlet) => {
    const dist = Math.round(haversineDistanceMeters(nLat, nLng, outlet.lat, outlet.lng));
    return {
      ...outlet,
      distance_m: dist,
      prefScore: getPreferredOutletScore(outlet.nama_outlet, preferredOutlet),
      label: `${outlet.nama_outlet} (${dist} m)`
    };
  });
  ranked.sort((a, b) => {
    const diff = a.distance_m - b.distance_m;
    if (Math.abs(diff) <= 60 && a.prefScore !== b.prefScore) {
      return b.prefScore - a.prefScore;
    }
    return diff;
  });
  const best = ranked[0];
  delete best.prefScore;
  return best;
}

/**
 * Evaluate GPS coordinates against KOV/WHIMS outlets + employee assigned Core outlet.
 */
function evaluateSelfieGeolocation(lat, lng, options = {}) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || Math.abs(nLat) > 90 || Math.abs(nLng) > 180) {
    return null;
  }
  const accuracyM = Number(options.accuracyM ?? options.accuracy ?? 0);
  const cleanAcc = Number.isFinite(accuracyM) && accuracyM >= 0 ? Math.round(accuracyM) : null;
  const accuracyPad = Math.min(Math.max(cleanAcc || 0, 0), 80);
  const preferredOutlet = String(options.preferredOutlet || '').trim();
  const outlets = Array.isArray(options.outlets) && options.outlets.length ? options.outlets : getKovWhimsOutletsGeo();

  const detected = detectKovWhimsLocation(nLat, nLng, { accuracyM: cleanAcc || 0, preferredOutlet, outlets });
  const nearest = findNearestKovWhimsOutlet(nLat, nLng, { preferredOutlet, outlets });

  let expectedOutlet = null;
  if (preferredOutlet) {
    const scoredExpected = outlets
      .map((o) => ({ o, score: getPreferredOutletScore(o.nama_outlet, preferredOutlet) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    if (scoredExpected.length) {
      const exp = scoredExpected[0].o;
      expectedOutlet = {
        ...exp,
        distance_m: Math.round(haversineDistanceMeters(nLat, nLng, exp.lat, exp.lng))
      };
    }
  }

  const detectedOutletName = (detected && detected.nama_outlet) || (nearest && nearest.nama_outlet) || '';
  const refOutlet = detected || expectedOutlet || nearest;
  const distanceM = detected
    ? detected.distance_m
    : (expectedOutlet ? expectedOutlet.distance_m : (nearest ? nearest.distance_m : null));
  const radiusM = refOutlet ? (Number(refOutlet.radius_m) || 350) : 350;
  const withinRadius = detected ? 1 : (distanceM !== null ? (distanceM <= (radiusM + accuracyPad) ? 1 : 0) : null);
  const outletMismatch = Boolean(
    expectedOutlet && detected && getPreferredOutletScore(detected.nama_outlet, expectedOutlet.nama_outlet) === 0
  );

  return {
    hasCoords: true,
    detected,
    nearest,
    expected: expectedOutlet,
    accuracy_m: cleanAcc,
    detected_outlet: detectedOutletName,
    distance_m: distanceM,
    radius_m: radiusM,
    within_radius: withinRadius,
    outlet_mismatch: outletMismatch
  };
}

function findMatchingEmployee({ employee_id = null, employee_no = '', nama = '' } = {}) {
  const selectCols = `id, candidate_id, employee_no, nama_resmi, raw_name, divisi, jabatan, nama_outlet, company_id,
    email, nik, no_hp, tanggal_lahir, bank, no_rekening, nama_rekening, address, hired_date, attendapp_id, profile_updated_at`;
  try {
    if (employee_id) {
      const byId = db.sqlite.prepare(
        `SELECT ${selectCols} FROM attendance_employees WHERE id = ?`
      ).get(Number(employee_id));
      if (byId) return byId;
    }
    const cleanNo = String(employee_no || '').trim();
    if (cleanNo) {
      const byNo = db.sqlite.prepare(
        `SELECT ${selectCols} FROM attendance_employees WHERE employee_no = ? LIMIT 1`
      ).get(cleanNo);
      if (byNo) return byNo;
    }
    const cleanName = String(nama || '').trim().toLowerCase();
    if (cleanName) {
      const exact = db.sqlite.prepare(
        `SELECT ${selectCols} FROM attendance_employees WHERE LOWER(TRIM(nama_resmi)) = ? OR LOWER(TRIM(raw_name)) = ? LIMIT 1`
      ).get(cleanName, cleanName);
      if (exact) return exact;

      const tokens = cleanName.split(/\s+/).filter((t) => t.length >= 3);
      if (tokens.length > 0) {
        const allEmps = db.sqlite.prepare(
          `SELECT ${selectCols} FROM attendance_employees`
        ).all();
        let best = null;
        let bestScore = 0;
        for (const emp of allEmps) {
          const target = `${emp.nama_resmi || ''} ${emp.raw_name || ''}`.toLowerCase();
          const score = tokens.filter((t) => target.includes(t)).length;
          if (score > bestScore && score >= Math.min(2, tokens.length)) {
            bestScore = score;
            best = emp;
          }
        }
        if (best) return best;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function syncAllUsersWithEmployees() {
  let linkedCount = 0;
  try {
    const users = db.sqlite.prepare('SELECT id, username, nama, employee_id, employee_no, nama_outlet, company_id FROM users').all();
    for (const u of users) {
      const emp = findMatchingEmployee({ employee_id: u.employee_id, employee_no: u.employee_no, nama: u.nama });
      if (!emp) continue;
      const nextOutlet = u.nama_outlet || emp.nama_outlet || '';
      const nextNo = u.employee_no || emp.employee_no || '';
      let nextCompanyId = u.company_id || emp.company_id || null;
      if (!nextCompanyId && nextOutlet) {
        const comp = db.sqlite.prepare('SELECT id FROM companies WHERE LOWER(nama_outlet) = LOWER(?) LIMIT 1').get(nextOutlet);
        if (comp) nextCompanyId = comp.id;
      }
      if (!u.employee_id || u.employee_no !== nextNo || u.nama_outlet !== nextOutlet || u.company_id !== nextCompanyId) {
        db.sqlite.prepare(
          'UPDATE users SET employee_id = ?, employee_no = ?, nama_outlet = ?, company_id = ? WHERE id = ?'
        ).run(emp.id, nextNo, nextOutlet, nextCompanyId, u.id);
        linkedCount += 1;
      }
      db.sqlite.prepare(
        `UPDATE selfie_attendance_logs
         SET employee_id = COALESCE(employee_id, ?),
             employee_no = CASE WHEN employee_no = '' THEN ? ELSE employee_no END,
             divisi = CASE WHEN divisi = '' THEN ? ELSE divisi END
         WHERE user_id = ? AND (employee_id IS NULL OR employee_no = '' OR divisi = '')`
      ).run(emp.id, nextNo, emp.divisi || '', u.id);
    }
    backfillSelfieValidationAndSync();
  } catch {
    // ignore if attendance_employees not ready
  }
  return linkedCount;
}

function listEmployeesForLinking() {
  try {
    return db.sqlite.prepare(
      `SELECT id, employee_no, COALESCE(NULLIF(TRIM(nama_resmi), ''), raw_name) AS nama, divisi, jabatan, nama_outlet, company_id
       FROM attendance_employees
       ORDER BY nama ASC`
    ).all();
  } catch {
    return [];
  }
}

function linkUserToEmployee(userId, payload) {
  const uid = parseInt(userId, 10);
  if (!Number.isFinite(uid)) {
    throw new Error('ID akun harus valid.');
  }
  const opts = typeof payload === 'object' && payload !== null ? payload : { employee_id: payload };
  const rawEmpId = opts.employee_id !== undefined && opts.employee_id !== null && String(opts.employee_id).trim() !== ''
    ? parseInt(opts.employee_id, 10)
    : null;
  const hasExplicitOutlet = typeof opts.nama_outlet === 'string' && opts.nama_outlet.trim().length > 0;
  const hasExplicitDivisi = typeof opts.divisi === 'string' && opts.divisi.trim().length > 0;

  const existingUser = db.sqlite.prepare('SELECT id, employee_id, employee_no, nama_outlet, company_id, reviewer_divisions FROM users WHERE id = ?').get(uid);
  if (!existingUser) throw new Error('Akun tidak ditemukan.');

  let emp = null;
  if (Number.isFinite(rawEmpId)) {
    emp = findMatchingEmployee({ employee_id: rawEmpId });
    if (!emp) throw new Error('Data karyawan KOV tidak ditemukan.');
  } else if (!hasExplicitOutlet && !hasExplicitDivisi) {
    throw new Error('Pilih karyawan KOV, outlet, atau divisi yang ingin dikaitkan.');
  }

  const finalEmpId = emp ? emp.id : existingUser.employee_id || null;
  const finalEmpNo = emp ? (emp.employee_no || '') : (existingUser.employee_no || '');
  const finalOutlet = hasExplicitOutlet
    ? opts.nama_outlet.trim()
    : (emp?.nama_outlet || existingUser.nama_outlet || '');
  const finalDivisi = hasExplicitDivisi
    ? opts.divisi.trim()
    : (emp?.divisi || existingUser.reviewer_divisions || '');

  let companyId = emp?.company_id || existingUser.company_id || null;
  if (finalOutlet) {
    const comp = db.sqlite.prepare('SELECT id FROM companies WHERE LOWER(nama_outlet) = LOWER(?) LIMIT 1').get(finalOutlet);
    if (comp) companyId = comp.id;
  }

  db.sqlite.prepare(
    'UPDATE users SET employee_id = ?, employee_no = ?, nama_outlet = ?, company_id = ?, reviewer_divisions = ? WHERE id = ?'
  ).run(finalEmpId, finalEmpNo, finalOutlet, companyId, finalDivisi, uid);

  if (finalEmpId) {
    try {
      db.sqlite.prepare(
        `UPDATE selfie_attendance_logs
         SET employee_id = ?,
             employee_no = CASE WHEN ? != '' THEN ? ELSE employee_no END,
             divisi = CASE WHEN ? != '' THEN ? ELSE divisi END,
             outlet = CASE WHEN outlet = '' THEN ? ELSE outlet END
         WHERE user_id = ?`
      ).run(finalEmpId, finalEmpNo, finalEmpNo, finalDivisi, finalDivisi, finalOutlet, uid);
      backfillSelfieValidationAndSync();
    } catch {}
  }

  return db.sqlite.prepare(
    'SELECT id, username, nama, role, employee_id, employee_no, nama_outlet, company_id, reviewer_divisions, account_status, can_edit_selfie FROM users WHERE id = ?'
  ).get(uid);
}

function getMobileUserProfile(user = {}) {
  const emp = findMatchingEmployee({
    employee_id: user.employee_id,
    employee_no: user.employee_no,
    nama: user.nama
  });
  let cand = null;
  if (emp && (!emp.tanggal_lahir || !emp.no_hp || !emp.nik || !emp.address || !emp.email)) {
    try {
      if (emp.candidate_id) {
        cand = db.sqlite.prepare(
          'SELECT email, no_hp, tanggal_lahir, nomor_ktp, alamat_domisili FROM candidates WHERE id = ?'
        ).get(emp.candidate_id);
      } else if (emp.email) {
        cand = db.sqlite.prepare(
          'SELECT email, no_hp, tanggal_lahir, nomor_ktp, alamat_domisili FROM candidates WHERE LOWER(email) = LOWER(?) ORDER BY id DESC LIMIT 1'
        ).get(emp.email);
      }
    } catch {}
  }
  const rawBirth = String(emp?.tanggal_lahir || cand?.tanggal_lahir || '').trim();
  const normalizedBirth = normalizeDateToIso(rawBirth) || rawBirth;
  const fallbackPhone = normalizeEmployeePhone(cand?.no_hp || '');
  const canEditSelfie = String(user.role || '').toLowerCase() === 'superadmin' || Number(user.can_edit_selfie) === 1;
  return {
    id: user.id,
    username: user.username,
    nama: emp?.nama_resmi || user.nama || user.username,
    role: user.role,
    divisi: String(user.reviewer_divisions || '').trim() || emp?.divisi || (String(user.role || '').toLowerCase() === 'superadmin' ? 'Management / Super Admin' : 'Operasional / Karyawan'),
    jabatan: emp?.jabatan || '',
    employee_id: emp?.id || user.employee_id || null,
    employee_no: user.employee_no || emp?.employee_no || '',
    nama_outlet: user.nama_outlet || emp?.nama_outlet || '',
    email: emp?.email || cand?.email || '',
    no_hp: emp?.no_hp || fallbackPhone || '',
    tanggal_lahir: normalizedBirth,
    nik: emp?.nik || cand?.nomor_ktp || '',
    bank: emp?.bank || '',
    no_rekening: emp?.no_rekening || '',
    nama_rekening: emp?.nama_rekening || '',
    address: emp?.address || cand?.alamat_domisili || '',
    profile_updated_at: emp?.profile_updated_at || null,
    can_edit_selfie: canEditSelfie
  };
}

function normalizeEmployeePhone(raw) {
  let clean = String(raw || '').trim().replace(/[\s\-().]/g, '');
  if (!clean) return '';
  if (clean.startsWith('+62')) clean = '0' + clean.slice(3);
  else if (clean.startsWith('62') && clean.length >= 10) clean = '0' + clean.slice(2);
  return clean;
}

function applyEmployeeCoreProfileUpdate(emp, payload = {}, { allowOrgFields = false } = {}) {
  if (!emp || !emp.id) {
    throw new Error('Data karyawan core tidak ditemukan.');
  }

  const nextEmail = payload.email !== undefined ? String(payload.email || '').trim().toLowerCase() : (emp.email || '');
  if (nextEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(nextEmail)) {
    throw new Error('Format email tidak valid.');
  }

  const rawPhoneInput = payload.no_hp !== undefined
    ? payload.no_hp
    : (payload.no_telepon !== undefined ? payload.no_telepon : (payload.no_tlpn !== undefined ? payload.no_tlpn : payload.phone));
  const nextPhone = rawPhoneInput !== undefined ? normalizeEmployeePhone(rawPhoneInput) : (emp.no_hp || '');
  if (nextPhone && !/^0\d{8,14}$/.test(nextPhone)) {
    throw new Error('Nomor HP / Telepon harus diawali 0 atau +62 (9-15 digit).');
  }

  let nextBirth = emp.tanggal_lahir || '';
  if (payload.tanggal_lahir !== undefined) {
    const rawBirth = String(payload.tanggal_lahir || '').trim();
    if (!rawBirth) {
      nextBirth = '';
    } else {
      const isoBirth = normalizeDateToIso(rawBirth);
      if (!isoBirth || !/^\d{4}-\d{2}-\d{2}$/.test(isoBirth)) {
        throw new Error('Format tanggal lahir harus DD/MM/YYYY atau YYYY-MM-DD yang valid.');
      }
      nextBirth = isoBirth;
    }
  }

  const cleanDash = (v) => {
    const s = String(v || '').trim();
    return s === '-' || s === '—' ? '' : s;
  };
  const nextBank = payload.bank !== undefined ? cleanDash(payload.bank).slice(0, 60) : (emp.bank || '');
  const nextNoRek = payload.no_rekening !== undefined
    ? cleanDash(payload.no_rekening).replace(/[\s\-]/g, '')
    : (emp.no_rekening || '');
  if (nextNoRek && !/^\d{5,30}$/.test(nextNoRek)) {
    throw new Error('Nomor rekening harus berupa angka 5-30 digit.');
  }
  const nextNamaRek = payload.nama_rekening !== undefined
    ? cleanDash(payload.nama_rekening).slice(0, 120)
    : (emp.nama_rekening || '');

  const rawAddr = payload.address !== undefined ? payload.address : payload.alamat;
  const nextAddr = rawAddr !== undefined ? String(rawAddr || '').trim().slice(0, 300) : (emp.address || '');

  const nextNik = payload.nik !== undefined
    ? cleanDash(payload.nik).replace(/\s+/g, '')
    : (emp.nik || '');
  if (nextNik && !/^\d{16}$/.test(nextNik)) {
    throw new Error('Nomor KTP (NIK) harus 16 digit angka.');
  }

  const nextDivisi = allowOrgFields && payload.divisi !== undefined
    ? String(payload.divisi || '').trim().slice(0, 80) || emp.divisi || ''
    : (emp.divisi || '');
  const nextJabatan = allowOrgFields && payload.jabatan !== undefined
    ? String(payload.jabatan || '').trim().slice(0, 80)
    : (emp.jabatan || '');

  db.sqlite.prepare(
    `UPDATE attendance_employees
     SET email = ?, no_hp = ?, tanggal_lahir = ?, bank = ?, no_rekening = ?, nama_rekening = ?, address = ?, nik = ?,
         divisi = ?, jabatan = ?, profile_updated_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(nextEmail, nextPhone, nextBirth, nextBank, nextNoRek, nextNamaRek, nextAddr, nextNik, nextDivisi, nextJabatan, emp.id);

  // Keep cached karyawan snapshot synchronized immediately for /admin/karyawan and /karyawan views
  try {
    const snap = db.sqlite.prepare("SELECT rows_json FROM attendapp_snapshots WHERE module_key = 'karyawan'").get();
    if (snap && snap.rows_json) {
      const rows = JSON.parse(snap.rows_json);
      if (Array.isArray(rows)) {
        let touched = false;
        for (const r of rows) {
          const metaId = r?._meta?.id;
          const rowEmpNo = String(r['ID'] || r?._meta?.id_on_company || '').trim();
          const sameId = emp.attendapp_id && metaId && Number(metaId) === Number(emp.attendapp_id);
          const sameNo = rowEmpNo && rowEmpNo !== 'R' && emp.employee_no && rowEmpNo === String(emp.employee_no);
          if (sameId || sameNo) {
            r['Email'] = nextEmail;
            r['NIK'] = nextNik;
            r['Bank'] = nextBank;
            r['No Rekening'] = nextNoRek;
            r['Nama Rekening'] = nextNamaRek;
            r['No HP'] = nextPhone;
            if (r._meta) {
              r._meta.email = nextEmail;
              r._meta.nik = nextNik;
              r._meta.bank = nextBank;
              r._meta.no_rekening = nextNoRek;
              r._meta.nama_rekening = nextNamaRek;
              r._meta.address = nextAddr;
              r._meta.birth = nextBirth;
              r._meta.phone = nextPhone;
            }
            touched = true;
            break;
          }
        }
        if (touched) {
          db.sqlite.prepare("UPDATE attendapp_snapshots SET rows_json = ? WHERE module_key = 'karyawan'").run(JSON.stringify(rows));
        }
      }
    }
  } catch {}

  const updatedEmp = findMatchingEmployee({ employee_id: emp.id });
  // Push best-effort update to upstream AttendApp if configured (never fails local update)
  if (updatedEmp && updatedEmp.attendapp_id) {
    pushEmployeeProfileToAttendApp(updatedEmp).catch(() => {});
  }
  return updatedEmp;
}

function updateEmployeeCoreById(employeeId, payload = {}) {
  const emp = findMatchingEmployee({ employee_id: Number(employeeId) });
  if (!emp) {
    throw new Error('Karyawan tidak ditemukan di database.');
  }
  return applyEmployeeCoreProfileUpdate(emp, payload, { allowOrgFields: true });
}

function updateMobileEmployeeProfile(user = {}, payload = {}) {
  if (!user || !user.id) {
    throw new Error('Akun pengguna tidak valid.');
  }

  let emp = findMatchingEmployee({
    employee_id: user.employee_id,
    employee_no: user.employee_no,
    nama: user.nama
  });

  if (!emp) {
    const fallbackOutlet = String(user.nama_outlet || 'KOV Group').trim();
    const fallbackEmpNo = String(user.employee_no || `USR-${user.id}`).trim();
    const fallbackNama = String(user.nama || user.username || 'Karyawan').trim();
    const fallbackDiv = String(user.reviewer_divisions || 'Operasional').trim();
    let compId = user.company_id || null;
    if (!compId && fallbackOutlet) {
      const comp = db.sqlite.prepare('SELECT id FROM companies WHERE LOWER(nama_outlet) = LOWER(?) LIMIT 1').get(fallbackOutlet);
      if (comp) compId = comp.id;
    }
    const existingPair = db.sqlite.prepare(
      'SELECT id FROM attendance_employees WHERE nama_outlet = ? AND employee_no = ?'
    ).get(fallbackOutlet, fallbackEmpNo);
    let newEmpId = existingPair?.id;
    if (!newEmpId) {
      const info = db.sqlite.prepare(
        `INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, company_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
      ).run(fallbackOutlet, fallbackEmpNo, fallbackNama, fallbackNama, fallbackDiv, compId);
      newEmpId = Number(info.lastInsertRowid);
    }
    db.sqlite.prepare('UPDATE users SET employee_id = ?, employee_no = COALESCE(NULLIF(employee_no, \'\'), ?) WHERE id = ?')
      .run(newEmpId, fallbackEmpNo, user.id);
    emp = findMatchingEmployee({ employee_id: newEmpId });
  }

  const updatedEmp = applyEmployeeCoreProfileUpdate(emp, payload, { allowOrgFields: false });

  if (!user.employee_id || Number(user.employee_id) !== Number(emp.id)) {
    try {
      db.sqlite.prepare('UPDATE users SET employee_id = ? WHERE id = ?').run(emp.id, user.id);
    } catch {}
  }

  return getMobileUserProfile({
    ...user,
    employee_id: emp.id,
    employee_no: updatedEmp?.employee_no || user.employee_no,
    nama_outlet: updatedEmp?.nama_outlet || user.nama_outlet
  });
}

function ensureSelfieStorage() {
  fs.mkdirSync(SELFIE_DIR, { recursive: true });
}

function ensureSelfieTable() {
  db.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS selfie_attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT NULL,
      username TEXT DEFAULT '',
      nama_karyawan TEXT NOT NULL,
      outlet TEXT DEFAULT '',
      status_absen TEXT NOT NULL DEFAULT 'Check-In',
      tanggal TEXT NOT NULL,
      waktu TEXT NOT NULL,
      lokasi TEXT NOT NULL,
      latitude REAL DEFAULT NULL,
      longitude REAL DEFAULT NULL,
      foto_selfie TEXT DEFAULT '',
      catatan TEXT DEFAULT '',
      is_edited INTEGER DEFAULT 0,
      edited_by TEXT DEFAULT '',
      edited_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  db.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS mobile_tokens (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  try { db.sqlite.exec('ALTER TABLE users ADD COLUMN can_edit_selfie INTEGER DEFAULT 0;'); } catch {}
  try { db.sqlite.exec('ALTER TABLE selfie_attendance_logs ADD COLUMN employee_id INTEGER DEFAULT NULL;'); } catch {}
  try { db.sqlite.exec("ALTER TABLE selfie_attendance_logs ADD COLUMN employee_no TEXT DEFAULT '';"); } catch {}
  try { db.sqlite.exec("ALTER TABLE selfie_attendance_logs ADD COLUMN divisi TEXT DEFAULT '';"); } catch {}
  try { db.sqlite.exec('ALTER TABLE selfie_attendance_logs ADD COLUMN accuracy_m REAL DEFAULT NULL;'); } catch {}
  try { db.sqlite.exec("ALTER TABLE selfie_attendance_logs ADD COLUMN detected_outlet TEXT DEFAULT '';"); } catch {}
  try { db.sqlite.exec('ALTER TABLE selfie_attendance_logs ADD COLUMN distance_m INTEGER DEFAULT NULL;'); } catch {}
  try { db.sqlite.exec('ALTER TABLE selfie_attendance_logs ADD COLUMN radius_m INTEGER DEFAULT 350;'); } catch {}
  try { db.sqlite.exec('ALTER TABLE selfie_attendance_logs ADD COLUMN within_radius INTEGER DEFAULT NULL;'); } catch {}
  try { db.sqlite.exec("ALTER TABLE selfie_attendance_logs ADD COLUMN validation_status TEXT DEFAULT 'Pending';"); } catch {}
  try { db.sqlite.exec('ALTER TABLE selfie_attendance_logs ADD COLUMN validated_by_id INTEGER DEFAULT NULL;'); } catch {}
  try { db.sqlite.exec("ALTER TABLE selfie_attendance_logs ADD COLUMN validated_by_nama TEXT DEFAULT '';"); } catch {}
  try { db.sqlite.exec("ALTER TABLE selfie_attendance_logs ADD COLUMN validated_by_role TEXT DEFAULT '';"); } catch {}
  try { db.sqlite.exec('ALTER TABLE selfie_attendance_logs ADD COLUMN validated_at DATETIME DEFAULT NULL;'); } catch {}
  try { db.sqlite.exec("ALTER TABLE selfie_attendance_logs ADD COLUMN validation_note TEXT DEFAULT '';"); } catch {}
  try {
    db.sqlite.exec('CREATE INDEX IF NOT EXISTS idx_selfie_validation ON selfie_attendance_logs(validation_status, tanggal);');
    db.sqlite.exec('CREATE INDEX IF NOT EXISTS idx_selfie_emp ON selfie_attendance_logs(employee_id, tanggal);');
  } catch {}
}

function getCanonicalSelfieEmpNo(row = {}) {
  const clean = String(row.employee_no || '').trim();
  if (clean) return clean;
  return `USR-${row.user_id || row.id}`;
}

function syncSelfieRowToAttendanceLogs(row) {
  if (!row || !row.tanggal || !row.waktu) return;
  const empNo = getCanonicalSelfieEmpNo(row);
  const tapTime = `${row.tanggal} ${row.waktu}`;
  const vStatus = String(row.validation_status || 'Pending').trim();
  const verifyMode = vStatus === 'Valid'
    ? 'Selfie GPS (Valid)'
    : (vStatus === 'Ditolak' ? 'Selfie GPS (Ditolak)' : 'Selfie GPS');
  try {
    db.sqlite.prepare(
      `INSERT INTO attendance_logs
       (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode, employee_id)
       VALUES (0, ?, 'Selfie GPS', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id, employee_no, waktu_absen) DO UPDATE SET
         nama_outlet = excluded.nama_outlet,
         merk = 'Selfie GPS',
         nama_karyawan = excluded.nama_karyawan,
         status_absen = excluded.status_absen,
         verify_mode = excluded.verify_mode,
         employee_id = COALESCE(excluded.employee_id, attendance_logs.employee_id)`
    ).run(
      row.outlet || '',
      empNo,
      row.nama_karyawan || row.username || '',
      tapTime,
      row.status_absen === 'Check-Out' ? 'Check-Out' : 'Check-In',
      verifyMode,
      row.employee_id || null
    );
  } catch {
    // Non-fatal if attendance_logs unavailable during early bootstrap
  }
}

function backfillSelfieValidationAndSync() {
  try {
    db.sqlite.prepare(
      "UPDATE selfie_attendance_logs SET validation_status = 'Pending' WHERE validation_status IS NULL OR TRIM(validation_status) = ''"
    ).run();

    const rows = db.sqlite.prepare(
      `SELECT s.*, u.employee_id AS u_emp_id, u.employee_no AS u_emp_no, u.nama_outlet AS u_outlet
       FROM selfie_attendance_logs s
       LEFT JOIN users u ON u.id = s.user_id
       ORDER BY s.id DESC LIMIT 1500`
    ).all();
    const outlets = getKovWhimsOutletsGeo();

    for (const r of rows) {
      let empId = r.employee_id || r.u_emp_id || null;
      let empNo = String(r.employee_no || r.u_emp_no || '').trim();
      let divisi = String(r.divisi || '').trim();
      let outlet = String(r.outlet || '').trim();
      let preferred = String(r.u_outlet || outlet || '').trim();

      if (!empId || !empNo || !divisi || !preferred) {
        const matched = findMatchingEmployee({ employee_id: empId, employee_no: empNo, nama: r.nama_karyawan });
        if (matched) {
          empId = empId || matched.id;
          empNo = empNo || matched.employee_no || '';
          divisi = divisi || matched.divisi || '';
          preferred = preferred || matched.nama_outlet || '';
          outlet = outlet || matched.nama_outlet || '';
        }
      }

      let geoPatch = null;
      if (r.latitude !== null && r.latitude !== undefined && r.longitude !== null && r.longitude !== undefined && (r.within_radius === null || r.distance_m === null)) {
        geoPatch = evaluateSelfieGeolocation(r.latitude, r.longitude, {
          accuracyM: r.accuracy_m || 0,
          preferredOutlet: preferred,
          outlets
        });
      }

      const needRowPatch = (empId && empId !== r.employee_id)
        || (empNo && empNo !== r.employee_no)
        || (divisi && divisi !== r.divisi)
        || (outlet && outlet !== r.outlet)
        || Boolean(geoPatch);

      if (needRowPatch) {
        db.sqlite.prepare(
          `UPDATE selfie_attendance_logs
           SET employee_id = COALESCE(?, employee_id),
               employee_no = CASE WHEN ? != '' THEN ? ELSE employee_no END,
               divisi = CASE WHEN ? != '' THEN ? ELSE divisi END,
               outlet = CASE WHEN ? != '' THEN ? ELSE outlet END,
               detected_outlet = COALESCE(?, detected_outlet),
               distance_m = COALESCE(?, distance_m),
               radius_m = COALESCE(?, radius_m),
               within_radius = COALESCE(?, within_radius)
           WHERE id = ?`
        ).run(
          empId,
          empNo, empNo,
          divisi, divisi,
          outlet, outlet,
          geoPatch ? geoPatch.detected_outlet : null,
          geoPatch ? geoPatch.distance_m : null,
          geoPatch ? geoPatch.radius_m : null,
          geoPatch ? geoPatch.within_radius : null,
          r.id
        );
      }

      syncSelfieRowToAttendanceLogs({
        ...r,
        employee_id: empId,
        employee_no: empNo,
        outlet
      });
    }
  } catch {
    // Backfill is best-effort at boot
  }
}

ensureSelfieTable();
ensureSelfieStorage();
backfillSelfieValidationAndSync();

function getJakartaNowParts() {
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const iso = now.toISOString();
  return {
    tanggal: iso.slice(0, 10),
    waktu: iso.slice(11, 19)
  };
}

function getSelfieSettings() {
  return new Promise((resolve) => {
    db.get('SELECT value FROM system_settings WHERE key = ?', [SETTINGS_KEY], (err, row) => {
      const defaults = {
        allow_location_edit: true,
        allow_time_edit: true,
        default_location: 'Kantor / Outlet KOV'
      };
      if (err || !row || !row.value) return resolve(defaults);
      try {
        const parsed = JSON.parse(row.value);
        resolve({
          allow_location_edit: parsed.allow_location_edit !== false,
          allow_time_edit: parsed.allow_time_edit !== false,
          default_location: String(parsed.default_location || defaults.default_location).trim()
        });
      } catch {
        resolve(defaults);
      }
    });
  });
}

function saveSelfieSettings(payload = {}) {
  const next = {
    allow_location_edit: Boolean(payload.allow_location_edit),
    allow_time_edit: Boolean(payload.allow_time_edit),
    default_location: String(payload.default_location || 'Kantor / Outlet KOV').trim()
  };
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
      [SETTINGS_KEY, JSON.stringify(next)],
      (err) => (err ? reject(err) : resolve(next))
    );
  });
}

/**
 * Validate and save a base64 data-URI selfie image (JPEG/PNG/WEBP) to storage/selfies.
 */
function saveBase64Selfie(dataUri) {
  const raw = String(dataUri || '').trim();
  const m = raw.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) {
    throw new Error('Foto selfie tidak valid (wajib gambar JPEG/PNG/WEBP).');
  }
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 100 || buf.length > 5 * 1024 * 1024) {
    throw new Error('Ukuran foto selfie harus antara 100 byte hingga 5 MB.');
  }
  // Magic byte verification
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isWebp = buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  if (!isJpeg && !isPng && !isWebp) {
    throw new Error('Isi file foto selfie bukan gambar yang valid.');
  }

  ensureSelfieStorage();
  const ext = isPng ? 'png' : (isWebp ? 'webp' : 'jpg');
  const filename = `selfie-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(SELFIE_DIR, filename), buf);
  return filename;
}

async function createSelfieLog(payload = {}, user = {}) {
  const settings = await getSelfieSettings();
  const canEdit = isUserAllowedToEditSelfie(user);
  const namaKaryawan = canEdit
    ? String(payload.nama_karyawan || user.nama || user.username || '').trim()
    : String(user.nama || user.username || '').trim();
  if (!namaKaryawan) throw new Error('Nama karyawan wajib diisi.');

  const statusAbsen = payload.status_absen === 'Check-Out' ? 'Check-Out' : 'Check-In';

  const serverNow = getJakartaNowParts();
  let tanggal = serverNow.tanggal;
  let waktu = serverNow.waktu;
  if (canEdit && settings.allow_time_edit) {
    if (payload.tanggal && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.tanggal).trim())) {
      tanggal = String(payload.tanggal).trim();
    }
    if (payload.waktu && /^\d{2}:\d{2}(:\d{2})?$/.test(String(payload.waktu).trim())) {
      const t = String(payload.waktu).trim();
      waktu = t.length === 5 ? `${t}:00` : t;
    }
  }

  const lat = payload.latitude !== undefined && payload.latitude !== null && payload.latitude !== '' ? Number(payload.latitude) : null;
  const lng = payload.longitude !== undefined && payload.longitude !== null && payload.longitude !== '' ? Number(payload.longitude) : null;
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const accuracyM = Number(payload.accuracy_m ?? payload.accuracy ?? 0);

  const matchedEmp = findMatchingEmployee({
    employee_id: user.employee_id,
    employee_no: user.employee_no,
    nama: namaKaryawan
  });
  const preferredOutlet = String(user.nama_outlet || matchedEmp?.nama_outlet || '').trim();
  const geo = hasCoords
    ? evaluateSelfieGeolocation(lat, lng, { accuracyM, preferredOutlet })
    : null;
  const detected = geo?.detected || null;

  const outlet = canEdit
    ? String(payload.outlet || detected?.nama_outlet || preferredOutlet || '').trim()
    : String(detected?.nama_outlet || preferredOutlet || '').trim();

  let lokasi = detected ? `${detected.nama_outlet} — ${detected.alamat}` : settings.default_location;
  if (canEdit && settings.allow_location_edit && payload.lokasi && String(payload.lokasi).trim()) {
    lokasi = String(payload.lokasi).trim();
  } else if (!detected && hasCoords) {
    lokasi = `${settings.default_location} (${lat.toFixed(6)}, ${lng.toFixed(6)})`;
  }

  let fotoFilename = '';
  if (payload.foto_selfie_file) {
    fotoFilename = path.basename(String(payload.foto_selfie_file));
  } else if (payload.foto_selfie) {
    fotoFilename = saveBase64Selfie(payload.foto_selfie);
  } else {
    throw new Error('Foto selfie wajib diambil atau diunggah.');
  }

  const catatan = String(payload.catatan || '').trim();
  const empId = user.employee_id || matchedEmp?.id || null;
  const empNo = user.employee_no || matchedEmp?.employee_no || '';
  const divisi = matchedEmp?.divisi || '';
  const finalOutlet = outlet || matchedEmp?.nama_outlet || '';

  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO selfie_attendance_logs
       (user_id, employee_id, employee_no, divisi, username, nama_karyawan, outlet, status_absen, tanggal, waktu, lokasi,
        latitude, longitude, accuracy_m, detected_outlet, distance_m, radius_m, within_radius, foto_selfie, catatan, validation_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
      [
        user.id || null,
        empId,
        empNo,
        divisi,
        String(user.username || ''),
        namaKaryawan,
        finalOutlet,
        statusAbsen,
        tanggal,
        waktu,
        lokasi,
        hasCoords ? lat : null,
        hasCoords ? lng : null,
        geo ? geo.accuracy_m : null,
        geo ? geo.detected_outlet : '',
        geo ? geo.distance_m : null,
        geo ? geo.radius_m : 350,
        geo ? geo.within_radius : null,
        fotoFilename,
        catatan
      ],
      function (err) {
        if (err) return reject(err);
        db.get('SELECT * FROM selfie_attendance_logs WHERE id = ?', [this.lastID], (gErr, row) => {
          if (gErr) return reject(gErr);
          // Always sync selfie tap into attendance_logs (even if employee_no is blank, using fallback USR-...)
          syncSelfieRowToAttendanceLogs(row);
          try {
            require('./attendanceLeaveService').emitAttendanceChange({
              type: 'selfie_tap',
              id: row.id,
              tanggal: row.tanggal,
              outlet: row.outlet,
              employee_id: row.employee_id || null,
              validation_status: row.validation_status || 'Pending'
            });
          } catch {}
          try {
            require('./webNotificationService').dispatchRoleEvent('selfie_submitted', row).catch(() => {});
          } catch {}
          resolve(row);
        });
      }
    );
  });
}

function listSelfieLogs({ limit = 100, username = '', userId = null } = {}) {
  return new Promise((resolve) => {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const hasUid = Number.isFinite(Number(userId)) && Number(userId) > 0;
    const cleanUser = String(username || '').trim();
    if (hasUid && cleanUser) {
      db.all(
        'SELECT * FROM selfie_attendance_logs WHERE (user_id = ? OR username = ?) ORDER BY tanggal DESC, waktu DESC, id DESC LIMIT ?',
        [Number(userId), cleanUser, safeLimit],
        (err, rows) => resolve(err ? [] : (rows || []))
      );
    } else if (hasUid) {
      db.all(
        'SELECT * FROM selfie_attendance_logs WHERE user_id = ? ORDER BY tanggal DESC, waktu DESC, id DESC LIMIT ?',
        [Number(userId), safeLimit],
        (err, rows) => resolve(err ? [] : (rows || []))
      );
    } else if (cleanUser) {
      db.all(
        'SELECT * FROM selfie_attendance_logs WHERE username = ? ORDER BY tanggal DESC, waktu DESC, id DESC LIMIT ?',
        [cleanUser, safeLimit],
        (err, rows) => resolve(err ? [] : (rows || []))
      );
    } else {
      db.all(
        'SELECT * FROM selfie_attendance_logs ORDER BY tanggal DESC, waktu DESC, id DESC LIMIT ?',
        [safeLimit],
        (err, rows) => resolve(err ? [] : (rows || []))
      );
    }
  });
}

function updateSelfieLog(id, payload = {}, editorUsername = 'admin') {
  const numId = parseInt(id, 10);
  if (!Number.isFinite(numId)) return Promise.reject(new Error('ID log tidak valid.'));

  const tanggal = String(payload.tanggal || '').trim();
  const waktuRaw = String(payload.waktu || '').trim();
  const lokasi = String(payload.lokasi || '').trim();
  const statusAbsen = payload.status_absen === 'Check-Out' ? 'Check-Out' : 'Check-In';
  const catatan = String(payload.catatan || '').trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) {
    return Promise.reject(new Error('Format tanggal harus YYYY-MM-DD.'));
  }
  if (!/^\d{2}:\d{2}(:\d{2})?$/.test(waktuRaw)) {
    return Promise.reject(new Error('Format jam harus HH:MM atau HH:MM:SS.'));
  }
  if (!lokasi) {
    return Promise.reject(new Error('Lokasi wajib diisi.'));
  }
  const waktu = waktuRaw.length === 5 ? `${waktuRaw}:00` : waktuRaw;

  return new Promise((resolve, reject) => {
    db.get('SELECT * FROM selfie_attendance_logs WHERE id = ?', [numId], (preErr, oldRow) => {
      if (preErr) return reject(preErr);
      if (!oldRow) return reject(new Error('Data absen selfie tidak ditemukan.'));
      db.run(
        `UPDATE selfie_attendance_logs
         SET tanggal = ?, waktu = ?, lokasi = ?, status_absen = ?, catatan = ?,
             is_edited = 1, edited_by = ?, edited_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [tanggal, waktu, lokasi, statusAbsen, catatan, String(editorUsername || 'admin'), numId],
        function (err) {
          if (err) return reject(err);
          db.get('SELECT * FROM selfie_attendance_logs WHERE id = ?', [numId], (gErr, row) => {
            if (gErr) return reject(gErr);
            try {
              const oldTapTime = `${oldRow.tanggal} ${oldRow.waktu}`;
              const oldEmpNo = getCanonicalSelfieEmpNo(oldRow);
              db.sqlite.prepare(
                "DELETE FROM attendance_logs WHERE device_id = 0 AND merk = 'Selfie GPS' AND employee_no IN (?, ?) AND waktu_absen = ?"
              ).run(oldEmpNo, String(oldRow.employee_no || ''), oldTapTime);
              syncSelfieRowToAttendanceLogs(row);
              require('./attendanceLeaveService').emitAttendanceChange({
                type: 'selfie_updated',
                id: row.id,
                tanggal: row.tanggal,
                outlet: row.outlet,
                employee_id: row.employee_id || null
              });
            } catch {}
            resolve(row);
          });
        }
      );
    });
  });
}

function deleteSelfieLog(id) {
  const numId = parseInt(id, 10);
  if (!Number.isFinite(numId)) return Promise.reject(new Error('ID log tidak valid.'));
  return new Promise((resolve, reject) => {
    db.get('SELECT id, user_id, foto_selfie, employee_no, tanggal, waktu FROM selfie_attendance_logs WHERE id = ?', [numId], (gErr, row) => {
      if (gErr) return reject(gErr);
      if (!row) return reject(new Error('Data tidak ditemukan.'));
      db.run('DELETE FROM selfie_attendance_logs WHERE id = ?', [numId], (dErr) => {
        if (dErr) return reject(dErr);
        try {
          const canonicalNo = getCanonicalSelfieEmpNo(row);
          db.sqlite.prepare(
            "DELETE FROM attendance_logs WHERE device_id = 0 AND merk = 'Selfie GPS' AND employee_no IN (?, ?) AND waktu_absen = ?"
          ).run(canonicalNo, String(row.employee_no || ''), `${row.tanggal} ${row.waktu}`);
        } catch {}
        if (row.foto_selfie) {
          const p = path.join(SELFIE_DIR, path.basename(row.foto_selfie));
          if (fs.existsSync(p)) {
            try { fs.unlinkSync(p); } catch {}
          }
        }
        resolve(true);
      });
    });
  });
}

function createServiceHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function normalizeValidationAction(action) {
  const act = String(action || '').toLowerCase().trim();
  if (act === 'valid' || act === 'approve' || act === 'disetujui' || act === 'setujui') return 'Valid';
  if (act === 'reject' || act === 'tolak' || act === 'ditolak' || act === 'invalid') return 'Ditolak';
  if (act === 'pending' || act === 'reset') return 'Pending';
  return '';
}

function resolveSelfieTargetUserId(row) {
  if (row?.user_id) return Number(row.user_id);
  if (row?.employee_id) {
    try {
      const u = db.sqlite.prepare('SELECT id FROM users WHERE employee_id = ? LIMIT 1').get(Number(row.employee_id));
      if (u) return Number(u.id);
    } catch {}
  }
  return null;
}

/**
 * Validate or reject a selfie attendance log (HRD / Manager / Superadmin).
 * Syncs verification status cleanly to attendance_logs and triggers SSE + optional push notification.
 */
function validateSelfieLog(actorUser = {}, selfieId, { action, validation_note = '' } = {}) {
  if (!canManageAttendanceRemarks(actorUser)) {
    throw createServiceHttpError('Akses ditolak: Hanya HRD, Manager, atau Super Admin yang berhak memvalidasi absen selfie.', 403);
  }
  const numId = parseInt(selfieId, 10);
  if (!Number.isFinite(numId)) {
    throw createServiceHttpError('ID absen selfie tidak valid.', 400);
  }
  const nextStatus = normalizeValidationAction(action);
  if (!nextStatus) {
    throw createServiceHttpError('Aksi validasi tidak valid (wajib valid / reject / pending).', 400);
  }

  const existing = db.sqlite.prepare('SELECT * FROM selfie_attendance_logs WHERE id = ?').get(numId);
  if (!existing) {
    throw createServiceHttpError('Data absen selfie tidak ditemukan.', 404);
  }

  const note = String(validation_note || '').trim().slice(0, 500);
  const actorName = String(actorUser.nama || actorUser.username || 'HRD / Manager').trim();
  const actorRole = String(actorUser.role || '').trim();

  if (nextStatus === 'Pending') {
    db.sqlite.prepare(
      `UPDATE selfie_attendance_logs
       SET validation_status = 'Pending',
           validated_by_id = NULL,
           validated_by_nama = '',
           validated_by_role = '',
           validated_at = NULL,
           validation_note = ?
       WHERE id = ?`
    ).run(note, numId);
  } else {
    db.sqlite.prepare(
      `UPDATE selfie_attendance_logs
       SET validation_status = ?,
           validated_by_id = ?,
           validated_by_nama = ?,
           validated_by_role = ?,
           validated_at = CURRENT_TIMESTAMP,
           validation_note = ?
       WHERE id = ?`
    ).run(nextStatus, actorUser.id || null, actorName, actorRole, note, numId);
  }

  const updated = db.sqlite.prepare('SELECT * FROM selfie_attendance_logs WHERE id = ?').get(numId);
  syncSelfieRowToAttendanceLogs(updated);

  try {
    require('./attendanceLeaveService').emitAttendanceChange({
      type: 'selfie_validated',
      id: updated.id,
      validation_status: updated.validation_status,
      tanggal: updated.tanggal,
      outlet: updated.outlet,
      employee_id: updated.employee_id || null
    });
  } catch {}

  if (nextStatus === 'Valid' || nextStatus === 'Ditolak') {
    const targetUid = resolveSelfieTargetUserId(updated);
    if (targetUid) {
      try {
        require('./webNotificationService').dispatchRoleEvent('selfie_validated', {
          ...updated,
          targetUserId: targetUid,
          actorName,
          note
        }).catch(() => {});
      } catch {}
    }
  }

  return {
    ...updated,
    foto_url: updated.foto_selfie ? `/api/absen-selfie/photo/${encodeURIComponent(updated.foto_selfie)}` : ''
  };
}

/**
 * Batch-validate pending selfie attendance logs (e.g. all pending logs within outlet GPS radius).
 */
function batchValidateSelfieLogs(actorUser = {}, { ids = [], within_radius_only = false, startDate = '', endDate = '', outlet = '', validation_note = '' } = {}) {
  if (!canManageAttendanceRemarks(actorUser)) {
    throw createServiceHttpError('Akses ditolak: Hanya HRD, Manager, atau Super Admin yang berhak memvalidasi absen selfie.', 403);
  }
  const actorName = String(actorUser.nama || actorUser.username || 'HRD / Manager').trim();
  const actorRole = String(actorUser.role || '').trim();
  const note = String(validation_note || '').trim().slice(0, 500);

  let targets = [];
  const cleanIds = Array.isArray(ids) ? ids.map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n)) : [];
  if (cleanIds.length) {
    const ph = cleanIds.map(() => '?').join(',');
    targets = db.sqlite.prepare(
      `SELECT * FROM selfie_attendance_logs WHERE id IN (${ph}) AND COALESCE(validation_status, 'Pending') = 'Pending'`
    ).all(...cleanIds);
  } else {
    const where = ["COALESCE(validation_status, 'Pending') = 'Pending'"];
    const params = [];
    if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      where.push('tanggal >= ?');
      params.push(startDate);
    }
    if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      where.push('tanggal <= ?');
      params.push(endDate);
    }
    if (outlet) {
      where.push('LOWER(TRIM(outlet)) = LOWER(TRIM(?))');
      params.push(outlet);
    }
    if (within_radius_only) {
      where.push('within_radius = 1');
    }
    targets = db.sqlite.prepare(
      `SELECT * FROM selfie_attendance_logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 1000`
    ).all(...params);
  }

  if (!targets.length) {
    return { updated_count: 0, logs: [] };
  }

  const updateStmt = db.sqlite.prepare(
    `UPDATE selfie_attendance_logs
     SET validation_status = 'Valid',
         validated_by_id = ?,
         validated_by_nama = ?,
         validated_by_role = ?,
         validated_at = CURRENT_TIMESTAMP,
         validation_note = CASE WHEN ? != '' THEN ? ELSE validation_note END
     WHERE id = ?`
  );
  db.sqlite.exec('BEGIN IMMEDIATE;');
  try {
    for (const t of targets) {
      updateStmt.run(actorUser.id || null, actorName, actorRole, note, note, t.id);
    }
    db.sqlite.exec('COMMIT;');
  } catch (e) {
    try { db.sqlite.exec('ROLLBACK;'); } catch {}
    throw e;
  }

  const updatedIds = targets.map((t) => t.id);
  const ph = updatedIds.map(() => '?').join(',');
  const updatedRows = db.sqlite.prepare(`SELECT * FROM selfie_attendance_logs WHERE id IN (${ph})`).all(...updatedIds);
  for (const row of updatedRows) {
    syncSelfieRowToAttendanceLogs(row);
  }

  try {
    require('./attendanceLeaveService').emitAttendanceChange({
      type: 'selfie_validated_batch',
      count: updatedRows.length
    });
  } catch {}

  try {
    const { dispatchRoleEvent } = require('./webNotificationService');
    for (const row of updatedRows) {
      const targetUid = resolveSelfieTargetUserId(row);
      if (targetUid) {
        dispatchRoleEvent('selfie_validated', {
          ...row,
          targetUserId: targetUid,
          actorName,
          note
        }).catch(() => {});
      }
    }
  } catch {}

  return {
    updated_count: updatedRows.length,
    logs: updatedRows
  };
}

/**
 * List selfie attendance logs enriched with Core employee, shift schedule, GPS radius status,
 * and same-day fingerprint machine taps for side-by-side validation.
 */
function listSelfieLogsForValidation({
  startDate = '',
  endDate = '',
  month = '',
  preset = '',
  outlet = '',
  divisi = '',
  employeeId = '',
  validationStatus = '',
  radiusFilter = '',
  search = '',
  limit = 300
} = {}) {
  const { startDate: effStart, endDate: effEnd } = resolveRecapDateRange({ startDate, endDate, month, preset });
  const safeLimit = Math.min(Math.max(Number(limit) || 300, 1), 1500);

  const rawRows = db.sqlite.prepare(
    `SELECT s.*,
            u.employee_id AS u_emp_id,
            u.employee_no AS u_emp_no,
            u.nama_outlet AS u_outlet,
            ae.id AS matched_emp_id,
            ae.employee_no AS emp_no_resmi,
            ae.nama_resmi AS emp_nama_resmi,
            ae.nama_outlet AS emp_outlet_resmi,
            ae.divisi AS emp_divisi_resmi,
            ae.jabatan AS emp_jabatan_resmi,
            ae.company_id AS emp_company_id
     FROM selfie_attendance_logs s
     LEFT JOIN users u ON u.id = s.user_id
     LEFT JOIN attendance_employees ae ON ae.id = COALESCE(s.employee_id, u.employee_id)
     WHERE s.tanggal BETWEEN ? AND ?
     ORDER BY (CASE WHEN COALESCE(s.validation_status, 'Pending') = 'Pending' THEN 0 ELSE 1 END) ASC,
              s.tanggal DESC, s.waktu DESC, s.id DESC`
  ).all(effStart, effEnd);

  // Lookup schedules + working hours + machine fingerprint cross-check
  let schedules = [];
  let workingHours = [];
  let machineTaps = [];
  try {
    schedules = db.sqlite.prepare('SELECT * FROM employee_schedules').all();
    workingHours = db.sqlite.prepare('SELECT * FROM working_hours').all();
    machineTaps = db.sqlite.prepare(
      `SELECT l.employee_id, l.employee_no, l.nama_outlet, l.merk, l.waktu_absen, l.status_absen
       FROM attendance_logs l
       WHERE substr(l.waktu_absen, 1, 10) BETWEEN ? AND ?
         AND COALESCE(l.merk, '') != 'Selfie GPS'
       ORDER BY l.waktu_absen ASC`
    ).all(effStart, effEnd);
  } catch {}

  const schedByEmpId = new Map();
  for (const sc of schedules) {
    if (sc.employee_id != null) schedByEmpId.set(Number(sc.employee_id), sc);
  }

  const machineMap = new Map();
  for (const mt of machineTaps) {
    const tgl = String(mt.waktu_absen || '').slice(0, 10);
    const jam = String(mt.waktu_absen || '').slice(11, 19);
    const info = `${jam} (${mt.status_absen || 'Tap'} · ${mt.merk || 'Mesin'})`;
    if (mt.employee_id) {
      const k = `emp:${mt.employee_id}::${tgl}`;
      if (!machineMap.has(k)) machineMap.set(k, []);
      machineMap.get(k).push(info);
    }
    if (mt.employee_no) {
      const k2 = `no:${String(mt.nama_outlet || '').toLowerCase()}::${mt.employee_no}::${tgl}`;
      if (!machineMap.has(k2)) machineMap.set(k2, []);
      machineMap.get(k2).push(info);
    }
  }

  const outlets = getKovWhimsOutletsGeo();
  const cleanOutletRaw = String(outlet || '').trim();
  const cleanOutlet = cleanOutletRaw.toLowerCase();
  const canonFilterOutlet = cleanOutletRaw ? (normalizeOutletName(cleanOutletRaw) || cleanOutletRaw).toLowerCase() : '';
  const cleanDiv = String(divisi || '').trim().toLowerCase();
  const cleanEmpId = employeeId ? Number(employeeId) : null;
  const cleanValStatus = String(validationStatus || '').trim().toLowerCase();
  const cleanRad = String(radiusFilter || '').trim().toLowerCase();
  const cleanSearch = String(search || '').trim().toLowerCase();

  const enriched = rawRows.map((r) => {
    const empId = r.matched_emp_id || r.employee_id || r.u_emp_id || null;
    const empNo = r.emp_no_resmi || r.employee_no || r.u_emp_no || '';
    const rawEmpOutlet = r.emp_outlet_resmi || r.outlet || r.u_outlet || '';
    const empOutlet = isDummyOrTestOutlet(rawEmpOutlet) ? '' : (normalizeOutletName(rawEmpOutlet) || rawEmpOutlet);
    const rawSelfieOutlet = r.outlet || empOutlet || '';
    const displayOutlet = isDummyOrTestOutlet(rawSelfieOutlet)
      ? '-'
      : (normalizeOutletName(rawSelfieOutlet) || rawSelfieOutlet || '-');
    const divisiVal = r.emp_divisi_resmi || r.divisi || '';
    const namaResmi = r.emp_nama_resmi || r.nama_karyawan || r.username || 'Karyawan';

    let distanceM = r.distance_m !== null && r.distance_m !== undefined ? Number(r.distance_m) : null;
    let radiusM = Number(r.radius_m || 350);
    let withinRadius = r.within_radius !== null && r.within_radius !== undefined ? Number(r.within_radius) : null;
    let detectedOutlet = r.detected_outlet || '';
    let outletMismatch = false;

    if (r.latitude !== null && r.latitude !== undefined && r.longitude !== null && r.longitude !== undefined) {
      const geo = evaluateSelfieGeolocation(r.latitude, r.longitude, {
        accuracyM: r.accuracy_m || 0,
        preferredOutlet: empOutlet,
        outlets
      });
      if (geo) {
        if (distanceM === null) distanceM = geo.distance_m;
        if (withinRadius === null) withinRadius = geo.within_radius;
        if (!detectedOutlet) detectedOutlet = geo.detected_outlet;
        radiusM = geo.radius_m;
        outletMismatch = geo.outlet_mismatch;
      }
    }

    const dayCol = getDayColumnForDate(r.tanggal);
    const sched = empId ? schedByEmpId.get(Number(empId)) : null;
    const rawShift = sched && dayCol ? sched[dayCol] : '';
    const shiftInfo = rawShift
      ? resolveShiftForEmployee(rawShift, { nama_outlet: empOutlet, divisi: divisiVal, jabatan: r.emp_jabatan_resmi, company_id: r.emp_company_id }, workingHours)
      : null;

    const machineKey = empId ? `emp:${empId}::${r.tanggal}` : `no:${String(empOutlet).toLowerCase()}::${empNo}::${r.tanggal}`;
    const machineMatches = machineMap.get(machineKey) || [];

    return {
      ...r,
      employee_id: empId,
      employee_no: empNo,
      nama_karyawan: namaResmi,
      nama_resmi: namaResmi,
      outlet: displayOutlet,
      expected_outlet: empOutlet,
      divisi: divisiVal,
      jabatan: r.emp_jabatan_resmi || '',
      has_employee_link: Boolean(empId),
      validation_status: r.validation_status || 'Pending',
      detected_outlet: detectedOutlet,
      distance_m: distanceM,
      radius_m: radiusM,
      within_radius: withinRadius,
      outlet_mismatch: outletMismatch,
      shift_nama: shiftInfo ? shiftInfo.nama_jadwal : '—',
      shift_jam: shiftInfo && shiftInfo.jam_masuk ? `${shiftInfo.jam_masuk}–${shiftInfo.jam_pulang}` : '—',
      machine_taps_same_day: machineMatches,
      foto_url: r.foto_selfie ? `/api/absen-selfie/photo/${encodeURIComponent(r.foto_selfie)}` : ''
    };
  });

  // Base dimension filtering (outlet, divisi, employeeId, search) before counting tabs
  const baseFiltered = enriched.filter((r) => {
    if (cleanOutlet) {
      const rOut = String(r.outlet || '').toLowerCase();
      const rExp = String(r.expected_outlet || '').toLowerCase();
      const rOutCanon = (normalizeOutletName(r.outlet) || r.outlet || '').toLowerCase();
      if (rOut !== cleanOutlet && rExp !== cleanOutlet && rOutCanon !== canonFilterOutlet && rExp !== canonFilterOutlet) {
        return false;
      }
    }
    if (cleanDiv && (String(r.divisi || '').toLowerCase() || '__unlinked__') !== cleanDiv) return false;
    if (cleanEmpId && Number(r.employee_id) !== cleanEmpId) return false;
    if (cleanSearch) {
      const hay = `${r.nama_karyawan} ${r.outlet} ${r.lokasi} ${r.detected_outlet} ${r.employee_no} ${r.divisi} ${r.catatan} ${r.validation_status}`.toLowerCase();
      if (!hay.includes(cleanSearch)) return false;
    }
    return true;
  });

  const summary = {
    total: baseFiltered.length,
    pending: baseFiltered.filter((r) => r.validation_status === 'Pending').length,
    valid: baseFiltered.filter((r) => r.validation_status === 'Valid').length,
    rejected: baseFiltered.filter((r) => r.validation_status === 'Ditolak').length,
    within_radius: baseFiltered.filter((r) => r.within_radius === 1).length,
    outside_radius: baseFiltered.filter((r) => r.within_radius === 0).length,
    no_gps: baseFiltered.filter((r) => r.within_radius === null).length,
    pending_within_radius: baseFiltered.filter((r) => r.validation_status === 'Pending' && r.within_radius === 1).length,
    pending_outside_radius: baseFiltered.filter((r) => r.validation_status === 'Pending' && r.within_radius === 0).length,
    pending_no_gps: baseFiltered.filter((r) => r.validation_status === 'Pending' && r.within_radius === null).length
  };

  const finalRows = baseFiltered.filter((r) => {
    if (cleanValStatus && String(r.validation_status || '').toLowerCase() !== cleanValStatus) return false;
    if (cleanRad === 'within' && r.within_radius !== 1) return false;
    if (cleanRad === 'outside' && r.within_radius !== 0) return false;
    if (cleanRad === 'nogps' && r.within_radius !== null) return false;
    if (cleanRad === 'alert' && r.within_radius === 1 && !r.outlet_mismatch) return false;
    return true;
  });

  return {
    startDate: effStart,
    endDate: effEnd,
    summary,
    logs: finalRows.slice(0, safeLimit),
    totalMatched: finalRows.length
  };
}

function isUserAllowedToEditSelfie(user) {
  if (!user) return false;
  if (String(user.role || '').toLowerCase() === 'superadmin') return true;
  if (!user.id) return false;
  try {
    const row = db.sqlite.prepare('SELECT can_edit_selfie, role, account_status FROM users WHERE id = ?').get(user.id);
    if (!row || String(row.account_status || 'active') !== 'active') return false;
    return String(row.role || '').toLowerCase() === 'superadmin' || Number(row.can_edit_selfie) === 1;
  } catch {
    return Number(user.can_edit_selfie) === 1;
  }
}

function setUserSelfieEditPermission(userId, allowed) {
  const uid = parseInt(userId, 10);
  if (!Number.isFinite(uid)) throw new Error('ID user tidak valid.');
  const info = db.sqlite.prepare('UPDATE users SET can_edit_selfie = ? WHERE id = ?').run(allowed ? 1 : 0, uid);
  if (!info || info.changes === 0) throw new Error('Akun tidak ditemukan.');
  return db.sqlite.prepare('SELECT id, username, nama, role, nama_outlet, account_status, can_edit_selfie FROM users WHERE id = ?').get(uid);
}

function listSelfieAccounts() {
  try {
    return db.sqlite.prepare(
      `SELECT u.id, u.username, u.nama, u.role, u.nama_outlet, u.employee_no, u.employee_id, u.company_id,
              u.reviewer_divisions, u.account_status, COALESCE(u.can_edit_selfie, 0) AS can_edit_selfie,
              e.nama_resmi AS emp_nama_resmi, e.divisi AS emp_divisi, e.jabatan AS emp_jabatan, e.nama_outlet AS emp_outlet
       FROM users u
       LEFT JOIN attendance_employees e ON e.id = u.employee_id
       ORDER BY u.id DESC LIMIT 200`
    ).all();
  } catch {
    return [];
  }
}

function createMobileToken(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  db.sqlite.prepare('INSERT INTO mobile_tokens (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expiresAt);
  return { token, expiresAt };
}

function getUserByMobileToken(token) {
  const clean = String(token || '').trim();
  if (!clean) return null;
  try {
    const row = db.sqlite.prepare(
      `SELECT u.id, u.username, u.nama, u.role, u.nama_outlet, u.employee_no, u.employee_id, u.company_id, u.reviewer_divisions, u.account_status, COALESCE(u.can_edit_selfie, 0) AS can_edit_selfie, m.expires_at
       FROM mobile_tokens m
       JOIN users u ON u.id = m.user_id
       WHERE m.token = ?`
    ).get(clean);
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      db.sqlite.prepare('DELETE FROM mobile_tokens WHERE token = ?').run(clean);
      return null;
    }
    if (String(row.account_status || 'active') !== 'active') return null;
    return row;
  } catch {
    return null;
  }
}

function getMobileAppVersion() {
  return new Promise((resolve) => {
    db.get('SELECT value, updated_at FROM system_settings WHERE key = ?', [MOBILE_VERSION_KEY], (err, row) => {
      const defaults = {
        latest_version: '1.0.2',
        min_supported_version: '1.0.0',
        force_update: false,
        release_notes: 'Penambahan watermark keaslian selfie, logo KOV, dan dukungan update OTA mandiri di Internal KOV Absen.',
        ota_enabled: true,
        download_url: '',
        updated_at: new Date().toISOString()
      };
      if (err || !row || !row.value) return resolve(defaults);
      try {
        const parsed = JSON.parse(row.value);
        resolve({
          latest_version: String(parsed.latest_version || defaults.latest_version).trim(),
          min_supported_version: String(parsed.min_supported_version || defaults.min_supported_version).trim(),
          force_update: Boolean(parsed.force_update),
          release_notes: String(parsed.release_notes || defaults.release_notes).trim(),
          ota_enabled: parsed.ota_enabled !== false,
          download_url: String(parsed.download_url || '').trim(),
          updated_at: parsed.updated_at || row.updated_at || defaults.updated_at
        });
      } catch {
        resolve(defaults);
      }
    });
  });
}

function saveMobileAppVersion(payload = {}) {
  const latestVersion = String(payload.latest_version || '').trim();
  if (!/^\d+\.\d+\.\d+$/.test(latestVersion)) {
    return Promise.reject(new Error('Format versi harus semver (contoh: 1.0.1).'));
  }
  const minVersion = String(payload.min_supported_version || '1.0.0').trim();
  const next = {
    latest_version: latestVersion,
    min_supported_version: /^\d+\.\d+\.\d+$/.test(minVersion) ? minVersion : '1.0.0',
    force_update: Boolean(payload.force_update),
    release_notes: String(payload.release_notes || '').trim() || 'Pembaruan aplikasi Internal KOV Absen tersedia.',
    ota_enabled: payload.ota_enabled !== false,
    download_url: String(payload.download_url || '').trim(),
    updated_at: new Date().toISOString()
  };
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
      [MOBILE_VERSION_KEY, JSON.stringify(next)],
      (err) => (err ? reject(err) : resolve(next))
    );
  });
}

function hashFileForExpo(filePath) {
  const buf = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('base64url');
  const md5 = crypto.createHash('md5').update(buf).digest('hex');
  return { sha256, md5 };
}

function toDeterministicUuid(hexStr) {
  const clean = String(hexStr || '').padEnd(32, '0').slice(0, 32);
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-4${clean.slice(13, 16)}-a${clean.slice(17, 20)}-${clean.slice(20, 32)}`;
}

function getContentTypeForExt(ext) {
  const clean = String(ext || '').replace(/^\./, '').toLowerCase();
  if (clean === 'png') return 'image/png';
  if (clean === 'jpg' || clean === 'jpeg') return 'image/jpeg';
  if (clean === 'webp') return 'image/webp';
  if (clean === 'ttf') return 'font/ttf';
  if (clean === 'otf') return 'font/otf';
  if (clean === 'json') return 'application/json';
  return 'application/octet-stream';
}

function compareSemverDesc(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  }
  return 0;
}

async function buildExpoOtaManifest({ platform = 'android', runtimeVersion = '1.0.0', origin = 'https://internal.kovgroups.com' } = {}) {
  const plat = platform === 'ios' ? 'ios' : 'android';
  const appVer = await getMobileAppVersion();
  const availDirs = fs.existsSync(OTA_BUNDLES_DIR)
    ? fs.readdirSync(OTA_BUNDLES_DIR)
        .filter((d) => fs.existsSync(path.join(OTA_BUNDLES_DIR, d, 'metadata.json')))
        .sort(compareSemverDesc)
    : [];
  if (!availDirs.length) return null;

  const targetVer = appVer.latest_version || availDirs[0];
  const hasTarget = availDirs.includes(targetVer);
  const activeVer = (hasTarget && compareSemverDesc(targetVer, availDirs[0]) <= 0) ? targetVer : availDirs[0];
  const bundleDir = path.join(OTA_BUNDLES_DIR, activeVer);

  const metaPath = path.join(bundleDir, 'metadata.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const metaMtime = fs.statSync(metaPath).mtimeMs;
  const verUpdatedMs = new Date(appVer.updated_at || 0).getTime() || 0;
  const createdAt = new Date(Math.max(metaMtime, verUpdatedMs)).toISOString();
  const platMeta = meta?.fileMetadata?.[plat];
  if (!platMeta || !platMeta.bundle) return null;

  const bundleRel = String(platMeta.bundle).replace(/\\/g, '/');
  const bundleFull = path.join(bundleDir, bundleRel);
  if (!fs.existsSync(bundleFull)) return null;
  const bundleHash = hashFileForExpo(bundleFull);

  const assets = (platMeta.assets || []).map((a) => {
    const rel = String(a.path || '').replace(/\\/g, '/');
    const full = path.join(bundleDir, rel);
    if (!fs.existsSync(full)) return null;
    const h = hashFileForExpo(full);
    const ext = String(a.ext || '').replace(/^\./, '');
    return {
      hash: h.sha256,
      key: h.md5,
      fileExtension: ext ? `.${ext}` : '',
      contentType: getContentTypeForExt(ext),
      url: `${origin}/ota-bundles/${encodeURIComponent(activeVer)}/${rel}`
    };
  }).filter(Boolean);

  return {
    id: toDeterministicUuid(bundleHash.md5),
    createdAt,
    runtimeVersion: String(runtimeVersion || '1.0.0'),
    launchAsset: {
      hash: bundleHash.sha256,
      key: bundleHash.md5,
      contentType: 'application/javascript',
      url: `${origin}/ota-bundles/${encodeURIComponent(activeVer)}/${bundleRel}`
    },
    assets,
    metadata: {},
    extra: {
      expoClient: {
        name: 'Internal KOV Absen',
        slug: 'kov-absen-mobile',
        version: activeVer
      }
    }
  };
}

module.exports = {
  SELFIE_DIR,
  OTA_BUNDLES_DIR,
  KOV_WHIMS_OUTLETS,
  getKovWhimsOutletsGeo,
  detectKovWhimsLocation,
  evaluateSelfieGeolocation,
  findMatchingEmployee,
  syncAllUsersWithEmployees,
  listEmployeesForLinking,
  linkUserToEmployee,
  getMobileUserProfile,
  updateMobileEmployeeProfile,
  updateEmployeeCoreById,
  getSelfieSettings,
  saveSelfieSettings,
  getMobileAppVersion,
  saveMobileAppVersion,
  buildExpoOtaManifest,
  createSelfieLog,
  listSelfieLogs,
  updateSelfieLog,
  deleteSelfieLog,
  validateSelfieLog,
  batchValidateSelfieLogs,
  listSelfieLogsForValidation,
  syncSelfieRowToAttendanceLogs,
  isUserAllowedToEditSelfie,
  setUserSelfieEditPermission,
  listSelfieAccounts,
  createMobileToken,
  getUserByMobileToken
};
