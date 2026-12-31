const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');

const SAMPLE_PNG = 'data:image/png;base64,' + Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de', 'hex'),
  Buffer.from('0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex'),
  Buffer.alloc(60, 0)
]).toString('base64');

function httpJson({ port, method = 'GET', reqPath = '/', token = '', body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body));
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ statusCode: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('Mobile HR Hub API: RBAC, team monitor, employees core, account requests & memos', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kov-mobile-hr-test-'));
  const port = 3217;
  const serverProc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DATA_DIR: tmpDir,
      SESSION_SECRET: 'test-secret-for-mobile-hr-suite-0123456789',
      INITIAL_ADMIN_PASSWORD: 'TestAdminPassword!99'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderrBuf = '';
  serverProc.stderr.on('data', (d) => { stderrBuf += d.toString(); });
  let createdSelfiePhotoPath = '';

  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        const h = await httpJson({ port, reqPath: '/health' });
        if (h.statusCode === 200) { ready = true; break; }
      } catch {}
    }
    assert.ok(ready, `Test server failed to start on /health. stderr: ${stderrBuf}`);

    const sqlite = new DatabaseSync(path.join(tmpDir, 'database.sqlite'));
    const passHash = await bcrypt.hash('TestPass!123', 10);

    // Seed 2 employees (1 incomplete core, 1 complete core) + schedule + machine + log
    sqlite.prepare(
      `INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan, no_hp, email, tanggal_lahir, bank, no_rekening)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('KOV Heritage Kota Lama', '201', 'Rina Barista', 'Rina Barista', 'Barista', 'Barista', '081234567890', 'rina@kov.id', '2000-05-10', 'BCA', '1234567890');
    const empRina = sqlite.prepare("SELECT id FROM attendance_employees WHERE employee_no = '201'").get();

    sqlite.prepare(
      `INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan, no_hp)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run('WHIMS Solo', '202', 'Doni Kitchen', 'Doni Kitchen', 'Kitchen', 'Cook', '');
    const empDoni = sqlite.prepare("SELECT id FROM attendance_employees WHERE employee_no = '202'").get();

    sqlite.prepare(
      `INSERT INTO attendance_devices (nama_outlet, nama_alat, merk, status_koneksi) VALUES (?, ?, ?, ?)`
    ).run('KOV Heritage Kota Lama', 'Finger Heritage', 'ZKTeco', 'Online');
    sqlite.prepare(
      `INSERT INTO attendance_devices (nama_outlet, nama_alat, merk, status_koneksi) VALUES (?, ?, ?, ?)`
    ).run('WHIMS Solo', 'Finger Solo', 'Hikvision', 'Offline');

    const wibToday = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    sqlite.prepare(
      `INSERT INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode, employee_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(1, 'KOV Heritage Kota Lama', 'ZKTeco', '201', 'Rina Barista', `${wibToday} 08:05:00`, 'Check-In', 'Fingerprint', empRina.id);

    // Seed users: HRD, Karyawan (linked to Rina), Admin Lv2
    sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status, nama_outlet) VALUES (?, ?, ?, ?, 'active', ?)`
    ).run('hr_mobile_test', passHash, 'HRD KOV', 'hr', 'KOV Koffie Sula / Holding');
    sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status, employee_id, employee_no, nama_outlet) VALUES (?, ?, ?, 'karyawan', 'active', ?, '201', ?)`
    ).run('rina_kar', passHash, 'Rina Barista', empRina.id, 'KOV Heritage Kota Lama');

    // Login as superadmin, hr, karyawan
    const loginAdmin = await httpJson({ port, method: 'POST', reqPath: '/api/mobile/auth/login', body: { username: 'admin', password: 'TestAdminPassword!99' } });
    const loginHr = await httpJson({ port, method: 'POST', reqPath: '/api/mobile/auth/login', body: { username: 'hr_mobile_test', password: 'TestPass!123' } });
    const loginKar = await httpJson({ port, method: 'POST', reqPath: '/api/mobile/auth/login', body: { username: 'rina_kar', password: 'TestPass!123' } });

    assert.equal(loginAdmin.statusCode, 200);
    assert.equal(loginHr.statusCode, 200);
    assert.equal(loginKar.statusCode, 200);

    assert.equal(loginAdmin.json.user.hr_permissions.hasHrAccess, true);
    assert.equal(loginAdmin.json.user.hr_permissions.canApproveAccounts, true);

    assert.equal(loginHr.json.user.hr_permissions.hasHrAccess, true);
    assert.equal(loginHr.json.user.hr_permissions.canApproveAccounts, false);

    assert.equal(loginKar.json.user.hr_permissions.hasHrAccess, false);
    assert.equal(loginKar.json.user.hr_permissions.canApproveAccounts, false);

    const adminToken = loginAdmin.json.token;
    const hrToken = loginHr.json.token;
    const karToken = loginKar.json.token;

    // Submit a selfie log as karyawan
    const selfieRes = await httpJson({
      port,
      method: 'POST',
      reqPath: '/api/mobile/absen-selfie/submit',
      token: karToken,
      body: {
        nama_karyawan: 'Rina Barista',
        outlet: 'KOV Heritage Kota Lama',
        status_absen: 'Check-In',
        latitude: -6.968746,
        longitude: 110.425976,
        foto_selfie: SAMPLE_PNG
      }
    });
    assert.equal(selfieRes.statusCode, 200);
    const selfieFilename = selfieRes.json.log.foto_selfie;
    createdSelfiePhotoPath = path.join(ROOT, 'storage', 'selfies', selfieFilename);

    // 1. Karyawan must be blocked (403) from HR Hub endpoints
    const karOverview = await httpJson({ port, reqPath: '/api/mobile/hr/overview', token: karToken });
    const karEmployees = await httpJson({ port, reqPath: '/api/mobile/hr/employees', token: karToken });
    const karTeam = await httpJson({ port, reqPath: '/api/mobile/hr/attendance-monitor', token: karToken });
    assert.equal(karOverview.statusCode, 403);
    assert.equal(karEmployees.statusCode, 403);
    assert.equal(karTeam.statusCode, 403);

    // 2. HR can view overview & employee selfie photos across outlets
    const hrOverview = await httpJson({ port, reqPath: `/api/mobile/hr/overview?date=${wibToday}`, token: hrToken });
    assert.equal(hrOverview.statusCode, 200);
    assert.equal(hrOverview.json.summary.total_employees, 2);
    assert.equal(hrOverview.json.summary.devices_online + hrOverview.json.summary.devices_offline, hrOverview.json.summary.devices_total);
    assert.equal(hrOverview.json.summary.incomplete_core_count, 1);

    const photoFetch = await httpJson({ port, reqPath: `/api/absen-selfie/photo/${selfieFilename}`, token: hrToken });
    assert.equal(photoFetch.statusCode, 200);

    // 3. HR Monitor Tim returns both Selfie and Mesin with matching totals
    const hrMonitor = await httpJson({ port, reqPath: `/api/mobile/hr/attendance-monitor?date=${wibToday}`, token: hrToken });
    assert.equal(hrMonitor.statusCode, 200);
    assert.ok(hrMonitor.json.summary.selfie_count >= 1);
    assert.ok(hrMonitor.json.summary.mesin_count >= 1);
    assert.equal(
      hrMonitor.json.summary.selfie_count + hrMonitor.json.summary.mesin_count,
      hrMonitor.json.summary.total
    );

    // 4. HR Employees list & detail shows missing Core fields for Doni
    const hrEmpList = await httpJson({ port, reqPath: '/api/mobile/hr/employees?filter=INCOMPLETE_CORE', token: hrToken });
    assert.equal(hrEmpList.statusCode, 200);
    assert.equal(hrEmpList.json.employees.length, 1);
    assert.equal(hrEmpList.json.employees[0].nama_resmi, 'Doni Kitchen');
    assert.ok(hrEmpList.json.employees[0].missing_fields.includes('Rekening'));

    const empDetail = await httpJson({ port, reqPath: `/api/mobile/hr/employees/${empDoni.id}`, token: hrToken });
    assert.equal(empDetail.statusCode, 200);
    assert.equal(empDetail.json.employee.nama_resmi, 'Doni Kitchen');

    // 5. HR submits pending employee account request; HR cannot self-approve (403); Superadmin approves (200)
    const createAcc = await httpJson({
      port,
      method: 'POST',
      reqPath: '/api/mobile/hr/account-requests',
      token: hrToken,
      body: {
        username: 'doni.kitchen',
        nama: 'Doni Kitchen',
        password: 'DoniPassword123',
        employee_no: '202',
        nama_outlet: 'WHIMS Solo'
      }
    });
    assert.equal(createAcc.statusCode, 200);
    assert.equal(createAcc.json.account.account_status, 'pending');
    const pendingId = createAcc.json.account.id;

    const hrSelfApprove = await httpJson({
      port,
      method: 'POST',
      reqPath: `/api/mobile/hr/account-requests/${pendingId}/approve`,
      token: hrToken,
      body: {}
    });
    assert.equal(hrSelfApprove.statusCode, 403);

    const adminApprove = await httpJson({
      port,
      method: 'POST',
      reqPath: `/api/mobile/hr/account-requests/${pendingId}/approve`,
      token: adminToken,
      body: {}
    });
    assert.equal(adminApprove.statusCode, 200);
    assert.equal(adminApprove.json.account.account_status, 'active');

    // 6. HR can create & toggle HR memo
    const createMemo = await httpJson({
      port,
      method: 'POST',
      reqPath: '/api/mobile/hr/memos',
      token: hrToken,
      body: {
        judul: 'Cek kelengkapan rekening Doni Kitchen',
        tanggal: wibToday,
        waktu: '13:30',
        kategori: 'Memo HRD'
      }
    });
    assert.equal(createMemo.statusCode, 200);
    assert.equal(createMemo.json.memo.selesai, 0);

    const toggleMemo = await httpJson({
      port,
      method: 'PATCH',
      reqPath: `/api/mobile/hr/memos/${createMemo.json.memo.id}/toggle`,
      token: hrToken,
      body: {}
    });
    assert.equal(toggleMemo.statusCode, 200);
    assert.equal(toggleMemo.json.memo.selesai, 1);

    sqlite.close();
  } finally {
    await new Promise((resolve) => {
      serverProc.once('exit', resolve);
      serverProc.kill('SIGTERM');
      setTimeout(resolve, 1000);
    });
    if (createdSelfiePhotoPath) {
      try { fs.unlinkSync(createdSelfiePhotoPath); } catch {}
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
