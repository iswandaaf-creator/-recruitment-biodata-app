/**
 * Sync Devices & Attendance Events from ATTENDAPP (https://attd.kovcc.web.id)
 * Usage:
 *   set ATTD_EMAIL=superadmin@gmail.com
 *   set ATTD_PASSWORD=supersecret
 *   node scripts/sync-from-attendapp.js
 */
if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(); } catch (e) {}
}

const https = require('https');
const { URL } = require('url');
const db = require('../db');

const BASE_URL = (process.env.ATTD_URL || 'https://attd.kovcc.web.id').replace(/\/+$/, '');
const EMAIL = process.env.ATTD_EMAIL || '';
const PASSWORD = process.env.ATTD_PASSWORD || '';

function req(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const r = https.request({
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers: opts.headers || {},
      timeout: 15000
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on('error', reject);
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

async function main() {
  if (!EMAIL || !PASSWORD) {
    console.error('Set ATTD_EMAIL dan ATTD_PASSWORD terlebih dahulu (di .env atau environment).');
    process.exit(1);
  }

  console.log(`[ATTENDAPP SYNC] Login ke ${BASE_URL}...`);
  const lp = await req(`${BASE_URL}/login`);
  let cookies = mergeCookies([], lp.headers['set-cookie']);
  const csrf = (lp.body.match(/name="_token"\s+value="([^"]+)"/i) || [])[1];
  if (!csrf) throw new Error('CSRF token tidak ditemukan di halaman login.');

  const postBody = new URLSearchParams({ _token: csrf, email: EMAIL, password: PASSWORD }).toString();
  const lr = await req(`${BASE_URL}/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(postBody),
      'Cookie': cookies.join('; ')
    },
    body: postBody
  });
  cookies = mergeCookies(cookies, lr.headers['set-cookie']);
  const cookieHdr = cookies.join('; ');
  if (lr.status !== 302) throw new Error(`Login gagal (HTTP ${lr.status}).`);

  // 1. Sync devices from /alat-absen
  const alatRes = await req(`${BASE_URL}/alat-absen`, { headers: { Cookie: cookieHdr } });
  const modals = [...alatRes.body.matchAll(/<form[^>]*action="([^"]*alat-absen\/\d+)"[^>]*>([\s\S]*?)<\/form>/gi)];

  const deviceIdMap = {};
  for (const m of modals) {
    const name = (m[2].match(/name="name"\s+value="([^"]*)"/i) || [])[1] || '';
    const brand = (m[2].match(/name="brand"\s+value="([^"]*)"/i) || [])[1] || 'ZKTeco';
    const type = (m[2].match(/name="type"\s+value="([^"]*)"/i) || [])[1] || '';
    const code = (m[2].match(/value="([A-Za-z0-9]{12,24})"\s+readonly/i) || [])[1] || '';
    const company = ((m[2].match(/<option[^>]*selected[^>]*>([\s\S]*?)<\/option>/i) || [])[1] || '').trim();
    if (!name) continue;

    await new Promise((resolve) => {
      db.get('SELECT id FROM attendance_devices WHERE connector_code = ? OR nama_alat = ?', [code, name], (err, row) => {
        if (row) {
          deviceIdMap[name] = { id: row.id, outlet: company, merk: brand };
          db.run(
            `UPDATE attendance_devices SET nama_outlet = ?, merk = ?, tipe = ?, connector_code = ?, status_koneksi = 'Online', last_sync_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [company, brand, type, code, row.id],
            () => resolve()
          );
        } else {
          db.run(
            `INSERT INTO attendance_devices (nama_outlet, nama_alat, merk, tipe, connector_code, ip_address, port, status_koneksi, last_sync_at)
             VALUES (?, ?, ?, ?, ?, 'connector', ?, 'Online', CURRENT_TIMESTAMP)`,
            [company, name, brand, type, code, brand === 'Hikvision' ? 80 : 4370],
            function () {
              deviceIdMap[name] = { id: this.lastID, outlet: company, merk: brand };
              resolve();
            }
          );
        }
      });
    });
  }
  console.log(`[ATTENDAPP SYNC] ${Object.keys(deviceIdMap).length} mesin disinkronkan.`);

  // 2. Sync latest events from /event-absensi
  const evRes = await req(`${BASE_URL}/event-absensi`, { headers: { Cookie: cookieHdr } });
  const evRows = [...evRes.body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) =>
    [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((td) => td[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
  ).filter((r) => r.length >= 6);

  let inserted = 0;
  for (const r of evRows) {
    // [#, Karyawan, Person, Alat Absen, Waktu, AttdStatus, ID Event]
    const karyawan = r[1] || '';
    const person = r[2] || '';
    const alatName = r[3] || '';
    const waktuRaw = r[4] || '';
    const attdStatus = r[5] === 'checkOut' ? 'Check-Out' : 'Check-In';
    const dev = deviceIdMap[alatName] || { id: 0, outlet: alatName, merk: '' };

    // Convert DD/MM/YYYY HH:mm:ss -> YYYY-MM-DD HH:mm:ss
    let waktuIso = waktuRaw;
    const dm = waktuRaw.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2})$/);
    if (dm) waktuIso = `${dm[3]}-${dm[2]}-${dm[1]} ${dm[4]}`;

    const empNo = (person.split('-')[0] || karyawan.split('-')[0] || person).trim();
    const empName = karyawan;

    await new Promise((resolve) => {
      db.run(
        `INSERT OR IGNORE INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Connector')`,
        [dev.id, dev.outlet, dev.merk, empNo, empName, waktuIso, attdStatus],
        function (insErr) {
          if (!insErr && this && this.changes > 0) inserted++;
          resolve();
        }
      );
    });
  }
  console.log(`[ATTENDAPP SYNC] ${evRows.length} event dibaca, ${inserted} log baru disimpan.`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[ATTENDAPP SYNC] Error:', err.message);
  process.exit(1);
});
