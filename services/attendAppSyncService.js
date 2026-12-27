/**
 * services/attendAppSyncService.js
 * Realtime scheduled synchronization from ATTENDAPP (https://attd.kovcc.web.id)
 * into KOV Management Portal SQLite tables + structured module snapshots.
 */
const https = require('https');
const { URL } = require('url');
const db = require('../db');
const { safeJsonParse } = require('../utils/securityHelpers');

const ATTENDAPP_ENDPOINTS = [
  { key: 'karyawan', path: '/employe' },
  { key: 'company', path: '/company' },
  { key: 'locations', path: '/locations' },
  { key: 'division', path: '/division' },
  { key: 'position', path: '/position' },
  { key: 'alat_absen', path: '/alat-absen' },
  { key: 'event_absensi', path: '/event-absensi' },
  { key: 'working_hour', path: '/working_hour' },
  { key: 'schedules', path: '/schedules' },
  { key: 'overtimes', path: '/overtimes' },
  { key: 'jenis_cuti', path: '/jenis-cuti' },
  { key: 'cuti', path: '/cuti' },
  { key: 'attendance', path: '/attendance' },
  { key: 'daily_attendance', path: '/daily-attendance' },
  { key: 'rekap_absensi', path: '/rekap-absensi' },
  { key: 'rekap_lembur', path: '/rekap-lembur' },
  { key: 'evaluasi_karyawan', path: '/evaluasi-karyawan' },
  { key: 'rekap_bonus', path: '/rekap-bonus' },
  { key: 'payroll_data', path: '/payroll-data' },
  { key: 'users', path: '/user' },
  { key: 'activity_log', path: '/activity-log' }
];

let isSyncing = false;
let syncTimer = null;

