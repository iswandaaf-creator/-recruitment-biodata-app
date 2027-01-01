/**
 * services/attendanceLeaveService.js
 * Unified attendance permission (Izin / Sakit / Acara Keluarga / Izin Terlambat),
 * HRD/Manager/Superadmin remark override, real-time SSE broadcast, and Excel/PDF recap generation.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');
const ejs = require('ejs');
const db = require('../db');
const { canManageAttendanceRemarks } = require('../middleware/auth');
const { detectFileKind, safeExcelRow } = require('../utils/securityHelpers');
const { formatDate, formatDateTime } = require('../utils/dateFormatter');
const { readKovLogoBase64, renderHtmlToPdf } = require('../utils/pdfRenderer');
const { buildAutoAttendanceRecap } = require('./attendanceRecapService');
const { resolveRecapDateRange, buildRecapAggregations } = require('./attendanceSummaryService');
const { findMatchingEmployee } = require('./selfieAttendanceService');
const { dispatchRoleEvent } = require('./webNotificationService');
const {
  isDummyOrTestOutlet,
  normalizeOutletName,
  getCanonicalOutletsList
} = require('./outletRegistry');

const ALLOWED_PERMISSION_TYPES = new Set([
  'Sakit',
  'Acara Keluarga',
  'Terlambat',
  'Keperluan Lain'
]);

const ALLOWED_OVERRIDE_REMARKS = new Set([
  'Tepat Waktu',
  'Toleransi',
  'Terlambat',
  'Izin',
  'Izin Terlambat',
  'Sakit',
  'Cuti',
  'Dinas Luar',
  'Hadir (Hari Libur)',
  'Alpa',
  'Tanpa Keterangan'
]);

const absensiEmitter = new EventEmitter();
absensiEmitter.setMaxListeners(100);

function ensureAttendanceLeaveTables() {
  db.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS attendance_permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT NULL,
      employee_id INTEGER DEFAULT NULL,
      employee_no TEXT DEFAULT '',
      nama_karyawan TEXT NOT NULL,
      nama_outlet TEXT DEFAULT '',
      company_id INTEGER DEFAULT NULL,
      divisi TEXT DEFAULT '',
      jenis_ijin TEXT NOT NULL,
      tanggal_mulai TEXT NOT NULL,
      tanggal_selesai TEXT NOT NULL,
      jam_perkiraan TEXT DEFAULT '',
      alasan TEXT NOT NULL,
      dokumen_foto TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending',
      approved_keterangan TEXT DEFAULT '',
      catatan_reviewer TEXT DEFAULT '',
      reviewed_by_id INTEGER DEFAULT NULL,
      reviewed_by_nama TEXT DEFAULT '',
      reviewed_by_role TEXT DEFAULT '',
      reviewed_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_att_perm_dates ON attendance_permissions(tanggal_mulai, tanggal_selesai);
    CREATE INDEX IF NOT EXISTS idx_att_perm_emp ON attendance_permissions(employee_id);
    CREATE INDEX IF NOT EXISTS idx_att_perm_status ON attendance_permissions(status);
    CREATE INDEX IF NOT EXISTS idx_att_perm_outlet ON attendance_permissions(nama_outlet);
    CREATE TABLE IF NOT EXISTS attendance_recap_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identity_key TEXT NOT NULL,
      tanggal TEXT NOT NULL,
      employee_id INTEGER DEFAULT NULL,
      employee_no TEXT DEFAULT '',
      nama_outlet TEXT DEFAULT '',
      divisi TEXT DEFAULT '',
      keterangan TEXT NOT NULL,
      catatan TEXT DEFAULT '',
      permission_id INTEGER DEFAULT NULL,
      updated_by_id INTEGER DEFAULT NULL,
      updated_by_nama TEXT DEFAULT '',
      updated_by_role TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(identity_key, tanggal)
    );
    CREATE INDEX IF NOT EXISTS idx_att_ov_date ON attendance_recap_overrides(tanggal);
    CREATE INDEX IF NOT EXISTS idx_att_ov_emp ON attendance_recap_overrides(employee_id);
  `);
}
ensureAttendanceLeaveTables();

function getIzinDocsDir() {
  if (process.env.NODE_ENV === 'test' && process.env.DATA_DIR) {
    return path.join(process.env.DATA_DIR, 'izin-docs');
  }
  return path.join(__dirname, '..', 'storage', 'izin-docs');
}

function ensureIzinDocsDir() {
  const dir = getIzinDocsDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getWibTodayStr(offsetDays = 0) {
  const wibMs = Date.now() + 7 * 3600 * 1000 + offsetDays * 86400000;
  return new Date(wibMs).toISOString().slice(0, 10);
}

function getWibNowTimeStr() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(11, 19);
}

function normalizeIsoDate(raw) {
  const s = String(raw || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function normalizePermissionType(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^sakit/i.test(s) || /dokter/i.test(s)) return 'Sakit';
  if (/acara\s*keluarga|keluarga/i.test(s)) return 'Acara Keluarga';
  if (/terlambat|telat/i.test(s)) return 'Terlambat';
  if (/keperluan|lain|izin/i.test(s)) return 'Keperluan Lain';
  return ALLOWED_PERMISSION_TYPES.has(s) ? s : '';
}

function emitAttendanceChange(payload = {}) {
  try {
    absensiEmitter.emit('update', {
      type: payload.type || 'attendance_update',
      tanggal: payload.tanggal || getWibTodayStr(0),
      outlet: payload.outlet || '',
      employee_id: payload.employee_id || null,
      timestamp: new Date().toISOString()
    });
  } catch {
    // Non-fatal SSE emit guard
  }
}

function subscribeAttendanceStream(req, res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const writeEvent = (event, data) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  };

  writeEvent('connected', { ok: true, timestamp: new Date().toISOString() });

  const onUpdate = (payload) => writeEvent('absensi_update', payload);
  absensiEmitter.on('update', onUpdate);
  const keepalive = setInterval(() => {
    try { res.write(': ping\n\n'); } catch {}
  }, 25000);

  req.on('close', () => {
    clearInterval(keepalive);
    absensiEmitter.off('update', onUpdate);
  });
}

function savePermissionDocumentFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 100 || buf.length > 8 * 1024 * 1024) {
    throw createHttpError('Ukuran dokumen pendukung wajib antara 100 byte sampai 8 MB.', 400);
  }
  const kind = detectFileKind(buf.subarray(0, 32));
  if (!kind || !['jpeg', 'png', 'webp', 'pdf'].includes(kind)) {
    throw createHttpError('Format dokumen pendukung wajib berupa foto (JPG, PNG, WEBP) atau PDF yang valid.', 400);
  }
  const ext = kind === 'jpeg' ? 'jpg' : kind;
  const filename = `izin-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  const dir = ensureIzinDocsDir();
  fs.writeFileSync(path.join(dir, filename), buf);
  return filename;
}

function savePermissionDocumentFromDataUri(dataUri) {
  const raw = String(dataUri || '').trim();
  const m = raw.match(/^data:(?:image\/(jpeg|jpg|png|webp)|application\/(pdf));base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (!m) {
    throw createHttpError('Dokumen foto surat dokter / bukti pendukung tidak valid (JPG/PNG/WEBP/PDF).', 400);
  }
  const buf = Buffer.from(m[3].replace(/\s+/g, ''), 'base64');
  return savePermissionDocumentFromBuffer(buf);
}

function getPermissionDocumentAccess(filename, actorUser) {
  if (!actorUser) {
    throw createHttpError('Unauthorized', 401);
  }
  const clean = path.basename(String(filename || ''));
  if (!/^izin-\d+-[a-f0-9]+\.(jpg|png|webp|pdf)$/i.test(clean)) {
    throw createHttpError('Dokumen tidak ditemukan.', 404);
  }
  const role = String(actorUser.role || '').toLowerCase().trim();
  const isPrivileged = canManageAttendanceRemarks(actorUser) || ['operasional', 'admin_operasional', 'it'].includes(role);
  if (!isPrivileged) {
    const row = db.sqlite.prepare(
      'SELECT user_id, employee_id FROM attendance_permissions WHERE dokumen_foto = ? LIMIT 1'
    ).get(clean);
    if (!row) {
      throw createHttpError('Dokumen tidak ditemukan.', 404);
    }
    const ownsUser = row.user_id != null && Number(row.user_id) === Number(actorUser.id);
    const ownsEmp = row.employee_id != null && actorUser.employee_id != null && Number(row.employee_id) === Number(actorUser.employee_id);
    if (!ownsUser && !ownsEmp) {
      throw createHttpError('Forbidden', 403);
    }
  }
  const fullPath = path.join(getIzinDocsDir(), clean);
  if (!fs.existsSync(fullPath)) {
    throw createHttpError('File dokumen tidak tersedia di penyimpanan.', 404);
  }
  return fullPath;
}

function getRemarkNotificationRecipients() {
  try {
    return db.sqlite.prepare(
      `SELECT id FROM users
       WHERE LOWER(role) IN ('superadmin', 'hr', 'admin', 'manager', 'manager_me', 'general_manager', 'admin_lv2')
         AND account_status = 'active'`
    ).all().map(r => r.id);
  } catch {
    return [];
  }
}

function findUserIdForEmployee(empId, fallbackUserId = null) {
  if (fallbackUserId) return Number(fallbackUserId);
  if (!empId) return null;
  try {
    const u = db.sqlite.prepare("SELECT id FROM users WHERE employee_id = ? AND account_status = 'active' LIMIT 1").get(Number(empId));
    return u ? u.id : null;
  } catch {
    return null;
  }
}

function submitAttendancePermission(actorUser = {}, payload = {}, uploadedFile = null) {
  if (!actorUser || !actorUser.id) {
    throw createHttpError('Sesi pengguna tidak valid.', 401);
  }

  const jenis = normalizePermissionType(payload.jenis_ijin || payload.jenis);
  if (!jenis) {
    throw createHttpError('Jenis ijin wajib dipilih (Sakit, Acara Keluarga, Terlambat, atau Keperluan Lain).', 400);
  }

  const tanggalMulai = normalizeIsoDate(payload.tanggal_mulai || payload.tanggal) || (jenis === 'Terlambat' ? getWibTodayStr(0) : '');
  const tanggalSelesaiRaw = normalizeIsoDate(payload.tanggal_selesai) || tanggalMulai;
  if (!tanggalMulai) {
    throw createHttpError('Tanggal mulai ijin wajib diisi (YYYY-MM-DD).', 400);
  }
  if (tanggalSelesaiRaw < tanggalMulai) {
    throw createHttpError('Tanggal selesai tidak boleh lebih awal dari tanggal mulai.', 400);
  }
  const daySpan = Math.round((Date.parse(`${tanggalSelesaiRaw}T00:00:00Z`) - Date.parse(`${tanggalMulai}T00:00:00Z`)) / 86400000) + 1;
  if (daySpan > 30) {
    throw createHttpError('Rentang tanggal sekali pengajuan maksimal 30 hari.', 400);
  }

  const jamPerkiraan = String(payload.jam_perkiraan || '').trim();
  if (jenis === 'Terlambat' && jamPerkiraan && !/^\d{2}:\d{2}(:\d{2})?$/.test(jamPerkiraan)) {
    throw createHttpError('Format jam perkiraan tiba harus HH:MM (contoh: 09:15).', 400);
  }

  const alasan = String(payload.alasan || '').trim();
  if (alasan.length < 3) {
    throw createHttpError('Alasan atau keterangan ijin wajib diisi minimal 3 karakter.', 400);
  }
  if (alasan.length > 1000) {
    throw createHttpError('Alasan maksimal 1000 karakter.', 400);
  }

  // Mandatory photo/document proof check
  let dokumenFilename = '';
  if (uploadedFile && Buffer.isBuffer(uploadedFile.buffer)) {
    dokumenFilename = savePermissionDocumentFromBuffer(uploadedFile.buffer);
  } else if (payload.dokumen_foto) {
    dokumenFilename = savePermissionDocumentFromDataUri(payload.dokumen_foto);
  } else {
    throw createHttpError('Dokumen foto pendukung (surat dokter, bukti acara keluarga, atau foto kendala terlambat) wajib diunggah.', 400);
  }

  // Resolve target employee (HR/Manager can optionally submit on behalf of an employee_id)
  let emp = null;
  if (payload.target_employee_id && canManageAttendanceRemarks(actorUser)) {
    emp = findMatchingEmployee({ employee_id: Number(payload.target_employee_id) });
  }
  if (!emp) {
    emp = findMatchingEmployee({
      employee_id: actorUser.employee_id,
      employee_no: actorUser.employee_no,
      nama: actorUser.nama
    });
  }

  const empId = emp?.id || actorUser.employee_id || null;
  const empNo = emp?.employee_no || actorUser.employee_no || '';
  const namaKaryawan = String(emp?.nama_resmi || actorUser.nama || actorUser.username || 'Karyawan').trim();
  const namaOutlet = String(payload.outlet || emp?.nama_outlet || actorUser.nama_outlet || '').trim();
  const companyId = emp?.company_id || actorUser.company_id || null;
  const divisi = String(emp?.divisi || actorUser.reviewer_divisions || '').trim();

  const info = db.sqlite.prepare(`
    INSERT INTO attendance_permissions (
      user_id, employee_id, employee_no, nama_karyawan, nama_outlet, company_id, divisi,
      jenis_ijin, tanggal_mulai, tanggal_selesai, jam_perkiraan, alasan, dokumen_foto, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')
  `).run(
    actorUser.id,
    empId,
    empNo,
    namaKaryawan,
    namaOutlet,
    companyId,
    divisi,
    jenis,
    tanggalMulai,
    tanggalSelesaiRaw,
    jamPerkiraan,
    alasan,
    dokumenFilename
  );

  const created = db.sqlite.prepare('SELECT * FROM attendance_permissions WHERE id = ?').get(Number(info.lastInsertRowid));

  emitAttendanceChange({
    type: 'izin_created',
    id: created.id,
    tanggal: tanggalMulai,
    outlet: namaOutlet,
    employee_id: empId
  });

  dispatchRoleEvent('izin_submitted', created).catch(() => {});

  return created;
}

function listAttendancePermissions({
  actorUser = null,
  mineOnly = false,
  outlet = '',
  divisi = '',
  employeeId = '',
  jenis = '',
  status = '',
  startDate = '',
  endDate = '',
  search = '',
  limit = 150
} = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 150, 1), 500);
  const role = String(actorUser?.role || '').toLowerCase().trim();
  const canViewAll = !mineOnly && actorUser && (
    canManageAttendanceRemarks(actorUser) || ['operasional', 'admin_operasional', 'it'].includes(role)
  );

  const where = [];
  const params = [];

  if (!canViewAll && actorUser) {
    if (actorUser.employee_id) {
      where.push('(p.user_id = ? OR p.employee_id = ?)');
      params.push(actorUser.id, Number(actorUser.employee_id));
    } else {
      where.push('p.user_id = ?');
      params.push(actorUser.id);
    }
  }

  if (outlet) {
    where.push('LOWER(COALESCE(NULLIF(TRIM(ae.nama_outlet), \'\'), p.nama_outlet)) = LOWER(?)');
    params.push(String(outlet).trim());
  }
  if (divisi) {
    if (divisi === '__unlinked__') {
      where.push("(COALESCE(NULLIF(TRIM(ae.divisi), ''), p.divisi) = '')");
    } else {
      where.push("LOWER(COALESCE(NULLIF(TRIM(ae.divisi), ''), p.divisi)) = LOWER(?)");
      params.push(String(divisi).trim());
    }
  }
  if (employeeId) {
    where.push('p.employee_id = ?');
    params.push(Number(employeeId));
  }
  if (jenis) {
    where.push('LOWER(p.jenis_ijin) = LOWER(?)');
    params.push(String(jenis).trim());
  }
  if (status) {
    where.push('LOWER(p.status) = LOWER(?)');
    params.push(String(status).trim());
  }
  if (normalizeIsoDate(startDate)) {
    where.push('p.tanggal_selesai >= ?');
    params.push(normalizeIsoDate(startDate));
  }
  if (normalizeIsoDate(endDate)) {
    where.push('p.tanggal_mulai <= ?');
    params.push(normalizeIsoDate(endDate));
  }
  if (search) {
    const q = `%${String(search).trim().toLowerCase()}%`;
    where.push(`(
      LOWER(COALESCE(ae.nama_resmi, p.nama_karyawan)) LIKE ? OR
      LOWER(p.alasan) LIKE ? OR
      LOWER(COALESCE(ae.nama_outlet, p.nama_outlet)) LIKE ? OR
      LOWER(p.jenis_ijin) LIKE ?
    )`);
    params.push(q, q, q, q);
  }

  const sql = `
    SELECT p.*,
           COALESCE(ae.nama_resmi, p.nama_karyawan) AS nama_karyawan_resmi,
           COALESCE(NULLIF(TRIM(ae.nama_outlet), ''), p.nama_outlet) AS outlet_resmi,
           COALESCE(NULLIF(TRIM(ae.divisi), ''), p.divisi) AS divisi_resmi,
           COALESCE(ae.jabatan, '') AS jabatan_resmi,
           COALESCE(NULLIF(TRIM(ae.employee_no), ''), p.employee_no) AS employee_no_resmi
    FROM attendance_permissions p
    LEFT JOIN attendance_employees ae ON ae.id = p.employee_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY (CASE WHEN p.status = 'Pending' THEN 0 ELSE 1 END) ASC, p.created_at DESC, p.id DESC
    LIMIT ?
  `;
  params.push(safeLimit);

  return db.sqlite.prepare(sql).all(...params).map((r) => ({
    ...r,
    nama_karyawan: r.nama_karyawan_resmi || r.nama_karyawan,
    nama_outlet: r.outlet_resmi || r.nama_outlet || '-',
    divisi: r.divisi_resmi || r.divisi || '',
    jabatan: r.jabatan_resmi || '',
    employee_no: r.employee_no_resmi || r.employee_no || '',
    dokumen_url: r.dokumen_foto ? `/api/absensi/izin/photo/${encodeURIComponent(r.dokumen_foto)}` : ''
  }));
}

function reviewAttendancePermission(actorUser = {}, permissionId, { action, approved_keterangan = '', catatan_reviewer = '' } = {}) {
  if (!canManageAttendanceRemarks(actorUser)) {
    throw createHttpError('Akses ditolak: Hanya HRD, Manager, atau Super Admin yang dapat menyetujui atau menolak pengajuan ijin.', 403);
  }
  const id = parseInt(permissionId, 10);
  if (!Number.isFinite(id)) {
    throw createHttpError('ID pengajuan ijin tidak valid.', 400);
  }
  const row = db.sqlite.prepare('SELECT * FROM attendance_permissions WHERE id = ?').get(id);
  if (!row) {
    throw createHttpError('Data pengajuan ijin tidak ditemukan.', 404);
  }

  const actLow = String(action || '').toLowerCase().trim();
  const nextStatus = (actLow === 'approve' || actLow === 'disetujui' || actLow === 'setujui')
    ? 'Disetujui'
    : ((actLow === 'reject' || actLow === 'ditolak' || actLow === 'tolak') ? 'Ditolak' : '');
  if (!nextStatus) {
    throw createHttpError('Aksi review tidak valid (wajib approve / reject).', 400);
  }

  let mappedKeterangan = String(approved_keterangan || '').trim();
  if (nextStatus === 'Disetujui' && !mappedKeterangan) {
    const jLow = String(row.jenis_ijin || '').toLowerCase();
    mappedKeterangan = jLow.includes('terlambat')
      ? 'Izin Terlambat'
      : (jLow.includes('sakit') ? 'Sakit' : 'Izin');
  } else if (nextStatus === 'Ditolak') {
    mappedKeterangan = '';
  }

  const note = String(catatan_reviewer || '').trim().slice(0, 500);
  const reviewerName = String(actorUser.nama || actorUser.username || 'HRD / Manager').trim();
  const reviewerRole = String(actorUser.role || '').trim();

  db.sqlite.prepare(`
    UPDATE attendance_permissions
    SET status = ?, approved_keterangan = ?, catatan_reviewer = ?,
        reviewed_by_id = ?, reviewed_by_nama = ?, reviewed_by_role = ?,
        reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(nextStatus, mappedKeterangan, note, actorUser.id || null, reviewerName, reviewerRole, id);

  const updated = db.sqlite.prepare('SELECT * FROM attendance_permissions WHERE id = ?').get(id);

  emitAttendanceChange({
    type: 'izin_reviewed',
    id: updated.id,
    status: updated.status,
    tanggal: updated.tanggal_mulai,
    outlet: updated.nama_outlet,
    employee_id: updated.employee_id
  });

  const targetUserId = findUserIdForEmployee(updated.employee_id, updated.user_id);
  if (targetUserId) {
    dispatchRoleEvent('izin_reviewed', {
      ...updated,
      targetUserId,
      reviewerId: actorUser.id || null,
      reviewerName: reviewerName,
      note
    }).catch(() => {});
  }

  return updated;
}

function upsertAttendanceRecapOverride(actorUser = {}, payload = {}) {
  if (!canManageAttendanceRemarks(actorUser)) {
    throw createHttpError('Akses ditolak: Hanya HRD, Manager, atau Super Admin yang berhak mengubah keterangan absensi.', 403);
  }
  const tanggal = normalizeIsoDate(payload.tanggal);
  if (!tanggal) {
    throw createHttpError('Tanggal rekap wajib valid (YYYY-MM-DD).', 400);
  }

  let emp = null;
  if (payload.employee_id) {
    emp = findMatchingEmployee({ employee_id: Number(payload.employee_id) });
  }
  const rawIdentity = String(payload.identity_key || '').trim();
  const identityKey = rawIdentity || (emp ? `emp:${emp.id}` : '');
  if (!identityKey) {
    throw createHttpError('Identitas karyawan pada rekap tidak ditemukan.', 400);
  }

  if (payload.clear === true || payload.clear === 'true' || payload.keterangan === '__AUTO__') {
    db.sqlite.prepare('DELETE FROM attendance_recap_overrides WHERE identity_key = ? AND tanggal = ?').run(identityKey, tanggal);
    emitAttendanceChange({ type: 'keterangan_cleared', tanggal, outlet: emp?.nama_outlet || '', employee_id: emp?.id || null });
    return { cleared: true, identity_key: identityKey, tanggal };
  }

  const keterangan = String(payload.keterangan || '').trim();
  if (!ALLOWED_OVERRIDE_REMARKS.has(keterangan)) {
    throw createHttpError('Pilihan keterangan tidak valid.', 400);
  }
  const catatan = String(payload.catatan || '').trim().slice(0, 500);
  const permId = payload.permission_id ? parseInt(payload.permission_id, 10) : null;
  const actorName = String(actorUser.nama || actorUser.username || 'HRD / Manager').trim();
  const actorRole = String(actorUser.role || '').trim();

  db.sqlite.prepare(`
    INSERT INTO attendance_recap_overrides (
      identity_key, tanggal, employee_id, employee_no, nama_outlet, divisi,
      keterangan, catatan, permission_id, updated_by_id, updated_by_nama, updated_by_role, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(identity_key, tanggal) DO UPDATE SET
      employee_id = COALESCE(excluded.employee_id, attendance_recap_overrides.employee_id),
      employee_no = CASE WHEN excluded.employee_no != '' THEN excluded.employee_no ELSE attendance_recap_overrides.employee_no END,
      nama_outlet = CASE WHEN excluded.nama_outlet != '' THEN excluded.nama_outlet ELSE attendance_recap_overrides.nama_outlet END,
      divisi = CASE WHEN excluded.divisi != '' THEN excluded.divisi ELSE attendance_recap_overrides.divisi END,
      keterangan = excluded.keterangan,
      catatan = excluded.catatan,
      permission_id = COALESCE(excluded.permission_id, attendance_recap_overrides.permission_id),
      updated_by_id = excluded.updated_by_id,
      updated_by_nama = excluded.updated_by_nama,
      updated_by_role = excluded.updated_by_role,
      updated_at = CURRENT_TIMESTAMP
  `).run(
    identityKey,
    tanggal,
    emp?.id || null,
    emp?.employee_no || String(payload.employee_no || '').trim(),
    emp?.nama_outlet || String(payload.nama_outlet || '').trim(),
    emp?.divisi || String(payload.divisi || '').trim(),
    keterangan,
    catatan,
    Number.isFinite(permId) ? permId : null,
    actorUser.id || null,
    actorName,
    actorRole
  );

  const saved = db.sqlite.prepare('SELECT * FROM attendance_recap_overrides WHERE identity_key = ? AND tanggal = ?').get(identityKey, tanggal);

  emitAttendanceChange({
    type: 'keterangan_updated',
    tanggal,
    outlet: saved.nama_outlet,
    employee_id: saved.employee_id,
    keterangan: saved.keterangan
  });

  const targetUserId = findUserIdForEmployee(saved.employee_id);
  if (targetUserId) {
    dispatchRoleEvent('attendance_remark_updated', {
      ...saved,
      targetUserId,
      catatan,
      actorName
    }).catch(() => {});
  }

  return saved;
}

function getUnifiedAutoAttendanceRecap({
  startDate = '',
  endDate = '',
  month = '',
  preset = '',
  outlet = '',
  divisi = '',
  employeeId = '',
  merk = '',
  status = '',
  search = '',
  limit = 500
} = {}) {
  const { startDate: effectiveStart, endDate: cleanEnd } = resolveRecapDateRange({ startDate, endDate, month, preset });
  const maxDatePlusOne = new Date(Date.parse(`${cleanEnd}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

  const rawEmployees = db.sqlite.prepare(
    "SELECT id, employee_no, nama_resmi, raw_name, nama_outlet, divisi, jabatan, company_id FROM attendance_employees WHERE LOWER(TRIM(COALESCE(employee_no, ''))) != 'r' AND LOWER(TRIM(COALESCE(nama_outlet, ''))) NOT IN ('perusahaan 1', 'divisi 1', 'test') ORDER BY nama_outlet ASC, nama_resmi ASC"
  ).all();
  const employees = rawEmployees
    .filter((e) => !e.nama_outlet || !isDummyOrTestOutlet(e.nama_outlet))
    .map((e) => ({
      ...e,
      nama_outlet: e.nama_outlet ? (normalizeOutletName(e.nama_outlet) || e.nama_outlet) : ''
    }));
  const schedules = db.sqlite.prepare('SELECT * FROM employee_schedules ORDER BY id ASC').all();
  const workingHours = db.sqlite.prepare('SELECT * FROM working_hours ORDER BY id ASC').all();
  const devicePins = db.sqlite.prepare('SELECT device_id, device_pin, employee_id FROM attendance_device_pins').all();

  const machineLogs = db.sqlite.prepare(`
    SELECT l.id, l.device_id,
           COALESCE(NULLIF(TRIM(l.nama_outlet), ''), d.nama_outlet, '') AS nama_outlet,
           COALESCE(NULLIF(TRIM(l.merk), ''), d.merk, '') AS merk,
           l.employee_no, l.employee_id, l.nama_karyawan, l.waktu_absen, l.status_absen, l.verify_mode
    FROM attendance_logs l
    LEFT JOIN attendance_devices d ON d.id = l.device_id
    WHERE substr(l.waktu_absen, 1, 10) BETWEEN ? AND ?
      AND COALESCE(l.merk, '') != 'Selfie GPS'
    ORDER BY l.waktu_absen ASC, l.id ASC
  `).all(effectiveStart, maxDatePlusOne).map((l) => ({
    ...l,
    nama_outlet: isDummyOrTestOutlet(l.nama_outlet) ? '' : (normalizeOutletName(l.nama_outlet) || l.nama_outlet)
  }));

  const selfieRows = db.sqlite.prepare(`
    SELECT s.id, s.user_id, s.username, s.employee_id, s.employee_no, s.nama_karyawan, s.outlet, s.status_absen, s.tanggal, s.waktu,
           s.lokasi, s.latitude, s.longitude, s.detected_outlet, s.distance_m, s.radius_m, s.within_radius,
           s.foto_selfie, s.catatan, s.validation_status, s.validated_by_nama, s.validated_by_role, s.validation_note,
           u.employee_id AS user_emp_id
    FROM selfie_attendance_logs s
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.tanggal BETWEEN ? AND ?
    ORDER BY s.tanggal ASC, s.waktu ASC, s.id ASC
  `).all(effectiveStart, maxDatePlusOne);

  const normalizedSelfies = selfieRows.map((s) => ({
    id: `selfie-${s.id}`,
    selfie_id: s.id,
    device_id: 0,
    nama_outlet: isDummyOrTestOutlet(s.outlet) ? '' : (normalizeOutletName(s.outlet) || s.outlet || ''),
    merk: 'Selfie GPS',
    employee_no: s.employee_no || `USR-${s.user_id || s.id}`,
    employee_id: s.employee_id || s.user_emp_id || null,
    nama_karyawan: s.nama_karyawan || s.username || '',
    waktu_absen: `${s.tanggal} ${s.waktu}`,
    status_absen: s.status_absen === 'Check-Out' ? 'Check-Out' : 'Check-In',
    verify_mode: 'Selfie GPS',
    lokasi: s.lokasi || s.outlet || '',
    latitude: s.latitude,
    longitude: s.longitude,
    detected_outlet: s.detected_outlet || '',
    distance_m: s.distance_m,
    radius_m: s.radius_m || 350,
    within_radius: s.within_radius,
    foto_selfie: s.foto_selfie || '',
    catatan: s.catatan || '',
    validation_status: s.validation_status || 'Pending',
    validated_by_nama: s.validated_by_nama || '',
    validated_by_role: s.validated_by_role || '',
    validation_note: s.validation_note || ''
  }));

  const permissions = db.sqlite.prepare(`
    SELECT * FROM attendance_permissions
    WHERE tanggal_selesai >= ? AND tanggal_mulai <= ?
    ORDER BY id DESC
  `).all(effectiveStart, cleanEnd);

  const overrides = db.sqlite.prepare(`
    SELECT * FROM attendance_recap_overrides
    WHERE tanggal BETWEEN ? AND ?
  `).all(effectiveStart, cleanEnd);

  const recap = buildAutoAttendanceRecap({
    rawLogs: [...machineLogs, ...normalizedSelfies],
    employees,
    schedules,
    workingHours,
    devicePins,
    permissions,
    overrides,
    startDate: effectiveStart,
    endDate: cleanEnd,
    toleranceMinutes: 3
  });

  const cleanOutletRaw = String(outlet || '').trim();
  const cleanOutlet = cleanOutletRaw.toLowerCase();
  const canonOutletFilter = cleanOutletRaw ? (normalizeOutletName(cleanOutletRaw) || cleanOutletRaw).toLowerCase() : '';
  const cleanDiv = String(divisi || '').trim().toLowerCase();
  const cleanEmpId = employeeId ? Number(employeeId) : null;
  const cleanMerk = String(merk || '').trim().toLowerCase();
  const cleanStatus = String(status || '').trim().toLowerCase();
  const cleanSearch = String(search || '').trim().toLowerCase();

  const filtered = recap.rows.filter((r) => {
    if (r.tanggal < effectiveStart || r.tanggal > cleanEnd) return false;
    if (cleanOutlet) {
      const rOut = String(r.nama_outlet || '').toLowerCase();
      const rOutCanon = (normalizeOutletName(r.nama_outlet) || r.nama_outlet || '').toLowerCase();
      if (rOut !== cleanOutlet && rOut !== canonOutletFilter && rOutCanon !== canonOutletFilter) return false;
    }
    if (cleanDiv) {
      const rDiv = (r.divisi || '__unlinked__').toLowerCase();
      if (rDiv !== cleanDiv) return false;
    }
    if (cleanEmpId && Number(r.employee_id) !== cleanEmpId) return false;
    if (cleanMerk) {
      const rowMerk = String(r.merk || '').toLowerCase();
      const matchMerk = rowMerk === cleanMerk || (cleanMerk === 'selfie gps' && Number(r.selfie_count || 0) > 0);
      if (!matchMerk) return false;
    }
    if (cleanStatus) {
      const stLow = String(r.status_masuk || '').toLowerCase();
      if (cleanStatus === 'pending') {
        if (!stLow.includes('pending') && String(r.izin_status || '').toLowerCase() !== 'pending') return false;
      } else if (stLow !== cleanStatus) {
        return false;
      }
    }
    if (cleanSearch) {
      const hay = `${r.nama_outlet} ${r.employee_no} ${r.nama_resmi} ${r.divisi} ${r.jabatan} ${r.status_masuk} ${r.izin_jenis} ${r.izin_alasan} ${r.tanggal}`.toLowerCase();
      if (!hay.includes(cleanSearch)) return false;
    }
    return true;
  });

  const aggregations = buildRecapAggregations(filtered);

  const summary = {
    total_rekap: filtered.length,
    unique_employees: aggregations.overall.karyawan_unik,
    total_terlambat_menit: aggregations.overall.total_terlambat_menit,
    pct_tepat_waktu: aggregations.overall.pct_tepat_waktu,
    total_raw_taps: filtered.reduce((s, r) => s + r.raw_tap_count, 0),
    total_redundant_removed: filtered.reduce((s, r) => s + r.redundant_removed, 0),
    tepat_waktu: filtered.filter(r => r.status_masuk === 'Tepat Waktu').length,
    toleransi: filtered.filter(r => r.status_masuk === 'Toleransi').length,
    terlambat: filtered.filter(r => r.status_masuk === 'Terlambat').length,
    izin: filtered.filter(r => ['Izin', 'Cuti', 'Dinas Luar'].includes(r.status_masuk)).length,
    izin_terlambat: filtered.filter(r => r.status_masuk === 'Izin Terlambat').length,
    sakit: filtered.filter(r => r.status_masuk === 'Sakit').length,
    izin_pending: filtered.filter(r => /Pending/i.test(r.status_masuk) || r.izin_status === 'Pending').length,
    hadir_libur: filtered.filter(r => r.status_masuk === 'Hadir (Hari Libur)').length,
    tanpa_jadwal: filtered.filter(r => r.status_masuk === 'Tanpa Jadwal').length,
    alpa: filtered.filter(r => ['Alpa', 'Tanpa Keterangan'].includes(r.status_masuk)).length,
    selfie_ditolak: filtered.filter(r => r.status_masuk === 'Selfie Ditolak').length,
    selfie_pending: filtered.filter(r => r.selfie_validation_status === 'Pending').length,
    selfie_valid: filtered.filter(r => r.selfie_validation_status === 'Valid').length,
    manual_override: filtered.filter(r => r.is_manual_override).length
  };

  const safeLimit = Math.min(Math.max(Number(limit) || 500, 1), 15000);
  const rows = filtered.slice(0, safeLimit).map((r) => ({
    ...r,
    raw_name: r.nama_resmi,
    jam_masuk: r.jam_masuk_aktual !== '—' ? r.jam_masuk_aktual : '',
    jam_pulang: r.jam_pulang_aktual !== '—' ? r.jam_pulang_aktual : '',
    jumlah_tap: r.unique_tap_count,
    izin_dokumen_url: r.izin_dokumen_foto ? `/api/absensi/izin/photo/${encodeURIComponent(r.izin_dokumen_foto)}` : ''
  }));

  const divisionsSet = new Set(
    employees
      .map(e => String(e.divisi || '').trim())
      .filter(d => d && d.toLowerCase() !== 'divisi 1')
  );
  const outletsSet = new Set([
    ...getCanonicalOutletsList(),
    ...employees
      .map(e => normalizeOutletName(e.nama_outlet) || String(e.nama_outlet || '').trim())
      .filter(o => o && !isDummyOrTestOutlet(o))
  ]);

  return {
    startDate: effectiveStart,
    endDate: cleanEnd,
    summary,
    aggregations,
    rows,
    totalMatched: filtered.length,
    truncated: filtered.length > rows.length,
    employees: employees.map(e => ({
      id: e.id,
      employee_no: e.employee_no,
      nama_resmi: e.nama_resmi,
      nama_outlet: e.nama_outlet,
      divisi: e.divisi,
      jabatan: e.jabatan
    })),
    outlets: [...outletsSet].sort(),
    divisions: [...divisionsSet].sort()
  };
}

async function buildRecapExcelBuffer({ recapData, permissions = [], outletSummary = [], rawLogs = [], filters = {} } = {}) {
  const ExcelJS = require('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'KOV Management Portal';
  workbook.created = new Date();

  const headerStyle = (ws, colCount) => {
    const r = ws.getRow(1);
    r.height = 24;
    for (let c = 1; c <= colCount; c++) {
      const cell = r.getCell(c);
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF166534' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    }
  };

  // Sheet 1: Rekap Absensi Otomatis Terintegrasi
  const s1 = workbook.addWorksheet('Rekap Absensi');
  s1.columns = [
    { header: 'Tanggal', key: 'tanggal', width: 13 },
    { header: 'Outlet', key: 'nama_outlet', width: 24 },
    { header: 'Divisi', key: 'divisi', width: 14 },
    { header: 'PIN', key: 'employee_no', width: 10 },
    { header: 'Nama Karyawan', key: 'nama_resmi', width: 28 },
    { header: 'Jabatan', key: 'jabatan', width: 18 },
    { header: 'Shift', key: 'shift_nama', width: 14 },
    { header: 'Jam Shift', key: 'jam_shift', width: 15 },
    { header: 'Jam Masuk', key: 'jam_masuk_aktual', width: 13 },
    { header: 'Jam Pulang', key: 'jam_pulang_aktual', width: 13 },
    { header: 'Lintas Hari', key: 'lintas_hari', width: 12 },
    { header: 'Status / Keterangan', key: 'status_masuk', width: 20 },
    { header: 'Terlambat (Menit)', key: 'terlambat_menit', width: 16 },
    { header: 'Info Ijin / Bukti', key: 'izin_info', width: 32 },
    { header: 'Sumber Data', key: 'verify_mode', width: 16 },
    { header: 'Diubah Oleh', key: 'edited_by', width: 22 }
  ];
  headerStyle(s1, s1.columns.length);
  (recapData?.rows || []).forEach((r) => {
    const izinInfo = r.izin_jenis
      ? `${r.izin_jenis} (${r.izin_status})${r.izin_alasan ? ': ' + r.izin_alasan : ''}`
      : (r.selfie_validation_status
        ? `Selfie ${r.selfie_validation_status}${r.selfie_distance_m !== null && r.selfie_distance_m !== undefined ? ` (${r.selfie_distance_m}m)` : ''}${r.selfie_validation_note ? ': ' + r.selfie_validation_note : ''}`
        : (r.override_note || '-'));
    const editedBy = r.is_manual_override
      ? `${r.override_by || '-'} (${r.override_by_role || '-'})`
      : (r.izin_reviewer || r.selfie_validated_by || '-');
    s1.addRow(safeExcelRow({
      tanggal: r.tanggal,
      nama_outlet: r.nama_outlet,
      divisi: r.divisi || '-',
      employee_no: r.employee_no || '-',
      nama_resmi: r.nama_resmi,
      jabatan: r.jabatan || '-',
      shift_nama: r.shift_nama || '-',
      jam_shift: r.shift_jam_masuk && r.shift_jam_masuk !== '—' ? `${r.shift_jam_masuk} - ${r.shift_jam_pulang}` : '-',
      jam_masuk_aktual: r.jam_masuk_aktual || '-',
      jam_pulang_aktual: r.jam_pulang_aktual || '-',
      lintas_hari: r.pulang_lintas_hari ? 'Ya (+1)' : 'Tidak',
      status_masuk: r.status_masuk,
      terlambat_menit: Number(r.terlambat_menit || 0),
      izin_info: izinInfo,
      verify_mode: r.verify_mode || '-',
      edited_by: editedBy
    }));
  });

  // Sheet 2: Pengajuan Ijin & Terlambat
  const s2 = workbook.addWorksheet('Pengajuan Ijin');
  s2.columns = [
    { header: 'Tgl Pengajuan', key: 'created_at', width: 19 },
    { header: 'Outlet', key: 'nama_outlet', width: 24 },
    { header: 'Divisi', key: 'divisi', width: 14 },
    { header: 'Nama Karyawan', key: 'nama_karyawan', width: 26 },
    { header: 'Jenis Ijin', key: 'jenis_ijin', width: 16 },
    { header: 'Periode', key: 'periode', width: 23 },
    { header: 'Jam Perkiraan', key: 'jam_perkiraan', width: 14 },
    { header: 'Alasan', key: 'alasan', width: 34 },
    { header: 'File Bukti', key: 'dokumen_foto', width: 26 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'Keterangan Disetujui', key: 'approved_keterangan', width: 20 },
    { header: 'Reviewer', key: 'reviewer', width: 24 },
    { header: 'Catatan Reviewer', key: 'catatan_reviewer', width: 28 }
  ];
  headerStyle(s2, s2.columns.length);
  (permissions || []).forEach((p) => {
    s2.addRow(safeExcelRow({
      created_at: p.created_at || '-',
      nama_outlet: p.nama_outlet || '-',
      divisi: p.divisi || '-',
      nama_karyawan: p.nama_karyawan,
      jenis_ijin: p.jenis_ijin,
      periode: p.tanggal_mulai === p.tanggal_selesai ? p.tanggal_mulai : `${p.tanggal_mulai} s/d ${p.tanggal_selesai}`,
      jam_perkiraan: p.jam_perkiraan || '-',
      alasan: p.alasan,
      dokumen_foto: p.dokumen_foto,
      status: p.status,
      approved_keterangan: p.approved_keterangan || '-',
      reviewer: p.reviewed_by_nama ? `${p.reviewed_by_nama} (${p.reviewed_by_role || '-'})` : '-',
      catatan_reviewer: p.catatan_reviewer || '-'
    }));
  });

  // Sheet 3: Rekap Per Outlet (Terfilter periode & dimensi)
  const s3 = workbook.addWorksheet('Rekap Per Outlet');
  const agg = recapData?.aggregations || {};
  const byOutlet = Array.isArray(agg.by_outlet) ? agg.by_outlet : [];
  if (byOutlet.length) {
    s3.columns = [
      { header: 'Outlet', key: 'nama_outlet', width: 26 },
      { header: 'Karyawan Unik', key: 'karyawan_unik', width: 15 },
      { header: 'Total Hari', key: 'total_hari', width: 12 },
      { header: 'Tepat Waktu', key: 'tepat_waktu', width: 13 },
      { header: 'Toleransi', key: 'toleransi', width: 12 },
      { header: 'Terlambat', key: 'terlambat', width: 12 },
      { header: 'Menit Telat', key: 'total_terlambat_menit', width: 13 },
      { header: 'Ijin / Sakit', key: 'izin_sakit_total', width: 13 },
      { header: 'Tanpa Jadwal', key: 'tanpa_jadwal', width: 14 },
      { header: '% Tepat Waktu', key: 'pct_label', width: 14 }
    ];
    headerStyle(s3, s3.columns.length);
    byOutlet.forEach((o) => {
      s3.addRow(safeExcelRow({
        nama_outlet: o.nama_outlet,
        karyawan_unik: Number(o.karyawan_unik || 0),
        total_hari: Number(o.total_hari || 0),
        tepat_waktu: Number(o.tepat_waktu || 0),
        toleransi: Number(o.toleransi || 0),
        terlambat: Number(o.terlambat || 0),
        total_terlambat_menit: Number(o.total_terlambat_menit || 0),
        izin_sakit_total: Number(o.izin_sakit_total || 0),
        tanpa_jadwal: Number(o.tanpa_jadwal || 0),
        pct_label: o.pct_tepat_waktu !== null ? `${o.pct_tepat_waktu}%` : '-'
      }));
    });
  } else {
    s3.columns = [
      { header: 'Outlet', key: 'nama_outlet', width: 26 },
      { header: 'Merk Mesin', key: 'merk', width: 14 },
      { header: 'Karyawan Unik', key: 'total_karyawan', width: 16 },
      { header: 'Total Check-In', key: 'total_checkin', width: 16 },
      { header: 'Total Check-Out', key: 'total_checkout', width: 16 },
      { header: 'Total Tap', key: 'total_tap', width: 14 },
      { header: 'Tap Terakhir', key: 'tap_terakhir', width: 22 }
    ];
    headerStyle(s3, s3.columns.length);
    (outletSummary || []).forEach((o) => {
      s3.addRow(safeExcelRow({
        nama_outlet: o.nama_outlet || '-',
        merk: o.merk || '-',
        total_karyawan: Number(o.total_karyawan || 0),
        total_checkin: Number(o.total_checkin || 0),
        total_checkout: Number(o.total_checkout || 0),
        total_tap: Number(o.total_tap || 0),
        tap_terakhir: o.tap_terakhir || '-'
      }));
    });
  }

  // Sheet 4: Ringkasan Per Karyawan
  const sEmp = workbook.addWorksheet('Ringkasan Per Karyawan');
  sEmp.columns = [
    { header: 'Outlet', key: 'nama_outlet', width: 24 },
    { header: 'Divisi', key: 'divisi', width: 16 },
    { header: 'PIN', key: 'employee_no', width: 10 },
    { header: 'Nama Karyawan', key: 'nama_resmi', width: 28 },
    { header: 'Hari Hadir', key: 'hadir_kerja', width: 12 },
    { header: 'Tepat Waktu', key: 'tepat_waktu', width: 13 },
    { header: 'Toleransi', key: 'toleransi', width: 12 },
    { header: 'Terlambat', key: 'terlambat', width: 12 },
    { header: 'Total Telat (m)', key: 'total_terlambat_menit', width: 14 },
    { header: 'Ijin / Cuti', key: 'izin_cuti', width: 12 },
    { header: 'Ijin Telat', key: 'izin_terlambat', width: 12 },
    { header: 'Sakit', key: 'sakit', width: 10 },
    { header: 'Tanpa Jadwal', key: 'tanpa_jadwal', width: 14 },
    { header: '% Tepat Waktu', key: 'pct_label', width: 14 }
  ];
  headerStyle(sEmp, sEmp.columns.length);
  (agg.by_employee || []).forEach((e) => {
    sEmp.addRow(safeExcelRow({
      nama_outlet: e.nama_outlet,
      divisi: e.divisi,
      employee_no: e.employee_no,
      nama_resmi: e.nama_resmi,
      hadir_kerja: Number(e.hadir_kerja || 0),
      tepat_waktu: Number(e.tepat_waktu || 0),
      toleransi: Number(e.toleransi || 0),
      terlambat: Number(e.terlambat || 0),
      total_terlambat_menit: Number(e.total_terlambat_menit || 0),
      izin_cuti: Number(e.izin_cuti || 0),
      izin_terlambat: Number(e.izin_terlambat || 0),
      sakit: Number(e.sakit || 0),
      tanpa_jadwal: Number(e.tanpa_jadwal || 0),
      pct_label: e.pct_tepat_waktu !== null ? `${e.pct_tepat_waktu}%` : '-'
    }));
  });

  // Sheet 5: Ringkasan Per Divisi & Rekap Mingguan/Bulanan
  const sDiv = workbook.addWorksheet('Per Divisi & Periode');
  sDiv.columns = [
    { header: 'Kelompok', key: 'group_type', width: 14 },
    { header: 'Label', key: 'label', width: 28 },
    { header: 'Karyawan Unik', key: 'karyawan_unik', width: 15 },
    { header: 'Total Hari', key: 'total_hari', width: 12 },
    { header: 'Tepat Waktu', key: 'tepat_waktu', width: 13 },
    { header: 'Toleransi', key: 'toleransi', width: 12 },
    { header: 'Terlambat', key: 'terlambat', width: 12 },
    { header: 'Menit Telat', key: 'total_terlambat_menit', width: 13 },
    { header: 'Ijin / Sakit', key: 'izin_sakit_total', width: 13 },
    { header: '% Tepat Waktu', key: 'pct_label', width: 14 }
  ];
  headerStyle(sDiv, sDiv.columns.length);
  (agg.by_division || []).forEach((d) => {
    sDiv.addRow(safeExcelRow({
      group_type: 'Divisi',
      label: d.divisi,
      karyawan_unik: Number(d.karyawan_unik || 0),
      total_hari: Number(d.total_hari || 0),
      tepat_waktu: Number(d.tepat_waktu || 0),
      toleransi: Number(d.toleransi || 0),
      terlambat: Number(d.terlambat || 0),
      total_terlambat_menit: Number(d.total_terlambat_menit || 0),
      izin_sakit_total: Number(d.izin_sakit_total || 0),
      pct_label: d.pct_tepat_waktu !== null ? `${d.pct_tepat_waktu}%` : '-'
    }));
  });
  (agg.by_month || []).forEach((m) => {
    sDiv.addRow(safeExcelRow({
      group_type: 'Bulanan',
      label: m.month_label,
      karyawan_unik: Number(m.karyawan_unik || 0),
      total_hari: Number(m.total_hari || 0),
      tepat_waktu: Number(m.tepat_waktu || 0),
      toleransi: Number(m.toleransi || 0),
      terlambat: Number(m.terlambat || 0),
      total_terlambat_menit: Number(m.total_terlambat_menit || 0),
      izin_sakit_total: Number(m.izin_sakit_total || 0),
      pct_label: m.pct_tepat_waktu !== null ? `${m.pct_tepat_waktu}%` : '-'
    }));
  });
  (agg.by_week || []).forEach((w) => {
    sDiv.addRow(safeExcelRow({
      group_type: 'Mingguan',
      label: w.week_label,
      karyawan_unik: Number(w.karyawan_unik || 0),
      total_hari: Number(w.total_hari || 0),
      tepat_waktu: Number(w.tepat_waktu || 0),
      toleransi: Number(w.toleransi || 0),
      terlambat: Number(w.terlambat || 0),
      total_terlambat_menit: Number(w.total_terlambat_menit || 0),
      izin_sakit_total: Number(w.izin_sakit_total || 0),
      pct_label: w.pct_tepat_waktu !== null ? `${w.pct_tepat_waktu}%` : '-'
    }));
  });

  if (Array.isArray(rawLogs) && rawLogs.length) {
    const s4 = workbook.addWorksheet('Log Tap Mentah');
    s4.columns = [
      { header: 'Outlet', key: 'nama_outlet', width: 24 },
      { header: 'Merk', key: 'merk', width: 13 },
      { header: 'PIN', key: 'employee_no', width: 12 },
      { header: 'Nama Resmi', key: 'nama_resmi', width: 26 },
      { header: 'Divisi', key: 'divisi', width: 15 },
      { header: 'Waktu Absen', key: 'waktu_absen', width: 20 },
      { header: 'Status', key: 'status_absen', width: 14 },
      { header: 'Verifikasi', key: 'verify_mode', width: 16 }
    ];
    headerStyle(s4, s4.columns.length);
    rawLogs.forEach((l) => {
      s4.addRow(safeExcelRow({
        nama_outlet: l.nama_outlet || '-',
        merk: l.merk || '-',
        employee_no: l.employee_no || '-',
        nama_resmi: l.nama_resmi || l.nama_karyawan || '-',
        divisi: l.divisi || '-',
        waktu_absen: l.waktu_absen || '-',
        status_absen: l.status_absen || 'Check-In',
        verify_mode: l.verify_mode || '-'
      }));
    });
  }

  return workbook.xlsx.writeBuffer();
}

async function buildRecapPdfBuffer({ recapData, filters = {}, printedBy = 'HRD / Admin' } = {}) {
  const templatePath = path.join(__dirname, '..', 'views', 'absensi_rekap_pdf.ejs');
  const logoBase64 = readKovLogoBase64();
  const html = await ejs.renderFile(templatePath, {
    recap: recapData,
    filters,
    printedBy,
    printedAt: `${getWibTodayStr(0)} ${getWibNowTimeStr()} WIB`,
    logoBase64,
    formatDate,
    formatDateTime
  });
  return renderHtmlToPdf(html, {
    format: 'A4',
    landscape: true,
    margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' }
  });
}

module.exports = {
  ALLOWED_PERMISSION_TYPES,
  ALLOWED_OVERRIDE_REMARKS,
  getIzinDocsDir,
  emitAttendanceChange,
  subscribeAttendanceStream,
  savePermissionDocumentFromBuffer,
  savePermissionDocumentFromDataUri,
  getPermissionDocumentAccess,
  submitAttendancePermission,
  listAttendancePermissions,
  reviewAttendancePermission,
  upsertAttendanceRecapOverride,
  getUnifiedAutoAttendanceRecap,
  buildRecapExcelBuffer,
  buildRecapPdfBuffer
};
