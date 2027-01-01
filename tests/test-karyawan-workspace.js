const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');

const {
  parseAttendAppNameMeta,
  cleanEvalKehadiranText,
  cleanBonusCellSummary,
  buildKaryawanWorkspaceData,
  getEmployeeDetailPayload
} = require('../services/karyawanWorkspaceService');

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
        resolve({ statusCode: res.statusCode, headers: res.headers, text: buf.toString('utf8') });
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

test('karyawanWorkspaceService unit normalization', async (t) => {
  await t.test('parses raw AttendApp breadcrumb names cleanly', () => {
    const parsed = parseAttendAppNameMeta('ARVAN (ARVAN) Kitchen | KOV HERITAGE ARVAN Kitchen | KH');
    assert.equal(parsed.nama, 'ARVAN (ARVAN)');
    assert.equal(parsed.outlet, 'KOV HERITAGE');
    assert.equal(parsed.divisi, 'Kitchen');
  });

  await t.test('strips edit suffix and formats evaluation discipline text', () => {
    const ev = cleanEvalKehadiranText('UnpaidLeave = 1 01-01-2027 edit');
    assert.equal(ev.hasIssue, true);
    assert.equal(ev.ulCount, 1);
    assert.equal(ev.summaryLabel, 'UL 1 hari');
    assert.equal(ev.cleanText.includes('edit'), false);
  });

  await t.test('summarizes long bonus indisciplinary text into concise pills', () => {
    const bn = cleanBonusCellSummary('Indisipliner Lebih dari 2 kali Terlambat = 2 19-12-2026 1 menit UnpaidLeave = 10 02-12-2026');
    assert.equal(bn.isEligible, false);
    assert.equal(bn.badge, 'Tdk Layak');
    assert.equal(bn.summary, 'Telat 2x · Unpaid Leave 10 hr');
  });

  await t.test('excludes Perusahaan 1 dummy, separates R resigns, cleans schedules & sentinels', () => {
    const ws = buildKaryawanWorkspaceData({
      employees: [
        { id: 1, attendapp_id: 10, employee_no: '12', nama_resmi: 'SINTA DWI S (SINTA)', nama_outlet: 'KOV HERITAGE', divisi: 'Bar', no_hp: '', email: '', nik: '-', no_rekening: '-' },
        { id: 2, attendapp_id: 43, employee_no: 'R', nama_resmi: 'ANDHIKA WRP (ANDHIKA)', nama_outlet: 'KOV HERITAGE', divisi: 'Kitchen', no_hp: '-', nik: '-' },
        { id: 3, attendapp_id: 99, employee_no: '1', nama_resmi: 'Karyawan 1 (Karyawan1)', nama_outlet: 'Perusahaan 1', divisi: 'Divisi 1' }
      ],
      employeeAccounts: [
        { id: 50, username: 'andhika.old', nama: 'ANDHIKA WRP', role: 'karyawan', account_status: 'active', employee_id: 2, employee_no: 'R', nama_outlet: 'KOV HERITAGE' }
      ],
      dbSchedules: [
        { id: 1, employee_id: null, employee_name_raw: 'SINTA Bar KOV HERITAGE', nama_outlet: '', periode_label: '28 senin - 3 minggu', senin: '-', selasa: '-' },
        { id: 2, employee_id: 1, nama_outlet: 'KOV HERITAGE', periode_label: '28 senin - 3 minggu', senin: '-', selasa: '-' },
        { id: 10, employee_id: 1, nama_outlet: 'KOV HERITAGE', periode_label: '28 senin - 3 minggu', senin: 'M M-Morning Saving...', selasa: 'OFF OFF Saving...', rabu: 'Pilih Pilih Saving...', kamis: 'MN MN-Midnight Saving...', jumat: 'Evening', sabtu: 'Evening', minggu: 'Morning' },
        { id: 11, employee_id: 3, nama_outlet: 'Perusahaan 1', periode_label: '28 senin - 3 minggu', senin: 'Morning' }
      ],
      workingHours: [
        { nama_outlet: 'KOV HERITAGE', nama_jadwal: 'Morning', kode: 'M', jam_masuk: '07:00', jam_keluar: '16:00', terkait_dengan: 'KOV HERITAGE->Bar' },
        { nama_outlet: 'Perusahaan 1', nama_jadwal: 'Morning', kode: 'M', jam_masuk: '08:00', jam_keluar: '17:00', terkait_dengan: '' }
      ],
      snapshots: {
        karyawan: { rows: [{ _meta: { id: 43, termination: '2026-10-23' } }] },
        evaluasi_karyawan: { rows: [{ Nama: 'SINTA DWI S (SINTA) Bar | KOV HERITAGE SINTA Bar | KH', Kehadiran: 'UnpaidLeave = 1 01-01-2027 edit', Attitude: '-', Jobdesc: '-', Jml: '-', Usulan: '-', Kelayakan: '-' }] },
        rekap_bonus: {
          headers: ['ID', 'Nama', 'Tgl Gabung', 'Tgl Resign', 'Des 2026', 'Jan 2027', 'Kelayakan', 'Keterangan'],
          rows: [{ Nama: 'SINTA DWI S (SINTA) Bar | KOV HERITAGE SINTA Bar | KH', 'Tgl Gabung': '01-05-2026', 'Tgl Resign': '-', 'Des 2026': 'Layak', 'Jan 2027': 'Tdk Layak' }]
        },
        overtimes: { rows: [{ '#': 'Tidak ada data lembur pada periode 26-12-2026 s.d. 01-01-2027.', Tanggal: '' }] },
        cuti: { rows: [{ '#': 'Tidak ada data cuti pada periode 26-12-2026 s.d. 01-01-2027.', 'Nama Karyawan': '' }] },
        payroll_data: {
          rows: [
            { 'Badan Usaha': 'KOV HERITAGE', 'Periode Payroll': '26 Des 2026 sd 25 Jan 2027', 'Jumlah Karyawan': '87', 'Jumlah BPJS': '0', Committed: '', Status: '' },
            { 'Badan Usaha': 'Perusahaan 1', 'Periode Payroll': '26 Des 2026 sd 25 Jan 2027', 'Jumlah Karyawan': '1', 'Jumlah BPJS': '1' }
          ]
        }
      }
    });

    assert.equal(ws.summary.dummy_excluded, 1);
    assert.equal(ws.summary.active_count, 1);
    assert.equal(ws.summary.resigned_count, 1);
    assert.equal(ws.employees.some((e) => e.nama_outlet === 'Perusahaan 1'), false);

    const activeEmp = ws.employees.find((e) => e.id === 1);
    assert.equal(activeEmp.completeness.pct, 0);
    assert.equal(activeEmp.portal_account, null);

    const resignedEmp = ws.employees.find((e) => e.id === 2);
    assert.equal(resignedEmp.is_resigned, true);
    assert.equal(resignedEmp.termination_date, '2026-10-23');
    assert.equal(resignedEmp.portal_account.username, 'andhika.old');

    assert.equal(ws.cleanSchedules.length, 1);
    assert.equal(ws.cleanSchedules[0].days.senin, 'Morning');
    assert.equal(ws.cleanSchedules[0].days.selasa, 'OFF');
    assert.equal(ws.cleanSchedules[0].days.rabu, '—');
    assert.equal(ws.cleanSchedules[0].days.kamis, 'Midnight');

    assert.equal(ws.cleanOvertimes.length, 0);
    assert.equal(ws.cleanCuti.length, 0);
    assert.equal(ws.cleanPayroll.length, 1);
    assert.equal(ws.cleanPayroll[0].outlet, 'KOV HERITAGE');
  });
});