function httpReq(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const r = https.request({
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers: opts.headers || {},
      timeout: 20000
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on('error', reject);
    r.on('timeout', () => r.destroy(new Error(`Timeout requesting ${urlStr}`)));
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

function mergeCookies(existing, setCookieArr) {
  const map = {};
  (existing || []).forEach((c) => { const [k, ...v] = c.split('='); map[k.trim()] = v.join('='); });
  (setCookieArr || []).forEach((c) => { const [k, ...v] = c.split(';')[0].split('='); map[k.trim()] = v.join('='); });
  return Object.entries(map).map(([k, v]) => `${k}=${v}`);
}

function cleanText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFirstTable(html) {
  const tableMatch = html.match(/<table[^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) return { headers: [], rows: [] };
  const tbl = tableMatch[1];
  const thead = (tbl.match(/<thead[^>]*>([\s\S]*?)<\/thead>/i) || [])[1] || '';
  const headers = [...thead.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => cleanText(m[1]));
  const tbody = (tbl.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i) || [])[1] || '';
  const rows = [...tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((tr) =>
    [...tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((td) => cleanText(td[1]))
  ).filter((r) => r.length > 0);

  const actionIdx = headers.findIndex((h) => /^aksi$/i.test(h));
  const cleanHeaders = actionIdx >= 0 ? headers.filter((_, i) => i !== actionIdx) : headers;
  const cleanRows = actionIdx >= 0 ? rows.map((r) => r.filter((_, i) => i !== actionIdx)) : rows;
  const objects = cleanRows.map((r) => {
    const obj = {};
    cleanHeaders.forEach((h, i) => { obj[h || `col_${i + 1}`] = r[i] ?? ''; });
    return obj;
  });
  return { headers: cleanHeaders, rows: objects };
}

function upsertEmployeesFromRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return { inserted: 0, updated: 0 };
  const checkEmp = db.sqlite.prepare('SELECT id FROM attendance_employees WHERE employee_no = ? AND nama_outlet = ?');
  const insEmp = db.sqlite.prepare(`
    INSERT INTO attendance_employees (
      nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan,
      email, nik, jenis_kelamin, lama_bekerja, bank, no_rekening, nama_rekening, bpjs_kesehatan, bpjs_tk, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
  `);
  const updEmp = db.sqlite.prepare(`
    UPDATE attendance_employees SET
      raw_name = ?, nama_resmi = ?, divisi = ?, jabatan = ?,
      email = ?, nik = ?, jenis_kelamin = ?, lama_bekerja = ?, bank = ?, no_rekening = ?, nama_rekening = ?, bpjs_kesehatan = ?, bpjs_tk = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  let inserted = 0;
  let updated = 0;
  for (const k of rows) {
    const empNo = String(k['ID'] || '').trim();
    const nama = String(k['Nama'] || '').trim();
    const posisi = String(k['Posisi'] || '').trim();
    const divisi = String(k['Divisi'] || '').trim() || 'Operasional';
    const outlet = String(k['Badan Usaha'] || '').trim() || 'KOV Group';
    if (!empNo && !nama) continue;

    const email = String(k['Email'] || '').trim();
    const nik = String(k['NIK'] || '').trim();
    const gender = String(k['Jenis Kelamin'] || '').trim();
    const lama = String(k['Lama Bekerja'] || '').trim();
    const bank = String(k['Bank'] || '').trim();
    const noRek = String(k['No Rekening'] || '').trim();
    const namaRek = String(k['Nama Rekening'] || '').trim();
    const bpjsKes = String(k['BPJS Kesehatan'] || '').trim();
    const bpjsTk = String(k['BPJS TK'] || '').trim();

    const ex = checkEmp.get(empNo, outlet);
    if (ex) {
      updEmp.run(nama, nama, divisi, posisi, email, nik, gender, lama, bank, noRek, namaRek, bpjsKes, bpjsTk, ex.id);
      updated++;
    } else {
      insEmp.run(outlet, empNo, nama, nama, divisi, posisi, email, nik, gender, lama, bank, noRek, namaRek, bpjsKes, bpjsTk);
      inserted++;
    }
  }
  return { inserted, updated };
}

function syncDevicesAndEvents(alatHtml, eventRows) {
  const modals = [...String(alatHtml || '').matchAll(/<form[^>]*action="([^"]*alat-absen\/\d+)"[^>]*>([\s\S]*?)<\/form>/gi)];
  const deviceMap = {};

  const findDev = db.sqlite.prepare('SELECT id FROM attendance_devices WHERE connector_code = ? OR nama_alat = ?');
  const updDev = db.sqlite.prepare(`UPDATE attendance_devices SET nama_outlet = ?, merk = ?, tipe = ?, connector_code = ?, status_koneksi = 'Online', last_sync_at = CURRENT_TIMESTAMP WHERE id = ?`);
  const insDev = db.sqlite.prepare(`INSERT INTO attendance_devices (nama_outlet, nama_alat, merk, tipe, connector_code, ip_address, port, status_koneksi, last_sync_at) VALUES (?, ?, ?, ?, ?, 'connector', ?, 'Online', CURRENT_TIMESTAMP)`);

  for (const m of modals) {
    const name = (m[2].match(/name="name"\s+value="([^"]*)"/i) || [])[1] || '';
    const brand = (m[2].match(/name="brand"\s+value="([^"]*)"/i) || [])[1] || 'ZKTeco';
    const type = (m[2].match(/name="type"\s+value="([^"]*)"/i) || [])[1] || '';
    const code = (m[2].match(/value="([A-Za-z0-9]{12,24})"\s+readonly/i) || [])[1] || '';
    const company = cleanText((m[2].match(/<option[^>]*selected[^>]*>([\s\S]*?)<\/option>/i) || [])[1] || '');
    if (!name) continue;

    const ex = findDev.get(code, name);
    if (ex) {
      updDev.run(company, brand, type, code, ex.id);
      deviceMap[name] = { id: ex.id, outlet: company, merk: brand };
    } else {
      const info = insDev.run(company, name, brand, type, code, brand === 'Hikvision' ? 80 : 4370);
      deviceMap[name] = { id: Number(info.lastInsertRowid), outlet: company, merk: brand };
    }
  }

  let logsInserted = 0;
  const insLog = db.sqlite.prepare(`
    INSERT OR IGNORE INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'Connector')
  `);
  for (const r of (eventRows || [])) {
    const karyawan = String(r['Karyawan'] || '').trim();
    const person = String(r['Person'] || '').trim();
    const alatName = String(r['Alat Absen'] || '').trim();
    const waktuRaw = String(r['Waktu'] || '').trim();
    const attdStatus = String(r['AttdStatus'] || '').trim() === 'checkOut' ? 'Check-Out' : 'Check-In';
    if (!waktuRaw || (!karyawan && !person)) continue;

    const dev = deviceMap[alatName] || { id: 0, outlet: alatName, merk: '' };
    let waktuIso = waktuRaw;
    const dm = waktuRaw.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2})$/);
    if (dm) waktuIso = `${dm[3]}-${dm[2]}-${dm[1]} ${dm[4]}`;
    const empNo = (person.split('-')[0] || karyawan.split('-')[0] || person).trim();
    const info = insLog.run(dev.id, dev.outlet, dev.merk, empNo, karyawan || person, waktuIso, attdStatus);
    if (info.changes > 0) logsInserted++;
  }

  return { devices: Object.keys(deviceMap).length, logsInserted };
}

async function syncAllFromAttendApp({ trigger = 'auto' } = {}) {
  const baseUrl = (process.env.ATTD_URL || '').replace(/\/+$/, '');
  const email = process.env.ATTD_EMAIL || '';
  const password = process.env.ATTD_PASSWORD || '';

  if (!baseUrl || !email || !password) {
    return { ok: false, skipped: true, reason: 'ATTD_URL / ATTD_EMAIL / ATTD_PASSWORD belum dikonfigurasi' };
  }
  if (isSyncing) {
    return { ok: false, skipped: true, reason: 'Sinkronisasi sedang berjalan' };
  }

  isSyncing = true;
  try {
    const lp = await httpReq(`${baseUrl}/login`);
    let cookies = mergeCookies([], lp.headers['set-cookie']);
    const csrf = (lp.body.match(/name="_token"\s+value="([^"]+)"/i) || [])[1];
    if (!csrf) throw new Error('CSRF token login AttendApp tidak ditemukan.');

    const postBody = new URLSearchParams({ _token: csrf, email, password }).toString();
    const lr = await httpReq(`${baseUrl}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(postBody),
        'Cookie': cookies.join('; ')
      },
      body: postBody
    });
    cookies = mergeCookies(cookies, lr.headers['set-cookie']);
    if (lr.status !== 302) throw new Error(`Login AttendApp gagal (HTTP ${lr.status}).`);
    const hdr = { Cookie: cookies.join('; ') };

    const upsertSnap = db.sqlite.prepare(`
      INSERT INTO attendapp_snapshots (module_key, source_path, row_count, headers_json, rows_json, synced_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(module_key) DO UPDATE SET
        source_path = excluded.source_path,
        row_count = excluded.row_count,
        headers_json = excluded.headers_json,
        rows_json = excluded.rows_json,
        synced_at = CURRENT_TIMESTAMP
    `);

    const counts = {};
    let alatHtml = '';
    let eventRows = [];
    let empRows = [];

    for (const ep of ATTENDAPP_ENDPOINTS) {
      const res = await httpReq(`${baseUrl}${ep.path}`, { headers: hdr });
      if (ep.key === 'alat_absen') alatHtml = res.body;
      const { headers, rows } = extractFirstTable(res.body);
      if (ep.key === 'karyawan') empRows = rows;
      if (ep.key === 'event_absensi') eventRows = rows;
      counts[ep.key] = rows.length;
      upsertSnap.run(ep.key, ep.path, rows.length, JSON.stringify(headers), JSON.stringify(rows));
    }

    const empResult = upsertEmployeesFromRows(empRows);
    const devResult = syncDevicesAndEvents(alatHtml, eventRows);
    const summary = `Karyawan: ${empRows.length} (+${empResult.inserted}/${empResult.updated} upd), Alat: ${devResult.devices}, Log Baru: ${devResult.logsInserted}`;

    db.sqlite.prepare('INSERT INTO attendapp_sync_log (trigger_type, status, summary) VALUES (?, ?, ?)').run(trigger, 'success', summary);
    return { ok: true, summary, counts, empResult, devResult };
  } catch (err) {
    try {
      db.sqlite.prepare('INSERT INTO attendapp_sync_log (trigger_type, status, error) VALUES (?, ?, ?)').run(trigger, 'error', err.message);
    } catch (e) {}
    return { ok: false, error: err.message };
  } finally {
    isSyncing = false;
  }
}

