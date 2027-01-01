const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const ExcelJS = require('exceljs');

const ROOT = path.resolve(__dirname, '..');

const SAMPLE_PNG = 'data:image/png;base64,' + Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de', 'hex'),
  Buffer.from('0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex'),
  Buffer.alloc(60, 0)
]).toString('base64');

function httpRequest({ port, method = 'GET', reqPath = '/', token = '', cookie = '', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const hdrs = { ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      if (Buffer.isBuffer(body)) {
        payload = body;
      } else if (typeof body === 'string') {
        payload = Buffer.from(body, 'utf8');
      } else {
        payload = Buffer.from(JSON.stringify(body), 'utf8');
        if (!hdrs['Content-Type']) hdrs['Content-Type'] = 'application/json';
      }
      hdrs['Content-Length'] = payload.length;
    }
    if (token) hdrs.Authorization = `Bearer ${token}`;
    if (cookie) hdrs.Cookie = cookie;

    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers: hdrs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          buffer: buf,
          text,
          json
        });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function loginWebSession(port, username, password) {
  const getLogin = await httpRequest({ port, method: 'GET', reqPath: '/admin/login' });
  const rawSetCookie = getLogin.headers['set-cookie'] || [];
  let cookie = rawSetCookie.map(c => c.split(';')[0]).join('; ');
  const csrfMatch = getLogin.text.match(/name="_csrf"\s+value="([^"]+)"/);
  const csrf = csrfMatch ? csrfMatch[1] : '';
  const formBody = `_csrf=${encodeURIComponent(csrf)}&username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  const postLogin = await httpRequest({
    port,
    method: 'POST',
    reqPath: '/admin/login',
    cookie,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formBody
  });
  const nextCookies = postLogin.headers['set-cookie'] || [];
  if (nextCookies.length) {
    cookie = nextCookies.map(c => c.split(';')[0]).join('; ');
  }
  const izinPage = await httpRequest({ port, method: 'GET', reqPath: '/absensi/izin', cookie });
  const pageCsrf = (izinPage.text.match(/const CSRF_TOKEN = '([^']*)';/) || [])[1] || csrf;
  return { cookie, csrf: pageCsrf };
}

test('Attendance Leave (Izin / Terlambat + Doc Photo), Auto-Recap, RBAC, SSE & Excel/PDF Exports', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kov-izin-test-'));
  const port = 3219;
  const serverProc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DATA_DIR: tmpDir,
      SESSION_SECRET: 'test-secret-attendance-leave-0123456789',
      INITIAL_ADMIN_PASSWORD: 'TestAdminPassword!99'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderrBuf = '';
  serverProc.stderr.on('data', (d) => { stderrBuf += d.toString(); });

  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        const h = await httpRequest({ port, reqPath: '/health' });
        if (h.statusCode === 200) { ready = true; break; }
      } catch {}
    }
    assert.ok(ready, `Test server failed to start. stderr: ${stderrBuf}`);

    const sqlite = new DatabaseSync(path.join(tmpDir, 'database.sqlite'));
    const passHash = await bcrypt.hash('TestPass!123', 10);
    const wibToday = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    const wibYesterday = new Date(Date.now() + 7 * 3600 * 1000 - 86400000).toISOString().slice(0, 10);

    // Seed employees, schedules, working hours & raw machine tap
    sqlite.prepare(
      `INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('KOV HERITAGE', '101', 'Sinta Barista', 'Sinta Barista', 'Bar', 'Barista');
    const empSinta = sqlite.prepare("SELECT id FROM attendance_employees WHERE employee_no = '101'").get();

    sqlite.prepare(
      `INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('KOV HERITAGE', '102', 'Budi Kitchen', 'Budi Kitchen', 'Kitchen', 'Cook');
    const empBudi = sqlite.prepare("SELECT id FROM attendance_employees WHERE employee_no = '102'").get();

    sqlite.prepare(
      `INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('KOV HERITAGE', '103', 'Candra Selfie', 'Candra Selfie', 'Bar', 'Barista');
    const empCandra = sqlite.prepare("SELECT id FROM attendance_employees WHERE employee_no = '103'").get();

    sqlite.prepare(
      `INSERT INTO working_hours (nama_jadwal, kode, jam_masuk, jam_pulang, terkait_dengan, nama_outlet)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('Morning', 'M', '08:00', '16:00', 'KOV HERITAGE->Bar', 'KOV HERITAGE');

    sqlite.prepare(
      `INSERT INTO employee_schedules (employee_id, employee_name_raw, nama_outlet, senin, selasa, rabu, kamis, jumat, sabtu, minggu)
       VALUES (?, ?, ?, 'Morning', 'Morning', 'Morning', 'Morning', 'Morning', 'Morning', 'Morning')`
    ).run(empSinta.id, 'Sinta Barista', 'KOV HERITAGE');

    // Sinta taps late at 09:20 on wibToday
    sqlite.prepare(
      `INSERT INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode, employee_id)
       VALUES (0, 'KOV HERITAGE', 'ZKTeco', '101', 'Sinta Barista', ?, 'Check-In', 'Fingerprint', ?)`
    ).run(`${wibToday} 09:20:00`, empSinta.id);

    // Users: karyawan (Sinta), karyawan 2 (Budi), hr, manager, operasional
    sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status, employee_id, employee_no, nama_outlet)
       VALUES (?, ?, ?, 'karyawan', 'active', ?, '101', 'KOV HERITAGE')`
    ).run('sinta.kar', passHash, 'Sinta Barista', empSinta.id);
    sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status, employee_id, employee_no, nama_outlet)
       VALUES (?, ?, ?, 'karyawan', 'active', ?, '102', 'KOV HERITAGE')`
    ).run('budi.kar', passHash, 'Budi Kitchen', empBudi.id);
    sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status, employee_id, employee_no, nama_outlet)
       VALUES (?, ?, ?, 'karyawan', 'active', ?, '103', 'KOV HERITAGE')`
    ).run('candra.kar', passHash, 'Candra Selfie', empCandra.id);
    sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status)
       VALUES (?, ?, ?, 'hr', 'active')`
    ).run('hr.kov', passHash, 'HRD KOV');
    sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status)
       VALUES (?, ?, ?, 'manager', 'active')`
    ).run('mgr.kov', passHash, 'Manager KOV');
    sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, account_status)
       VALUES (?, ?, ?, 'operasional', 'active')`
    ).run('ops.kov', passHash, 'Ops KOV');

    const [tokSinta, tokBudi, tokCandra, tokHr, tokMgr] = await Promise.all([
      httpRequest({ port, method: 'POST', reqPath: '/api/mobile/auth/login', body: { username: 'sinta.kar', password: 'TestPass!123' } }),
      httpRequest({ port, method: 'POST', reqPath: '/api/mobile/auth/login', body: { username: 'budi.kar', password: 'TestPass!123' } }),
      httpRequest({ port, method: 'POST', reqPath: '/api/mobile/auth/login', body: { username: 'candra.kar', password: 'TestPass!123' } }),
      httpRequest({ port, method: 'POST', reqPath: '/api/mobile/auth/login', body: { username: 'hr.kov', password: 'TestPass!123' } }),
      httpRequest({ port, method: 'POST', reqPath: '/api/mobile/auth/login', body: { username: 'mgr.kov', password: 'TestPass!123' } })
    ]).then(rs => rs.map(r => r.json.token));

    // 1. Validation: photo document is mandatory & magic bytes validated
    const missingDoc = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/mobile/absensi/izin',
      token: tokSinta,
      body: { jenis_ijin: 'Terlambat', tanggal_mulai: wibToday, alasan: 'Ban bocor' }
    });
    assert.equal(missingDoc.statusCode, 400);

    const badDoc = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/mobile/absensi/izin',
      token: tokSinta,
      body: { jenis_ijin: 'Terlambat', tanggal_mulai: wibToday, alasan: 'Ban bocor', dokumen_foto: 'data:image/png;base64,bm90YW5pbWFnZQ==' }
    });
    assert.equal(badDoc.statusCode, 400);

    // 2. Sinta submits Izin Terlambat with valid photo; Budi submits Sakit with doctor's note photo
    const sintaIzin = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/mobile/absensi/izin',
      token: tokSinta,
      body: {
        jenis_ijin: 'Terlambat',
        tanggal_mulai: wibToday,
        jam_perkiraan: '09:30',
        alasan: 'Ban bocor di jalan menuju outlet',
        dokumen_foto: SAMPLE_PNG
      }
    });
    assert.equal(sintaIzin.statusCode, 200);
    assert.equal(sintaIzin.json.permission.status, 'Pending');

    const budiIzin = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/mobile/absensi/izin',
      token: tokBudi,
      body: {
        jenis_ijin: 'Sakit',
        tanggal_mulai: wibYesterday,
        tanggal_selesai: wibToday,
        alasan: 'Demam tinggi sesuai surat dokter',
        dokumen_foto: SAMPLE_PNG
      }
    });
    assert.equal(budiIzin.statusCode, 200);

    // Document photo RBAC: Budi cannot access Sinta's photo; HR can
    const budiSteal = await httpRequest({ port, reqPath: sintaIzin.json.permission.dokumen_url, token: tokBudi });
    assert.equal(budiSteal.statusCode, 403);
    const hrPhoto = await httpRequest({ port, reqPath: sintaIzin.json.permission.dokumen_url, token: tokHr });
    assert.equal(hrPhoto.statusCode, 200);

    // 3. Before approval: Auto-recap flags Sinta as Terlambat and Budi (no tap) as Sakit (Pending)
    const preRecap = await httpRequest({
      port,
      reqPath: `/api/mobile/hr/absensi/recap?start_date=${wibYesterday}&end_date=${wibToday}&outlet=${encodeURIComponent('KOV HERITAGE')}`,
      token: tokHr
    });
    assert.equal(preRecap.statusCode, 200);
    const sintaPre = preRecap.json.rows.find(r => r.employee_id === empSinta.id && r.tanggal === wibToday);
    const budiPre = preRecap.json.rows.find(r => r.employee_id === empBudi.id && r.tanggal === wibToday);
    assert.equal(sintaPre.status_masuk, 'Terlambat');
    assert.equal(sintaPre.izin_status, 'Pending');
    assert.equal(budiPre.status_masuk, 'Sakit (Pending)');

    // 4. RBAC checks on Mobile & Web: Karyawan & Operasional CANNOT review or change keterangan (403)
    const karReview = await httpRequest({
      port,
      method: 'POST',
      reqPath: `/api/mobile/hr/absensi/izin/${sintaIzin.json.permission.id}/review`,
      token: tokSinta,
      body: { action: 'approve' }
    });
    assert.equal(karReview.statusCode, 403);

    const karOverride = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/mobile/hr/absensi/keterangan',
      token: tokSinta,
      body: { employee_id: empSinta.id, tanggal: wibToday, keterangan: 'Tepat Waktu' }
    });
    assert.equal(karOverride.statusCode, 403);

    const opsSession = await loginWebSession(port, 'ops.kov', 'TestPass!123');
    const opsWebOverride = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/absensi/keterangan/override',
      cookie: opsSession.cookie,
      headers: { 'X-CSRF-Token': opsSession.csrf },
      body: { employee_id: empSinta.id, tanggal: wibToday, keterangan: 'Tepat Waktu' }
    });
    assert.equal(opsWebOverride.statusCode, 403);

    // 5. Connect SSE realtime listener before HR/Manager action
    const sseReceived = [];
    const sseReq = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/api/absensi/stream',
      headers: { Authorization: `Bearer ${tokHr}` }
    }, (res) => {
      res.on('data', (chunk) => {
        sseReceived.push(chunk.toString('utf8'));
      });
    });
    sseReq.end();
    await new Promise(r => setTimeout(r, 250));

    // HR approves Sinta's late request -> Auto-recap flips to Izin Terlambat
    const hrApprove = await httpRequest({
      port,
      method: 'POST',
      reqPath: `/api/mobile/hr/absensi/izin/${sintaIzin.json.permission.id}/review`,
      token: tokHr,
      body: { action: 'approve', catatan_reviewer: 'Acc HRD' }
    });
    assert.equal(hrApprove.statusCode, 200);
    assert.equal(hrApprove.json.permission.status, 'Disetujui');

    // Manager overrides Budi's remark on wibYesterday to Sakit
    const mgrOverride = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/mobile/hr/absensi/keterangan',
      token: tokMgr,
      body: { employee_id: empBudi.id, tanggal: wibYesterday, keterangan: 'Sakit', catatan: 'Surat dokter diverifikasi Manager' }
    });
    assert.equal(mgrOverride.statusCode, 200);

    await new Promise(r => setTimeout(r, 250));
    sseReq.destroy();
    const sseJoined = sseReceived.join('');
    assert.ok(sseJoined.includes('event: absensi_update'), 'Expected real-time SSE absensi_update event');

    // Verify per-employee & per-division filtering on Recap API
    const postRecapSinta = await httpRequest({
      port,
      reqPath: `/api/mobile/hr/absensi/recap?start_date=${wibYesterday}&end_date=${wibToday}&employee_id=${empSinta.id}&divisi=Bar`,
      token: tokMgr
    });
    assert.equal(postRecapSinta.statusCode, 200);
    assert.equal(postRecapSinta.json.rows.length, 1);
    assert.equal(postRecapSinta.json.rows[0].status_masuk, 'Izin Terlambat');
    assert.equal(postRecapSinta.json.rows[0].jam_masuk_aktual, '09:20:00');

    // 6. Web Recap Page, Multi-Dimensional Aggregations, Monthly Query & Export Excel/PDF via Manager web session
    const mgrSession = await loginWebSession(port, 'mgr.kov', 'TestPass!123');
    const adminAbsenPage = await httpRequest({
      port,
      reqPath: '/admin/absensi?preset=30d',
      cookie: mgrSession.cookie
    });
    assert.equal(adminAbsenPage.statusCode, 200);
    assert.ok(adminAbsenPage.text.includes('Per Karyawan'));
    assert.ok(adminAbsenPage.text.includes('Bulanan'));
    assert.ok(adminAbsenPage.text.includes('Validasi Selfie'));

    // 7. Native Selfie Attendance -> Connected to Attendance Recap & HR Validation
    const selfieSubmit = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/mobile/absen-selfie/submit',
      token: tokCandra,
      body: {
        nama_karyawan: 'Candra Selfie',
        status_absen: 'Check-In',
        latitude: -6.96875,
        longitude: 110.42598,
        accuracy_m: 12,
        foto_selfie: SAMPLE_PNG,
        catatan: 'Absen selfie pagi'
      }
    });
    assert.equal(selfieSubmit.statusCode, 200);
    assert.equal(selfieSubmit.json.log.validation_status, 'Pending');
    const selfieId = selfieSubmit.json.log.id;

    // Connected to recap & validation queue immediately
    const hrValQueue = await httpRequest({
      port,
      reqPath: `/api/mobile/hr/absensi/selfie-validation?start_date=${wibToday}&end_date=${wibToday}&employee_id=${empCandra.id}`,
      token: tokHr
    });
    assert.equal(hrValQueue.statusCode, 200);
    assert.ok(hrValQueue.json.logs.some(x => x.id === selfieId));

    const recapPendingSelfie = await httpRequest({
      port,
      reqPath: `/api/absensi/recap?start_date=${wibToday}&end_date=${wibToday}&employee_id=${empCandra.id}&merk=${encodeURIComponent('Selfie GPS')}`,
      cookie: mgrSession.cookie
    });
    assert.equal(recapPendingSelfie.statusCode, 200);
    assert.equal(recapPendingSelfie.json.rows[0].selfie_validation_status, 'Pending');
    assert.ok(recapPendingSelfie.json.rows[0].selfie_foto_url);

    // RBAC: karyawan cannot validate own selfie
    const karValBlocked = await httpRequest({
      port,
      method: 'POST',
      reqPath: `/api/mobile/hr/absensi/selfie/${selfieId}/validate`,
      token: tokCandra,
      body: { action: 'valid' }
    });
    assert.equal(karValBlocked.statusCode, 403);

    // HR approves selfie -> then Manager rejects it so recap marks Selfie Ditolak
    const hrValApprove = await httpRequest({
      port,
      method: 'POST',
      reqPath: `/api/mobile/hr/absensi/selfie/${selfieId}/validate`,
      token: tokHr,
      body: { action: 'valid', validation_note: 'Sesuai foto outlet' }
    });
    assert.equal(hrValApprove.statusCode, 200);
    assert.equal(hrValApprove.json.log.validation_status, 'Valid');

    const mgrRejectSelfie = await httpRequest({
      port,
      method: 'POST',
      reqPath: `/api/absensi/selfie/${selfieId}/validate`,
      cookie: mgrSession.cookie,
      headers: { 'X-CSRF-Token': mgrSession.csrf },
      body: { action: 'reject', validation_note: 'Foto buram tidak jelas' }
    });
    assert.equal(mgrRejectSelfie.statusCode, 200);
    assert.equal(mgrRejectSelfie.json.log.validation_status, 'Ditolak');

    const recapRejectedSelfie = await httpRequest({
      port,
      reqPath: `/api/absensi/recap?start_date=${wibToday}&end_date=${wibToday}&employee_id=${empCandra.id}`,
      cookie: mgrSession.cookie
    });
    assert.equal(recapRejectedSelfie.statusCode, 200);
    assert.equal(recapRejectedSelfie.json.rows[0].status_masuk, 'Selfie Ditolak');
    assert.equal(recapRejectedSelfie.json.rows[0].jam_masuk_aktual, '—');

    const monthRecapRes = await httpRequest({
      port,
      reqPath: `/api/absensi/recap?month=${encodeURIComponent(wibToday.slice(0, 7))}`,
      cookie: mgrSession.cookie
    });
    assert.equal(monthRecapRes.statusCode, 200);
    assert.ok(Array.isArray(monthRecapRes.json.aggregations?.by_employee));
    assert.ok(Array.isArray(monthRecapRes.json.aggregations?.by_outlet));
    assert.ok(Array.isArray(monthRecapRes.json.aggregations?.by_division));
    assert.ok(Array.isArray(monthRecapRes.json.aggregations?.by_week));
    assert.ok(Array.isArray(monthRecapRes.json.aggregations?.by_month));

    const xlRes = await httpRequest({
      port,
      reqPath: `/api/absensi/export/excel?outlet=${encodeURIComponent('KOV HERITAGE')}&start_date=${wibYesterday}&end_date=${wibToday}`,
      cookie: mgrSession.cookie
    });
    assert.equal(xlRes.statusCode, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlRes.buffer);
    assert.ok(wb.getWorksheet('Rekap Absensi'), 'Expected Rekap Absensi sheet');
    assert.ok(wb.getWorksheet('Pengajuan Ijin'), 'Expected Pengajuan Ijin sheet');
    assert.ok(wb.getWorksheet('Rekap Per Outlet'), 'Expected Rekap Per Outlet sheet');
    assert.ok(wb.getWorksheet('Ringkasan Per Karyawan'), 'Expected Ringkasan Per Karyawan sheet');
    assert.ok(wb.getWorksheet('Per Divisi & Periode'), 'Expected Per Divisi & Periode sheet');

    const pdfRes = await httpRequest({
      port,
      reqPath: `/api/absensi/export/pdf?outlet=${encodeURIComponent('KOV HERITAGE')}&view_mode=employee&start_date=${wibYesterday}&end_date=${wibToday}`,
      cookie: mgrSession.cookie
    });
    assert.equal(pdfRes.statusCode, 200);
    assert.ok(String(pdfRes.headers['content-type'] || '').includes('application/pdf'));
    assert.equal(pdfRes.buffer.subarray(0, 5).toString('ascii'), '%PDF-');

    sqlite.close();
  } finally {
    await new Promise((resolve) => {
      serverProc.once('exit', resolve);
      serverProc.kill('SIGTERM');
      setTimeout(resolve, 1000);
    });
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
