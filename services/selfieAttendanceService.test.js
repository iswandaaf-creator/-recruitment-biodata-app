const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const db = require('../db');
const createSelfieRoutes = require('../routes/selfieAttendance');
const createKaryawanRoutes = require('../routes/karyawan');
const { upsertEmployeesFromRows } = require('./attendAppSyncService');
const {
  getSelfieSettings,
  saveSelfieSettings,
  createSelfieLog,
  updateSelfieLog,
  deleteSelfieLog,
  createMobileToken,
  updateMobileEmployeeProfile,
  getMobileUserProfile,
  detectKovWhimsLocation,
  evaluateSelfieGeolocation,
  validateSelfieLog,
  batchValidateSelfieLogs,
  listSelfieLogsForValidation,
  getKovWhimsOutletsGeo
} = require('./selfieAttendanceService');

// Minimal valid 1x1 PNG (67 bytes -> padded to >=100 bytes? Use a valid 120-byte PNG or repeat IEND? Wait: saveBase64Selfie checks >= 100 bytes, so let's build a valid 1x1 PNG with a tEXt chunk)
const VALID_PNG_BASE64 = 'data:image/png;base64,' + Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de', 'hex'),
  Buffer.from('0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex'),
  Buffer.alloc(60, 0)
]).toString('base64');

