/**
 * Selfie & Location Attendance Routes (/absen-selfie, /api/absen-selfie/*, /api/mobile/*)
 * Strict RBAC:
 * - Only Super Admin or accounts explicitly approved by Super Admin (can_edit_selfie = 1) can edit logs/settings.
 * - HRD (role 'admin') can only view logs & create selfie accounts (cannot edit logs or grant edit permissions).
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireAuth, requireRoles, requireSuperAdmin, requireExactSuperAdmin, canManageAttendanceRemarks } = require('../middleware/auth');
const {
  SELFIE_DIR,
  KOV_WHIMS_OUTLETS,
  getKovWhimsOutletsGeo,
  detectKovWhimsLocation,
  findMatchingEmployee,
  syncAllUsersWithEmployees,
  listEmployeesForLinking,
  linkUserToEmployee,
  getMobileUserProfile,
  updateMobileEmployeeProfile,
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
} = require('../services/selfieAttendanceService');
const { getTicketPermissions } = require('../services/ticketService');
const { getHrPermissions, getHrPushRecipientIds } = require('../services/mobileHrService');
const { sendPushToAll, sendPushToUsers } = require('../services/pushNotificationService');

function buildMobileUserPayload(userRow, alreadyProfiled = false) {
  const baseProfile = alreadyProfiled ? userRow : getMobileUserProfile(userRow);
  return {
    ...baseProfile,
    ticket_permissions: getTicketPermissions(baseProfile),
    hr_permissions: getHrPermissions(baseProfile)
  };
}

function notifyHrNonBlocking({ title, body, data = {}, tag = '' }) {
  try {
    const hrIds = getHrPushRecipientIds();
    if (!hrIds.length) return;
    sendPushToUsers(hrIds, {
      title,
      body,
      priority: 'normal',
      channelId: 'tickets',
      tag,
      url: '/absen-app/',
      data
    }).catch(() => {});
  } catch {
    // Non-fatal push guard
  }
}

const requireCanEditSelfie = (req, res, next) => {
  const user = req.session && req.session.user;
  if (!isUserAllowedToEditSelfie(user)) {
    return res.status(403).json({
      success: false,
      error: 'Akses ditolak: Hanya Super Admin atau akun yang disetujui Super Admin yang dapat mengedit absen selfie.'
    });
  }
  next();
};

const requireHRorSuperAdmin = requireRoles(['superadmin', 'admin']);

function requireMobileBearer(req, res, next) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const user = getUserByMobileToken(token);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Sesi mobile tidak valid atau telah berakhir. Silakan login ulang.' });
  }
  req.mobileUser = user;
  next();
}

module.exports = function () {
  const router = express.Router();

  // =========================================================================
  // WEB ROUTES (/absen-selfie & /api/absen-selfie/*)
  // =========================================================================

  router.get('/absen-selfie', requireAuth, async (req, res) => {
    try {
      const user = req.session.user;
      const role = String(user.role || '').toLowerCase();
      const isExactSuperAdmin = role === 'superadmin';
      const canEditSelfie = isUserAllowedToEditSelfie(user);
      const canManageGlobalRules = isExactSuperAdmin;
      const canViewAll = role === 'superadmin';
      const canCreateAccount = ['superadmin', 'admin', 'hr'].includes(role);

      const settings = await getSelfieSettings();
      const mobileAppVersion = await getMobileAppVersion();
      const logs = await listSelfieLogs({
        limit: 100,
        userId: canViewAll ? null : user.id,
        username: canViewAll ? '' : user.username
      });
      if (canCreateAccount) {
        syncAllUsersWithEmployees();
      }
      const accounts = canCreateAccount ? listSelfieAccounts() : [];
      const employees = canCreateAccount ? listEmployeesForLinking() : [];
      const outlets = await new Promise((resolve) => {
        db.all('SELECT nama_outlet FROM companies ORDER BY is_holding DESC, nama_outlet ASC', [], (err, rows) => {
          resolve(err ? [] : (rows || []).map(r => r.nama_outlet));
        });
      });
      const defaultDivisions = ['Kitchen', 'Barista', 'Service / Floor', 'Operasional', 'Engineering / Teknisi', 'IT', 'HRD', 'FAT / Finance', 'Head / Leader', 'Management'];
      const empDivisions = employees.map(e => String(e.divisi || '').trim()).filter(Boolean);
      const divisions = Array.from(new Set([...defaultDivisions, ...empDivisions])).sort((a, b) => a.localeCompare(b));

      res.render('absen_selfie', {
        active: 'absen_selfie',
        user,
        isExactSuperAdmin,
        canEditSelfie,
        canValidateSelfie: canManageAttendanceRemarks(user),
        canManageGlobalRules,
        canViewAll,
        canCreateAccount,
        settings,
        mobileAppVersion,
        logs,
        accounts,
        employees,
        outlets,
        divisions,
        success: req.query.success || null,
        error: req.query.error || null
      });
    } catch (err) {
      res.status(500).send('Gagal memuat halaman absen selfie.');
    }
  });

  router.get('/api/absen-selfie/settings', requireAuth, async (req, res) => {
    const settings = await getSelfieSettings();
    res.json({ success: true, settings, canEditSelfie: isUserAllowedToEditSelfie(req.session.user) });
  });

  router.post('/api/absen-selfie/settings', requireAuth, requireExactSuperAdmin, async (req, res) => {
    try {
      const body = req.body || {};
      const saved = await saveSelfieSettings({
        allow_location_edit: body.allow_location_edit === true || body.allow_location_edit === 'true' || body.allow_location_edit === '1' || body.allow_location_edit === 'on',
        allow_time_edit: body.allow_time_edit === true || body.allow_time_edit === 'true' || body.allow_time_edit === '1' || body.allow_time_edit === 'on',
        default_location: body.default_location
      });
      res.json({ success: true, message: 'Pengaturan absen selfie berhasil disimpan.', settings: saved });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  router.get('/api/absen-selfie/detect-location', requireAuth, (req, res) => {
    const detected = detectKovWhimsLocation(req.query.lat, req.query.lng, {
      accuracyM: req.query.accuracy,
      preferredOutlet: req.query.preferred_outlet || req.session?.user?.nama_outlet
    });
    res.json({ success: true, detected });
  });

  router.post('/api/absen-selfie/submit', requireAuth, async (req, res) => {
    try {
      const row = await createSelfieLog(req.body || {}, req.session.user);
      res.json({
        success: true,
        message: `${row.status_absen} selfie berhasil dicatat pada ${row.tanggal} ${row.waktu} di ${row.lokasi}.`,
        log: row
      });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  router.post('/api/absen-selfie/update/:id', requireAuth, requireCanEditSelfie, async (req, res) => {
    try {
      const actor = req.session.user;
      const actorRole = String(actor.role || '').toLowerCase().trim();
      if (actorRole !== 'superadmin') {
        const existing = db.sqlite.prepare('SELECT user_id, username FROM selfie_attendance_logs WHERE id = ?').get(parseInt(req.params.id, 10));
        if (!existing || (existing.user_id !== actor.id && existing.username !== actor.username)) {
          return res.status(403).json({ success: false, error: 'Akses ditolak: Anda hanya dapat mengedit data absen akun Anda sendiri.' });
        }
      }
      const updated = await updateSelfieLog(req.params.id, req.body || {}, actor.username);
      res.json({ success: true, message: 'Data absen selfie berhasil diperbarui.', log: updated });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  router.post('/api/absen-selfie/delete/:id', requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      await deleteSelfieLog(req.params.id);
      res.json({ success: true, message: 'Data absen selfie berhasil dihapus.' });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // HRD or Super Admin can create selfie accounts (can_edit_selfie always defaults to 0; only Super Admin can grant edit)
  router.post('/api/absen-selfie/accounts/create', requireAuth, requireHRorSuperAdmin, async (req, res) => {
    try {
      const username = String(req.body?.username || '').trim().toLowerCase();
      const selectedEmpId = req.body?.employee_id ? parseInt(req.body.employee_id, 10) : null;
      const matchedEmp = findMatchingEmployee({
        employee_id: selectedEmpId,
        employee_no: req.body?.employee_no,
        nama: req.body?.nama
      });
      const nama = String(req.body?.nama || matchedEmp?.nama_resmi || matchedEmp?.raw_name || '').trim();
      const password = String(req.body?.password || '');
      const outlet = String(req.body?.nama_outlet || matchedEmp?.nama_outlet || '').trim();
      const divisi = String(req.body?.divisi || matchedEmp?.divisi || '').trim();
      const empNo = String(req.body?.employee_no || matchedEmp?.employee_no || '').trim();
      const empId = matchedEmp?.id || null;
      let companyId = matchedEmp?.company_id || null;
      if (!companyId && outlet) {
        const comp = db.sqlite.prepare('SELECT id FROM companies WHERE LOWER(nama_outlet) = LOWER(?) LIMIT 1').get(outlet);
        if (comp) companyId = comp.id;
      }

      if (!/^[a-z0-9._-]{3,32}$/.test(username) || !nama || password.length < 8) {
        return res.status(400).json({ success: false, error: 'Username (3-32 karakter), nama, dan password (minimal 8 karakter) wajib diisi.' });
      }
      const existing = db.sqlite.prepare('SELECT id FROM users WHERE username = ?').get(username);
      if (existing) {
        return res.status(409).json({ success: false, error: `Username @${username} sudah digunakan.` });
      }
      const hash = await bcrypt.hash(password, 10);
      const status = 'active';
      db.sqlite.prepare(
        `INSERT INTO users (username, password, nama, role, reviewer_divisions, account_status, employee_id, employee_no, nama_outlet, company_id, can_edit_selfie, approved_by, approved_at)
         VALUES (?, ?, ?, 'karyawan', ?, ?, ?, ?, ?, ?, 0, ?, CURRENT_TIMESTAMP)`
      ).run(username, hash, nama, divisi, status, empId, empNo, outlet, companyId, req.session.user.username);

      res.json({
        success: true,
        message: `Akun absen selfie @${username} berhasil dibuat${empId ? ` & terhubung ke karyawan ${nama}` : ''}.`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Gagal membuat akun absen selfie.' });
    }
  });

  router.post('/api/absen-selfie/accounts/:id/link-employee', requireAuth, requireHRorSuperAdmin, (req, res) => {
    try {
      const updated = linkUserToEmployee(req.params.id, {
        employee_id: req.body?.employee_id,
        nama_outlet: req.body?.nama_outlet,
        divisi: req.body?.divisi
      });
      res.json({
        success: true,
        message: `Akun @${updated.username} diperbarui (${updated.nama_outlet || '-'} · ${updated.reviewer_divisions || '-'}).`,
        account: updated
      });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  router.post('/api/absen-selfie/accounts/sync-employees', requireAuth, requireHRorSuperAdmin, (req, res) => {
    try {
      const count = syncAllUsersWithEmployees();
      res.json({
        success: true,
        message: `Sinkronisasi selesai: ${count} akun berhasil dihubungkan ke data karyawan KOV.`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Gagal menyinkronkan data karyawan.' });
    }
  });

  // ONLY Super Admin can approve/revoke can_edit_selfie
  router.post('/api/absen-selfie/accounts/:id/toggle-edit', requireAuth, requireSuperAdmin, (req, res) => {
    try {
      const allowed = req.body?.allowed === true || req.body?.allowed === 'true' || req.body?.allowed === 1 || req.body?.allowed === '1';
      const updated = setUserSelfieEditPermission(req.params.id, allowed);
      res.json({
        success: true,
        message: `Izin edit absen selfie untuk @${updated.username} ${updated.can_edit_selfie ? 'DIAKTIFKAN' : 'DINONAKTIFKAN'}.`,
        account: updated
      });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // ONLY Super Admin can broadcast/update mobile app OTA notification
  router.post('/api/absen-selfie/app-version', requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const body = req.body || {};
      const saved = await saveMobileAppVersion({
        latest_version: body.latest_version,
        min_supported_version: body.min_supported_version,
        force_update: body.force_update === true || body.force_update === 'true' || body.force_update === '1' || body.force_update === 'on',
        release_notes: body.release_notes,
        ota_enabled: body.ota_enabled !== false && body.ota_enabled !== 'false',
        download_url: body.download_url
      });
      sendPushToAll({
        title: `Update Internal KOV Absen v${saved.latest_version}`,
        body: saved.release_notes || 'Pembaruan OTA tersedia. Buka aplikasi untuk memperbarui.',
        priority: saved.force_update ? 'high' : 'normal',
        tag: `ota-${saved.latest_version}`,
        url: '/absen-app/',
        data: { type: 'ota_update', version: saved.latest_version },
        channelId: 'updates'
      }).catch(() => {});
      res.json({
        success: true,
        message: `Notifikasi update aplikasi native v${saved.latest_version} berhasil dikirim ke seluruh perangkat.`,
        app_version: saved
      });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  router.get('/api/absen-selfie/photo/:filename', (req, res) => {
    const webUser = req.session && req.session.user ? req.session.user : null;
    const auth = String(req.headers.authorization || '');
    const bearerUser = auth.startsWith('Bearer ') ? getUserByMobileToken(auth.slice(7).trim()) : null;
    const currentUser = webUser || bearerUser;
    if (!currentUser) {
      return res.status(401).send('Unauthorized');
    }
    const clean = path.basename(String(req.params.filename || ''));
    if (!/^selfie-\d+-[a-f0-9]+\.(jpg|png|webp)$/i.test(clean)) {
      return res.status(404).send('Not found');
    }
    const role = String(currentUser.role || '').toLowerCase().trim();
    if (!['superadmin', 'admin', 'hr', 'admin_lv2'].includes(role)) {
      const ownerRow = db.sqlite.prepare('SELECT user_id, username FROM selfie_attendance_logs WHERE foto_selfie = ? LIMIT 1').get(clean);
      if (ownerRow && ownerRow.user_id !== currentUser.id && ownerRow.username !== currentUser.username) {
        return res.status(403).send('Forbidden');
      }
    }
    const fullPath = path.join(SELFIE_DIR, clean);
    if (!fs.existsSync(fullPath)) {
      return res.status(404).send('Not found');
    }
    res.sendFile(fullPath);
  });

  // =========================================================================
  // MOBILE NATIVE API ROUTES (/api/mobile/* — Android & iOS)
  // =========================================================================

  router.post('/api/mobile/auth/login', async (req, res) => {
    try {
      const username = String(req.body?.username || '').trim();
      const password = String(req.body?.password || '');
      if (!username || !password) {
        return res.status(400).json({ success: false, error: 'Username dan password wajib diisi.' });
      }
      const user = db.sqlite.prepare('SELECT * FROM users WHERE username = ?').get(username);
      if (!user || !(await bcrypt.compare(password, user.password))) {
        return res.status(401).json({ success: false, error: 'Username atau password salah.' });
      }
      const status = String(user.account_status || 'active').toLowerCase();
      if (status === 'pending') {
        return res.status(403).json({ success: false, error: 'Akun Anda masih menunggu ACC dari Super Admin / HRD.' });
      }
      if (status === 'rejected') {
        return res.status(403).json({ success: false, error: 'Pengajuan akun Anda ditolak oleh Super Admin.' });
      }
      const { token, expiresAt } = createMobileToken(user.id);
      const profile = buildMobileUserPayload(user);
      res.json({
        success: true,
        token,
        expiresAt,
        user: profile
      });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Gagal login ke server.' });
    }
  });

  router.post('/api/mobile/auth/register', async (req, res) => {
    try {
      const username = String(req.body?.username || '').trim().toLowerCase();
      const nama = String(req.body?.nama || '').trim();
      const password = String(req.body?.password || '');
      const outlet = String(req.body?.nama_outlet || '').trim();
      const empNo = String(req.body?.employee_no || '').trim();

      if (!/^[a-z0-9._-]{3,32}$/.test(username) || !nama || password.length < 8) {
        return res.status(400).json({ success: false, error: 'Username (3-32 karakter), nama lengkap, dan password minimal 8 karakter wajib diisi.' });
      }
      const existing = db.sqlite.prepare('SELECT id FROM users WHERE username = ?').get(username);
      if (existing) {
        return res.status(409).json({ success: false, error: `Username @${username} sudah terdaftar.` });
      }
      const hash = await bcrypt.hash(password, 10);
      const matchedEmp = findMatchingEmployee({ employee_no: empNo, nama });
      db.sqlite.prepare(
        `INSERT INTO users (username, password, nama, role, account_status, employee_id, employee_no, nama_outlet, company_id, can_edit_selfie)
         VALUES (?, ?, ?, 'karyawan', 'pending', ?, ?, ?, ?, 0)`
      ).run(
        username,
        hash,
        nama,
        matchedEmp?.id || null,
        empNo || matchedEmp?.employee_no || '',
        outlet || matchedEmp?.nama_outlet || '',
        matchedEmp?.company_id || null
      );

      res.json({
        success: true,
        message: 'Pendaftaran berhasil! Akun menunggu ACC dari Super Admin / HRD sebelum bisa login.'
      });
      notifyHrNonBlocking({
        title: 'Pengajuan Akun Karyawan Baru',
        body: `${nama} (@${username})${outlet || matchedEmp?.nama_outlet ? ` · ${outlet || matchedEmp?.nama_outlet}` : ''}`,
        tag: `acc-${username}`,
        data: { type: 'hr_account_request', username }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Gagal mendaftarkan akun.' });
    }
  });

  router.get('/api/mobile/app/version', async (req, res) => {
    const appVersion = await getMobileAppVersion();
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ success: true, ...appVersion }));
  });

  // Self-hosted Expo Updates v1 Protocol Manifest (/api/mobile/ota/manifest)
  router.get('/api/mobile/ota/manifest', async (req, res) => {
    try {
      const platform = String(req.headers['expo-platform'] || req.query.platform || 'android').toLowerCase();
      const runtimeVersion = String(req.headers['expo-runtime-version'] || req.query.runtimeVersion || '1.0.0');
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'internal.kovgroups.com').split(',')[0].trim();
      const origin = `${proto}://${host}`;
      const manifest = await buildExpoOtaManifest({ platform, runtimeVersion, origin });
      if (!manifest) {
        return res.status(404).json({ success: false, error: 'Bundle OTA belum tersedia di server.' });
      }
      const currentUpdateId = String(req.headers['expo-current-update-id'] || '').trim();
      res.setHeader('expo-protocol-version', '1');
      res.setHeader('expo-sfv-version', '0');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (currentUpdateId && currentUpdateId === manifest.id) {
        const boundary = 'kov-ota-boundary';
        const body = `--${boundary}\r\nContent-Disposition: form-data; name="directive"\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{"type":"noUpdateAvailable"}\r\n--${boundary}--\r\n`;
        res.setHeader('Content-Type', `multipart/mixed; boundary=${boundary}`);
        return res.end(body);
      }
      res.setHeader('Content-Type', 'application/expo+json; charset=utf-8');
      return res.end(JSON.stringify(manifest));
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Gagal memuat manifest OTA.' });
    }
  });

  router.get('/api/mobile/profile', requireMobileBearer, (req, res) => {
    const profile = buildMobileUserPayload(req.mobileUser);
    res.json({ success: true, user: profile });
  });

  const handleMobileProfileUpdate = (req, res) => {
    try {
      const updated = updateMobileEmployeeProfile(req.mobileUser, req.body || {});
      const profile = buildMobileUserPayload(updated, true);
      res.json({
        success: true,
        message: 'Profil karyawan berhasil diperbarui & disinkronkan ke data inti KOV.',
        user: profile
      });
      if (req.body?.no_rekening || req.body?.bank || req.body?.no_hp) {
        notifyHrNonBlocking({
          title: 'Pembaruan Data Karyawan Core',
          body: `${profile.nama || profile.username} memperbarui data kontak/rekening`,
          tag: `core-${profile.id}`,
          data: { type: 'hr_profile_updated', employeeId: profile.employee_id || null }
        });
      }
    } catch (err) {
      res.status(400).json({ success: false, error: err?.message || 'Gagal memperbarui profil karyawan.' });
    }
  };

  router.post('/api/mobile/profile/update', requireMobileBearer, handleMobileProfileUpdate);
  router.put('/api/mobile/profile', requireMobileBearer, handleMobileProfileUpdate);

  router.get('/api/mobile/absen-selfie/detect-location', requireMobileBearer, (req, res) => {
    const detected = detectKovWhimsLocation(req.query.lat, req.query.lng, {
      accuracyM: req.query.accuracy,
      preferredOutlet: req.query.preferred_outlet || req.mobileUser?.nama_outlet
    });
    res.json({ success: true, detected });
  });

  router.get('/api/mobile/absen-selfie/outlets-geo', requireMobileBearer, (_req, res) => {
    res.json({ success: true, outlets_geo: getKovWhimsOutletsGeo() });
  });

  router.get('/api/mobile/absen-selfie/bootstrap', requireMobileBearer, async (req, res) => {
    const u = req.mobileUser;
    const profile = buildMobileUserPayload(u);
    const role = String(u.role || '').toLowerCase();
    const canViewAll = role === 'superadmin';
    const settings = await getSelfieSettings();
    const appVersion = await getMobileAppVersion();
    const logs = await listSelfieLogs({
      limit: 60,
      userId: canViewAll ? null : u.id,
      username: canViewAll ? '' : u.username
    });
    const recap = {
      total: logs.length,
      check_in: logs.filter((l) => l.status_absen === 'Check-In').length,
      check_out: logs.filter((l) => l.status_absen === 'Check-Out').length,
      kov_whims: logs.filter((l) => /\b(kov|whims)\b/i.test(`${l.outlet} ${l.lokasi}`)).length
    };
    res.json({
      success: true,
      user: profile,
      settings,
      app_version: appVersion,
      outlets_geo: getKovWhimsOutletsGeo(),
      recap,
      logs
    });
  });

  router.post('/api/mobile/absen-selfie/submit', requireMobileBearer, async (req, res) => {
    try {
      const row = await createSelfieLog(req.body || {}, req.mobileUser);
      const radiusNote = row.within_radius === 1
        ? `Dalam radius${row.distance_m !== null && row.distance_m !== undefined ? ` (${row.distance_m} m)` : ''}`
        : (row.within_radius === 0 ? `Di luar radius (${row.distance_m} m)` : 'Tanpa koordinat GPS');
      res.json({
        success: true,
        message: `${row.status_absen} selfie berhasil dicatat & terhubung ke rekap absensi (${radiusNote} · Menunggu validasi HRD).`,
        log: row
      });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  router.post('/api/mobile/absen-selfie/update/:id', requireMobileBearer, async (req, res) => {
    if (!isUserAllowedToEditSelfie(req.mobileUser)) {
      return res.status(403).json({
        success: false,
        error: 'Akses ditolak: Akun Anda belum disetujui Super Admin untuk mengedit absen selfie.'
      });
    }
    try {
      const actorRole = String(req.mobileUser.role || '').toLowerCase().trim();
      if (actorRole !== 'superadmin') {
        const existing = db.sqlite.prepare('SELECT user_id, username FROM selfie_attendance_logs WHERE id = ?').get(parseInt(req.params.id, 10));
        if (!existing || (existing.user_id !== req.mobileUser.id && existing.username !== req.mobileUser.username)) {
          return res.status(403).json({ success: false, error: 'Akses ditolak: Anda hanya dapat mengedit data absen akun Anda sendiri.' });
        }
      }
      const updated = await updateSelfieLog(req.params.id, req.body || {}, req.mobileUser.username);
      res.json({ success: true, message: 'Data absen selfie diperbarui.', log: updated });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  router.post('/api/mobile/absen-selfie/settings', requireMobileBearer, async (req, res) => {
    const role = String(req.mobileUser.role || '').toLowerCase();
    if (role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        error: 'Akses ditolak: Hanya Super Admin yang dapat mengubah aturan global absen selfie.'
      });
    }
    try {
      const body = req.body || {};
      const saved = await saveSelfieSettings({
        allow_location_edit: Boolean(body.allow_location_edit),
        allow_time_edit: Boolean(body.allow_time_edit),
        default_location: body.default_location
      });
      res.json({ success: true, message: 'Pengaturan disimpan.', settings: saved });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  return router;
};