test('Server /admin/karyawan and 360 drawer APIs (isolated temp DATA_DIR)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kov-kar-ws-'));
  const port = 3227;
  const serverProc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DATA_DIR: tmpDir,
      SESSION_SECRET: 'test-secret-karyawan-workspace-0123456789',
      INITIAL_ADMIN_PASSWORD: 'TestAdminPassword!99'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let serverErr = '';
  serverProc.stderr.on('data', (d) => { serverErr += d.toString(); });

  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 300));
      try {
        const res = await httpReq({ port, reqPath: '/health' });
        if (res.statusCode === 200) { ready = true; break; }
      } catch {}
    }
    assert.ok(ready, 'Test server should become ready on /health. stderr: ' + serverErr);

    const dbFile = path.join(tmpDir, 'database.sqlite');
    const sqlite = new DatabaseSync(dbFile);

    const empInfo = sqlite.prepare(`
      INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan, no_hp, email, nik, no_rekening)
      VALUES ('WHIMS SOLO', '205', 'SALMAN ALFARIZI (SALMAN)', 'SALMAN ALFARIZI (SALMAN)', 'Bar', 'Barista', '', '', '-', '-')
    `).run();
    const salmanId = Number(empInfo.lastInsertRowid);

    sqlite.prepare(`
      INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan)
      VALUES ('Perusahaan 1', '1', 'Karyawan 1 (Karyawan1)', 'Karyawan 1 (Karyawan1)', 'Divisi 1', 'Posisi 1')
    `).run();

    sqlite.prepare(`
      INSERT INTO employee_schedules (employee_id, employee_name_raw, nama_outlet, periode_label, senin, selasa, rabu, kamis, jumat, sabtu, minggu)
      VALUES (?, 'SALMAN ALFARIZI (SALMAN)', 'WHIMS SOLO', '28 senin - 3 minggu', 'M M-Morning Saving...', 'OFF OFF Saving...', 'Evening', 'Evening', 'Morning', 'Morning', 'Morning')
    `).run(salmanId);

    // Seed non-HR active karyawan account for RBAC check
    const staffHash = await bcrypt.hash('StaffPass123!', 10);
    sqlite.prepare(`
      INSERT INTO users (username, password, nama, role, account_status, employee_id, employee_no, nama_outlet)
      VALUES ('salman.bar', ?, 'SALMAN ALFARIZI', 'karyawan', 'active', ?, '205', 'WHIMS SOLO')
    `).run(staffHash, salmanId);

    // Login as superadmin
    const admJar = {};
    const lp = await httpReq({ port, reqPath: '/admin/login' });
    mergeCookies(admJar, lp.headers['set-cookie']);
    const csrf0 = decodeURIComponent(admJar['XSRF-TOKEN'] || '');
    const loginAdm = await httpReq({
      port,
      method: 'POST',
      reqPath: '/admin/login',
      headers: { Cookie: cookieHeader(admJar) },
      body: new URLSearchParams({ username: 'admin', password: 'TestAdminPassword!99', _csrf: csrf0 }).toString()
    });
    assert.equal(loginAdm.statusCode, 302);
    mergeCookies(admJar, loginAdm.headers['set-cookie']);

    await t.test('GET /admin/karyawan renders normalized workspace without dummy or Saving text', async () => {
      const pageRes = await httpReq({ port, reqPath: '/admin/karyawan', headers: { Cookie: cookieHeader(admJar) } });
      assert.equal(pageRes.statusCode, 200);
      assert.equal(pageRes.text.includes('SALMAN ALFARIZI'), true);
      assert.equal(pageRes.text.includes('M M-Morning Saving'), false);
      assert.equal(pageRes.text.includes('Perusahaan 1'), false);
      mergeCookies(admJar, pageRes.headers['set-cookie']);
    });

    await t.test('GET /api/admin/karyawan/:id and POST /api/admin/karyawan/:id/profile update core fields cleanly', async () => {
      const csrf = decodeURIComponent(admJar['XSRF-TOKEN'] || '');
      const detailRes = await httpReq({
        port,
        reqPath: `/api/admin/karyawan/${salmanId}`,
        headers: { Cookie: cookieHeader(admJar) }
      });
      assert.equal(detailRes.statusCode, 200);
      const detailJson = JSON.parse(detailRes.text);
      assert.equal(detailJson.ok, true);
      assert.equal(detailJson.data.employee.completeness.pct, 0);
      assert.equal(detailJson.data.weekly_schedule.find((d) => d.dayKey === 'senin').shiftName, 'Morning');

      const badNik = await httpReq({
        port,
        method: 'POST',
        reqPath: `/api/admin/karyawan/${salmanId}/profile`,
        headers: { Cookie: cookieHeader(admJar), 'x-csrf-token': csrf },
        body: { nik: '12345' }
      });
      assert.equal(badNik.statusCode, 400);

      const updateRes = await httpReq({
        port,
        method: 'POST',
        reqPath: `/api/admin/karyawan/${salmanId}/profile`,
        headers: { Cookie: cookieHeader(admJar), 'x-csrf-token': csrf },
        body: {
          no_hp: '+6281234567890',
          email: 'salman@kovgroups.com',
          nik: '3374010203990001',
          tanggal_lahir: '1999-03-02',
          bank: 'BCA',
          no_rekening: '4260702251',
          nama_rekening: 'SALMAN ALFARIZI',
          divisi: 'Bar',
          jabatan: 'Senior Barista'
        }
      });
      assert.equal(updateRes.statusCode, 200);
      const updJson = JSON.parse(updateRes.text);
      assert.equal(updJson.ok, true);
      assert.equal(updJson.employee.no_hp, '081234567890');
      assert.equal(updJson.employee.completeness.pct, 100);
      assert.equal(updJson.employee.jabatan, 'Senior Barista');
    });

    await t.test('non-HR karyawan account is blocked (403) from HR karyawan detail & update APIs', async () => {
      const empJar = {};
      const klp = await httpReq({ port, reqPath: '/admin/login' });
      mergeCookies(empJar, klp.headers['set-cookie']);
      const kCsrf0 = decodeURIComponent(empJar['XSRF-TOKEN'] || '');
      const kLogin = await httpReq({
        port,
        method: 'POST',
        reqPath: '/admin/login',
        headers: { Cookie: cookieHeader(empJar) },
        body: new URLSearchParams({ username: 'salman.bar', password: 'StaffPass123!', _csrf: kCsrf0 }).toString()
      });
      assert.equal(kLogin.statusCode, 302);
      mergeCookies(empJar, kLogin.headers['set-cookie']);

      const blockedGet = await httpReq({
        port,
        reqPath: `/api/admin/karyawan/${salmanId}`,
        headers: { Cookie: cookieHeader(empJar) }
      });
      assert.equal(blockedGet.statusCode, 403);

      const blockedPost = await httpReq({
        port,
        method: 'POST',
        reqPath: `/api/admin/karyawan/${salmanId}/profile`,
        headers: { Cookie: cookieHeader(empJar), 'x-csrf-token': decodeURIComponent(empJar['XSRF-TOKEN'] || '') },
        body: { no_hp: '081111111111' }
      });
      assert.equal(blockedPost.statusCode, 403);
    });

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
