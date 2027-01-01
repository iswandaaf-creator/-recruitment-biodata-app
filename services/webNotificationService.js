/**
 * services/webNotificationService.js
 * Role-targeted, RBAC-enforced in-app Web Notifications + Real-Time SSE stream + Push bridge.
 * Ensures every event is persisted strictly to authorized accounts & target roles,
 * with safe destination URLs matching middleware/auth.js access guards.
 */
const EventEmitter = require('events');
const db = require('../db');
const {
  ROLE_HOME,
  ATTENDANCE_REMARK_MANAGER_ROLES,
  canManageAttendanceRemarks
} = require('../middleware/auth');
const { getUserReviewerDivisions } = require('../utils/divisi');
const { sendPushToUsers } = require('./pushNotificationService');

const webNotifEmitter = new EventEmitter();
webNotifEmitter.setMaxListeners(400);

const HR_ADMIN_ROLES = ['superadmin', 'admin', 'hr'];
const ACCOUNT_APPROVER_ROLES = ['superadmin', 'admin_lv2'];
const ATTENDANCE_VIEW_ROLES = [
  'superadmin', 'admin', 'hr', 'manager', 'manager_me',
  'general_manager', 'admin_lv2', 'operasional', 'admin_operasional', 'it'
];
const OPERATIONAL_ROLES = ['superadmin', 'operasional', 'admin_operasional'];
const IT_ROLES = ['superadmin', 'it'];
const KARYAWAN_PORTAL_ROLES = ['superadmin', 'admin', 'hr', 'karyawan'];