function getSnapshot(moduleKey) {
  const row = db.sqlite.prepare('SELECT module_key, source_path, row_count, headers_json, rows_json, synced_at FROM attendapp_snapshots WHERE module_key = ?').get(moduleKey);
  if (!row) return { module_key: moduleKey, row_count: 0, headers: [], rows: [], synced_at: null };
  return {
    module_key: row.module_key,
    source_path: row.source_path,
    row_count: row.row_count,
    headers: safeJsonParse(row.headers_json, []),
    rows: safeJsonParse(row.rows_json, []),
    synced_at: row.synced_at
  };
}

function getSyncStatus() {
  const latest = db.sqlite.prepare('SELECT trigger_type, status, summary, error, synced_at FROM attendapp_sync_log ORDER BY id DESC LIMIT 1').get();
  const modules = db.sqlite.prepare('SELECT module_key, row_count, synced_at FROM attendapp_snapshots ORDER BY module_key ASC').all();
  return {
    configured: !!(process.env.ATTD_URL && process.env.ATTD_EMAIL && process.env.ATTD_PASSWORD),
    sourceUrl: process.env.ATTD_URL || 'https://attd.kovcc.web.id',
    isSyncing,
    latest: latest || null,
    modules
  };
}

function startAutoSyncLoop(intervalMs = 2 * 60 * 1000) {
  if (syncTimer) return;
  // Run initial sync shortly after startup so data stays fresh without blocking boot
  setTimeout(() => { syncAllFromAttendApp({ trigger: 'startup' }).catch(() => {}); }, 4000).unref();
  syncTimer = setInterval(() => {
    syncAllFromAttendApp({ trigger: 'auto' }).catch(() => {});
  }, intervalMs);
  if (syncTimer.unref) syncTimer.unref();
}

module.exports = {
  ATTENDAPP_ENDPOINTS,
  syncAllFromAttendApp,
  getSnapshot,
  getSyncStatus,
  startAutoSyncLoop
};
