/**
 * routes/karyawan.js
 * Employee Workforce Hub (/admin/karyawan), Employee Self-Service Portal (/karyawan),
 * Superadmin ACC Approval Queue, and Realtime AttendApp Sync trigger.
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const {
  requireAuth,
  requireHRAuth,
  requireKaryawanAuth,
  requireExactSuperAdmin,
  getSessionRole
} = require('../middleware/auth');
const { syncAllFromAttendApp, getSnapshot, getSyncStatus } = require('../services/attendAppSyncService');
const { buildAutoAttendanceRecap } = require('../services/attendanceRecapService');
const { getUnifiedAutoAttendanceRecap, listAttendancePermissions } = require('../services/attendanceLeaveService');
const { updateMobileEmployeeProfile } = require('../services/selfieAttendanceService');
const { dispatchRoleEvent } = require('../services/webNotificationService');
const {
  normalizeOutletName,
  isDummyOrTestOutlet,
  getWibWeekdayKey,
  getWibDateStr,
  getCanonicalOutletsList
} = require('../services/outletRegistry');

function normName(s) {
  return String(s || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
}

function matchEmployeeRows(rows, emp) {
  if (!Array.isArray(rows) || !emp) return [];
  const empNo = String(emp.employee_no || '').trim();
  const rawLower = String(emp.raw_name || emp.nama_resmi || '').toLowerCase().trim();
  const baseName = normName(emp.nama_resmi || emp.raw_name);
  return rows.filter((r) => {
    const rId = String(r['ID'] || r['Id'] || '').trim();
    const rName = String(r['Nama'] || r['Nama Karyawan'] || r['Karyawan'] || '').toLowerCase().trim();
    const rBase = normName(rName);
    if (empNo && rId && rId === empNo && (!rBase || !baseName || rBase === baseName)) return true;
    if (rawLower && rName && rName === rawLower) return true;
    if (baseName && rBase && (rBase === baseName || rBase.includes(baseName) || baseName.includes(rBase))) return true;
    return false;
  });
}

function getAllEmployees() {
  return db.sqlite.prepare(`
    SELECT
      e.*,
      c.nama_perusahaan AS company_legal_name,
      c.nama_outlet AS company_outlet_name,
      c.alamat AS company_address,
      cand.nama_lengkap AS linked_candidate_name,
      cand.kesimpulan_status AS linked_candidate_status,
      (SELECT COUNT(*) FROM attendance_logs l WHERE l.employee_id = e.id) AS tap_count,
      (SELECT MAX(l.waktu_absen) FROM attendance_logs l WHERE l.employee_id = e.id) AS last_tap_at,
      (SELECT u.account_status FROM users u WHERE u.role = 'karyawan' AND (u.employee_id = e.id OR (u.employee_no != '' AND u.employee_no != 'R' AND u.employee_no = e.employee_no AND (u.nama_outlet = '' OR u.nama_outlet = e.nama_outlet))) LIMIT 1) AS portal_account_status,
      (SELECT u.username FROM users u WHERE u.role = 'karyawan' AND (u.employee_id = e.id OR (u.employee_no != '' AND u.employee_no != 'R' AND u.employee_no = e.employee_no AND (u.nama_outlet = '' OR u.nama_outlet = e.nama_outlet))) LIMIT 1) AS portal_username
    FROM attendance_employees e
    LEFT JOIN companies c ON c.id = e.company_id
    LEFT JOIN candidates cand ON cand.id = e.candidate_id
    WHERE LOWER(COALESCE(e.nama_outlet, '')) NOT IN ('perusahaan 1', 'p1')
      AND NOT (LOWER(COALESCE(e.nama_resmi, '')) LIKE 'karyawan 1%' AND LOWER(COALESCE(e.divisi, '')) = 'divisi 1')
    ORDER BY e.nama_outlet ASC, CAST(e.employee_no AS INTEGER) ASC, e.nama_resmi ASC
  `).all().map((e) => ({
    ...e,
    nama_outlet: normalizeOutletName(e.nama_outlet) || e.nama_outlet
  }));
}

function getWorkingHoursSummary() {
  const rows = db.sqlite.prepare(`
    SELECT nama_jadwal, kode, jam_masuk, jam_pulang, scope_level, terkait_dengan, nama_outlet, company_id
    FROM working_hours
    ORDER BY jam_masuk ASC, nama_jadwal ASC
  `).all();
  const dedupMap = new Map();
  for (const r of rows) {
    const key = `${r.nama_jadwal.toLowerCase()}|${r.jam_masuk}|${r.jam_pulang}`;
    if (!dedupMap.has(key)) {
      dedupMap.set(key, {
        nama_jadwal: r.nama_jadwal,
        kode: r.kode,
        jam_masuk: r.jam_masuk,
        jam_pulang: r.jam_pulang,
        outlets: new Set([r.nama_outlet].filter(Boolean))
      });
    } else if (r.nama_outlet) {
      dedupMap.get(key).outlets.add(r.nama_outlet);
    }
  }
  const summary = [...dedupMap.values()].map((item) => ({
    ...item,
    outlet_count: item.outlets.size,
    outlets_label: [...item.outlets].slice(0, 3).join(', ') + (item.outlets.size > 3 ? ` +${item.outlets.size - 3}` : '')
  }));
  return { all: rows, summary };
}

function resolveShiftHours(shiftName, emp, allWh) {
  const s = String(shiftName || '').trim();
  if (!s || s === '-' || /^pilih/i.test(s)) return '';
  if (/^off$/i.test(s)) return 'Libur';
  const sLow = s.toLowerCase();
  const divLow = String((emp && emp.divisi) || '').toLowerCase().trim();
  const outletLow = String((emp && emp.nama_outlet) || '').toLowerCase().trim();
  const compId = emp && emp.company_id ? Number(emp.company_id) : null;

  const candidates = (allWh || []).filter((w) =>
    w.nama_jadwal.toLowerCase() === sLow || w.kode.toLowerCase() === sLow
  );
  if (!candidates.length) return '';

  const scored = candidates.map((w) => {
    let score = 0;
    const tLow = (w.terkait_dengan || '').toLowerCase();
    if (compId && w.company_id === compId) score += 4;
    if (outletLow && (w.nama_outlet || '').toLowerCase() === outletLow) score += 4;
    if (divLow && tLow.includes(divLow)) score += 3;
    if (w.nama_jadwal.toLowerCase() === sLow) score += 2;
    return { w, score };
  }).sort((a, b) => b.score - a.score);

  const best = scored[0].w;
  return `${best.jam_masuk} - ${best.jam_pulang}`;
}

module.exports = function ({ loginLimiter } = {}) {
  const router = express.Router();
  const applyLimiter = loginLimiter || ((req, res, next) => next());

  // =========================================================
  // 1. SUPERADMIN & HR: WORKFORCE MONITORING + ACC QUEUE
  // =========================================================
  router.get('/admin/karyawan', requireAuth, requireHRAuth, (req, res) => {
    const employees = getAllEmployees();
    const employeeAccounts = db.sqlite.prepare(`
      SELECT id, username, nama, role, account_status, employee_id, employee_no, nama_outlet, approved_by, approved_at, created_at
      FROM users WHERE role = 'karyawan'
      ORDER BY CASE WHEN account_status = 'pending' THEN 0 WHEN account_status = 'active' THEN 1 ELSE 2 END, id DESC
    `).all();

    const syncStatus = getSyncStatus();
    const schedules = getSnapshot('schedules');
    const workingHours = getSnapshot('working_hour');
    const dailyAttendance = getSnapshot('daily_attendance');
    const rekapAbsensi = getSnapshot('rekap_absensi');
    const overtimes = getSnapshot('overtimes');
    const cuti = getSnapshot('cuti');
    const evaluasi = getSnapshot('evaluasi_karyawan');
    const rekapBonus = getSnapshot('rekap_bonus');
    const payrollData = getSnapshot('payroll_data');
    const companiesSnap = getSnapshot('company');

    const pendingCount = employeeAccounts.filter((u) => (u.account_status || 'active') === 'pending').length;
    const accountByEmpKey = {};
    for (const acc of employeeAccounts) {
      if (acc.employee_no) {
        accountByEmpKey[`${acc.nama_outlet}::${acc.employee_no}`] = acc;
        if (!accountByEmpKey[acc.employee_no]) accountByEmpKey[acc.employee_no] = acc;
      }
    }

    const { all: whAll, summary: workingHoursSummary } = getWorkingHoursSummary();
    const dbSchedules = db.sqlite.prepare('SELECT * FROM employee_schedules ORDER BY id ASC').all();
    const devicePins = db.sqlite.prepare('SELECT device_id, device_pin, employee_id FROM attendance_device_pins').all();
    const rawLogs = db.sqlite.prepare(`
      SELECT id, device_id, nama_outlet, merk, employee_no, employee_id, nama_karyawan, waktu_absen, status_absen, verify_mode
      FROM attendance_logs
      ORDER BY waktu_absen DESC, id DESC
      LIMIT 5000
    `).all();
    const attendanceDevices = db.sqlite.prepare(`
      SELECT id, nama_outlet, nama_alat, merk, status_koneksi, last_sync_at
      FROM attendance_devices
      ORDER BY nama_outlet ASC, id ASC
    `).all();
    const { rows: autoRecapRows, summary: autoRecapSummary } = buildAutoAttendanceRecap({
      rawLogs,
      employees,
      schedules: dbSchedules,
      workingHours: whAll,
      devicePins,
      permissions: db.sqlite.prepare('SELECT * FROM attendance_permissions ORDER BY id DESC LIMIT 400').all(),
      overrides: db.sqlite.prepare('SELECT * FROM attendance_recap_overrides').all(),
      toleranceMinutes: 3
    });

    const { buildKaryawanWorkspaceData } = require('../services/karyawanWorkspaceService');
    res.locals.workspace = buildKaryawanWorkspaceData({
      employees,
      employeeAccounts,
      dbSchedules,
      workingHours: whAll,
      snapshots: {
        karyawan: getSnapshot('karyawan'),
        schedules,
        evaluasi_karyawan: evaluasi,
        rekap_bonus: rekapBonus,
        overtimes,
        cuti,
        payroll_data: payrollData
      }
    });

    res.render('karyawan_admin', {
      user: req.session.user,
      active: 'karyawan_admin',
      employees,
      employeeAccounts,
      accountByEmpKey,
      pendingCount,
      syncStatus,
      schedules,
      dbSchedules,
      workingHours,
      workingHoursSummary,
      whAll,
      autoRecapRows,
      autoRecapSummary,
      attendanceDevices,
      dailyAttendance,
      rekapAbsensi,
      overtimes,
      cuti,
      evaluasi,
      rekapBonus,
      payrollData,
      companiesSnap,
      success: req.query.success || null,
      error: req.query.error || null
    });
  });

  // Manual Realtime Sync Trigger from AttendApp
  router.get('/api/admin/karyawan/:id', requireAuth, requireHRAuth, (req, res) => {
    try {
      const empId = Number(req.params.id);
      if (!Number.isFinite(empId) || empId <= 0) {
        return res.status(400).json({ ok: false, error: 'ID karyawan tidak valid.' });
      }
      const { buildKaryawanWorkspaceData, getEmployeeDetailPayload } = require('../services/karyawanWorkspaceService');
      const employees = getAllEmployees();
      const employeeAccounts = db.sqlite.prepare(
        "SELECT id, username, nama, role, account_status, employee_id, employee_no, nama_outlet FROM users WHERE role = 'karyawan'"
      ).all();
      const dbSchedules = db.sqlite.prepare('SELECT * FROM employee_schedules ORDER BY id ASC').all();
      const whAll = db.sqlite.prepare('SELECT * FROM working_hours ORDER BY id ASC').all();

      const workspaceData = buildKaryawanWorkspaceData({
        employees,
        employeeAccounts,
        dbSchedules,
        workingHours: whAll,
        snapshots: {
          karyawan: getSnapshot('karyawan'),
          evaluasi_karyawan: getSnapshot('evaluasi_karyawan'),
          rekap_bonus: getSnapshot('rekap_bonus'),
          overtimes: getSnapshot('overtimes'),
          cuti: getSnapshot('cuti'),
          payroll_data: getSnapshot('payroll_data')
        }
      });

      const recap = getUnifiedAutoAttendanceRecap({ employeeId: empId, limit: 30 });
      const permissions = listAttendancePermissions({
        actorUser: req.session.user,
        employeeId: empId,
        limit: 15
      });

      const detail = getEmployeeDetailPayload(empId, {
        workspaceData,
        dbSchedules,
        workingHours: whAll,
        attendanceRecent: recap?.rows || [],
        permissions
      });
      if (!detail) {
        return res.status(404).json({ ok: false, error: 'Data karyawan tidak ditemukan.' });
      }
      return res.json({ ok: true, data: detail });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message || 'Gagal memuat detail karyawan.' });
    }
  });

  router.post('/api/admin/karyawan/:id/profile', requireAuth, requireHRAuth, (req, res) => {
    try {
      const empId = Number(req.params.id);
      if (!Number.isFinite(empId) || empId <= 0) {
        return res.status(400).json({ ok: false, error: 'ID karyawan tidak valid.' });
      }
      const { updateEmployeeCoreById } = require('../services/selfieAttendanceService');
      const { computeEmployeeCompleteness, cleanVal } = require('../services/karyawanWorkspaceService');
      const updated = updateEmployeeCoreById(empId, req.body || {});
      const cleanEmp = {
        ...updated,
        email: cleanVal(updated.email, ''),
        no_hp: cleanVal(updated.no_hp, ''),
        nik: cleanVal(updated.nik, ''),
        tanggal_lahir: cleanVal(updated.tanggal_lahir, ''),
        bank: cleanVal(updated.bank, ''),
        no_rekening: cleanVal(updated.no_rekening, ''),
        nama_rekening: cleanVal(updated.nama_rekening, ''),
        address: cleanVal(updated.address, ''),
        divisi: cleanVal(updated.divisi, 'Operasional'),
        jabatan: cleanVal(updated.jabatan, 'Staff')
      };
      cleanEmp.completeness = computeEmployeeCompleteness(cleanEmp);
      return res.json({ ok: true, message: 'Data core karyawan berhasil disimpan.', employee: cleanEmp });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message || 'Gagal memperbarui data karyawan.' });
    }
  });

  router.post('/api/attendapp/sync', requireAuth, requireHRAuth, async (req, res) => {
    const result = await syncAllFromAttendApp({ trigger: 'manual' });
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.status(result.ok ? 200 : 500).json(result);
    }
    if (result.ok) {
      return res.redirect('/admin/karyawan?success=' + encodeURIComponent('Sinkronisasi realtime AttendApp selesai: ' + result.summary));
    }
    return res.redirect('/admin/karyawan?error=' + encodeURIComponent('Sinkronisasi gagal: ' + (result.error || result.reason || 'Unknown error')));
  });

  // JSON Status Endpoint for Live Polling Badge
  router.get('/api/attendapp/status', requireAuth, requireHRAuth, (req, res) => {
    res.json({ ok: true, ...getSyncStatus() });
  });

  // Create Employee Account Request (Pending unless created directly by superadmin)
  router.post('/admin/karyawan/account-requests/create', requireAuth, requireHRAuth, async (req, res) => {
    const username = String(req.body.username || '').trim();
    const nama = String(req.body.nama || '').trim();
    const password = String(req.body.password || '');
    const employeeNo = String(req.body.employee_no || '').trim();
    const namaOutlet = String(req.body.nama_outlet || '').trim();

    if (!username || !nama || password.length < 6) {
      return res.redirect('/admin/karyawan?error=' + encodeURIComponent('Username, nama, dan password (minimal 6 karakter) wajib diisi.'));
    }

    const existing = db.sqlite.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) {
      return res.redirect('/admin/karyawan?error=' + encodeURIComponent(`Username @${username} sudah digunakan.`));
    }

    const creatorRole = getSessionRole(req);
    const isSuper = creatorRole === 'superadmin';
    const accountStatus = isSuper ? 'active' : 'pending';
    const approvedBy = isSuper ? req.session.user.username : '';
    const hash = await bcrypt.hash(password, 10);
    const requestedEmpId = Number(req.body.employee_id) || 0;
    const matchedEmp = requestedEmpId
      ? db.sqlite.prepare('SELECT id, company_id FROM attendance_employees WHERE id = ? LIMIT 1').get(requestedEmpId)
      : db.sqlite.prepare(`
          SELECT id, company_id FROM attendance_employees
          WHERE employee_no = ? AND (? = '' OR LOWER(nama_outlet) = LOWER(?))
          LIMIT 1
        `).get(employeeNo, namaOutlet, namaOutlet);

    db.sqlite.prepare(`
      INSERT INTO users (username, password, nama, role, reviewer_divisions, account_status, employee_no, nama_outlet, employee_id, company_id, approved_by, approved_at)
      VALUES (?, ?, ?, 'karyawan', '', ?, ?, ?, ?, ?, ?, ${isSuper ? 'CURRENT_TIMESTAMP' : 'NULL'})
    `).run(username, hash, nama, accountStatus, employeeNo, namaOutlet, matchedEmp ? matchedEmp.id : null, matchedEmp ? matchedEmp.company_id : null, approvedBy);

    const msg = isSuper
      ? `Akun karyawan @${username} langsung aktif (di-ACC oleh Super Admin).`
      : `Pengajuan akun @${username} dibuat dan menunggu ACC Super Admin.`;
    if (!isSuper) {
      dispatchRoleEvent('account_request_pending', { username, nama, nama_outlet: namaOutlet }).catch(() => {});
    }
    res.redirect('/admin/karyawan?success=' + encodeURIComponent(msg));
  });

  // Superadmin ACC / Approve Pending Employee Account
  router.post('/admin/karyawan/account-requests/:id/approve', requireAuth, requireExactSuperAdmin, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.redirect('/admin/karyawan?error=ID+tidak+valid');
    const existingAcc = db.sqlite.prepare("SELECT id, username FROM users WHERE id = ? AND role = 'karyawan'").get(id);
    const info = db.sqlite.prepare(`
      UPDATE users
      SET account_status = 'active', approved_by = ?, approved_at = CURRENT_TIMESTAMP
      WHERE id = ? AND role = 'karyawan'
    `).run(req.session.user.username, id);
    if (info.changes === 0) return res.redirect('/admin/karyawan?error=Akun+karyawan+tidak+ditemukan');
    dispatchRoleEvent('account_request_reviewed', {
      userId: id,
      username: existingAcc?.username || `#${id}`,
      statusLabel: 'disetujui (Aktif)',
      approver: req.session.user.username
    }).catch(() => {});
    res.redirect('/admin/karyawan?success=' + encodeURIComponent('Akun karyawan telah di-ACC Super Admin dan sekarang aktif.'));
  });

  // Superadmin Reject Pending Employee Account
  router.post('/admin/karyawan/account-requests/:id/reject', requireAuth, requireExactSuperAdmin, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.redirect('/admin/karyawan?error=ID+tidak+valid');
    const existingAcc = db.sqlite.prepare("SELECT id, username FROM users WHERE id = ? AND role = 'karyawan'").get(id);
    db.sqlite.prepare(`
      UPDATE users
      SET account_status = 'rejected', approved_by = ?, approved_at = CURRENT_TIMESTAMP
      WHERE id = ? AND role = 'karyawan'
    `).run(req.session.user.username, id);
    dispatchRoleEvent('account_request_reviewed', {
      userId: id,
      username: existingAcc?.username || `#${id}`,
      statusLabel: 'ditolak',
      approver: req.session.user.username
    }).catch(() => {});
    res.redirect('/admin/karyawan?success=' + encodeURIComponent('Pengajuan akun karyawan ditolak.'));
  });

  // Superadmin Delete Employee Account
  router.post('/admin/karyawan/account-requests/:id/delete', requireAuth, requireExactSuperAdmin, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.redirect('/admin/karyawan?error=ID+tidak+valid');
    db.sqlite.prepare("DELETE FROM users WHERE id = ? AND role = 'karyawan'").run(id);
    res.redirect('/admin/karyawan?success=' + encodeURIComponent('Akun karyawan dihapus.'));
  });

  router.post('/api/admin/karyawan/:id/schedule', requireAuth, requireHRAuth, (req, res) => {
    try {
      const empId = Number(req.params.id);
      if (!Number.isFinite(empId) || empId <= 0) {
        return res.status(400).json({ ok: false, error: 'ID karyawan tidak valid.' });
      }
      const emp = db.sqlite.prepare('SELECT id, nama_outlet, raw_name, nama_resmi, company_id FROM attendance_employees WHERE id = ?').get(empId);
      if (!emp) return res.status(404).json({ ok: false, error: 'Karyawan tidak ditemukan.' });

      const cleanDay = (v) => {
        const s = String(v || '').trim();
        return (!s || s === '—' || /^pilih/i.test(s)) ? '-' : s;
      };
      const days = ['senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu'].map((d) => cleanDay(req.body?.[d]));
      const outlet = normalizeOutletName(emp.nama_outlet) || emp.nama_outlet || '';
      const existing = db.sqlite.prepare('SELECT id, employee_name_raw FROM employee_schedules WHERE employee_id = ? LIMIT 1').get(empId);
      if (existing) {
        db.sqlite.prepare(`
          UPDATE employee_schedules
          SET nama_outlet = ?, company_id = COALESCE(?, company_id),
              senin = ?, selasa = ?, rabu = ?, kamis = ?, jumat = ?, sabtu = ?, minggu = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(outlet, emp.company_id || null, ...days, existing.id);
      } else {
        const rawKey = emp.raw_name || `${emp.nama_resmi} | ${outlet} #${empId}`;
        db.sqlite.prepare(`
          INSERT INTO employee_schedules (employee_id, employee_name_raw, nama_outlet, company_id, periode_label, senin, selasa, rabu, kamis, jumat, sabtu, minggu)
          VALUES (?, ?, ?, ?, 'Jadwal KOV Portal', ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(employee_name_raw) DO UPDATE SET
            employee_id = excluded.employee_id,
            nama_outlet = excluded.nama_outlet,
            senin = excluded.senin, selasa = excluded.selasa, rabu = excluded.rabu,
            kamis = excluded.kamis, jumat = excluded.jumat, sabtu = excluded.sabtu, minggu = excluded.minggu,
            updated_at = CURRENT_TIMESTAMP
        `).run(empId, rawKey, outlet, emp.company_id || null, ...days);
      }
      return res.json({ ok: true, message: `Jadwal shift mingguan ${emp.nama_resmi} berhasil diperbarui.` });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || 'Gagal menyimpan jadwal shift.' });
    }
  });

  // =========================================================
  // 2. PUBLIC EMPLOYEE REGISTRATION REQUEST (NEEDS SUPERADMIN ACC)
  // =========================================================
  router.get('/karyawan/daftar', (req, res) => {
    const outlets = getCanonicalOutletsList();
    res.render('karyawan_register', {
      outlets,
      success: req.query.success || null,
      error: req.query.error || null
    });
  });

  router.post('/karyawan/daftar', applyLimiter, async (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const nama = String(req.body.nama || '').trim();
    const employeeNo = String(req.body.employee_no || '').trim();
    const namaOutlet = String(req.body.nama_outlet || '').trim();
    const password = String(req.body.password || '');

    if (!username || !nama || !employeeNo || password.length < 6) {
      return res.redirect('/karyawan/daftar?error=' + encodeURIComponent('Username, Nama Lengkap, ID Karyawan, dan Password (min 6 karakter) wajib diisi.'));
    }
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      return res.redirect('/karyawan/daftar?error=' + encodeURIComponent('Username hanya boleh huruf kecil, angka, titik, garis bawah, atau strip (3-32 karakter).'));
    }

    const existing = db.sqlite.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) {
      return res.redirect('/karyawan/daftar?error=' + encodeURIComponent('Username sudah terdaftar. Gunakan username lain.'));
    }

    const hash = await bcrypt.hash(password, 10);
    const requestedEmpId = Number(req.body.employee_id) || 0;
    const matchedEmp = requestedEmpId
      ? db.sqlite.prepare('SELECT id, company_id FROM attendance_employees WHERE id = ? LIMIT 1').get(requestedEmpId)
      : db.sqlite.prepare(`
          SELECT id, company_id FROM attendance_employees
          WHERE employee_no = ? AND (? = '' OR LOWER(nama_outlet) = LOWER(?))
          LIMIT 1
        `).get(employeeNo, namaOutlet, namaOutlet);

    db.sqlite.prepare(`
      INSERT INTO users (username, password, nama, role, reviewer_divisions, account_status, employee_no, nama_outlet, employee_id, company_id)
      VALUES (?, ?, ?, 'karyawan', '', 'pending', ?, ?, ?, ?)
    `).run(username, hash, nama, employeeNo, namaOutlet, matchedEmp ? matchedEmp.id : null, matchedEmp ? matchedEmp.company_id : null);

    dispatchRoleEvent('account_request_pending', { username, nama, nama_outlet: namaOutlet }).catch(() => {});

    res.redirect('/karyawan/daftar?success=' + encodeURIComponent('Pengajuan akun berhasil dikirim! Akun Anda dapat digunakan setelah di-ACC oleh Super Admin.'));
  });

  // =========================================================
  // 3. EMPLOYEE SELF-SERVICE DASHBOARD (/karyawan)
  // =========================================================
  router.get('/karyawan', requireAuth, requireKaryawanAuth, (req, res) => {
    const role = getSessionRole(req);
    const isAdminViewer = ['superadmin', 'admin', 'hr'].includes(role);
    const allEmployeesRaw = getAllEmployees();
    const allEmployees = allEmployeesRaw.filter((e) => !isDummyOrTestOutlet(e.nama_outlet));
    const activeOutletStaff = allEmployees.filter((e) => !e.is_resigned && String(e.employee_no || '').toUpperCase() !== 'R' && !String(e.termination_date || '').trim());
    const rawOutlet = typeof req.query.outlet === 'string' ? req.query.outlet.trim() : '';
    const selectedOutlet = rawOutlet && rawOutlet !== 'all' ? (normalizeOutletName(rawOutlet) || rawOutlet) : rawOutlet;

    let currentEmp = null;
    if (isAdminViewer && req.query.emp_id) {
      const targetId = parseInt(req.query.emp_id, 10);
      currentEmp = allEmployees.find((e) => e.id === targetId) || null;
    }

    if (!currentEmp && !isAdminViewer) {
      const userEmpId = req.session.user.employee_id ? Number(req.session.user.employee_id) : null;
      const empNo = String(req.session.user.employee_no || '').trim();
      const outlet = normalizeOutletName(req.session.user.nama_outlet) || String(req.session.user.nama_outlet || '').trim();
      const uName = normName(req.session.user.nama);
      currentEmp = (userEmpId ? allEmployees.find((e) => e.id === userEmpId) : null)
        || allEmployees.find((e) => (empNo && empNo !== 'R' && e.employee_no === empNo && (!outlet || e.nama_outlet === outlet)))
        || allEmployees.find((e) => empNo && empNo !== 'R' && e.employee_no === empNo)
        || allEmployees.find((e) => uName && normName(e.nama_resmi) === uName)
        || null;
    }

    let viewMode = 'summary';
    if (isAdminViewer && !currentEmp) {
      viewMode = selectedOutlet ? 'outlet_list' : 'outlet_picker';
    }

    const companyMetaRows = db.sqlite.prepare('SELECT nama_outlet, nama_perusahaan, alamat FROM companies').all();
    const companyMetaMap = new Map();
    for (const cm of companyMetaRows) {
      const cn = normalizeOutletName(cm.nama_outlet) || cm.nama_outlet;
      if (cn) companyMetaMap.set(cn, cm);
    }

    const outletMap = new Map();
    for (const cName of getCanonicalOutletsList()) {
      const cm = companyMetaMap.get(cName);
      outletMap.set(cName, {
        name: cName,
        legalName: cm?.nama_perusahaan || 'KOV Group',
        address: cm?.alamat || '',
        count: 0,
        divisions: new Set()
      });
    }
    for (const e of activeOutletStaff) {
      const key = normalizeOutletName(e.nama_outlet) || e.nama_outlet;
      if (!key || isDummyOrTestOutlet(key)) continue;
      if (!outletMap.has(key)) {
        outletMap.set(key, {
          name: key,
          legalName: e.company_legal_name || '',
          address: e.company_address || '',
          count: 0,
          divisions: new Set()
        });
      }
      const entry = outletMap.get(key);
      entry.count++;
      if (e.divisi) entry.divisions.add(e.divisi);
      if (!entry.legalName && e.company_legal_name) entry.legalName = e.company_legal_name;
    }
    const outletsSummary = [...outletMap.values()]
      .map((o) => ({
        name: o.name,
        legalName: o.legalName,
        address: o.address,
        count: o.count,
        divisionsList: [...o.divisions].sort().slice(0, 5)
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    const schedulesSnap = getSnapshot('schedules');
    const workingHoursSnap = getSnapshot('working_hour');
    const dailyAttSnap = getSnapshot('daily_attendance');
    const rekapAbsSnap = getSnapshot('rekap_absensi');
    const overtimesSnap = getSnapshot('overtimes');
    const cutiSnap = getSnapshot('cuti');
    const evaluasiSnap = getSnapshot('evaluasi_karyawan');
    const bonusSnap = getSnapshot('rekap_bonus');
    const syncStatus = getSyncStatus();

    const { all: whAll, summary: workingHoursSummary } = getWorkingHoursSummary();
    const dayHeaders = (schedulesSnap.headers || []).slice(2);
    // Use Asia/Jakarta (WIB UTC+7) weekday strictly — fixes UTC day skew ("jumat" vs "sabtu")
    const todayWord = getWibWeekdayKey();
    const todayLabelCap = todayWord.charAt(0).toUpperCase() + todayWord.slice(1);
    const todayHeader = dayHeaders.find((h) => h.toLowerCase().includes(todayWord)) || dayHeaders[0] || '';

    const filteredEmployeesRaw = (selectedOutlet && selectedOutlet !== 'all')
      ? activeOutletStaff.filter((e) => (normalizeOutletName(e.nama_outlet) || e.nama_outlet) === selectedOutlet)
      : activeOutletStaff;

    // Pre-index schedules by employee_id for fast today-shift enrichment
    const schByEmpId = new Map();
    const allDbSchedules = db.sqlite.prepare('SELECT * FROM employee_schedules WHERE employee_id IS NOT NULL').all();
    for (const s of allDbSchedules) schByEmpId.set(s.employee_id, s);

    const filteredEmployees = filteredEmployeesRaw.map((e) => {
      const dbSch = schByEmpId.get(e.id);
      let todayShift = '';
      if (dbSch && dbSch[todayWord] && dbSch[todayWord] !== '-') {
        todayShift = dbSch[todayWord];
      } else {
        const matched = matchEmployeeRows(schedulesSnap.rows, e);
        if (matched.length && todayHeader) todayShift = matched[0][todayHeader] || '';
      }
      const todayHours = todayShift ? resolveShiftHours(todayShift, e, whAll) : '';
      return { ...e, todayShift, todayHours };
    });

    let mySchedules = currentEmp ? matchEmployeeRows(schedulesSnap.rows, currentEmp) : [];
    const myDbSchedule = currentEmp ? db.sqlite.prepare('SELECT * FROM employee_schedules WHERE employee_id = ? LIMIT 1').get(currentEmp.id) : null;
    if (currentEmp && !mySchedules.length && myDbSchedule) {
      const h = schedulesSnap.headers || ['#', 'Nama', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
      mySchedules = [{
        [h[0] || '#']: '1',
        [h[1] || 'Nama']: myDbSchedule.employee_name_raw,
        [h[2] || 'Senin']: myDbSchedule.senin,
        [h[3] || 'Selasa']: myDbSchedule.selasa,
        [h[4] || 'Rabu']: myDbSchedule.rabu,
        [h[5] || 'Kamis']: myDbSchedule.kamis,
        [h[6] || 'Jumat']: myDbSchedule.jumat,
        [h[7] || 'Sabtu']: myDbSchedule.sabtu,
        [h[8] || 'Minggu']: myDbSchedule.minggu
      }];
    }
    const myScheduleDays = (mySchedules.length && currentEmp)
      ? dayHeaders.map((dayLabel) => {
          const shiftName = mySchedules[0][dayLabel] || '-';
          return {
            dayLabel,
            isToday: dayLabel.toLowerCase().includes(todayWord),
            shiftName,
            hours: resolveShiftHours(shiftName, currentEmp, whAll)
          };
        })
      : [];
    const myDailyAtt = currentEmp ? matchEmployeeRows(dailyAttSnap.rows, currentEmp) : [];
    const myRekapAbs = currentEmp ? matchEmployeeRows(rekapAbsSnap.rows, currentEmp) : [];
    const myOvertimes = currentEmp ? matchEmployeeRows(overtimesSnap.rows, currentEmp) : [];
    const myCuti = currentEmp ? matchEmployeeRows(cutiSnap.rows, currentEmp) : [];
    const myEvaluasi = currentEmp ? matchEmployeeRows(evaluasiSnap.rows, currentEmp) : [];
    const myBonus = currentEmp ? matchEmployeeRows(bonusSnap.rows, currentEmp) : [];

    let myTapLogs = [];
    let myPermissions = [];
    let myRecapRows = [];
    if (currentEmp) {
      myTapLogs = db.sqlite.prepare(`
        SELECT l.waktu_absen, l.status_absen, l.verify_mode, l.nama_outlet, l.merk, d.nama_alat
        FROM attendance_logs l
        LEFT JOIN attendance_devices d ON d.id = l.device_id
        WHERE l.employee_id = ?
           OR (l.employee_id IS NULL AND l.employee_no = ? AND (? = '' OR LOWER(l.nama_outlet) = LOWER(?)))
        ORDER BY l.waktu_absen DESC LIMIT 40
      `).all(currentEmp.id, currentEmp.employee_no, currentEmp.nama_outlet || '', currentEmp.nama_outlet || '');
      try {
        myPermissions = listAttendancePermissions({
          actorUser: req.session.user,
          employeeId: currentEmp.id,
          mineOnly: !isAdminViewer,
          limit: 40
        });
        const r = getUnifiedAutoAttendanceRecap({ employeeId: currentEmp.id, limit: 30 });
        myRecapRows = r.rows || [];
      } catch {}
    } else {
      try {
        myPermissions = listAttendancePermissions({ actorUser: req.session.user, mineOnly: true, limit: 40 });
      } catch {}
    }
    const todayWib = getWibDateStr(0);

    res.render('karyawan_portal', {
      user: req.session.user,
      active: 'karyawan_portal',
      viewMode,
      isAdminViewer,
      allEmployees: isAdminViewer ? activeOutletStaff : [],
      filteredEmployees: isAdminViewer ? filteredEmployees : [],
      outletsSummary,
      selectedOutlet,
      todayWord: todayLabelCap,
      currentEmp,
      scheduleHeaders: schedulesSnap.headers || [],
      mySchedules,
      myScheduleDays,
      workingHours: workingHoursSnap.rows || [],
      workingHoursSummary,
      myDailyAtt,
      myRekapAbs,
      myOvertimes,
      myCuti,
      myEvaluasi,
      myBonus,
      myTapLogs,
      myPermissions,
      myRecapRows,
      todayWib,
      syncStatus
    });
  });

  router.post('/api/karyawan/profile/update', requireAuth, requireKaryawanAuth, (req, res) => {
    try {
      const updated = updateMobileEmployeeProfile(req.session.user, req.body || {});
      dispatchRoleEvent('profile_updated', {
        userId: req.session.user.id,
        employeeId: updated.employee_id || req.session.user.employee_id || null,
        nama: updated.nama || req.session.user.nama,
        username: req.session.user.username
      }).catch(() => {});
      res.json({ success: true, message: 'Data profil karyawan berhasil diperbarui.', profile: updated });
    } catch (err) {
      res.status(400).json({ success: false, error: err?.message || 'Gagal memperbarui profil karyawan.' });
    }
  });

  return router;
};
