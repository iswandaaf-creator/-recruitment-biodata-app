/**
 * Ticket & Job Order (JO) Service
 * Handles outlet repair/service/issue tickets, auto-routing to IT / Engineer,
 * manager assignment, and mandatory completion photo enforcement.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');

const TICKET_DIR = path.join(__dirname, '..', 'storage', 'tickets');

const TICKET_OPENER_ROLES = [
  'superadmin', 'admin_lv2', 'manager_me', 'general_manager',
  'operasional', 'admin_operasional', 'head', 'leader',
  'hr', 'admin', 'fat'
];
const TICKET_MANAGER_ROLES = [
  'superadmin', 'admin_lv2', 'manager_me', 'general_manager',
  'operasional', 'admin_operasional'
];
const TICKET_HANDLER_ROLES = ['engineer', 'it'];
const ACCOUNT_APPROVER_ROLES = ['superadmin', 'admin_lv2'];

function ensureTicketStorage() {
  fs.mkdirSync(TICKET_DIR, { recursive: true });
}

function ensureTicketsTable() {
  db.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      no_ticket TEXT NOT NULL UNIQUE,
      outlet TEXT NOT NULL,
      kategori TEXT NOT NULL DEFAULT 'Perbaikan',
      target_divisi TEXT NOT NULL DEFAULT 'Engineer',
      judul TEXT NOT NULL,
      deskripsi TEXT DEFAULT '',
      prioritas TEXT NOT NULL DEFAULT 'Normal',
      foto_awal TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Open',
      created_by_id INTEGER DEFAULT NULL,
      created_by_username TEXT DEFAULT '',
      created_by_nama TEXT DEFAULT '',
      created_by_role TEXT DEFAULT '',
      assigned_to_id INTEGER DEFAULT NULL,
      assigned_to_username TEXT DEFAULT '',
      assigned_to_nama TEXT DEFAULT '',
      assigned_by TEXT DEFAULT '',
      foto_penyelesaian TEXT DEFAULT '',
      catatan_penyelesaian TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      started_at DATETIME DEFAULT NULL,
      closed_at DATETIME DEFAULT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

ensureTicketsTable();
ensureTicketStorage();

function getTicketPermissions(user) {
  if (!user) {
    return { canOpenTicket: false, canManageTicket: false, canHandleTicket: false, canApproveAccounts: false, hasTicketAccess: false };
  }
  const role = String(user.role || '').toLowerCase().trim();
  const jabatan = String(user.jabatan || '').toLowerCase();
  const divisi = String(user.divisi || user.reviewer_divisions || '').toLowerCase();
  const isHeadOrLead = role === 'head' || role === 'leader' || /\b(head|leader|lead|spv|supervisor|manager)\b/.test(`${divisi} ${jabatan}`);
  const isOpsOrHrOrFat = /\b(operasional|ops|hrd|hr|fat|finance|management)\b/.test(`${divisi} ${jabatan}`);
  const isEngineerOrIt = TICKET_HANDLER_ROLES.includes(role) || /\b(engineer|engineering|teknisi|maintenance|it)\b/.test(`${divisi} ${jabatan}`);
  const isTicketManagerByTitle = /\b(manager\s+me|general\s+manager|manager\s+operasional|gm)\b/.test(`${divisi} ${jabatan}`);

  const canOpenTicket = TICKET_OPENER_ROLES.includes(role) || isHeadOrLead || isOpsOrHrOrFat;
  const canManageTicket = TICKET_MANAGER_ROLES.includes(role) || isTicketManagerByTitle;
  const canHandleTicket = isEngineerOrIt;
  const canApproveAccounts = ACCOUNT_APPROVER_ROLES.includes(role);

  return {
    canOpenTicket,
    canManageTicket,
    canHandleTicket,
    canApproveAccounts,
    hasTicketAccess: canOpenTicket || canManageTicket || canHandleTicket
  };
}

function saveBase64TicketPhoto(dataUri, prefix = 'ticket') {
  const raw = String(dataUri || '').trim();
  const m = raw.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) {
    throw new Error('Foto tidak valid (wajib gambar JPEG/PNG/WEBP).');
  }
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 100 || buf.length > 6 * 1024 * 1024) {
    throw new Error('Ukuran foto harus antara 100 byte hingga 6 MB.');
  }
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isWebp = buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  if (!isJpeg && !isPng && !isWebp) {
    throw new Error('Isi file foto bukan gambar yang valid.');
  }
  ensureTicketStorage();
  const ext = isPng ? 'png' : (isWebp ? 'webp' : 'jpg');
  const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(TICKET_DIR, filename), buf);
  return filename;
}

function generateTicketNumber() {
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const prefix = `TKT/KOV/${ym}/`;
  const row = db.sqlite.prepare(
    'SELECT no_ticket FROM tickets WHERE no_ticket LIKE ? ORDER BY id DESC LIMIT 1'
  ).get(`${prefix}%`);
  let seq = 1;
  if (row && row.no_ticket) {
    const parts = String(row.no_ticket).split('/');
    const last = parseInt(parts[parts.length - 1], 10);
    if (Number.isFinite(last)) seq = last + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function findAutoAssignee(targetDivisi) {
  const targetRole = targetDivisi === 'IT' ? 'it' : 'engineer';
  // Prefer technician/IT currently handling an On Process ticket, then any active user with that role
  const busy = db.sqlite.prepare(
    `SELECT u.id, u.username, u.nama
     FROM tickets t
     JOIN users u ON u.id = t.assigned_to_id
     WHERE LOWER(u.role) = ? AND u.account_status = 'active' AND t.status = 'On Process'
     ORDER BY t.updated_at DESC LIMIT 1`
  ).get(targetRole);
  if (busy) return busy;

  if (targetRole === 'it') {
    return db.sqlite.prepare(
      `SELECT id, username, nama FROM users WHERE LOWER(role) = 'it' AND account_status = 'active' ORDER BY id ASC LIMIT 1`
    ).get() || null;
  }
  return null;
}

function withTicketAliases(row) {
  if (!row) return row;
  return {
    ...row,
    ticket_code: row.no_ticket,
    judul_barang: row.judul,
    assigned_mode: String(row.assigned_by || '').startsWith('AUTO-') ? 'auto' : 'manual'
  };
}

function createTicket(payload = {}, user = {}) {
  const perms = getTicketPermissions(user);
  if (!perms.canOpenTicket) {
    throw new Error('Akses ditolak: Akun Anda tidak memiliki wewenang membuka ticket.');
  }

  const outlet = String(payload.outlet || user.nama_outlet || '').trim();
  const judul = String(payload.judul || payload.judul_barang || '').trim();
  const deskripsi = String(payload.deskripsi || '').trim();
  const kategori = ['Perbaikan', 'Gangguan', 'Service'].includes(payload.kategori) ? payload.kategori : 'Perbaikan';
  const targetDivisi = payload.target_divisi === 'IT' ? 'IT' : 'Engineer';
  const prioritas = ['Rendah', 'Normal', 'Tinggi', 'Urgent'].includes(payload.prioritas) ? payload.prioritas : 'Normal';

  if (!outlet) throw new Error('Outlet wajib dipilih.');
  if (!judul) throw new Error('Judul kerusakan / gangguan wajib diisi.');
  if (!payload.foto_awal) throw new Error('Foto kondisi awal kerusakan wajib dilampirkan saat membuka ticket.');

  const fotoAwal = saveBase64TicketPhoto(payload.foto_awal, 'ticket-open');

  const noTicket = generateTicketNumber();

  // Auto-routing:
  // - IT tickets: automatically accepted/assigned to IT division (status = 'On Process')
  // - Engineer tickets: auto-assigned if requested or if an engineer is currently handling an open/on-process ticket, otherwise 'Open' for Manager assignment
  let assignee = null;
  let status = 'Open';
  let assignedBy = '';
  let startedAt = null;

  if (targetDivisi === 'IT') {
    assignee = findAutoAssignee('IT');
    status = 'On Process';
    assignedBy = 'AUTO-IT';
    startedAt = new Date().toISOString();
  } else if (payload.assigned_to_id) {
    const manualTech = db.sqlite.prepare(
      `SELECT id, username, nama FROM users WHERE id = ? AND LOWER(role) = 'engineer' AND account_status = 'active'`
    ).get(Number(payload.assigned_to_id));
    if (manualTech) {
      assignee = manualTech;
      status = 'On Process';
      assignedBy = user.username || 'manager';
      startedAt = new Date().toISOString();
    }
  } else if (payload.auto_assign !== false) {
    const activeEng = findAutoAssignee('Engineer');
    if (activeEng) {
      assignee = activeEng;
      status = 'On Process';
      assignedBy = 'AUTO-ENGINEER';
      startedAt = new Date().toISOString();
    }
  }

  const info = db.sqlite.prepare(
    `INSERT INTO tickets
     (no_ticket, outlet, kategori, target_divisi, judul, deskripsi, prioritas, foto_awal, status,
      created_by_id, created_by_username, created_by_nama, created_by_role,
      assigned_to_id, assigned_to_username, assigned_to_nama, assigned_by, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    noTicket,
    outlet,
    kategori,
    targetDivisi,
    judul,
    deskripsi,
    prioritas,
    fotoAwal,
    status,
    user.id || null,
    String(user.username || ''),
    String(user.nama || user.username || ''),
    String(user.role || ''),
    assignee ? assignee.id : null,
    assignee ? assignee.username : '',
    assignee ? (assignee.nama || assignee.username) : '',
    assignedBy,
    startedAt
  );

  return withTicketAliases(db.sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(info.lastInsertRowid));
}

function assignTicket(ticketId, assigneeId, managerUser = {}) {
  const perms = getTicketPermissions(managerUser);
  if (!perms.canManageTicket) {
    throw new Error('Akses ditolak: Hanya Manager ME, General Manager, Manager Operasional, Admin Lv 2, atau Super Admin yang dapat mengatur JO ticket.');
  }
  const tid = parseInt(ticketId, 10);
  if (!Number.isFinite(tid)) {
    throw new Error('ID ticket wajib valid.');
  }
  const ticket = db.sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(tid);
  if (!ticket) throw new Error('Ticket tidak ditemukan.');
  if (ticket.status === 'Closed') throw new Error('Ticket yang sudah Closed tidak dapat diubah.');

  let tech = null;
  let assignedMode = 'manual';
  if (String(assigneeId || '').trim().toLowerCase() === 'auto') {
    tech = findAutoAssignee(ticket.target_divisi || 'Engineer');
    if (!tech) {
      throw new Error('Belum ada teknisi/IT yang sedang menangani ticket aktif. Silakan pilih teknisi secara manual.');
    }
    assignedMode = 'auto';
  } else {
    const uid = parseInt(assigneeId, 10);
    if (!Number.isFinite(uid)) {
      throw new Error('ID teknisi wajib valid.');
    }
    tech = db.sqlite.prepare(
      `SELECT u.id, u.username, u.nama, LOWER(u.role) AS role, u.reviewer_divisions, e.divisi AS emp_divisi, e.jabatan AS emp_jabatan
       FROM users u
       LEFT JOIN attendance_employees e ON e.id = u.employee_id
       WHERE u.id = ? AND u.account_status = 'active'`
    ).get(uid);
    if (!tech) throw new Error('Teknisi / Staff IT tujuan tidak ditemukan atau belum aktif.');
    const techPerms = getTicketPermissions({
      role: tech.role,
      divisi: tech.reviewer_divisions || tech.emp_divisi || '',
      jabatan: tech.emp_jabatan || ''
    });
    if (!techPerms.canHandleTicket) {
      throw new Error('User tujuan bukan divisi Engineer/Teknisi atau IT.');
    }
  }

  const combinedTechRole = `${tech.role || ''} ${tech.reviewer_divisions || ''} ${tech.emp_divisi || ''} ${tech.emp_jabatan || ''}`.toLowerCase();
  const nextDivisi = (String(tech.role).toLowerCase() === 'it' || /\bit\b/.test(combinedTechRole)) ? 'IT' : 'Engineer';
  const assignedBy = assignedMode === 'auto' ? `AUTO-${nextDivisi.toUpperCase()}` : (managerUser.username || 'manager');
  db.sqlite.prepare(
    `UPDATE tickets
     SET target_divisi = ?, assigned_to_id = ?, assigned_to_username = ?, assigned_to_nama = ?,
         assigned_by = ?, status = 'On Process', started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(nextDivisi, tech.id, tech.username, tech.nama || tech.username, assignedBy, tid);

  return withTicketAliases(db.sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(tid));
}

function startTicket(ticketId, techUser = {}) {
  const perms = getTicketPermissions(techUser);
  if (!perms.canHandleTicket && !perms.canManageTicket) {
    throw new Error('Akses ditolak.');
  }
  const tid = parseInt(ticketId, 10);
  const ticket = db.sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(tid);
  if (!ticket) throw new Error('Ticket tidak ditemukan.');
  if (ticket.status === 'Closed') throw new Error('Ticket sudah Closed.');
  const role = String(techUser.role || '').toLowerCase().trim();
  if (role !== 'superadmin' && ticket.assigned_to_id && Number(ticket.assigned_to_id) !== Number(techUser.id)) {
    throw new Error('Akses ditolak: Ticket ini sudah ditugaskan ke teknisi lain.');
  }

  db.sqlite.prepare(
    `UPDATE tickets
     SET status = 'On Process',
         assigned_to_id = COALESCE(assigned_to_id, ?),
         assigned_to_username = CASE WHEN assigned_to_username = '' THEN ? ELSE assigned_to_username END,
         assigned_to_nama = CASE WHEN assigned_to_nama = '' THEN ? ELSE assigned_to_nama END,
         started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(techUser.id || null, techUser.username || '', techUser.nama || techUser.username || '', tid);

  return withTicketAliases(db.sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(tid));
}

function closeTicket(ticketId, payload = {}, techUser = {}) {
  const perms = getTicketPermissions(techUser);
  if (!perms.canHandleTicket && !['superadmin', 'admin_lv2'].includes(String(techUser.role || '').toLowerCase())) {
    throw new Error('Akses ditolak: Hanya Engineer / IT penerima ticket yang dapat menyelesaikan & menutup ticket.');
  }
  const tid = parseInt(ticketId, 10);
  const ticket = db.sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(tid);
  if (!ticket) throw new Error('Ticket tidak ditemukan.');
  const role = String(techUser.role || '').toLowerCase().trim();
  if (role !== 'superadmin' && ticket.assigned_to_id && Number(ticket.assigned_to_id) !== Number(techUser.id)) {
    throw new Error('Akses ditolak: Ticket ini sudah ditugaskan ke teknisi lain.');
  }

  if (!payload.foto_penyelesaian) {
    throw new Error('Foto laporan penyelesaian wajib diunggah sebelum menutup ticket.');
  }
  const fotoFilename = saveBase64TicketPhoto(payload.foto_penyelesaian, 'ticket-done');
  const catatan = String(payload.catatan_penyelesaian || '').trim();

  db.sqlite.prepare(
    `UPDATE tickets
     SET status = 'Closed',
         foto_penyelesaian = ?,
         catatan_penyelesaian = ?,
         assigned_to_id = COALESCE(assigned_to_id, ?),
         assigned_to_username = CASE WHEN assigned_to_username = '' THEN ? ELSE assigned_to_username END,
         assigned_to_nama = CASE WHEN assigned_to_nama = '' THEN ? ELSE assigned_to_nama END,
         started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
         closed_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(
    fotoFilename,
    catatan,
    techUser.id || null,
    techUser.username || '',
    techUser.nama || techUser.username || '',
    tid
  );

  return withTicketAliases(db.sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(tid));
}

function listTicketsForUser(user = {}, { status = '', target_divisi = '', limit = 150 } = {}) {
  const role = String(user.role || '').toLowerCase().trim();
  const safeLimit = Math.min(Math.max(Number(limit) || 150, 1), 500);
  const where = [];
  const params = [];

  if (role === 'it') {
    where.push(`(t.created_by_id = ? OR t.assigned_to_id = ? OR (t.target_divisi = 'IT' AND t.assigned_to_id IS NULL))`);
    params.push(user.id || -1, user.id || -1);
  } else if (role === 'engineer') {
    where.push(`(t.created_by_id = ? OR t.assigned_to_id = ? OR (t.target_divisi = 'Engineer' AND t.assigned_to_id IS NULL))`);
    params.push(user.id || -1, user.id || -1);
  } else if (!['superadmin', 'admin_lv2', 'manager_me', 'general_manager'].includes(role)) {
    // Operasional / Head / Leader / HR / FAT / Admin see tickets they created, assigned to them, or for their outlet
    if (user.nama_outlet) {
      where.push(`(t.created_by_id = ? OR t.assigned_to_id = ? OR LOWER(t.outlet) = LOWER(?))`);
      params.push(user.id || -1, user.id || -1, user.nama_outlet);
    } else {
      where.push(`(t.created_by_id = ? OR t.assigned_to_id = ?)`);
      params.push(user.id || -1, user.id || -1);
    }
  }

  if (status) {
    where.push(`t.status = ?`);
    params.push(status);
  }
  if (target_divisi) {
    where.push(`t.target_divisi = ?`);
    params.push(target_divisi);
  }

  const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(safeLimit);
  return db.sqlite.prepare(
    `SELECT t.* FROM tickets t ${sqlWhere} ORDER BY CASE t.status WHEN 'Open' THEN 1 WHEN 'On Process' THEN 2 ELSE 3 END, t.id DESC LIMIT ?`
  ).all(...params).map(withTicketAliases);
}

function listAssignableTechnicians() {
  const rows = db.sqlite.prepare(
    `SELECT u.id, u.username, u.nama, LOWER(u.role) AS raw_role, u.reviewer_divisions,
            e.divisi AS emp_divisi, e.jabatan AS emp_jabatan,
            (SELECT COUNT(*) FROM tickets t WHERE t.assigned_to_id = u.id AND t.status = 'On Process') AS active_jobs
     FROM users u
     LEFT JOIN attendance_employees e ON e.id = u.employee_id
     WHERE u.account_status = 'active'
     ORDER BY active_jobs DESC, u.nama ASC`
  ).all();
  return rows
    .filter((r) => getTicketPermissions({
      role: r.raw_role,
      divisi: r.reviewer_divisions || r.emp_divisi || '',
      jabatan: r.emp_jabatan || ''
    }).canHandleTicket)
    .map((r) => {
      const combined = `${r.raw_role || ''} ${r.reviewer_divisions || ''} ${r.emp_divisi || ''} ${r.emp_jabatan || ''}`.toLowerCase();
      const effectiveRole = (r.raw_role === 'it' || /\bit\b/.test(combined)) ? 'it' : 'engineer';
      return {
        id: r.id,
        username: r.username,
        nama: r.nama,
        role: effectiveRole,
        active_jobs: r.active_jobs
      };
    });
}

function listTicketManagerIds() {
  try {
    const rows = db.sqlite.prepare(
      `SELECT u.id, LOWER(u.role) AS raw_role, u.reviewer_divisions,
              e.divisi AS emp_divisi, e.jabatan AS emp_jabatan
       FROM users u
       LEFT JOIN attendance_employees e ON e.id = u.employee_id
       WHERE u.account_status = 'active'`
    ).all();
    return rows
      .filter((r) => getTicketPermissions({
        role: r.raw_role,
        divisi: r.reviewer_divisions || r.emp_divisi || '',
        jabatan: r.emp_jabatan || ''
      }).canManageTicket)
      .map((r) => r.id);
  } catch {
    return [];
  }
}

function canUserViewTicket(user = {}, ticket = {}) {
  if (!user || !ticket) return false;
  const role = String(user.role || '').toLowerCase().trim();
  if (['superadmin', 'admin_lv2', 'manager_me', 'general_manager'].includes(role)) {
    return true;
  }
  const uid = Number(user.id || -1);
  if (Number(ticket.created_by_id) === uid || Number(ticket.assigned_to_id) === uid) {
    return true;
  }
  if (role === 'it' && ticket.target_divisi === 'IT' && !ticket.assigned_to_id) {
    return true;
  }
  if (role === 'engineer' && ticket.target_divisi === 'Engineer' && !ticket.assigned_to_id) {
    return true;
  }
  if (user.nama_outlet && ticket.outlet && String(ticket.outlet).toLowerCase() === String(user.nama_outlet).toLowerCase()) {
    return true;
  }
  return false;
}

function getTicketById(ticketId) {
  const tid = parseInt(ticketId, 10);
  if (!Number.isFinite(tid)) return null;
  const row = db.sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(tid);
  return withTicketAliases(row);
}

module.exports = {
  TICKET_DIR,
  getTicketPermissions,
  getTicketById,
  canUserViewTicket,
  createTicket,
  assignTicket,
  startTicket,
  closeTicket,
  listTicketsForUser,
  listAssignableTechnicians,
  listTicketManagerIds
};