function ensureWebNotificationTables() {
  db.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS web_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'sistem',
      title TEXT NOT NULL,
      body TEXT DEFAULT '',
      target_url TEXT DEFAULT '/',
      priority TEXT NOT NULL DEFAULT 'normal',
      entity_type TEXT DEFAULT '',
      entity_id TEXT DEFAULT '',
      actor_id INTEGER DEFAULT NULL,
      actor_nama TEXT DEFAULT '',
      metadata_json TEXT DEFAULT '{}',
      is_read INTEGER NOT NULL DEFAULT 0,
      read_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_web_notif_user_read ON web_notifications(user_id, is_read, id DESC);
    CREATE INDEX IF NOT EXISTS idx_web_notif_created ON web_notifications(created_at DESC);
  `);
}

ensureWebNotificationTables();

function normalizeRole(user) {
  return String(user?.role || '').toLowerCase().trim();
}

/**
 * Verifies whether a given user's role/permissions are authorized to visit `url`
 * without hitting a 403 or redirect trap, enforcing middleware/auth.js invariants.
 */
function isRoleAuthorizedForUrl(user, url) {
  if (!user) return false;
  const role = normalizeRole(user);
  if (!role || !ROLE_HOME[role]) return false;

  const cleanPath = String(url || '/').split('?')[0].split('#')[0].trim() || '/';

  if (cleanPath === '/' || cleanPath === '/absen-selfie' || cleanPath === '/absensi/izin') {
    return true;
  }
  if (cleanPath.startsWith('/admin/users') || cleanPath.startsWith('/admin/companies') || cleanPath.startsWith('/admin/mail')) {
    return cleanPath.startsWith('/admin/users')
      ? ACCOUNT_APPROVER_ROLES.includes(role)
      : role === 'superadmin';
  }
  if (cleanPath.startsWith('/admin/karyawan') || cleanPath.startsWith('/admin/candidate') || cleanPath === '/admin') {
    return HR_ADMIN_ROLES.includes(role);
  }
  if (cleanPath.startsWith('/reviewer')) {
    return role === 'user' || HR_ADMIN_ROLES.includes(role) || getUserReviewerDivisions(user).length > 0;
  }
  if (cleanPath.startsWith('/admin/absensi')) {
    return ATTENDANCE_VIEW_ROLES.includes(role);
  }
  if (cleanPath.startsWith('/admin/operasional')) {
    return OPERATIONAL_ROLES.includes(role);
  }
  if (cleanPath.startsWith('/admin/it')) {
    return IT_ROLES.includes(role);
  }
  if (cleanPath.startsWith('/admin/tickets')) {
    const { getTicketPermissions } = require('./ticketService');
    return Boolean(getTicketPermissions(user).hasTicketAccess);
  }
  if (cleanPath.startsWith('/karyawan')) {
    return KARYAWAN_PORTAL_ROLES.includes(role);
  }
  return true;
}

function resolveSafeTargetUrl(user, preferredUrl) {
  const candidate = String(preferredUrl || '').trim();
  if (candidate && isRoleAuthorizedForUrl(user, candidate)) {
    return candidate;
  }
  const role = normalizeRole(user);
  return ROLE_HOME[role] || '/';
}

function getActiveUsersByIds(userIds = []) {
  const cleanIds = Array.from(new Set((userIds || []).map((n) => parseInt(n, 10)).filter(Number.isFinite)));
  if (!cleanIds.length) return [];
  const ph = cleanIds.map(() => '?').join(',');
  return db.sqlite.prepare(
    `SELECT u.id, u.username, u.nama, LOWER(u.role) AS role, u.reviewer_divisions,
            u.employee_id, u.nama_outlet, COALESCE(u.account_status, 'active') AS account_status,
            ae.divisi AS emp_divisi, ae.jabatan AS emp_jabatan
     FROM users u
     LEFT JOIN attendance_employees ae ON ae.id = u.employee_id
     WHERE u.id IN (${ph}) AND COALESCE(u.account_status, 'active') = 'active'`
  ).all(...cleanIds).map((u) => ({
    ...u,
    divisi: u.emp_divisi || u.reviewer_divisions || '',
    jabatan: u.emp_jabatan || ''
  }));
}

function getActiveUsersByRoles(roles = []) {
  const cleanRoles = Array.from(new Set((roles || []).map((r) => String(r || '').toLowerCase().trim()).filter(Boolean)));
  if (!cleanRoles.length) return [];
  const ph = cleanRoles.map(() => '?').join(',');
  return db.sqlite.prepare(
    `SELECT u.id, u.username, u.nama, LOWER(u.role) AS role, u.reviewer_divisions,
            u.employee_id, u.nama_outlet, COALESCE(u.account_status, 'active') AS account_status,
            ae.divisi AS emp_divisi, ae.jabatan AS emp_jabatan
     FROM users u
     LEFT JOIN attendance_employees ae ON ae.id = u.employee_id
     WHERE LOWER(u.role) IN (${ph}) AND COALESCE(u.account_status, 'active') = 'active'`
  ).all(...cleanRoles).map((u) => ({
    ...u,
    divisi: u.emp_divisi || u.reviewer_divisions || '',
    jabatan: u.emp_jabatan || ''
  }));
}

function getDivisionReviewerUsers(divisi) {
  const targetDiv = String(divisi || '').trim().toLowerCase();
  if (!targetDiv) return [];
  const rows = db.sqlite.prepare(
    `SELECT id, username, nama, LOWER(role) AS role, reviewer_divisions,
            employee_id, nama_outlet, COALESCE(account_status, 'active') AS account_status
     FROM users
     WHERE COALESCE(account_status, 'active') = 'active'
       AND (LOWER(role) = 'user' OR TRIM(COALESCE(reviewer_divisions, '')) != '')`
  ).all();
  return rows.filter((u) => {
    const r = normalizeRole(u);
    if (HR_ADMIN_ROLES.includes(r)) return false; // HR/Superadmin handled via HR route directly
    const allowed = getUserReviewerDivisions(u).map((d) => String(d).toLowerCase().trim());
    return allowed.includes(targetDiv);
  });
}

function formatNotifRow(row) {
  if (!row) return null;
  let meta = {};
  try {
    meta = row.metadata_json ? JSON.parse(row.metadata_json) : {};
  } catch {}
  return {
    id: row.id,
    user_id: row.user_id,
    event_type: row.event_type,
    category: row.category || 'sistem',
    title: row.title,
    body: row.body || '',
    target_url: row.target_url || '/',
    priority: row.priority || 'normal',
    entity_type: row.entity_type || '',
    entity_id: row.entity_id || '',
    actor_id: row.actor_id || null,
    actor_nama: row.actor_nama || '',
    metadata: meta,
    is_read: Number(row.is_read) === 1,
    read_at: row.read_at || null,
    created_at: row.created_at
  };
}

function getUnreadNotificationCount(userId) {
  const uid = parseInt(userId, 10);
  if (!Number.isFinite(uid)) return 0;
  return db.sqlite.prepare(
    'SELECT COUNT(*) AS c FROM web_notifications WHERE user_id = ? AND is_read = 0'
  ).get(uid)?.c || 0;
}

function pruneOldUserNotifications(userId) {
  try {
    db.sqlite.prepare(
      `DELETE FROM web_notifications
       WHERE user_id = ? AND is_read = 1 AND id NOT IN (
         SELECT id FROM web_notifications WHERE user_id = ? ORDER BY id DESC LIMIT 120
       )`
    ).run(userId, userId);
  } catch {}
}

/**
 * Persist notification(s) to target account(s) after strict RBAC URL validation,
 * broadcast live over SSE to connected web sessions, and trigger Web Push + native FCM/APNs.
 */
async function notifyUsers(recipients, payload = {}) {
  const list = Array.isArray(recipients) ? recipients : [recipients];
  const specByUserId = new Map();

  for (const entry of list) {
    if (!entry) continue;
    if (typeof entry === 'number' || typeof entry === 'string') {
      const uid = parseInt(entry, 10);
      if (Number.isFinite(uid) && !specByUserId.has(uid)) {
        specByUserId.set(uid, { userId: uid, targetUrl: payload.webUrl || payload.targetUrl || '' });
      }
    } else if (typeof entry === 'object') {
      const uid = parseInt(entry.userId ?? entry.id, 10);
      if (Number.isFinite(uid)) {
        specByUserId.set(uid, {
          userId: uid,
          targetUrl: entry.targetUrl || payload.webUrl || payload.targetUrl || ''
        });
      }
    }
  }

  if (!specByUserId.size) return { count: 0, notifications: [] };

  const activeUsers = getActiveUsersByIds([...specByUserId.keys()]);
  if (!activeUsers.length) return { count: 0, notifications: [] };

  const title = String(payload.title || 'Pembaruan KOV').trim().slice(0, 160);
  const body = String(payload.body || '').trim().slice(0, 500);
  const eventType = String(payload.eventType || 'system_update').trim();
  const category = String(payload.category || 'sistem').trim();
  const priority = ['high', 'normal', 'low'].includes(String(payload.priority || '').toLowerCase())
    ? String(payload.priority).toLowerCase()
    : 'normal';
  const entityType = String(payload.entityType || '').trim();
  const entityId = payload.entityId !== undefined && payload.entityId !== null ? String(payload.entityId) : '';
  const actorId = Number.isFinite(Number(payload.actorId)) ? Number(payload.actorId) : null;
  const actorNama = String(payload.actorNama || '').trim().slice(0, 100);
  const metaJson = JSON.stringify(payload.data || payload.metadata || {});
  const mobileUrl = String(payload.mobileUrl || payload.url || '/absen-app/').trim();
  const tag = String(payload.tag || `${eventType}-${entityId || Date.now()}`).trim();

  const insertStmt = db.sqlite.prepare(`
    INSERT INTO web_notifications (
      user_id, event_type, category, title, body, target_url, priority,
      entity_type, entity_id, actor_id, actor_nama, metadata_json, is_read
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
  `);

  const createdRows = [];
  const pushBuckets = new Map(); // group by resolved safe webUrl so every role opens its own route

  for (const userRow of activeUsers) {
    const spec = specByUserId.get(userRow.id);
    const safeWebUrl = resolveSafeTargetUrl(userRow, spec?.targetUrl || payload.webUrl);

    const info = insertStmt.run(
      userRow.id,
      eventType,
      category,
      title,
      body,
      safeWebUrl,
      priority,
      entityType,
      entityId,
      actorId,
      actorNama,
      metaJson
    );
    const saved = formatNotifRow(
      db.sqlite.prepare('SELECT * FROM web_notifications WHERE id = ?').get(Number(info.lastInsertRowid))
    );
    createdRows.push(saved);

    if (!pushBuckets.has(safeWebUrl)) pushBuckets.set(safeWebUrl, []);
    pushBuckets.get(safeWebUrl).push(userRow.id);

    const unreadCount = getUnreadNotificationCount(userRow.id);
    try {
      webNotifEmitter.emit(`user:${userRow.id}`, {
        type: 'notification',
        notification: saved,
        unread_count: unreadCount
      });
    } catch {}

    pruneOldUserNotifications(userRow.id);
  }

  if (payload.sendPush !== false) {
    for (const [bucketWebUrl, uids] of pushBuckets.entries()) {
      sendPushToUsers(uids, {
        title,
        body,
        priority,
        channelId: payload.channelId || 'tickets',
        tag,
        url: mobileUrl,
        webUrl: bucketWebUrl,
        data: { ...(payload.data || {}), eventType, category, entityId, webUrl: bucketWebUrl }
      }).catch(() => {});
    }
  }

  return { count: createdRows.length, notifications: createdRows };
}

/**
 * Resolve & deliver role-targeted notification for every KOV workflow event.
 * Keeps destination visibility strictly bound by RBAC role permissions.
 */
async function dispatchRoleEvent(eventKey, data = {}) {
  try {
    switch (eventKey) {
      case 'izin_submitted': {
        const approvers = getActiveUsersByRoles(ATTENDANCE_REMARK_MANAGER_ROLES);
        const recipients = approvers.map((u) => ({
          userId: u.id,
          targetUrl: '/admin/absensi?tab=tabIzin'
        }));
        const empName = data.nama_karyawan || 'Karyawan';
        const outletTxt = data.nama_outlet || 'Outlet';
        const jenisTxt = data.jenis_ijin || 'Ijin';
        const rangeTxt = data.tanggal_selesai && data.tanggal_selesai !== data.tanggal_mulai
          ? `${data.tanggal_mulai} s/d ${data.tanggal_selesai}`
          : (data.tanggal_mulai || '');
        return notifyUsers(recipients, {
          eventType: 'izin_submitted',
          category: 'absensi',
          title: `Pengajuan ${jenisTxt}: ${empName}`,
          body: `${outletTxt} (${rangeTxt}) — ${String(data.alasan || '').slice(0, 90)}`,
          priority: String(jenisTxt).toLowerCase().includes('terlambat') ? 'high' : 'normal',
          entityType: 'attendance_permission',
          entityId: data.id,
          actorId: data.user_id,
          actorNama: empName,
          mobileUrl: '/absen-app/',
          tag: `izin-${data.id}`,
          data: { type: 'hr_izin_request', permissionId: data.id, employeeId: data.employee_id || null }
        });
      }

      case 'izin_reviewed': {
        if (!data.targetUserId) return { count: 0, notifications: [] };
        return notifyUsers([{ userId: data.targetUserId, targetUrl: '/absensi/izin' }], {
          eventType: 'izin_reviewed',
          category: 'absensi',
          title: `Pengajuan ${data.jenis_ijin} ${data.status}`,
          body: `${data.tanggal_mulai}${data.approved_keterangan ? ' · Keterangan: ' + data.approved_keterangan : ''}${data.note ? ' — ' + data.note : ''}`,
          priority: data.status === 'Ditolak' ? 'high' : 'normal',
          entityType: 'attendance_permission',
          entityId: data.id,
          actorId: data.reviewerId,
          actorNama: data.reviewerName || 'HRD / Manager',
          mobileUrl: '/absen-app/',
          tag: `izin-review-${data.id}`,
          data: { type: 'izin_reviewed', permissionId: data.id, status: data.status }
        });
      }

      case 'attendance_remark_updated': {
        if (!data.targetUserId) return { count: 0, notifications: [] };
        const users = getActiveUsersByIds([data.targetUserId]);
        const target = users[0];
        if (!target) return { count: 0, notifications: [] };
        const webDest = normalizeRole(target) === 'karyawan' ? '/karyawan' : '/absensi/izin';
        return notifyUsers([{ userId: target.id, targetUrl: webDest }], {
          eventType: 'attendance_remark_updated',
          category: 'absensi',
          title: `Keterangan Absensi Diperbarui: ${data.keterangan}`,
          body: `Tanggal ${data.tanggal}${data.catatan ? ' — ' + data.catatan : ''} (oleh ${data.actorName || 'HRD'})`,
          priority: 'normal',
          entityType: 'attendance_override',
          entityId: data.id || data.tanggal,
          actorNama: data.actorName || 'HRD / Manager',
          mobileUrl: '/absen-app/',
          tag: `att-ov-${data.id || data.tanggal}`,
          data: { type: 'attendance_remark_updated', tanggal: data.tanggal, keterangan: data.keterangan }
        });
      }

      case 'selfie_submitted': {
        const approvers = getActiveUsersByRoles(ATTENDANCE_REMARK_MANAGER_ROLES);
        const recipients = approvers.map((u) => ({
          userId: u.id,
          targetUrl: '/admin/absensi?tab=tabSelfieValidation'
        }));
        const empName = data.nama_karyawan || data.username || 'Karyawan';
        const outOfRadius = data.within_radius === 0;
        const radiusInfo = data.within_radius === 1
          ? `Dalam radius (${data.distance_m ?? 0} m)`
          : (outOfRadius ? `Di luar radius (${data.distance_m ?? '?'} m)` : 'Tanpa GPS');
        return notifyUsers(recipients, {
          eventType: 'selfie_submitted',
          category: 'absensi',
          title: `${data.status_absen || 'Absen'} Selfie: ${empName}`,
          body: `${data.outlet || 'Outlet'} (${data.tanggal} ${data.waktu || ''}) · ${radiusInfo}`,
          priority: outOfRadius ? 'high' : 'normal',
          entityType: 'selfie_attendance',
          entityId: data.id,
          actorId: data.user_id,
          actorNama: empName,
          mobileUrl: '/absen-app/',
          tag: `selfie-${data.id}`,
          data: { type: 'selfie_submitted', selfieId: data.id, within_radius: data.within_radius }
        });
      }

      case 'selfie_validated': {
        if (!data.targetUserId) return { count: 0, notifications: [] };
        return notifyUsers([{ userId: data.targetUserId, targetUrl: '/absen-selfie' }], {
          eventType: 'selfie_validated',
          category: 'absensi',
          title: `Absen Selfie ${data.validation_status}: ${data.status_absen}`,
          body: `${data.tanggal} ${data.waktu || ''}${data.note ? ' — ' + data.note : ''} (${data.actorName || 'HRD'})`,
          priority: data.validation_status === 'Ditolak' ? 'high' : 'normal',
          entityType: 'selfie_attendance',
          entityId: data.id,
          actorNama: data.actorName || 'HRD / Manager',
          mobileUrl: '/absen-app/',
          tag: `selfie-val-${data.id}`,
          data: { type: 'selfie_validated', selfieId: data.id, validation_status: data.validation_status }
        });
      }

      case 'profile_updated': {
        const hrUsers = getActiveUsersByRoles(HR_ADMIN_ROLES);
        return notifyUsers(
          hrUsers.map((u) => ({ userId: u.id, targetUrl: '/admin/karyawan' })),
          {
            eventType: 'profile_updated',
            category: 'hr',
            title: 'Pembaruan Data Karyawan Core',
            body: `${data.nama || data.username} memperbarui data kontak/rekening/profil`,
            priority: 'normal',
            entityType: 'employee_profile',
            entityId: data.employeeId || data.userId,
            actorId: data.userId,
            actorNama: data.nama || data.username,
            mobileUrl: '/absen-app/',
            tag: `core-${data.userId}`,
            data: { type: 'hr_profile_updated', employeeId: data.employeeId || null }
          }
        );
      }

      case 'account_request_pending': {
        const approvers = getActiveUsersByRoles(ACCOUNT_APPROVER_ROLES);
        const hrStaff = getActiveUsersByRoles(['hr', 'admin']);
        const recipientMap = new Map();
        for (const u of approvers) {
          recipientMap.set(u.id, { userId: u.id, targetUrl: '/admin/users' });
        }
        for (const u of hrStaff) {
          if (!recipientMap.has(u.id)) {
            recipientMap.set(u.id, { userId: u.id, targetUrl: '/admin/karyawan' });
          }
        }
        return notifyUsers([...recipientMap.values()], {
          eventType: 'account_request_pending',
          category: 'akun',
          title: 'Pengajuan Akun Baru Menunggu ACC',
          body: `${data.nama || data.username} (@${data.username})${data.nama_outlet ? ' · ' + data.nama_outlet : ''}`,
          priority: 'high',
          entityType: 'user_account',
          entityId: data.userId || data.username,
          actorNama: data.nama || data.username,
          mobileUrl: '/absen-app/',
          tag: `acc-${data.username}`,
          data: { type: 'hr_account_request', username: data.username }
        });
      }

      case 'account_request_reviewed': {
        const hrUsers = getActiveUsersByRoles(HR_ADMIN_ROLES);
        return notifyUsers(
          hrUsers.map((u) => ({ userId: u.id, targetUrl: '/admin/karyawan' })),
          {
            eventType: 'account_request_reviewed',
            category: 'akun',
            title: `Pengajuan Akun ${data.statusLabel || data.status}`,
            body: `@${data.username} telah ${data.statusLabel || data.status} oleh @${data.approver || 'Super Admin'}`,
            priority: 'normal',
            entityType: 'user_account',
            entityId: data.userId || data.username,
            actorNama: data.approver || 'Super Admin',
            mobileUrl: '/absen-app/',
            tag: `acc-rev-${data.userId || data.username}`,
            sendPush: false
          }
        );
      }

      case 'candidate_applied': {
        const hrUsers = getActiveUsersByRoles(HR_ADMIN_ROLES);
        const divReviewers = getDivisionReviewerUsers(data.divisi);
        const recipients = [
          ...hrUsers.map((u) => ({ userId: u.id, targetUrl: `/admin/candidate/${data.id}` })),
          ...divReviewers.map((u) => ({ userId: u.id, targetUrl: `/reviewer/candidate/${data.id}` }))
        ];
        return notifyUsers(recipients, {
          eventType: 'candidate_applied',
          category: 'rekrutmen',
          title: `Pelamar Baru: ${data.nama_lengkap}`,
          body: `Posisi: ${data.posisi_dilamar || '-'} · Divisi ${data.divisi || 'Operasional'}`,
          priority: 'normal',
          entityType: 'candidate',
          entityId: data.id,
          actorNama: data.nama_lengkap,
          mobileUrl: '/absen-app/',
          tag: `cand-${data.id}`,
          data: { type: 'candidate_applied', candidateId: data.id, divisi: data.divisi }
        });
      }

      case 'candidate_division_assigned': {
        const divReviewers = getDivisionReviewerUsers(data.divisi);
        return notifyUsers(
          divReviewers.map((u) => ({ userId: u.id, targetUrl: `/reviewer/candidate/${data.id}` })),
          {
            eventType: 'candidate_division_assigned',
            category: 'rekrutmen',
            title: `Kandidat Masuk Review Divisi ${data.divisi}`,
            body: `${data.nama_lengkap || 'Kandidat'} (${data.posisi_dilamar || ''}) siap dievaluasi`,
            priority: 'normal',
            entityType: 'candidate',
            entityId: data.id,
            mobileUrl: '/absen-app/',
            tag: `cand-div-${data.id}-${data.divisi}`,
            data: { type: 'candidate_division_assigned', candidateId: data.id, divisi: data.divisi }
          }
        );
      }

      case 'candidate_reviewed': {
        const hrUsers = getActiveUsersByRoles(HR_ADMIN_ROLES);
        return notifyUsers(
          hrUsers.map((u) => ({ userId: u.id, targetUrl: `/admin/candidate/${data.id}` })),
          {
            eventType: 'candidate_reviewed',
            category: 'rekrutmen',
            title: `Ulasan Reviewer (${data.divisi || 'Divisi'}): ${data.nama_lengkap || 'Kandidat'}`,
            body: `${data.rekomendasi || 'Catatan Review'} oleh ${data.reviewerName || 'Reviewer'}`,
            priority: 'normal',
            entityType: 'candidate',
            entityId: data.id,
            actorId: data.reviewerId,
            actorNama: data.reviewerName || 'Reviewer',
            mobileUrl: '/absen-app/',
            tag: `cand-rev-${data.id}`,
            data: { type: 'candidate_reviewed', candidateId: data.id }
          }
        );
      }

      case 'hr_memo_created': {
        const hrUsers = getActiveUsersByRoles(HR_ADMIN_ROLES);
        return notifyUsers(
          hrUsers.map((u) => ({ userId: u.id, targetUrl: '/admin' })),
          {
            eventType: 'hr_memo_created',
            category: 'hr',
            title: `Agenda HRD Baru: ${data.judul}`,
            body: `${data.kategori || 'Agenda'} · ${data.tanggal} ${data.waktu || '09:00'} WIB (PIC: ${data.pic || 'HRD'})`,
            priority: 'normal',
            entityType: 'hr_memo',
            entityId: data.id,
            actorNama: data.pic || 'HRD',
            mobileUrl: '/absen-app/',
            tag: `memo-${data.id}`
          }
        );
      }

      case 'operasional_ba': {
        const opsUsers = getActiveUsersByRoles(OPERATIONAL_ROLES);
        return notifyUsers(
          opsUsers.map((u) => ({ userId: u.id, targetUrl: `/admin/operasional/detail/${data.id}` })),
          {
            eventType: 'operasional_ba',
            category: 'operasional',
            title: `Berita Acara Baru: ${data.no_ba}`,
            body: `${data.outlet_divisi || 'Outlet'} · ${data.nama_barang || 'Pengajuan Barang'} (${data.prioritas || 'Normal'})`,
            priority: String(data.prioritas || '').toLowerCase() === 'urgent' ? 'high' : 'normal',
            entityType: 'pengajuan_barang',
            entityId: data.id,
            actorNama: data.pic_pengajuan || 'PIC Outlet',
            mobileUrl: '/absen-app/',
            tag: `ba-${data.id}`
          }
        );
      }

      case 'operasional_po': {
        const opsUsers = getActiveUsersByRoles(OPERATIONAL_ROLES);
        const itUsers = getActiveUsersByRoles(['it']);
        const recipients = [
          ...opsUsers.map((u) => ({ userId: u.id, targetUrl: `/admin/operasional/po/detail/${data.id}` })),
          ...itUsers.map((u) => ({ userId: u.id, targetUrl: '/admin/it' }))
        ];
        return notifyUsers(recipients, {
          eventType: 'operasional_po',
          category: 'operasional',
          title: `Purchase Order Baru: ${data.no_po}`,
          body: `${data.vendor_nama || 'Vendor'} — ${data.perihal || 'PO Operasional'}`,
          priority: 'normal',
          entityType: 'purchase_order',
          entityId: data.id,
          actorNama: data.dibuat_oleh_nama || 'Operasional',
          mobileUrl: '/absen-app/',
          tag: `po-${data.id}`
        });
      }

      case 'operasional_po_status': {
        const opsUsers = getActiveUsersByRoles(OPERATIONAL_ROLES);
        const itUsers = getActiveUsersByRoles(['it']);
        const recipients = [
          ...opsUsers.map((u) => ({ userId: u.id, targetUrl: `/admin/operasional/po/detail/${data.id}` })),
          ...itUsers.map((u) => ({ userId: u.id, targetUrl: '/admin/it' }))
        ];
        return notifyUsers(recipients, {
          eventType: 'operasional_po_status',
          category: 'operasional',
          title: `Status PO Diperbarui: ${data.status_po}`,
          body: `PO #${data.no_po || data.id} berstatus ${data.status_po}`,
          priority: 'normal',
          entityType: 'purchase_order',
          entityId: data.id,
          mobileUrl: '/absen-app/',
          tag: `po-st-${data.id}`
        });
      }

      case 'operasional_st':
      case 'operasional_lpj': {
        const opsUsers = getActiveUsersByRoles(OPERATIONAL_ROLES);
        const isLpj = eventKey === 'operasional_lpj';
        return notifyUsers(
          opsUsers.map((u) => ({ userId: u.id, targetUrl: `/admin/operasional/surat-tugas/detail/${data.id}` })),
          {
            eventType: eventKey,
            category: 'operasional',
            title: isLpj ? `LPJ Surat Tugas Masuk: ${data.no_surat || '#' + data.id}` : `Surat Tugas Baru: ${data.no_surat || '#' + data.id}`,
            body: isLpj
              ? `Pelapor: ${data.nama_pelapor || 'Petugas'} menyelesaikan laporan LPJ`
              : `${data.lokasi_tujuan || 'Tujuan'} — ${data.keperluan || 'Dinas'}`,
            priority: 'normal',
            entityType: 'surat_tugas',
            entityId: data.id,
            actorNama: data.actorNama || data.nama_pelapor || data.pemberi_tugas_nama || 'Operasional',
            mobileUrl: '/absen-app/',
            tag: `${eventKey}-${data.id}`
          }
        );
      }

      default:
        return { count: 0, notifications: [] };
    }
  } catch (err) {
    console.warn('[webNotificationService] dispatch error:', err?.message || err);
    return { count: 0, notifications: [] };
  }
}