describe('selfieAttendanceService', () => {
  it('saves and reads allow_location_edit & allow_time_edit settings, and respects lock when disabled', async () => {
    const prev = await getSelfieSettings();
    try {
      await saveSelfieSettings({
        allow_location_edit: false,
        allow_time_edit: false,
        default_location: 'KOV Office Locked'
      });

      const created = await createSelfieLog({
        nama_karyawan: 'Test Selfie',
        outlet: 'Office',
        status_absen: 'Check-In',
        tanggal: '2020-01-01',
        waktu: '01:02:03',
        lokasi: 'Fake Edited Location',
        latitude: -7.0051,
        longitude: 110.4381,
        foto_selfie: VALID_PNG_BASE64
      }, { username: 'test_selfie', nama: 'Test Selfie' });

      // Since allow_time_edit=false & allow_location_edit=false, fake date/location must be ignored
      assert.notEqual(created.tanggal, '2020-01-01');
      assert.match(created.lokasi, /KOV Office Locked/);

      // Admin update should work and set is_edited=1
      const updated = await updateSelfieLog(created.id, {
        tanggal: '2026-12-29',
        waktu: '08:15',
        lokasi: 'KOV LAB NGALIYAN',
        status_absen: 'Check-Out',
        catatan: 'Koreksi admin'
      }, 'superadmin');

      assert.equal(updated.tanggal, '2026-12-29');
      assert.equal(updated.waktu, '08:15:00');
      assert.equal(updated.lokasi, 'KOV LAB NGALIYAN');
      assert.equal(updated.is_edited, 1);

      await deleteSelfieLog(created.id);
    } finally {
      await saveSelfieSettings(prev);
    }
  });

  it('updates employee core profile via mobile API and preserves edits during AttendApp sync', async () => {
    const uniq = Date.now();
    const empNo = `EMP-PROF-${uniq}`;
    const outlet = 'WHIMS Solo';
    const empInfo = db.sqlite.prepare(
      `INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(outlet, empNo, 'Tester Profil', 'Tester Profil', 'Barista', 'Barista');
    const empId = Number(empInfo.lastInsertRowid);

    const userInfo = db.sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status, employee_id, employee_no, nama_outlet)
       VALUES (?, 'hashed-pw', ?, 'karyawan', 'active', ?, ?, ?)`
    ).run(`prof_test_${uniq}`, 'Tester Profil', empId, empNo, outlet);
    const userId = Number(userInfo.lastInsertRowid);
    const { token } = createMobileToken(userId);

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (req.headers['x-test-session-karyawan'] === '1') {
        req.session = {
          user: {
            id: userId,
            username: `prof_test_${uniq}`,
            nama: 'Tester Profil',
            role: 'karyawan',
            employee_id: empId,
            employee_no: empNo,
            nama_outlet: outlet
          }
        };
      }
      next();
    });
    app.use(createSelfieRoutes());
    app.use(createKaryawanRoutes({ loginLimiter: (_req, _res, next) => next() }));
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const getInitRes = await fetch(`http://127.0.0.1:${port}/api/mobile/profile`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(getInitRes.status, 200);
      const getInitJson = await getInitRes.json();
      assert.equal(getInitJson.success, true);
      assert.equal(getInitJson.user.employee_id, empId);

      const badRes = await fetch(`http://127.0.0.1:${port}/api/mobile/profile/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ email: 'not-an-email' })
      });
      assert.equal(badRes.status, 400);

      const okRes = await fetch(`http://127.0.0.1:${port}/api/mobile/profile/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          no_hp: '+62 812-3456-7890',
          email: 'tester.kov@kovgroups.com',
          tanggal_lahir: '15/08/1998',
          bank: 'BCA',
          no_rekening: '8030-9911-22',
          nama_rekening: 'Tester Profil',
          address: 'Jl. Slamet Riyadi No. 10'
        })
      });
      assert.equal(okRes.status, 200);
      const json = await okRes.json();
      assert.equal(json.success, true);
      assert.equal(json.user.no_hp, '081234567890');
      assert.equal(json.user.email, 'tester.kov@kovgroups.com');
      assert.equal(json.user.tanggal_lahir, '1998-08-15');
      assert.equal(json.user.bank, 'BCA');
      assert.equal(json.user.no_rekening, '8030991122');

      // AttendApp sync running with blank values must NOT overwrite employee's self-updated fields
      upsertEmployeesFromRows([
        {
          ID: empNo,
          Nama: 'Tester Profil',
          Posisi: 'Barista',
          Divisi: 'Barista',
          'Badan Usaha': outlet,
          Email: '',
          Bank: '',
          'No Rekening': '',
          _meta: { id_on_company: empNo, name: 'Tester Profil', email: null, birth: '' }
        }
      ]);

      const afterSync = getMobileUserProfile({ id: userId, username: `prof_test_${uniq}`, nama: 'Tester Profil', role: 'karyawan', employee_id: empId, employee_no: empNo, nama_outlet: outlet });
      assert.equal(afterSync.no_hp, '081234567890');
      assert.equal(afterSync.email, 'tester.kov@kovgroups.com');
      assert.equal(afterSync.tanggal_lahir, '1998-08-15');
      assert.equal(afterSync.no_rekening, '8030991122');

      // PUT /api/mobile/profile & web /api/karyawan/profile/update should both persist directly to attendance_employees
      const putRes = await fetch(`http://127.0.0.1:${port}/api/mobile/profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ bank: 'Mandiri', no_rekening: '1400099887766' })
      });
      assert.equal(putRes.status, 200);
      const putJson = await putRes.json();
      assert.equal(putJson.user.bank, 'Mandiri');
      assert.equal(putJson.user.no_rekening, '1400099887766');

      const webRes = await fetch(`http://127.0.0.1:${port}/api/karyawan/profile/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-session-karyawan': '1' },
        body: JSON.stringify({ no_hp: '085611223344', address: 'Jl. Diponegoro No. 5' })
      });
      assert.equal(webRes.status, 200);
      const coreRow = db.sqlite.prepare('SELECT no_hp, bank, no_rekening, address, profile_updated_at FROM attendance_employees WHERE id = ?').get(empId);
      assert.equal(coreRow.no_hp, '085611223344');
      assert.equal(coreRow.bank, 'Mandiri');
      assert.equal(coreRow.no_rekening, '1400099887766');
      assert.equal(coreRow.address, 'Jl. Diponegoro No. 5');
      assert.ok(coreRow.profile_updated_at);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      db.sqlite.prepare('DELETE FROM mobile_tokens WHERE user_id = ?').run(userId);
      db.sqlite.prepare('DELETE FROM users WHERE id = ?').run(userId);
      db.sqlite.prepare('DELETE FROM attendance_employees WHERE id = ?').run(empId);
    }
  });

  it('accurately detects calibrated KOV/WHIMS outlets, resolves ties via preferredOutlet, and reads DB companies geo', () => {
    // 1. KOV Koffie Sula / Holding exact Sultan Agung No.135 pin
    const sula = detectKovWhimsLocation(-7.02369, 110.42101);
    assert.ok(sula);
    assert.equal(sula.nama_outlet, 'KOV Koffie Sula / Holding');
    assert.ok(sula.distance_m <= 20);

    // 2. WHIMS Sula exact Sultan Agung No.1 pin (previously duplicate of KOV Sula)
    const whimsSula = detectKovWhimsLocation(-7.0098, 110.4158);
    assert.ok(whimsSula);
    assert.equal(whimsSula.nama_outlet, 'WHIMS Sula');
    assert.equal(whimsSula.brand, 'WHIMS');

    // 3. KOV Heritage Kota Lama (maps.app.goo.gl verified coordinates)
    const heritage = detectKovWhimsLocation(-6.968746, 110.425976);
    assert.ok(heritage);
    assert.equal(heritage.nama_outlet, 'KOV Heritage Kota Lama');

    // 4. KOV Lab Ngaliyan & KOV Yard Solo
    const lab = detectKovWhimsLocation(-7.00907, 110.337895);
    assert.ok(lab);
    assert.equal(lab.nama_outlet, 'KOV Lab Ngaliyan');
    const yard = detectKovWhimsLocation(-7.5724, 110.8195);
    assert.ok(yard);
    assert.equal(yard.nama_outlet, 'KOV Yard Solo');

    // 5. Dynamic DB companies override + preferredOutlet tie-breaker within <=60m
    const uniq = Date.now();
    const ins1 = db.sqlite.prepare(
      `INSERT INTO companies (nama_outlet, nama_perusahaan, alamat, brand, lat, lng, radius_m, status)
       VALUES (?, 'PT Test A', 'Jl. Test 1', 'KOV', -7.11110, 110.22220, 350, 'Aktif')`
    ).run(`KOV Test A ${uniq}`);
    const ins2 = db.sqlite.prepare(
      `INSERT INTO companies (nama_outlet, nama_perusahaan, alamat, brand, lat, lng, radius_m, status)
       VALUES (?, 'PT Test B', 'Jl. Test 2', 'WHIMS', -7.11125, 110.22220, 350, 'Aktif')`
    ).run(`WHIMS Test B ${uniq}`);
    try {
      const geoList = getKovWhimsOutletsGeo();
      assert.ok(geoList.some((g) => g.nama_outlet === `WHIMS Test B ${uniq}`));
      const picked = detectKovWhimsLocation(-7.11112, 110.22220, { preferredOutlet: `WHIMS Test B ${uniq}` });
      assert.ok(picked);
      assert.equal(picked.nama_outlet, `WHIMS Test B ${uniq}`);
    } finally {
      db.sqlite.prepare('DELETE FROM companies WHERE id IN (?, ?)').run(Number(ins1.lastInsertRowid), Number(ins2.lastInsertRowid));
    }
  });

  it('syncs selfie attendance to attendance_logs even without PIN and supports HR/Manager validation + batch approval', async () => {
    const uniq = Date.now();
    const prev = await getSelfieSettings();
    const insEmp = db.sqlite.prepare(
      `INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan)
       VALUES ('KOV Heritage Kota Lama', '', 'Selfie Unlinked', 'Selfie Tester ${uniq}', 'Barista', 'Barista')`
    ).run();
    const empId = Number(insEmp.lastInsertRowid);
    const insUser = db.sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status, employee_id, nama_outlet)
       VALUES (?, 'hash', ?, 'karyawan', 'active', ?, 'KOV Heritage Kota Lama')`
    ).run(`selfie_usr_${uniq}`, `Selfie Tester ${uniq}`, empId);
    const userId = Number(insUser.lastInsertRowid);
    const hrActor = { id: 999001, username: 'hr.test', nama: 'HR Test', role: 'hr' };

    let createdInside = null;
    let createdOutside = null;
    try {
      await saveSelfieSettings({ allow_location_edit: false, allow_time_edit: false, default_location: 'Outlet KOV' });

      // 1. Inside radius of KOV Heritage Kota Lama
      createdInside = await createSelfieLog({
        nama_karyawan: `Selfie Tester ${uniq}`,
        status_absen: 'Check-In',
        latitude: -6.96875,
        longitude: 110.42598,
        accuracy_m: 15,
        foto_selfie: VALID_PNG_BASE64
      }, { id: userId, username: `selfie_usr_${uniq}`, nama: `Selfie Tester ${uniq}`, role: 'karyawan', employee_id: empId, nama_outlet: 'KOV Heritage Kota Lama' });

      assert.equal(createdInside.validation_status, 'Pending');
      assert.equal(createdInside.within_radius, 1);
      assert.ok(createdInside.distance_m <= 25);

      // Verify synced to attendance_logs using USR-<userId> fallback since employee_no was blank
      const syncedRow = db.sqlite.prepare(
        "SELECT * FROM attendance_logs WHERE device_id = 0 AND merk = 'Selfie GPS' AND employee_no = ? AND waktu_absen = ?"
      ).get(`USR-${userId}`, `${createdInside.tanggal} ${createdInside.waktu}`);
      assert.ok(syncedRow, 'Expected selfie without PIN to still sync to attendance_logs');
      assert.equal(syncedRow.verify_mode, 'Selfie GPS');

      // 2. Far outside radius (>5km away)
      createdOutside = await createSelfieLog({
        nama_karyawan: `Selfie Tester ${uniq}`,
        status_absen: 'Check-Out',
        latitude: -7.0500,
        longitude: 110.4800,
        accuracy_m: 10,
        foto_selfie: VALID_PNG_BASE64
      }, { id: userId, username: `selfie_usr_${uniq}`, nama: `Selfie Tester ${uniq}`, role: 'karyawan', employee_id: empId, nama_outlet: 'KOV Heritage Kota Lama' });
      assert.equal(createdOutside.within_radius, 0);
      assert.ok(createdOutside.distance_m > 1000);

      const listRes = listSelfieLogsForValidation({
        startDate: createdInside.tanggal,
        endDate: createdInside.tanggal,
        employeeId: empId
      });
      assert.equal(listRes.summary.pending, 2);
      assert.equal(listRes.summary.within_radius, 1);
      assert.equal(listRes.summary.outside_radius, 1);

      // 3. Batch validate within_radius_only must approve ONLY createdInside, leaving createdOutside Pending
      const batchRes = batchValidateSelfieLogs(hrActor, {
        within_radius_only: true,
        startDate: createdInside.tanggal,
        endDate: createdInside.tanggal
      });
      assert.ok(batchRes.updated_count >= 1);

      const afterInside = db.sqlite.prepare('SELECT validation_status FROM selfie_attendance_logs WHERE id = ?').get(createdInside.id);
      const afterOutside = db.sqlite.prepare('SELECT validation_status FROM selfie_attendance_logs WHERE id = ?').get(createdOutside.id);
      assert.equal(afterInside.validation_status, 'Valid');
      assert.equal(afterOutside.validation_status, 'Pending');

      // 4. Reject createdOutside explicitly -> updates attendance_logs verify_mode
      assert.throws(() => {
        validateSelfieLog({ id: userId, role: 'karyawan', username: 'kar' }, createdOutside.id, { action: 'valid' });
      }, /Akses ditolak/);

      const rejected = validateSelfieLog(hrActor, createdOutside.id, { action: 'reject', validation_note: 'Terlalu jauh dari outlet' });
      assert.equal(rejected.validation_status, 'Ditolak');
      const syncedRejected = db.sqlite.prepare(
        "SELECT verify_mode FROM attendance_logs WHERE device_id = 0 AND merk = 'Selfie GPS' AND employee_no = ? AND waktu_absen = ?"
      ).get(`USR-${userId}`, `${createdOutside.tanggal} ${createdOutside.waktu}`);
      assert.equal(syncedRejected.verify_mode, 'Selfie GPS (Ditolak)');
    } finally {
      if (createdInside?.id) await deleteSelfieLog(createdInside.id).catch(() => {});
      if (createdOutside?.id) await deleteSelfieLog(createdOutside.id).catch(() => {});
      db.sqlite.prepare('DELETE FROM users WHERE id = ?').run(userId);
      db.sqlite.prepare('DELETE FROM attendance_employees WHERE id = ?').run(empId);
      await saveSelfieSettings(prev);
    }
  });
});
