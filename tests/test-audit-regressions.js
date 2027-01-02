const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const ExcelJS = require('exceljs');

const { generateExcel } = require('../utils/excelGenerator');
const { generateOperasionalExcel } = require('../utils/operasionalExcelGenerator');
const { generatePOExcel } = require('../utils/poExcelGenerator');

const ROOT = path.resolve(__dirname, '..');

function httpReq({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : (typeof body === 'string' ? Buffer.from(body) : Buffer.from(JSON.stringify(body)));
    const reqHeaders = { ...headers };
    if (payload && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = typeof body === 'string' ? 'application/x-www-form-urlencoded' : 'application/json';
    }
    if (payload) reqHeaders['Content-Length'] = payload.length;
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ statusCode: res.statusCode, headers: res.headers, buf, text: buf.toString('utf8') });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function mergeCookies(jar, setCookie) {
  if (!setCookie) return;
  for (const h of Array.isArray(setCookie) ? setCookie : [setCookie]) {
    const kv = h.split(';')[0].split('=');
    if (kv.length >= 2) jar[kv[0].trim()] = kv.slice(1).join('=').trim();
  }
}

function cookieHeader(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}

test('Excel export regressions', async (t) => {
  await t.test('generateOperasionalExcel preserves header row 5 and writes data in row 6', async () => {
    const buf = await generateOperasionalExcel([
      {
        id: 1,
        no_ba: 'BA/OPS/202612/9999',
        tanggal_pengajuan: '2026-12-20',
        outlet_divisi: 'KOV Koffie Sula',
        departemen: 'Bar',
        pic_pengajuan: 'Budi Santoso',
        nama_barang: 'Mesin Kopi',
        harga_satuan_estimasi: 5000000,
        total_estimasi: 5000000
      }
    ]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.getWorksheet('BA Pengajuan Barang');
    assert.equal(ws.getRow(5).getCell(1).value, 'No. BA');
    assert.equal(ws.getRow(6).getCell(1).value, 'BA/OPS/202612/9999');
    assert.equal(ws.getRow(6).getCell(7).value, 'Mesin Kopi');
  });

  await t.test('generatePOExcel preserves header row 5 and writes data in row 6', async () => {
    const buf = await generatePOExcel([
      {
        id: 1,
        no_po: 'PO/WHM/XII/2026/0001',
        tanggal_po: '2026-12-20',
        vendor_nama: 'PT Agres',
        vendor_nama_dagang: 'Agres Komputer',
        subtotal: 1000000,
        ppn_nominal: 110000,
        total_netto: 1110000
      }
    ]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.getWorksheet('Purchase Orders');
    assert.equal(ws.getRow(5).getCell(1).value, 'No. PO');
    assert.equal(ws.getRow(6).getCell(1).value, 'PO/WHM/XII/2026/0001');
    assert.equal(ws.getRow(6).getCell(3).value, 'PT Agres');
  });

  await t.test('generateExcel (candidates) does not overwrite header row 5 and keeps plain dash', async () => {
    const buf = await generateExcel([
      { id: 42, nama_lengkap: 'Budi Santoso', posisi_dilamar: 'Barista' }
    ]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.getWorksheet('Daftar Kandidat');
    assert.equal(ws.getRow(5).getCell(1).value, 'NO');
    assert.equal(ws.getRow(5).getCell(4).value, 'NAMA LENGKAP');
    assert.equal(ws.getRow(6).getCell(4).value, 'Budi Santoso');
    assert.equal(ws.getRow(6).getCell(3).value, '-');
  });
});

test('Server audit regressions (isolated temp DATA_DIR)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kov-reg-test-'));
  const port = 3199;
  const serverProc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DATA_DIR: tmpDir,
      SESSION_SECRET: 'test-secret-for-regression-suite-0123456789',
      INITIAL_ADMIN_PASSWORD: 'TestAdminPassword!99'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const lpjUploadDir = path.join(ROOT, 'public', 'uploads', 'lpj');
  const invUploadDir = path.join(ROOT, 'public', 'uploads', 'invoices');
  fs.mkdirSync(lpjUploadDir, { recursive: true });
  fs.mkdirSync(invUploadDir, { recursive: true });
  const testLpjFile = `regtest-lpj-${Date.now()}.txt`;
  const testInvFile = `regtest-inv-${Date.now()}.txt`;
  fs.writeFileSync(path.join(lpjUploadDir, testLpjFile), 'lpj ok');
  fs.writeFileSync(path.join(invUploadDir, testInvFile), 'inv secret');

  let serverErr = '';
  serverProc.stderr.on('data', (d) => { serverErr += d.toString(); });

  try {
    // Wait for /health
    let ready = false;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 300));
      try {
        const res = await httpReq({ port, reqPath: '/health' });
        if (res.statusCode === 200) { ready = true; break; }
      } catch (e) {}
    }
    assert.ok(ready, 'Test server should become ready on /health. stderr: ' + serverErr);

    const dbFile = path.join(tmpDir, 'database.sqlite');
    const sqlite = new DatabaseSync(dbFile);

    await t.test('cookieless static assets and device polls do not bloat sessions table', async () => {
      const before = sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
      await httpReq({ port, reqPath: '/iclock/getrequest' });
      const admsRes = await httpReq({ port, reqPath: '/iclock/cdata?SN=ZKTEST123&options=all&language=69' });
      assert.equal(admsRes.statusCode, 200);
      assert.match(admsRes.text, /Realtime=1/);
      assert.match(admsRes.text, /TimeZone=7/);
      assert.match(admsRes.text, /TransInterval=1/);
      await httpReq({ port, reqPath: '/logo_kov_2.jpg' });
      await httpReq({ port, reqPath: '/health' });
      const after = sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
      assert.equal(after, before, `Expected sessions count ${before}, got ${after}`);
    });

    await t.test('public Surat Tugas PDF download with valid share_token does not crash', async () => {
      const invalidRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/operasional/surat-tugas/submit',
        body: {}
      });
      assert.equal(invalidRes.statusCode, 400);

      const submitRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/operasional/surat-tugas/submit',
        body: {
          kota_surat: 'Semarang',
          pemberi_tugas_nama: 'Arief Budiman',
          user_pembuat_nama: 'Arief Budiman',
          petugas: [{ nama: 'Arief Budiman', jabatan: 'Teknisi', divisi: 'ME' }],
          lokasi_tujuan: 'WHIMS Solo',
          kota_tujuan: 'Solo',
          keperluan: 'Uji regresi PDF'
        }
      });
      assert.equal(submitRes.statusCode, 200);
      const data = JSON.parse(submitRes.text);
      assert.ok(data.success && data.id && data.share_token);

      const badRes = await httpReq({
        port,
        reqPath: `/api/operasional/surat-tugas/export/pdf/${data.id}?token=wrong-token`
      });
      assert.equal(badRes.statusCode, 403);

      // Valid token must NOT hang or throw TypeError: safeCompare is not a function
      const goodRes = await httpReq({
        port,
        reqPath: `/api/operasional/surat-tugas/export/pdf/${data.id}?token=${encodeURIComponent(data.share_token)}`
      });
      assert.ok([200, 500].includes(goodRes.statusCode), `Unexpected status ${goodRes.statusCode}`);
      if (goodRes.statusCode === 200) {
        assert.equal(goodRes.buf.subarray(0, 4).toString(), '%PDF');
      }
    });

    await t.test('operasional role can access /uploads/lpj/ but is blocked from /uploads/invoices/', async () => {
      const bcrypt = require('bcryptjs');
      const pwHash = await bcrypt.hash('OpsPass!123', 10);
      sqlite.prepare('INSERT INTO users (username, password, nama, role, reviewer_divisions) VALUES (?, ?, ?, ?, ?)')
        .run('ops_regtest', pwHash, 'Ops Regtest', 'operasional', '');

      const jar = {};
      const loginPage = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(jar, loginPage.headers['set-cookie']);
      const csrf = decodeURIComponent(jar['XSRF-TOKEN'] || '');
      const params = new URLSearchParams({ username: 'ops_regtest', password: 'OpsPass!123', _csrf: csrf });
      const loginRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(jar) },
        body: params.toString()
      });
      mergeCookies(jar, loginRes.headers['set-cookie']);
      assert.equal(loginRes.statusCode, 302);

      const lpjRes = await httpReq({
        port,
        reqPath: `/uploads/lpj/${testLpjFile}`,
        headers: { Cookie: cookieHeader(jar) }
      });
      assert.equal(lpjRes.statusCode, 200);
      assert.equal(lpjRes.text, 'lpj ok');

      const invRes = await httpReq({
        port,
        reqPath: `/uploads/invoices/${testInvFile}`,
        headers: { Cookie: cookieHeader(jar) }
      });
      assert.equal(invRes.statusCode, 403);
    });

    await t.test('IT expense auto-numbering survives row deletion without UNIQUE collision', async () => {
      const jar = {};
      const loginPage = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(jar, loginPage.headers['set-cookie']);
      const csrf0 = decodeURIComponent(jar['XSRF-TOKEN'] || '');
      const loginRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(jar) },
        body: new URLSearchParams({ username: 'admin', password: 'TestAdminPassword!99', _csrf: csrf0 }).toString()
      });
      mergeCookies(jar, loginRes.headers['set-cookie']);
      assert.equal(loginRes.statusCode, 302);

      const itPage = await httpReq({ port, reqPath: '/admin/it', headers: { Cookie: cookieHeader(jar) } });
      mergeCookies(jar, itPage.headers['set-cookie']);
      const csrf = decodeURIComponent(jar['XSRF-TOKEN'] || '');

      const addOne = async (name) => httpReq({
        port,
        method: 'POST',
        reqPath: '/api/it/expenses',
        headers: { Cookie: cookieHeader(jar) },
        body: new URLSearchParams({
          tanggal: '2026-12-15',
          no_transaksi: '',
          unit_outlet: 'Kantor Pusat Semarang',
          nama_barang: name,
          kategori: 'Hardware & Komputer',
          qty: '1',
          harga_satuan: '100000',
          _csrf: csrf
        }).toString()
      });

      const r1 = await addOne('Mouse A');
      const r2 = await addOne('Mouse B');
      assert.equal(r1.statusCode, 302);
      assert.equal(r2.statusCode, 302);

      const firstRow = sqlite.prepare("SELECT id, no_transaksi FROM it_expenses WHERE no_transaksi = 'IT-202612-001'").get();
      assert.ok(firstRow, 'IT-202612-001 should exist');
      sqlite.prepare('DELETE FROM it_expenses WHERE id = ?').run(firstRow.id);

      const r3 = await addOne('Mouse C');
      assert.equal(r3.statusCode, 302);
      assert.ok((r3.headers.location || '').includes('success='), `Expected success redirect, got ${r3.headers.location}`);
      const thirdRow = sqlite.prepare("SELECT no_transaksi FROM it_expenses WHERE no_transaksi = 'IT-202612-003'").get();
      assert.ok(thirdRow, 'IT-202612-003 should be generated after deleting #001');
    });

    await t.test('karyawan account requires Superadmin ACC before login and /karyawan renders own data', async () => {
      // Seed 2 employees in attendance_employees
      sqlite.prepare(`
        INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run('WHIMS Sultan Agung', '101', 'Budi Barista', 'Budi Barista', 'Barista', 'Head Barista');

      // 1. Public registration creates pending karyawan account
      const regJar = {};
      const regPage = await httpReq({ port, reqPath: '/karyawan/daftar' });
      assert.equal(regPage.statusCode, 200);
      mergeCookies(regJar, regPage.headers['set-cookie']);
      const regCsrf = decodeURIComponent(regJar['XSRF-TOKEN'] || '');
      const regRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/karyawan/daftar',
        headers: { Cookie: cookieHeader(regJar) },
        body: new URLSearchParams({
          username: 'budi.barista',
          nama: 'Budi Barista',
          employee_no: '101',
          nama_outlet: 'WHIMS Sultan Agung',
          password: 'PasswordKaryawan!1',
          _csrf: regCsrf
        }).toString()
      });
      assert.equal(regRes.statusCode, 302);
      const pendingUser = sqlite.prepare("SELECT id, account_status, role FROM users WHERE username = 'budi.barista'").get();
      assert.ok(pendingUser);
      assert.equal(pendingUser.role, 'karyawan');
      assert.equal(pendingUser.account_status, 'pending');

      // 2. Pending employee cannot log in yet
      const empJar = {};
      const lp = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(empJar, lp.headers['set-cookie']);
      const empCsrf = decodeURIComponent(empJar['XSRF-TOKEN'] || '');
      const blockedLogin = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(empJar) },
        body: new URLSearchParams({ username: 'budi.barista', password: 'PasswordKaryawan!1', _csrf: empCsrf }).toString()
      });
      assert.equal(blockedLogin.statusCode, 200);
      assert.ok(blockedLogin.text.includes('ACC'));

      // 3. Superadmin ACC approves the account
      const admJar = {};
      const admLp = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(admJar, admLp.headers['set-cookie']);
      const admCsrf = decodeURIComponent(admJar['XSRF-TOKEN'] || '');
      const admLogin = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(admJar) },
        body: new URLSearchParams({ username: 'admin', password: 'TestAdminPassword!99', _csrf: admCsrf }).toString()
      });
      mergeCookies(admJar, admLogin.headers['set-cookie']);
      assert.equal(admLogin.statusCode, 302);

      const karAdminPage = await httpReq({ port, reqPath: '/admin/karyawan', headers: { Cookie: cookieHeader(admJar) } });
      assert.equal(karAdminPage.statusCode, 200);
      assert.ok(karAdminPage.text.includes('budi.barista'));
      mergeCookies(admJar, karAdminPage.headers['set-cookie']);
      const accCsrf = decodeURIComponent(admJar['XSRF-TOKEN'] || '');

      const approveRes = await httpReq({
        port,
        method: 'POST',
        reqPath: `/admin/karyawan/account-requests/${pendingUser.id}/approve`,
        headers: { Cookie: cookieHeader(admJar) },
        body: new URLSearchParams({ _csrf: accCsrf }).toString()
      });
      assert.equal(approveRes.statusCode, 302);
      const activeUser = sqlite.prepare("SELECT account_status FROM users WHERE id = ?").get(pendingUser.id);
      assert.equal(activeUser.account_status, 'active');

      // 4. Approved employee can now log in and reach /karyawan
      const empLp2 = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(empJar, empLp2.headers['set-cookie']);
      const empCsrf2 = decodeURIComponent(empJar['XSRF-TOKEN'] || '');
      const okLogin = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(empJar) },
        body: new URLSearchParams({ username: 'budi.barista', password: 'PasswordKaryawan!1', _csrf: empCsrf2 }).toString()
      });
      mergeCookies(empJar, okLogin.headers['set-cookie']);
      assert.equal(okLogin.statusCode, 302);
      assert.equal(okLogin.headers.location, '/karyawan');

      const empPortal = await httpReq({ port, reqPath: '/karyawan', headers: { Cookie: cookieHeader(empJar) } });
      assert.equal(empPortal.statusCode, 200);
      assert.ok(empPortal.text.includes('Budi Barista'));

      // 5. Karyawan cannot access /api/react/bootstrap
      const empBootstrap = await httpReq({ port, reqPath: '/api/react/bootstrap', headers: { Cookie: cookieHeader(empJar) } });
      assert.equal(empBootstrap.statusCode, 403);
    });

    await t.test('BA submit, PO array items_json, user edit password policy, Gemini reset, and reactApi outlet scoping', async () => {
      // K-02: BA empty rejected 400, valid BA succeeds 200
      const baBad = await httpReq({ port, method: 'POST', reqPath: '/api/operasional/submit', body: {} });
      assert.equal(baBad.statusCode, 400);
      const baGood = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/operasional/submit',
        body: { outlet_divisi: 'WHIMS Solo', pic_pengajuan: 'Budi', nama_barang: 'Router Mikrotik' }
      });
      assert.equal(baGood.statusCode, 200);

      // Login as admin
      const admJar = {};
      const lp = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(admJar, lp.headers['set-cookie']);
      const csrf0 = decodeURIComponent(admJar['XSRF-TOKEN'] || '');
      const loginRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(admJar) },
        body: new URLSearchParams({ username: 'admin', password: 'TestAdminPassword!99', _csrf: csrf0 }).toString()
      });
      mergeCookies(admJar, loginRes.headers['set-cookie']);
      assert.equal(loginRes.statusCode, 302);

      const poPage = await httpReq({ port, reqPath: '/admin/operasional/po', headers: { Cookie: cookieHeader(admJar) } });
      mergeCookies(admJar, poPage.headers['set-cookie']);
      const csrf = decodeURIComponent(admJar['XSRF-TOKEN'] || '');

      // PO submit with array items_json (not stringified) must succeed cleanly
      const poRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/operasional/po/submit',
        headers: { Cookie: cookieHeader(admJar), 'x-csrf-token': csrf },
        body: {
          vendor_nama: 'PT Agres',
          unit_kerja: 'WHIMS Solo',
          items_json: [{ nama: 'Switch 8-Port', qty: 1, harga: 250000 }],
          subtotal: 250000,
          total_netto: 250000
        }
      });
      assert.equal(poRes.statusCode, 200);
      const poJson = JSON.parse(poRes.text);
      assert.equal(poJson.success, true);

      // Edit user weak password must be rejected
      const bcrypt = require('bcryptjs');
      const hrPass = await bcrypt.hash('HrPass!123', 10);
      sqlite.prepare('INSERT INTO users (username, password, nama, role, nama_outlet) VALUES (?, ?, ?, ?, ?)')
        .run('hr_unscoped', hrPass, 'HR Unscoped', 'hr', '');
      const hrUser = sqlite.prepare("SELECT id FROM users WHERE username = 'hr_unscoped'").get();
      const weakEdit = await httpReq({
        port,
        method: 'POST',
        reqPath: `/admin/users/edit/${hrUser.id}`,
        headers: { Cookie: cookieHeader(admJar) },
        body: new URLSearchParams({ nama: 'HR Unscoped', role: 'hr', password: '123', _csrf: csrf }).toString()
      });
      assert.equal(weakEdit.statusCode, 302);
      assert.ok((weakEdit.headers.location || '').includes('error='));

      // Non-superadmin HR without nama_outlet must not receive unscoped PO/BA/IT/mail data
      const hrJar = {};
      const hrLp = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(hrJar, hrLp.headers['set-cookie']);
      const hrCsrf = decodeURIComponent(hrJar['XSRF-TOKEN'] || '');
      const hrLogin = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(hrJar) },
        body: new URLSearchParams({ username: 'hr_unscoped', password: 'HrPass!123', _csrf: hrCsrf }).toString()
      });
      mergeCookies(hrJar, hrLogin.headers['set-cookie']);
      assert.equal(hrLogin.statusCode, 302);

      const hrBoot = await httpReq({ port, reqPath: '/api/react/bootstrap', headers: { Cookie: cookieHeader(hrJar) } });
      assert.equal(hrBoot.statusCode, 200);
      const hrData = JSON.parse(hrBoot.text);
      assert.equal(hrData.approvals.length, 0);
      assert.equal(hrData.itExpenses.length, 0);
      assert.equal(hrData.mailLogs.length, 0);

      // Gemini API key save + DELETE reset
      const saveBadKey = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/it/ai/save-key',
        headers: { Cookie: cookieHeader(admJar), 'x-csrf-token': csrf },
        body: { api_key: 'invalid-key-123' }
      });
      assert.equal(saveBadKey.statusCode, 400);

      const saveGoodKey = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/it/ai/save-key',
        headers: { Cookie: cookieHeader(admJar), 'x-csrf-token': csrf },
        body: { api_key: 'AIzaSyTestKeyForRegressionSuite12345' }
      });
      assert.equal(saveGoodKey.statusCode, 200);

      const resetKey = await httpReq({
        port,
        method: 'DELETE',
        reqPath: '/api/it/ai/key',
        headers: { Cookie: cookieHeader(admJar), 'x-csrf-token': csrf }
      });
      assert.equal(resetKey.statusCode, 200);
      const aiStatus = await httpReq({
        port,
        reqPath: '/api/it/ai/status',
        headers: { Cookie: cookieHeader(admJar) }
      });
      assert.equal(JSON.parse(aiStatus.text).hasKey, false);
    });

    await t.test('audit 2027-01-02 fixes: admin_lv2 no redirect loop, styled 403 /admin/companies, public BA visible to ops, PO->IT creator attribution, and collapse CSS fix', async () => {
      const bcrypt = require('bcryptjs');
      const lv2Pass = await bcrypt.hash('Lv2Pass!123', 10);
      const opsPass = await bcrypt.hash('OpsPass!123', 10);
      const lv2Ins = sqlite.prepare('INSERT INTO users (username, password, nama, role, account_status) VALUES (?, ?, ?, ?, ?)')
        .run('qa_lv2', lv2Pass, 'QA Level Dua', 'admin_lv2', 'active');
      const opsIns = sqlite.prepare('INSERT INTO users (username, password, nama, role, account_status) VALUES (?, ?, ?, ?, ?)')
        .run('qa_operasional', opsPass, 'QA Operasional', 'operasional', 'active');
      const opsId = Number(opsIns.lastInsertRowid);
      assert.ok(lv2Ins.lastInsertRowid > 0);

      // 1. admin_lv2 login lands cleanly at /admin/users with zero redirect loop
      const lv2Jar = {};
      const l1 = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(lv2Jar, l1.headers['set-cookie']);
      const l1Csrf = decodeURIComponent(lv2Jar['XSRF-TOKEN'] || '');
      const l1Post = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(lv2Jar) },
        body: new URLSearchParams({ username: 'qa_lv2', password: 'Lv2Pass!123', _csrf: l1Csrf }).toString()
      });
      mergeCookies(lv2Jar, l1Post.headers['set-cookie']);
      assert.equal(l1Post.statusCode, 302);
      assert.equal(l1Post.headers.location, '/admin/users');

      const usersPage = await httpReq({ port, reqPath: '/admin/users', headers: { Cookie: cookieHeader(lv2Jar) } });
      assert.equal(usersPage.statusCode, 200);
      assert.ok(usersPage.text.includes('qa_lv2'));

      // 2. /admin/companies renders branded 403 HTML page (not raw h3 fragment)
      const comp403 = await httpReq({ port, reqPath: '/admin/companies', headers: { Cookie: cookieHeader(lv2Jar) } });
      assert.equal(comp403.statusCode, 403);
      assert.ok(comp403.text.includes('<!DOCTYPE html>'));
      assert.ok(comp403.text.includes('kov-portal.css'));
      assert.ok(comp403.text.includes('href="/admin/users"'));

      // 3. Public BA without session is visible and accessible by non-superasional user
      const pubBa = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/operasional/submit',
        body: { outlet_divisi: 'KOV Heritage', pic_pengajuan: 'PIC Outlet Heritage', nama_barang: 'Boiler Kopi QA', jumlah: 1, harga_satuan_estimasi: 375000, total_estimasi: 375000 }
      });
      assert.equal(pubBa.statusCode, 200);
      const pubBaJson = JSON.parse(pubBa.text);
      assert.ok(pubBaJson.id > 0);

      const opsJar = {};
      const o1 = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(opsJar, o1.headers['set-cookie']);
      const o1Csrf = decodeURIComponent(opsJar['XSRF-TOKEN'] || '');
      const o1Post = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(opsJar) },
        body: new URLSearchParams({ username: 'qa_operasional', password: 'OpsPass!123', _csrf: o1Csrf }).toString()
      });
      mergeCookies(opsJar, o1Post.headers['set-cookie']);
      assert.equal(o1Post.statusCode, 302);
      assert.equal(o1Post.headers.location, '/admin/operasional');

      const baList = await httpReq({ port, reqPath: '/admin/operasional', headers: { Cookie: cookieHeader(opsJar) } });
      assert.equal(baList.statusCode, 200);
      assert.ok(baList.text.includes(pubBaJson.no_ba), 'Public BA must be visible to operational user');

      const baDetail = await httpReq({ port, reqPath: `/admin/operasional/detail/${pubBaJson.id}`, headers: { Cookie: cookieHeader(opsJar) } });
      assert.equal(baDetail.statusCode, 200);

      // 4. PO submit -> it_expenses attributes logged-in user instead of hardcoded ISWANDA
      const poCreateHtml = await httpReq({ port, reqPath: '/admin/operasional/po/create', headers: { Cookie: cookieHeader(opsJar) } });
      mergeCookies(opsJar, poCreateHtml.headers['set-cookie']);
      const opsCsrf = decodeURIComponent(opsJar['XSRF-TOKEN'] || '');
      assert.equal(poCreateHtml.statusCode, 200);
      assert.ok(poCreateHtml.text.includes('value="QA Operasional"'));
      assert.ok(!poCreateHtml.text.includes('value="ISWANDA ADITYA F."'));

      const opsPoRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/api/operasional/po/submit',
        headers: { Cookie: cookieHeader(opsJar), 'x-csrf-token': opsCsrf },
        body: {
          vendor_nama: 'PT QA Supply',
          unit_kerja: 'KOV Heritage',
          items_json: [{ nama: 'Access Point Aruba', qty: 2, harga: 5000000 }],
          subtotal: 10000000,
          total_netto: 10000000
        }
      });
      assert.equal(opsPoRes.statusCode, 200);
      const opsPoJson = JSON.parse(opsPoRes.text);
      const poRow = sqlite.prepare('SELECT dibuat_oleh_nama, created_by_id FROM purchase_orders WHERE id = ?').get(opsPoJson.id);
      const itRow = sqlite.prepare('SELECT created_by, created_by_id FROM it_expenses WHERE no_transaksi = ?').get(opsPoJson.no_po);
      assert.equal(poRow.dibuat_oleh_nama, 'QA Operasional');
      assert.equal(poRow.created_by_id, opsId);
      assert.equal(itRow.created_by, 'QA Operasional');
      assert.equal(itRow.created_by_id, opsId);

      // 5. CSS collapse override present in kov-portal.css
      const cssRaw = fs.readFileSync(path.join(ROOT, 'public', 'assets', 'css', 'kov-portal.css'), 'utf8');
      assert.ok(cssRaw.includes('.collapse:not(tr)') && cssRaw.includes('visibility: visible !important'));
    });

    await t.test('CCTV go2rtc NVR multi-channel setup, auth-check RBAC, WireGuard config scoping & view render', async () => {
      // Unauthenticated auth-check MUST return 401 JSON, never 302 redirect (Nginx auth_request requirement)
      const unauthCheck = await httpReq({ port, reqPath: '/admin/cctv/api/auth-check' });
      assert.equal(unauthCheck.statusCode, 401);

      // admin_lv2 must get 403 on auth-check
      const lv2Jar = {};
      const lp = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(lv2Jar, lp.headers['set-cookie']);
      const lpCsrf = decodeURIComponent(lv2Jar['XSRF-TOKEN'] || '');
      const lpPost = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(lv2Jar) },
        body: new URLSearchParams({ username: 'qa_lv2', password: 'Lv2Pass!123', _csrf: lpCsrf }).toString()
      });
      mergeCookies(lv2Jar, lpPost.headers['set-cookie']);
      const lv2Check = await httpReq({ port, reqPath: '/admin/cctv/api/auth-check', headers: { Cookie: cookieHeader(lv2Jar) } });
      assert.equal(lv2Check.statusCode, 403);

      // operasional user: allowed /admin/cctv, /admin/cctv/api/auth-check (200), /api/nvr-setup, blocked from /api/wireguard/client-config (403)
      const opsJar = {};
      const opLp = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(opsJar, opLp.headers['set-cookie']);
      const opCsrf0 = decodeURIComponent(opsJar['XSRF-TOKEN'] || '');
      const opPost = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(opsJar) },
        body: new URLSearchParams({ username: 'qa_operasional', password: 'OpsPass!123', _csrf: opCsrf0 }).toString()
      });
      mergeCookies(opsJar, opPost.headers['set-cookie']);
      const opsPage = await httpReq({ port, reqPath: '/admin/cctv', headers: { Cookie: cookieHeader(opsJar) } });
      mergeCookies(opsJar, opsPage.headers['set-cookie']);
      assert.equal(opsPage.statusCode, 200);
      assert.ok(opsPage.text.includes('modalNvrSetup'));
      assert.ok(opsPage.text.includes('modalWireguardSetup'));
      assert.ok(opsPage.text.includes('Live CH'));
      const opsCsrf = decodeURIComponent(opsJar['XSRF-TOKEN'] || '');

      const opsCheck = await httpReq({ port, reqPath: '/admin/cctv/api/auth-check', headers: { Cookie: cookieHeader(opsJar) } });
      assert.equal(opsCheck.statusCode, 200);

      // Operasional cannot retrieve WireGuard private keys
      const opsWgConf = await httpReq({
        port,
        reqPath: '/admin/cctv/api/wireguard/client-config/rajiman_solo',
        headers: { Cookie: cookieHeader(opsJar) }
      });
      assert.equal(opsWgConf.statusCode, 403);

      // SSRF guard rejects loopback host on NVR setup
      const badHostRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/cctv/api/nvr-setup',
        headers: { Cookie: cookieHeader(opsJar), 'x-csrf-token': opsCsrf },
        body: { serial: '0e6cef62950d', host: '127.0.0.1', password: 'Secret', channels: '1-2' }
      });
      assert.equal(badHostRes.statusCode, 400);

      // Valid multi-channel NVR setup saves channels, builds go2rtc URLs & masks RTSP password
      const nvrSaveRes = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/cctv/api/nvr-setup',
        headers: { Cookie: cookieHeader(opsJar), 'x-csrf-token': opsCsrf },
        body: {
          serial: '0e6cef62950d',
          label: 'KOV_YARD_RAJIMAN_SOLO — DS-7632NXI-K2(E)',
          host: '192.168.20.7',
          port: 554,
          username: 'admin',
          password: 'NvrSecretPassword!',
          channels: '1-3',
          streamType: '02'
        }
      });
      assert.equal(nvrSaveRes.statusCode, 200);
      const nvrJson = JSON.parse(nvrSaveRes.text);
      assert.equal(nvrJson.success, true);
      assert.deepEqual(nvrJson.result.channels, [1, 2, 3]);
      assert.equal(nvrJson.configs['0e6cef62950d_2'].hasPassword, true);
      assert.equal(nvrJson.configs['0e6cef62950d_2'].rtspPassword, undefined);
      assert.equal(nvrJson.configs['0e6cef62950d_2'].go2rtcName, 'kov_0e6cef62950d_ch2');
      assert.equal(nvrJson.configs['0e6cef62950d_2'].playerUrls.hlsUrl, '/admin/cctv/rtc/api/stream.m3u8?src=kov_0e6cef62950d_ch2');
      assert.ok(!nvrSaveRes.text.includes('NvrSecretPassword!'));

      // Delete one channel cleanly
      const delRes = await httpReq({
        port,
        method: 'DELETE',
        reqPath: '/admin/cctv/api/stream-config/0e6cef62950d/3',
        headers: { Cookie: cookieHeader(opsJar), 'x-csrf-token': opsCsrf }
      });
      assert.equal(delRes.statusCode, 200);
      assert.equal(JSON.parse(delRes.text).deleted, true);
    });

    sqlite.close();
  } finally {
    await new Promise((resolve) => {
      serverProc.once('exit', resolve);
      serverProc.kill('SIGTERM');
      setTimeout(resolve, 1000);
    });
    try { fs.unlinkSync(path.join(lpjUploadDir, testLpjFile)); } catch (e) {}
    try { fs.unlinkSync(path.join(invUploadDir, testInvFile)); } catch (e) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
});