function listUserWebNotifications(userId, { limit = 40, unreadOnly = false } = {}) {
  const uid = parseInt(userId, 10);
  if (!Number.isFinite(uid)) return [];
  const safeLimit = Math.min(Math.max(Number(limit) || 40, 1), 100);
  const where = unreadOnly ? 'WHERE user_id = ? AND is_read = 0' : 'WHERE user_id = ?';
  return db.sqlite.prepare(
    `SELECT * FROM web_notifications ${where} ORDER BY is_read ASC, id DESC LIMIT ?`
  ).all(uid, safeLimit).map(formatNotifRow);
}

function markNotificationRead(userId, notificationId) {
  const uid = parseInt(userId, 10);
  const nid = parseInt(notificationId, 10);
  if (!Number.isFinite(uid) || !Number.isFinite(nid)) return false;
  const info = db.sqlite.prepare(
    'UPDATE web_notifications SET is_read = 1, read_at = COALESCE(read_at, CURRENT_TIMESTAMP) WHERE id = ? AND user_id = ?'
  ).run(nid, uid);
  return info.changes > 0;
}

function markAllNotificationsRead(userId) {
  const uid = parseInt(userId, 10);
  if (!Number.isFinite(uid)) return 0;
  const info = db.sqlite.prepare(
    'UPDATE web_notifications SET is_read = 1, read_at = CURRENT_TIMESTAMP WHERE user_id = ? AND is_read = 0'
  ).run(uid);
  return info.changes || 0;
}

