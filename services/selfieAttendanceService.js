/**
 * Selfie & Location Attendance Service
 * Supports camera selfie capture, GPS coordinates, date/time recording,
 * and admin-configurable editability for location & time.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');

const SELFIE_DIR = path.join(__dirname, '..', 'storage', 'selfies');
const OTA_BUNDLES_DIR = path.join(__dirname, '..', 'public', 'ota-bundles');
const SETTINGS_KEY = 'selfie_attendance_settings';
const MOBILE_VERSION_KEY = 'mobile_app_version';

const KOV_WHIMS_OUTLETS = [
  { brand: 'KOV', nama_outlet: 'KOV Koffie Sula / Holding', alamat: 'Jl. Sultan Agung No.135, Kaliwiru, Kec. Candisari, Semarang', lat: -7.008296, lng: 110.416248, radius_m: 300 },
  { brand: 'KOV', nama_outlet: 'KOV Heritage Kota Lama', alamat: 'Jl. Letjen Suprapto No.3, Tj. Mas, Kec. Semarang Utara, Semarang', lat: -6.968200, lng: 110.427800, radius_m: 300 },
  { brand: 'KOV', nama_outlet: 'KOV Motion Soeta', alamat: 'Jl. Soekarno Hatta No.37, Sambirejo, Kec. Gayamsari, Semarang', lat: -6.981208, lng: 110.452618, radius_m: 300 },
  { brand: 'KOV', nama_outlet: 'KOV Factory Rinjani', alamat: 'Jl. Rinjani No.9, Bendungan, Kec. Gajahmungkur, Semarang', lat: -7.001283, lng: 110.408409, radius_m: 300 },
  { brand: 'KOV', nama_outlet: 'KOV Lab Ngaliyan', alamat: 'Jl. Prof. Dr. Hamka No.3 a, Bringin, Kec. Ngaliyan, Semarang', lat: -6.999800, lng: 110.343500, radius_m: 300 },
  { brand: 'WHIMS', nama_outlet: 'WHIMS Sula', alamat: 'Jl. Sultan Agung No.1, Gajahmungkur, Semarang', lat: -7.008296, lng: 110.416248, radius_m: 300 },
  { brand: 'WHIMS', nama_outlet: 'WHIMS Solo', alamat: 'Jl. Slamet Riyadi No.191, Kemlayan, Serengan, Surakarta', lat: -7.572329, lng: 110.829113, radius_m: 300 },
  { brand: 'KOV', nama_outlet: 'KOV Montre Salatiga', alamat: 'Jl. Diponegoro No.24, Kec. Sidorejo, Salatiga', lat: -7.321809, lng: 110.500461, radius_m: 300 }
];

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

function detectKovWhimsLocation(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
  let best = null;
  for (const outlet of KOV_WHIMS_OUTLETS) {
    const dist = Math.round(haversineDistanceMeters(nLat, nLng, outlet.lat, outlet.lng));
    if (dist <= outlet.radius_m && (!best || dist < best.distance_m)) {
      best = {
        ...outlet,
        distance_m: dist,
        label: `${outlet.nama_outlet} (${dist} m)`
      };
    }
  }
  return best;
}

function findMatchingEmployee({ employee_id = null, employee_no = '', nama = '' } = {}) {
  try {
    if (employee_id) {
      const byId = db.sqlite.prepare(
        'SELECT id, employee_no, nama_resmi, raw_name, divisi, jabatan, nama_outlet, company_id FROM attendance_employees WHERE id = ?'
      ).get(Number(employee_id));
      if (byId) return byId;
    }
    const cleanNo = String(employee_no || '').trim();
    if (cleanNo) {
      const byNo = db.sqlite.prepare(
        'SELECT id, employee_no, nama_resmi, raw_name, divisi, jabatan, nama_outlet, company_id FROM attendance_employees WHERE employee_no = ? LIMIT 1'
      ).get(cleanNo);
      if (byNo) return byNo;
    }
    const cleanName = String(nama || '').trim().toLowerCase();
    if (cleanName) {
      const exact = db.sqlite.prepare(
        'SELECT id, employee_no, nama_resmi, raw_name, divisi, jabatan, nama_outlet, company_id FROM attendance_employees WHERE LOWER(TRIM(nama_resmi)) = ? OR LOWER(TRIM(raw_name)) = ? LIMIT 1'
      ).get(cleanName, cleanName);
      if (exact) return exact;

      const tokens = cleanName.split(/\s+/).filter((t) => t.length >= 3);
      if (tokens.length > 0) {
        const allEmps = db.sqlite.prepare(
          'SELECT id, employee_no, nama_resmi, raw_name, divisi, jabatan, nama_outlet, company_id FROM attendance_employees'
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
    }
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
  const canEditSelfie = String(user.role || '').toLowerCase() === 'superadmin' || Number(user.can_edit_selfie) === 1;
  return {
    id: user.id,
    username: user.username,
    nama: emp?.nama_resmi || user.nama || user.username,
    role: user.role,
    divisi: String(user.reviewer_divisions || '').trim() || emp?.divisi || (String(user.role || '').toLowerCase() === 'superadmin' ? 'Management / Super Admin' : 'Operasional / Karyawan'),
    jabatan: emp?.jabatan || '',
    employee_no: user.employee_no || emp?.employee_no || '',
    nama_outlet: user.nama_outlet || emp?.nama_outlet || '',
    can_edit_selfie: canEditSelfie
  };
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
}

ensureSelfieTable();
ensureSelfieStorage();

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
  const detected = hasCoords ? detectKovWhimsLocation(lat, lng) : null;

  const outlet = canEdit
    ? String(payload.outlet || detected?.nama_outlet || user.nama_outlet || '').trim()
    : String(detected?.nama_outlet || user.nama_outlet || '').trim();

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
  const matchedEmp = findMatchingEmployee({
    employee_id: user.employee_id,
    employee_no: user.employee_no,
    nama: namaKaryawan
  });
  const empId = user.employee_id || matchedEmp?.id || null;
  const empNo = user.employee_no || matchedEmp?.employee_no || '';
  const divisi = matchedEmp?.divisi || '';
  const finalOutlet = outlet || matchedEmp?.nama_outlet || '';

  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO selfie_attendance_logs
       (user_id, employee_id, employee_no, divisi, username, nama_karyawan, outlet, status_absen, tanggal, waktu, lokasi, latitude, longitude, foto_selfie, catatan)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        fotoFilename,
        catatan
      ],
      function (err) {
        if (err) return reject(err);
        // Sync selfie tap into main attendance_logs so /admin/absensi & karyawan recap stays connected
        if (empNo) {
          try {
            const tapTime = `${tanggal} ${waktu}`;
            db.sqlite.prepare(
              `INSERT OR IGNORE INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode, employee_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(0, finalOutlet, 'Selfie GPS', empNo, namaKaryawan, tapTime, statusAbsen, 'Selfie GPS', empId);
          } catch {
            // Non-fatal if attendance_logs schema differs
          }
        }
        db.get('SELECT * FROM selfie_attendance_logs WHERE id = ?', [this.lastID], (gErr, row) => {
          if (gErr) return reject(gErr);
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
    db.run(
      `UPDATE selfie_attendance_logs
       SET tanggal = ?, waktu = ?, lokasi = ?, status_absen = ?, catatan = ?,
           is_edited = 1, edited_by = ?, edited_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [tanggal, waktu, lokasi, statusAbsen, catatan, String(editorUsername || 'admin'), numId],
      function (err) {
        if (err) return reject(err);
        if (!this || this.changes === 0) return reject(new Error('Data absen selfie tidak ditemukan.'));
        db.get('SELECT * FROM selfie_attendance_logs WHERE id = ?', [numId], (gErr, row) => {
          if (gErr) return reject(gErr);
          resolve(row);
        });
      }
    );
  });
}

function deleteSelfieLog(id) {
  const numId = parseInt(id, 10);
  if (!Number.isFinite(numId)) return Promise.reject(new Error('ID log tidak valid.'));
  return new Promise((resolve, reject) => {
    db.get('SELECT foto_selfie, employee_no, tanggal, waktu FROM selfie_attendance_logs WHERE id = ?', [numId], (gErr, row) => {
      if (gErr) return reject(gErr);
      if (!row) return reject(new Error('Data tidak ditemukan.'));
      db.run('DELETE FROM selfie_attendance_logs WHERE id = ?', [numId], (dErr) => {
        if (dErr) return reject(dErr);
        if (row.employee_no) {
          try {
            db.sqlite.prepare(
              "DELETE FROM attendance_logs WHERE device_id = 0 AND merk = 'Selfie GPS' AND employee_no = ? AND waktu_absen = ?"
            ).run(row.employee_no, `${row.tanggal} ${row.waktu}`);
          } catch {}
        }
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
        latest_version: '1.0.1',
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

async function buildExpoOtaManifest({ platform = 'android', runtimeVersion = '1.0.0', origin = 'https://internal.kovgroups.com' } = {}) {
  const plat = platform === 'ios' ? 'ios' : 'android';
  const appVer = await getMobileAppVersion();
  const targetVer = appVer.latest_version || '1.0.1';
  let bundleDir = path.join(OTA_BUNDLES_DIR, targetVer);
  let activeVer = targetVer;

  if (!fs.existsSync(path.join(bundleDir, 'metadata.json'))) {
    if (!fs.existsSync(OTA_BUNDLES_DIR)) return null;
    const dirs = fs.readdirSync(OTA_BUNDLES_DIR).filter((d) =>
      fs.existsSync(path.join(OTA_BUNDLES_DIR, d, 'metadata.json'))
    ).sort().reverse();
    if (!dirs.length) return null;
    activeVer = dirs[0];
    bundleDir = path.join(OTA_BUNDLES_DIR, activeVer);
  }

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
  detectKovWhimsLocation,
  findMatchingEmployee,
  syncAllUsersWithEmployees,
  listEmployeesForLinking,
  linkUserToEmployee,
  getMobileUserProfile,
  getSelfieSettings,
  saveSelfieSettings,
  getMobileAppVersion,
  saveMobileAppVersion,
  buildExpoOtaManifest,
  createSelfieLog,
  listSelfieLogs,
  updateSelfieLog,
  deleteSelfieLog,
  isUserAllowedToEditSelfie,
  setUserSelfieEditPermission,
  listSelfieAccounts,
  createMobileToken,
  getUserByMobileToken
};
