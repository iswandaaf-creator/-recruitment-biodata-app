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
    SELECT * FROM attendance_employees
    ORDER BY nama_outlet ASC, CAST(employee_no AS INTEGER) ASC, nama_resmi ASC
  `).all();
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
      SELECT id, username, nama, role, account_status, employee_no, nama_outlet, approved_by, approved_at, created_at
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

    res.render('karyawan_admin', {
      user: req.session.user,
      active: 'karyawan_admin',
      employees,
      employeeAccounts,
      accountByEmpKey,
      pendingCount,
      syncStatus,
      schedules,
      workingHours,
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

    db.sqlite.prepare(`
      INSERT INTO users (username, password, nama, role, reviewer_divisions, account_status, employee_no, nama_outlet, approved_by, approved_at)
      VALUES (?, ?, ?, 'karyawan', '', ?, ?, ?, ?, ${isSuper ? 'CURRENT_TIMESTAMP' : 'NULL'})
    `).run(username, hash, nama, accountStatus, employeeNo, namaOutlet, approvedBy);

    const msg = isSuper
      ? `Akun karyawan @${username} langsung aktif (di-ACC oleh Super Admin).`
      : `Pengajuan akun @${username} dibuat dan menunggu ACC Super Admin.`;
    res.redirect('/admin/karyawan?success=' + encodeURIComponent(msg));
  });

  // Superadmin ACC / Approve Pending Employee Account
  router.post('/admin/karyawan/account-requests/:id/approve', requireAuth, requireExactSuperAdmin, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.redirect('/admin/karyawan?error=ID+tidak+valid');
    const info = db.sqlite.prepare(`
      UPDATE users
      SET account_status = 'active', approved_by = ?, approved_at = CURRENT_TIMESTAMP
      WHERE id = ? AND role = 'karyawan'
    `).run(req.session.user.username, id);
    if (info.changes === 0) return res.redirect('/admin/karyawan?error=Akun+karyawan+tidak+ditemukan');
    res.redirect('/admin/karyawan?success=' + encodeURIComponent('Akun karyawan telah di-ACC Super Admin dan sekarang aktif.'));
  });

  // Superadmin Reject Pending Employee Account
  router.post('/admin/karyawan/account-requests/:id/reject', requireAuth, requireExactSuperAdmin, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.redirect('/admin/karyawan?error=ID+tidak+valid');
    db.sqlite.prepare(`
      UPDATE users
      SET account_status = 'rejected', approved_by = ?, approved_at = CURRENT_TIMESTAMP
      WHERE id = ? AND role = 'karyawan'
    `).run(req.session.user.username, id);
    res.redirect('/admin/karyawan?success=' + encodeURIComponent('Pengajuan akun karyawan ditolak.'));
  });

  // Superadmin Delete Employee Account
  router.post('/admin/karyawan/account-requests/:id/delete', requireAuth, requireExactSuperAdmin, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.redirect('/admin/karyawan?error=ID+tidak+valid');
    db.sqlite.prepare("DELETE FROM users WHERE id = ? AND role = 'karyawan'").run(id);
    res.redirect('/admin/karyawan?success=' + encodeURIComponent('Akun karyawan dihapus.'));
  });

  // =========================================================
  // 2. PUBLIC EMPLOYEE REGISTRATION REQUEST (NEEDS SUPERADMIN ACC)
  // =========================================================
  router.get('/karyawan/daftar', (req, res) => {
    const outlets = db.sqlite.prepare("SELECT DISTINCT nama_outlet FROM attendance_employees WHERE nama_outlet != '' ORDER BY nama_outlet ASC").all().map((r) => r.nama_outlet);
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
    db.sqlite.prepare(`
      INSERT INTO users (username, password, nama, role, reviewer_divisions, account_status, employee_no, nama_outlet)
      VALUES (?, ?, ?, 'karyawan', '', 'pending', ?, ?)
    `).run(username, hash, nama, employeeNo, namaOutlet);

    res.redirect('/karyawan/daftar?success=' + encodeURIComponent('Pengajuan akun berhasil dikirim! Akun Anda dapat digunakan setelah di-ACC oleh Super Admin.'));
  });

  // =========================================================
  // 3. EMPLOYEE SELF-SERVICE DASHBOARD (/karyawan)
  // =========================================================
  router.get('/karyawan', requireAuth, requireKaryawanAuth, (req, res) => {
    const role = getSessionRole(req);
    const isAdminViewer = ['superadmin', 'admin', 'hr'].includes(role);
    const allEmployees = getAllEmployees();

    let currentEmp = null;
    if (isAdminViewer && req.query.emp_id) {
      const targetId = parseInt(req.query.emp_id, 10);
      currentEmp = allEmployees.find((e) => e.id === targetId) || null;
    }

    if (!currentEmp && !isAdminViewer) {
      const empNo = String(req.session.user.employee_no || '').trim();
      const outlet = String(req.session.user.nama_outlet || '').trim();
      const uName = normName(req.session.user.nama);
      currentEmp = allEmployees.find((e) =>
        (empNo && e.employee_no === empNo && (!outlet || e.nama_outlet === outlet))
      ) || allEmployees.find((e) => empNo && e.employee_no === empNo)
        || allEmployees.find((e) => uName && normName(e.nama_resmi) === uName)
        || null;
    }

    if (!currentEmp && isAdminViewer) {
      currentEmp = allEmployees[0] || null;
    }

    const schedulesSnap = getSnapshot('schedules');
    const workingHoursSnap = getSnapshot('working_hour');
    const dailyAttSnap = getSnapshot('daily_attendance');
    const rekapAbsSnap = getSnapshot('rekap_absensi');
    const overtimesSnap = getSnapshot('overtimes');
    const cutiSnap = getSnapshot('cuti');
    const evaluasiSnap = getSnapshot('evaluasi_karyawan');
    const bonusSnap = getSnapshot('rekap_bonus');
    const syncStatus = getSyncStatus();

    const mySchedules = matchEmployeeRows(schedulesSnap.rows, currentEmp);
    const myDailyAtt = matchEmployeeRows(dailyAttSnap.rows, currentEmp);
    const myRekapAbs = matchEmployeeRows(rekapAbsSnap.rows, currentEmp);
    const myOvertimes = matchEmployeeRows(overtimesSnap.rows, currentEmp);
    const myCuti = matchEmployeeRows(cutiSnap.rows, currentEmp);
    const myEvaluasi = matchEmployeeRows(evaluasiSnap.rows, currentEmp);
    const myBonus = matchEmployeeRows(bonusSnap.rows, currentEmp);

    let myTapLogs = [];
    if (currentEmp) {
      myTapLogs = db.sqlite.prepare(`
        SELECT waktu_absen, status_absen, verify_mode, nama_outlet, merk
        FROM attendance_logs
        WHERE employee_no = ? AND (? = '' OR nama_outlet = ?)
        ORDER BY waktu_absen DESC LIMIT 40
      `).all(currentEmp.employee_no, currentEmp.nama_outlet || '', currentEmp.nama_outlet || '');
    }

    res.render('karyawan_portal', {
      user: req.session.user,
      active: 'karyawan_portal',
      isAdminViewer,
      allEmployees: isAdminViewer ? allEmployees : [],
      currentEmp,
      scheduleHeaders: schedulesSnap.headers || [],
      mySchedules,
      workingHours: workingHoursSnap.rows || [],
      myDailyAtt,
      myRekapAbs,
      myOvertimes,
      myCuti,
      myEvaluasi,
      myBonus,
      myTapLogs,
      syncStatus
    });
  });

  return router;
};