function deleteUserNotification(userId, notificationId) {
  const uid = parseInt(userId, 10);
  const nid = parseInt(notificationId, 10);
  if (!Number.isFinite(uid) || !Number.isFinite(nid)) return false;
  const info = db.sqlite.prepare(
    'DELETE FROM web_notifications WHERE id = ? AND user_id = ?'
  ).run(nid, uid);
  return info.changes > 0;
}

function getRoleNotificationSummary(user) {
  if (!user) return { role: '', scopes: [] };
  const role = normalizeRole(user);
  const scopes = [];
  if (canManageAttendanceRemarks(user)) {
    scopes.push('Pengajuan Ijin & Terlambat', 'Absen Selfie & Radius');
  }
  if (HR_ADMIN_ROLES.includes(role)) {
    scopes.push('Pelamar Baru & Review Divisi', 'Pembaruan Data Karyawan');
  }
  if (role === 'user' || (getUserReviewerDivisions(user).length > 0 && !HR_ADMIN_ROLES.includes(role))) {
    scopes.push(`Kandidat Divisi (${getUserReviewerDivisions(user).join(', ')})`);
  }
  if (ACCOUNT_APPROVER_ROLES.includes(role)) {
    scopes.push('Antrean ACC Akun Baru');
  }
  if (OPERATIONAL_ROLES.includes(role)) {
    scopes.push('Berita Acara, PO & Surat Tugas/LPJ');
  }
  if (IT_ROLES.includes(role)) {
    scopes.push('Ticket IT & Sinkronisasi Belanja PO');
  }
  const { getTicketPermissions } = require('./ticketService');
  const tPerms = getTicketPermissions(user);
  if (tPerms.hasTicketAccess && !IT_ROLES.includes(role)) {
    scopes.push('Ticket & Job Order');
  }
  if (role === 'karyawan' || !scopes.length) {
    scopes.push('Status Ijin, Keterangan Absen & Validasi Selfie');
  }
  return {
    role,
    home_url: ROLE_HOME[role] || '/',
    scopes
  };
}

function subscribeUserNotificationStream(req, res) {
  const userId = parseInt(req.session?.user?.id, 10);
  if (!Number.isFinite(userId)) {
    return res.status(401).end();
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const writeEvent = (event, data) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  };

  writeEvent('connected', {
    ok: true,
    user_id: userId,
    unread_count: getUnreadNotificationCount(userId),
    timestamp: new Date().toISOString()
  });

  const channelKey = `user:${userId}`;
  const onNotif = (payload) => writeEvent('notification', payload);
  webNotifEmitter.on(channelKey, onNotif);

  const keepalive = setInterval(() => {
    try { res.write(': ping\n\n'); } catch {}
  }, 25000);

  req.on('close', () => {
    clearInterval(keepalive);
    webNotifEmitter.off(channelKey, onNotif);
  });
}

module.exports = {
  HR_ADMIN_ROLES,
  ACCOUNT_APPROVER_ROLES,
  ATTENDANCE_VIEW_ROLES,
  OPERATIONAL_ROLES,
  IT_ROLES,
  isRoleAuthorizedForUrl,
  resolveSafeTargetUrl,
  getActiveUsersByIds,
  getActiveUsersByRoles,
  getDivisionReviewerUsers,
  notifyUsers,
  dispatchRoleEvent,
  listUserWebNotifications,
  getUnreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead,
  deleteUserNotification,
  getRoleNotificationSummary,
  subscribeUserNotificationStream
};
