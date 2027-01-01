/**
 * services/attendAppSyncService.js
 * Realtime scheduled synchronization from ATTENDAPP (https://attd.kovcc.web.id)
 * into KOV Management Portal SQLite tables + structured module snapshots.
 */
const https = require('https');
const { URL } = require('url');
const db = require('../db');
const { safeJsonParse } = require('../utils/securityHelpers');
const { cleanScheduleShiftName } = require('./attendanceRecapService');
const {
  normalizeOutletName,
  getOutletCode,
  isDummyOrTestOutlet
} = require('./outletRegistry');

const ATTENDAPP_ENDPOINTS = [
  { key: 'karyawan', path: '/employe?company_id=' },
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
  const trMatches = [...tbody.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/gi)];
  const rows = [];
  const rowMetas = [];
  for (const tr of trMatches) {
    const attrs = tr[1] || '';
    const cells = [...tr[2].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((td) => {
      const inner = td[1] || '';
      if (/<select[\s>]/i.test(inner)) {
        const selOpt = inner.match(/<option[^>]*selected[^>]*>([\s\S]*?)<\/option>/i);
        const val = selOpt ? cleanText(selOpt[1]) : '';
        return (!val || /^pilih/i.test(val)) ? '-' : val;
      }
      return cleanText(inner);
    });
    if (!cells.length) continue;
    rows.push(cells);
    let meta = null;
    const dm = attrs.match(/data-employe=(?:'([^']*)'|"([^"]*)")/i);
    if (dm) {
      const decoded = (dm[1] || dm[2] || '')
        .replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#039;|&#39;/g, "'");
      meta = safeJsonParse(decoded, null);
    }
    rowMetas.push(meta);
  }

  const actionIdx = headers.findIndex((h) => /^aksi$/i.test(h));
  const cleanHeaders = actionIdx >= 0 ? headers.filter((_, i) => i !== actionIdx) : headers;
  const cleanRows = actionIdx >= 0 ? rows.map((r) => r.filter((_, i) => i !== actionIdx)) : rows;
  const objects = cleanRows.map((r, rIdx) => {
    const obj = {};
    cleanHeaders.forEach((h, i) => { obj[h || `col_${i + 1}`] = r[i] ?? ''; });
    if (rowMetas[rIdx]) obj._meta = rowMetas[rIdx];
    return obj;
  });
  return { headers: cleanHeaders, rows: objects };
}

function resolveCompanyIdForOutlet(outletName, companiesList) {
  const canonical = normalizeOutletName(outletName);
  const targetName = canonical || String(outletName || '').trim();
  const n = targetName.toLowerCase();
  if (!n || !Array.isArray(companiesList)) return null;
  const exact = companiesList.find((c) => String(c.nama_outlet || '').toLowerCase().trim() === n);
  if (exact) return exact.id;
  const aliases = [
    { match: /whims\s*(sula|sultan\s*agung)/i, target: /whims\s*sula/i },
    { match: /whims\s*solo/i, target: /whims\s*solo/i },
    { match: /kov\s*(sultan\s*agung|sula|holding)|office\s*dr\.?\s*wahidin/i, target: /kov\s*koffie\s*sula/i },
    { match: /kov\s*heritage/i, target: /heritage/i },
    { match: /kov\s*motion/i, target: /motion/i },
    { match: /kov\s*factory|rinjani/i, target: /factory|rinjani/i },
    { match: /kov\s*lab|ngaliyan/i, target: /lab|ngaliyan/i },
    { match: /kov\s*montre|salatiga/i, target: /montre|salatiga/i },
    { match: /kov\s*yard/i, target: /kov\s*yard/i }
  ];
  for (const a of aliases) {
    if (a.match.test(n)) {
      const hit = companiesList.find((c) => a.target.test(c.nama_outlet || ''));
      if (hit) return hit.id;
    }
  }
  const direct = companiesList.find((c) =>
    n.includes((c.nama_outlet || '').toLowerCase()) || (c.nama_outlet || '').toLowerCase().includes(n)
  );
  return direct ? direct.id : null;
}

const DIVISION_INFERENCE_RULES = [
  { re: /\b(?:barista|bartender|head\s*bar|bar)\b/i, divisi: 'Bar' },
  { re: /\b(?:kitchen|cook|chef|steward|commis|koki|prep)\b/i, divisi: 'Kitchen' },
  { re: /\b(?:pastry|baker|bakery|cake)\b/i, divisi: 'Pastry' },
  { re: /\b(?:kasir|cashier|server|waiter|waitress|captain|runner|floor|service)\b/i, divisi: 'Service' },
  { re: /\b(?:gro|guest\s*relation)\b/i, divisi: 'GRO' },
  { re: /\b(?:fat|finance|accounting|accountant|tax|purchasing|audit|admin\s*keuangan)\b/i, divisi: 'FAT' },
  { re: /\b(?:hrd|human\s*resource|recruitment|rekrutmen|people|payroll)\b/i, divisi: 'HRD' },
  { re: /\b(?:it|developer|programmer|software)\b/i, divisi: 'IT' },
  { re: /\b(?:security|satpam|guard)\b/i, divisi: 'Security' },
  { re: /\b(?:ob|office\s*boy|cleaning|cleaner|housekeeping)\b/i, divisi: 'OB' },
  { re: /\b(?:gudang|warehouse|logistic|stocker|driver|kurir)\b/i, divisi: 'Gudang' },
  { re: /\b(?:produksi|production|roast|roaster)\b/i, divisi: 'Produksi' },
  { re: /\b(?:marketing|social\s*media|desain|design|creative|content)\b/i, divisi: 'Marketing' }
];

function inferDivisionFromPosition(posisi, middlePipeSegment = '', divisionNames = []) {
  const posStr = String(posisi || '').trim();
  const midStr = String(middlePipeSegment || '').trim();
  if (Array.isArray(divisionNames) && divisionNames.length) {
    const sorted = [...divisionNames].filter(Boolean).sort((a, b) => b.length - a.length);
    for (const d of sorted) {
      const esc = d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|\\s)${esc}(?:$|\\s)`, 'i');
      if ((posStr && re.test(posStr)) || (midStr && re.test(midStr))) return d;
    }
  }
  const combined = `${posStr} ${midStr}`.trim();
  for (const rule of DIVISION_INFERENCE_RULES) {
    if (rule.re.test(combined)) return rule.divisi;
  }
  return '';
}

function parseEmployeeMetaFromLabel(rawLabel, divisionNames = []) {
  const s = String(rawLabel || '').trim();
  const afterBarParts = s.split('|').map(x => x.trim()).filter(Boolean);
  const lastToken = afterBarParts.length >= 3 ? afterBarParts[afterBarParts.length - 1] : '';
  const body = afterBarParts[0] || s;
  const nickMatch = body.match(/\(([^)]+)\)/);
  const afterParen = nickMatch ? body.slice(body.indexOf(')') + 1).trim() : '';
  let divisi = (afterBarParts[1] && !/^(KOV|WHIMS|Office|Perusahaan)/i.test(afterBarParts[1]))
    ? afterBarParts[1]
    : '';
  if (!divisi) {
    divisi = inferDivisionFromPosition(afterParen, afterBarParts[1] || '', divisionNames);
  }
  return {
    initialCode: /^[A-Z0-9]{2,5}$/.test(lastToken) ? lastToken : '',
    posisi: afterParen,
    divisi
  };
}

const DEFAULT_COMPANY_INITIALS = {
  KH: 'KOV HERITAGE',
  KMS: 'KOV MONTRE SALATIGA',
  KSA: 'KOV SULTAN AGUNG',
  OWD: 'Office Dr. Wahidin',
  KFR: 'KOV FACTORY RINJANI',
  KLN: 'KOV LAB NGALIYAN',
  KMH: 'KOV Motion Soekarno Hatta',
  WSA: 'WHIMS Sultan Agung',
  WSO: 'WHIMS SOLO',
  KYD: 'KOV YARD',
  P1: 'Perusahaan 1'
};

function buildInitialToNameMap(companyRows = []) {
  const initialToName = { ...DEFAULT_COMPANY_INITIALS };
  for (const cr of (companyRows || [])) {
    const ini = String(cr['Inisial'] || '').trim().toUpperCase();
    const nm = String(cr['Nama Perusahaan'] || cr['Nama'] || '').trim();
    if (ini && nm) initialToName[ini] = nm;
  }
  return initialToName;
}

function resolveOutletFromRawLabel(rawLabel, companiesList, companyRows = []) {
  const label = String(rawLabel || '').trim();
  if (!label) return '';
  const initialToName = buildInitialToNameMap(companyRows);
  const parsed = parseEmployeeMetaFromLabel(label);
  if (parsed.initialCode && initialToName[parsed.initialCode]) {
    return initialToName[parsed.initialCode];
  }
  const low = label.toLowerCase();
  for (const cr of (companyRows || [])) {
    const nm = String(cr['Nama Perusahaan'] || cr['Nama'] || '').trim();
    if (nm && low.includes(nm.toLowerCase())) return nm;
  }
  for (const nm of Object.values(initialToName)) {
    if (nm && low.includes(nm.toLowerCase())) return nm;
  }
  for (const c of (companiesList || [])) {
    const nm = String(c.nama_outlet || '').trim();
    if (nm && low.includes(nm.toLowerCase())) return nm;
  }
  return '';
}

function resolveOutletFromEmployeeRow(k, companiesList, companyRows = []) {
  const explicit = String(k['Badan Usaha'] || '').trim();
  if (explicit) return explicit;

  const fromLabel = resolveOutletFromRawLabel(k['Nama'], companiesList, companyRows);
  if (fromLabel) return fromLabel;
  const metaCompId = k._meta && k._meta.company_id ? Number(k._meta.company_id) : null;
  if (metaCompId && Array.isArray(companiesList)) {
    const cHit = companiesList.find((c) => Number(c.id) === metaCompId);
    if (cHit && cHit.nama_outlet) return cHit.nama_outlet;
  }
  return 'KOV Group';
}

function formatCleanEmployeeName(k) {
  const meta = k._meta || {};
  if (meta.name) {
    const full = String(meta.name).trim();
    const ini = meta.initial_name ? String(meta.initial_name).trim() : '';
    return ini ? `${full} (${ini})` : full;
  }
  return String(k['Nama'] || '').trim();
}

function upsertEmployeesFromRows(rows, companyRows = [], divisionRows = []) {
  if (!Array.isArray(rows) || !rows.length) return { inserted: 0, updated: 0 };
  const companiesList = db.sqlite.prepare('SELECT id, nama_outlet FROM companies').all();
  const divisionNames = (divisionRows || [])
    .map(dr => String(dr['Nama'] || dr['Divisi'] || dr['Name'] || '').trim())
    .filter(Boolean);
  const checkByAttendAppId = db.sqlite.prepare('SELECT id FROM attendance_employees WHERE attendapp_id = ? LIMIT 1');
  const checkUnlinkedPair = db.sqlite.prepare(
    'SELECT id FROM attendance_employees WHERE nama_outlet = ? AND employee_no = ? AND attendapp_id IS NULL LIMIT 1'
  );
  const checkEmpLegacy = db.sqlite.prepare(
    'SELECT id FROM attendance_employees WHERE employee_no = ? AND nama_outlet = ? LIMIT 1'
  );
  const insEmp = db.sqlite.prepare(`
    INSERT INTO attendance_employees (
      nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan,
      email, nik, jenis_kelamin, lama_bekerja, bank, no_rekening, nama_rekening, bpjs_kesehatan, bpjs_tk,
      attendapp_id, company_id, hired_date, address, no_hp, tanggal_lahir, tgl_gajian, is_resigned, termination_date, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
  `);
  const updEmp = db.sqlite.prepare(`
    UPDATE attendance_employees SET
      nama_outlet = CASE WHEN ? != '' AND ? != 'KOV Group' THEN ? ELSE nama_outlet END,
      employee_no = CASE WHEN ? != '' THEN ? ELSE employee_no END,
      raw_name = ?, nama_resmi = ?, divisi = ?, jabatan = ?,
      email = CASE WHEN profile_updated_at IS NOT NULL AND TRIM(email) != '' THEN email WHEN ? != '' THEN ? ELSE email END,
      nik = CASE WHEN profile_updated_at IS NOT NULL AND TRIM(nik) != '' THEN nik WHEN ? != '' THEN ? ELSE nik END,
      jenis_kelamin = CASE WHEN ? != '' THEN ? ELSE jenis_kelamin END,
      lama_bekerja = CASE WHEN ? != '' THEN ? ELSE lama_bekerja END,
      bank = CASE WHEN profile_updated_at IS NOT NULL AND TRIM(bank) != '' THEN bank WHEN ? != '' THEN ? ELSE bank END,
      no_rekening = CASE WHEN profile_updated_at IS NOT NULL AND TRIM(no_rekening) != '' THEN no_rekening WHEN ? != '' THEN ? ELSE no_rekening END,
      nama_rekening = CASE WHEN profile_updated_at IS NOT NULL AND TRIM(nama_rekening) != '' THEN nama_rekening WHEN ? != '' THEN ? ELSE nama_rekening END,
      bpjs_kesehatan = CASE WHEN ? != '' THEN ? ELSE bpjs_kesehatan END,
      bpjs_tk = CASE WHEN ? != '' THEN ? ELSE bpjs_tk END,
      attendapp_id = COALESCE(?, attendapp_id), company_id = COALESCE(?, company_id),
      hired_date = CASE WHEN ? != '' THEN ? ELSE hired_date END,
      address = CASE WHEN profile_updated_at IS NOT NULL AND TRIM(address) != '' THEN address WHEN ? != '' THEN ? ELSE address END,
      no_hp = CASE WHEN profile_updated_at IS NOT NULL AND TRIM(no_hp) != '' THEN no_hp WHEN ? != '' THEN ? ELSE no_hp END,
      tanggal_lahir = CASE WHEN profile_updated_at IS NOT NULL AND TRIM(tanggal_lahir) != '' THEN tanggal_lahir WHEN ? != '' THEN ? ELSE tanggal_lahir END,
      tgl_gajian = COALESCE(?, tgl_gajian),
      is_resigned = ?,
      termination_date = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  let inserted = 0;
  let updated = 0;
  for (const k of rows) {
    const meta = k._meta || {};
    const rawEmpNo = String(k['ID'] || meta.id_on_company || '').trim();
    const nama = formatCleanEmployeeName(k);
    const parsedLabel = parseEmployeeMetaFromLabel(k['Nama'], divisionNames);
    const posisi = String(k['Posisi'] || parsedLabel.posisi || '').trim();
    const divisi = String(k['Divisi'] || parsedLabel.divisi || '').trim() || 'Operasional';
    const rawOutlet = resolveOutletFromEmployeeRow(k, companiesList, companyRows);
    const outlet = normalizeOutletName(rawOutlet) || rawOutlet;
    if (!rawEmpNo && !nama) continue;
    // Skip sandbox/dummy test company rows from AttendApp
    if (!outlet || isDummyOrTestOutlet(outlet) || (/^\s*karyawan\s*1\b/i.test(nama) && /perusahaan\s*1|divisi\s*1/i.test(`${rawOutlet} ${divisi}`))) {
      continue;
    }

    const email = String(k['Email'] || meta.email || '').trim();
    const nik = String(k['NIK'] || meta.nik || '').trim();
    const gender = String(k['Jenis Kelamin'] || (meta.gender === 'L' ? 'Laki-laki' : meta.gender === 'P' ? 'Perempuan' : '')).trim();
    const lama = String(k['Lama Bekerja'] || '').trim();
    const bank = String(k['Bank'] || meta.bank || '').trim();
    const noRek = String(k['No Rekening'] || meta.no_rekening || '').trim();
    const namaRek = String(k['Nama Rekening'] || meta.nama_rekening || '').trim();
    const bpjsKes = String(k['BPJS Kesehatan'] || '').trim();
    const bpjsTk = String(k['BPJS TK'] || '').trim();
    const attendappId = meta.id ? Number(meta.id) : null;
    const companyId = resolveCompanyIdForOutlet(outlet, companiesList);
    const hiredDate = String(meta.hired || '').trim();
    const address = String(meta.address || '').trim();
    const noHp = String(k['No HP'] || k['Telepon'] || meta.phone || meta.no_hp || '').trim();
    const birthDate = String(meta.birth || '').trim();
    const tglGajian = meta.tgl_gajian ? Number(meta.tgl_gajian) : 25;
    const terminationDate = String(meta.termination || '').trim();
    const isResigned = (terminationDate !== '' || rawEmpNo.toUpperCase() === 'R') ? 1 : 0;

    // Canonical globally unique NIP (avoids negative '-3', shared 'R' x53, or duplicated AttendApp IDs)
    const outletCode = getOutletCode(outlet);
    const empNo = attendappId
      ? `${outletCode}-${String(attendappId).padStart(4, '0')}`
      : (rawEmpNo && rawEmpNo.toUpperCase() !== 'R' && !/^-/.test(rawEmpNo) ? rawEmpNo : `${outletCode}-${Date.now()}`);

    let ex = null;
    if (attendappId) {
      ex = checkByAttendAppId.get(attendappId)
        || checkUnlinkedPair.get(outlet, rawEmpNo)
        || checkUnlinkedPair.get(rawOutlet, rawEmpNo);
    } else {
      ex = checkEmpLegacy.get(empNo, outlet) || checkEmpLegacy.get(rawEmpNo, rawOutlet);
    }

    if (ex) {
      updEmp.run(
        outlet, outlet, outlet,
        empNo, empNo,
        nama, nama, divisi, posisi,
        email, email,
        nik, nik,
        gender, gender,
        lama, lama,
        bank, bank,
        noRek, noRek,
        namaRek, namaRek,
        bpjsKes, bpjsKes,
        bpjsTk, bpjsTk,
        attendappId, companyId,
        hiredDate, hiredDate,
        address, address,
        noHp, noHp,
        birthDate, birthDate,
        tglGajian, isResigned, terminationDate, ex.id
      );
      updated++;
    } else {
      insEmp.run(
        outlet, empNo, nama, nama, divisi, posisi, email, nik, gender, lama, bank, noRek, namaRek, bpjsKes, bpjsTk,
        attendappId, companyId, hiredDate, address, noHp, birthDate, tglGajian, isResigned, terminationDate
      );
      inserted++;
    }
  }
  return { inserted, updated };
}

function resolveScheduleWeekdayKeys(schHeaders) {
  const cols = ['senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu'];
  const headerList = Array.isArray(schHeaders) ? schHeaders : [];
  const positional = headerList.slice(2, 9);
  return cols.map((day, idx) => {
    const hit = headerList.find((h) => new RegExp(`\\b${day}\\b`, 'i').test(String(h || '')));
    return hit || positional[idx] || '';
  });
}

function syncWorkingHoursAndSchedules(whRows, schHeaders, schRows, companyRows = []) {
  const companiesList = db.sqlite.prepare('SELECT id, nama_outlet FROM companies').all();
  if (Array.isArray(whRows) && whRows.length) {
    const upsertWh = db.sqlite.prepare(`
      INSERT INTO working_hours (nama_jadwal, kode, jam_masuk, jam_pulang, scope_level, terkait_dengan, nama_outlet, company_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(nama_jadwal, kode, jam_masuk, jam_pulang, terkait_dengan) DO UPDATE SET
        scope_level = excluded.scope_level,
        nama_outlet = excluded.nama_outlet,
        company_id = COALESCE(excluded.company_id, working_hours.company_id),
        updated_at = CURRENT_TIMESTAMP
    `);
    for (const r of whRows) {
      const nama = String(r['Nama'] || '').trim();
      const kode = String(r['Singkatan'] || '').trim();
      const masuk = String(r['Jam Masuk'] || '').trim();
      const pulang = String(r['Jam Keluar'] || '').trim();
      const scope = String(r['Untuk'] || '').trim();
      const terkait = String(r['Terkait dengan'] || '').trim();
      if (!nama || !masuk) continue;
      const rawOutlet = terkait.split('->')[0].trim();
      if (isDummyOrTestOutlet(rawOutlet)) continue;
      const outlet = normalizeOutletName(rawOutlet) || rawOutlet;
      const compId = resolveCompanyIdForOutlet(outlet, companiesList);
      upsertWh.run(nama, kode, masuk, pulang, scope, terkait, outlet, compId);
    }
  }

  if (Array.isArray(schRows) && schRows.length) {
    const rawDateCols = (schHeaders || []).slice(2, 9);
    const weekdayKeys = resolveScheduleWeekdayKeys(schHeaders);
    const periodeLabel = rawDateCols.length ? `${rawDateCols[0]} - ${rawDateCols[rawDateCols.length - 1]}` : '';
    const allEmps = db.sqlite.prepare('SELECT id, employee_no, nama_resmi, raw_name, divisi, nama_outlet, company_id FROM attendance_employees').all();
    const indexedEmps = buildEmployeeSearchIndex(allEmps);

    const existingByEmpId = new Map();
    for (const es of db.sqlite.prepare('SELECT * FROM employee_schedules WHERE employee_id IS NOT NULL').all()) {
      existingByEmpId.set(Number(es.employee_id), es);
    }

    const upsertSch = db.sqlite.prepare(`
      INSERT INTO employee_schedules (
        employee_id, employee_name_raw, nama_outlet, company_id, periode_label,
        senin, selasa, rabu, kamis, jumat, sabtu, minggu, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(employee_name_raw) DO UPDATE SET
        employee_id = COALESCE(excluded.employee_id, employee_schedules.employee_id),
        nama_outlet = CASE WHEN excluded.nama_outlet != '' THEN excluded.nama_outlet ELSE employee_schedules.nama_outlet END,
        company_id = COALESCE(excluded.company_id, employee_schedules.company_id),
        periode_label = CASE WHEN excluded.periode_label != '' THEN excluded.periode_label ELSE employee_schedules.periode_label END,
        senin = CASE WHEN (excluded.senin != '-' OR (employee_schedules.senin IN ('-', '') AND employee_schedules.selasa IN ('-', '') AND employee_schedules.rabu IN ('-', '') AND employee_schedules.kamis IN ('-', '') AND employee_schedules.jumat IN ('-', '') AND employee_schedules.sabtu IN ('-', '') AND employee_schedules.minggu IN ('-', ''))) THEN excluded.senin ELSE employee_schedules.senin END,
        selasa = CASE WHEN (excluded.selasa != '-' OR (employee_schedules.senin IN ('-', '') AND employee_schedules.selasa IN ('-', '') AND employee_schedules.rabu IN ('-', '') AND employee_schedules.kamis IN ('-', '') AND employee_schedules.jumat IN ('-', '') AND employee_schedules.sabtu IN ('-', '') AND employee_schedules.minggu IN ('-', ''))) THEN excluded.selasa ELSE employee_schedules.selasa END,
        rabu = CASE WHEN (excluded.rabu != '-' OR (employee_schedules.senin IN ('-', '') AND employee_schedules.selasa IN ('-', '') AND employee_schedules.rabu IN ('-', '') AND employee_schedules.kamis IN ('-', '') AND employee_schedules.jumat IN ('-', '') AND employee_schedules.sabtu IN ('-', '') AND employee_schedules.minggu IN ('-', ''))) THEN excluded.rabu ELSE employee_schedules.rabu END,
        kamis = CASE WHEN (excluded.kamis != '-' OR (employee_schedules.senin IN ('-', '') AND employee_schedules.selasa IN ('-', '') AND employee_schedules.rabu IN ('-', '') AND employee_schedules.kamis IN ('-', '') AND employee_schedules.jumat IN ('-', '') AND employee_schedules.sabtu IN ('-', '') AND employee_schedules.minggu IN ('-', ''))) THEN excluded.kamis ELSE employee_schedules.kamis END,
        jumat = CASE WHEN (excluded.jumat != '-' OR (employee_schedules.senin IN ('-', '') AND employee_schedules.selasa IN ('-', '') AND employee_schedules.rabu IN ('-', '') AND employee_schedules.kamis IN ('-', '') AND employee_schedules.jumat IN ('-', '') AND employee_schedules.sabtu IN ('-', '') AND employee_schedules.minggu IN ('-', ''))) THEN excluded.jumat ELSE employee_schedules.jumat END,
        sabtu = CASE WHEN (excluded.sabtu != '-' OR (employee_schedules.senin IN ('-', '') AND employee_schedules.selasa IN ('-', '') AND employee_schedules.rabu IN ('-', '') AND employee_schedules.kamis IN ('-', '') AND employee_schedules.jumat IN ('-', '') AND employee_schedules.sabtu IN ('-', '') AND employee_schedules.minggu IN ('-', ''))) THEN excluded.sabtu ELSE employee_schedules.sabtu END,
        minggu = CASE WHEN (excluded.minggu != '-' OR (employee_schedules.senin IN ('-', '') AND employee_schedules.selasa IN ('-', '') AND employee_schedules.rabu IN ('-', '') AND employee_schedules.kamis IN ('-', '') AND employee_schedules.jumat IN ('-', '') AND employee_schedules.sabtu IN ('-', '') AND employee_schedules.minggu IN ('-', ''))) THEN excluded.minggu ELSE employee_schedules.minggu END,
        updated_at = CURRENT_TIMESTAMP
    `);

    const norm = (s) => String(s || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    const empActiveRaws = new Map();

    for (const r of schRows) {
      const empRaw = String(r['Nama'] || '').trim();
      if (!empRaw) continue;
      const rawSchedOutlet = resolveOutletFromRawLabel(empRaw, companiesList, companyRows);
      if (isDummyOrTestOutlet(rawSchedOutlet) && /perusahaan\s*1|karyawan\s*1/i.test(empRaw)) continue;
      const schedOutlet = normalizeOutletName(rawSchedOutlet) || rawSchedOutlet;
      let matchedEmp = resolveEmployeeForEvent(empRaw, schedOutlet, indexedEmps);
      if (!matchedEmp) {
        const lowerRaw = empRaw.toLowerCase();
        const schedOutletLow = schedOutlet.toLowerCase();
        matchedEmp = allEmps.find((e) => {
          if (schedOutletLow && String(e.nama_outlet || '').toLowerCase() !== schedOutletLow) return false;
          const b = norm(e.nama_resmi || e.raw_name);
          return b && lowerRaw.startsWith(b + ' ');
        }) || allEmps.find((e) => {
          const b = norm(e.nama_resmi || e.raw_name);
          return b && b.length >= 4 && lowerRaw.includes(b);
        }) || null;
      }

      const outlet = matchedEmp ? matchedEmp.nama_outlet : schedOutlet;
      if (isDummyOrTestOutlet(outlet)) continue;
      const compId = matchedEmp ? matchedEmp.company_id : resolveCompanyIdForOutlet(outlet || empRaw, companiesList);
      let vals = weekdayKeys.map((k) => {
        if (!k) return '-';
        const cleaned = cleanScheduleShiftName(r[k]);
        return cleaned || '-';
      });
      const incomingHasAny = vals.some((v) => v && v !== '-');
      if (!incomingHasAny && matchedEmp && existingByEmpId.has(Number(matchedEmp.id))) {
        const cur = existingByEmpId.get(Number(matchedEmp.id));
        const curVals = [cur.senin, cur.selasa, cur.rabu, cur.kamis, cur.jumat, cur.sabtu, cur.minggu];
        if (curVals.some((v) => v && v !== '-')) {
          vals = curVals.map((v) => v || '-');
        }
      }
      upsertSch.run(
        matchedEmp ? matchedEmp.id : null,
        empRaw, outlet, compId, periodeLabel,
        vals[0], vals[1], vals[2], vals[3], vals[4], vals[5], vals[6]
      );

      if (matchedEmp) {
        if (!empActiveRaws.has(matchedEmp.id)) empActiveRaws.set(matchedEmp.id, new Set());
        empActiveRaws.get(matchedEmp.id).add(empRaw);
      }
    }

    // Purge superseded stale duplicate schedule labels & unlinked empty ghosts
    const delSuperseded = db.sqlite.prepare('DELETE FROM employee_schedules WHERE employee_id = ? AND employee_name_raw != ?');
    for (const [empId, rawSet] of empActiveRaws.entries()) {
      if (rawSet.size === 1) {
        const [onlyRaw] = rawSet;
        delSuperseded.run(empId, onlyRaw);
      }
    }
    db.sqlite.exec("DELETE FROM employee_schedules WHERE employee_id IS NULL OR LOWER(COALESCE(nama_outlet,'')) IN ('perusahaan 1', 'p1');");
  }
}

function reconcileRelations() {
  const companiesList = db.sqlite.prepare('SELECT id, nama_outlet FROM companies').all();
  const devices = db.sqlite.prepare('SELECT id, nama_outlet, nama_alat, company_id FROM attendance_devices').all();
  const updDevComp = db.sqlite.prepare('UPDATE attendance_devices SET nama_outlet = ?, company_id = ? WHERE id = ?');
  for (const d of devices) {
    const canonDevOutlet = normalizeOutletName(d.nama_outlet) || d.nama_outlet;
    const cid = resolveCompanyIdForOutlet(canonDevOutlet, companiesList);
    if (canonDevOutlet !== d.nama_outlet || (cid && d.company_id !== cid)) {
      updDevComp.run(canonDevOutlet, cid || d.company_id || null, d.id);
    }
  }

  const emps = db.sqlite.prepare('SELECT id, nama_outlet, employee_no, nama_resmi, nik, company_id, candidate_id FROM attendance_employees').all();
  const updEmpComp = db.sqlite.prepare('UPDATE attendance_employees SET nama_outlet = ?, company_id = COALESCE(?, company_id), candidate_id = COALESCE(?, candidate_id) WHERE id = ?');
  const findCandByNik = db.sqlite.prepare("SELECT id FROM candidates WHERE nomor_ktp = ? AND ? != '' LIMIT 1");
  for (const e of emps) {
    if (isDummyOrTestOutlet(e.nama_outlet)) continue;
    const canonEmpOutlet = normalizeOutletName(e.nama_outlet) || e.nama_outlet;
    const cid = resolveCompanyIdForOutlet(canonEmpOutlet, companiesList) || e.company_id;
    const cand = (!e.candidate_id && e.nik) ? findCandByNik.get(e.nik, e.nik) : null;
    if (canonEmpOutlet !== e.nama_outlet || (cid && cid !== e.company_id) || cand) {
      updEmpComp.run(canonEmpOutlet, cid, cand ? cand.id : null, e.id);
    }
  }

  // Link attendance_logs.device_id & normalize nama_outlet/merk when log stored device name (e.g. 'Absen Whims Sula')
  db.sqlite.exec(`
    UPDATE OR IGNORE attendance_logs
    SET device_id = (SELECT d.id FROM attendance_devices d WHERE LOWER(d.nama_alat) = LOWER(attendance_logs.nama_outlet) LIMIT 1),
        nama_outlet = COALESCE((SELECT d.nama_outlet FROM attendance_devices d WHERE LOWER(d.nama_alat) = LOWER(attendance_logs.nama_outlet) LIMIT 1), nama_outlet),
        merk = COALESCE(NULLIF(TRIM(merk), ''), (SELECT d.merk FROM attendance_devices d WHERE LOWER(d.nama_alat) = LOWER(attendance_logs.nama_outlet) LIMIT 1), '')
    WHERE (device_id = 0 OR device_id IS NULL)
      AND EXISTS (SELECT 1 FROM attendance_devices d WHERE LOWER(d.nama_alat) = LOWER(attendance_logs.nama_outlet));
    DELETE FROM attendance_logs
    WHERE (device_id = 0 OR device_id IS NULL)
      AND EXISTS (SELECT 1 FROM attendance_devices d WHERE LOWER(d.nama_alat) = LOWER(attendance_logs.nama_outlet));
    UPDATE attendance_logs
    SET merk = (SELECT d.merk FROM attendance_devices d WHERE d.id = attendance_logs.device_id LIMIT 1)
    WHERE (merk IS NULL OR TRIM(merk) = '')
      AND device_id > 0
      AND EXISTS (SELECT 1 FROM attendance_devices d WHERE d.id = attendance_logs.device_id AND TRIM(COALESCE(d.merk, '')) != '');
  `);

  // Set attendance_logs.company_id from attendance_devices
  db.sqlite.exec(`
    UPDATE attendance_logs
    SET company_id = COALESCE(
      (SELECT d.company_id FROM attendance_devices d WHERE d.id = attendance_logs.device_id AND d.company_id IS NOT NULL LIMIT 1),
      (SELECT d.company_id FROM attendance_devices d WHERE LOWER(d.nama_outlet) = LOWER(attendance_logs.nama_outlet) AND d.company_id IS NOT NULL LIMIT 1)
    )
    WHERE company_id IS NULL;
  `);

  // Resolve attendance_logs.employee_id ONLY via verified device PIN mapping (never collide machine PIN with id_on_company)
  db.sqlite.exec(`
    UPDATE attendance_logs
    SET employee_id = (
      SELECT adp.employee_id FROM attendance_device_pins adp
      WHERE adp.device_id = attendance_logs.device_id
        AND adp.device_pin = attendance_logs.employee_no
      LIMIT 1
    )
    WHERE employee_id IS NULL
      AND device_id > 0
      AND EXISTS (
        SELECT 1 FROM attendance_device_pins adp
        WHERE adp.device_id = attendance_logs.device_id
          AND adp.device_pin = attendance_logs.employee_no
      );
  `);

  db.sqlite.exec(`
    UPDATE attendance_logs
    SET nama_karyawan = (SELECT e.nama_resmi FROM attendance_employees e WHERE e.id = attendance_logs.employee_id)
    WHERE employee_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM attendance_employees e WHERE e.id = attendance_logs.employee_id)
      AND (nama_karyawan IS NULL OR nama_karyawan = '' OR nama_karyawan LIKE '%Tanpa Relasi%');
  `);

  // Link users (role='karyawan') -> attendance_employees.id & company_id
  db.sqlite.exec(`
    UPDATE users
    SET employee_id = (
          SELECT e.id FROM attendance_employees e
          WHERE e.employee_no = users.employee_no AND (users.nama_outlet = '' OR LOWER(e.nama_outlet) = LOWER(users.nama_outlet))
          LIMIT 1
        ),
        company_id = (
          SELECT e.company_id FROM attendance_employees e
          WHERE e.employee_no = users.employee_no AND (users.nama_outlet = '' OR LOWER(e.nama_outlet) = LOWER(users.nama_outlet))
          LIMIT 1
        )
    WHERE role = 'karyawan' AND employee_no != '' AND employee_id IS NULL;
  `);
}

function normalizeAttendAppStatus(rawStatus) {
  const s = String(rawStatus || '').trim();
  if (!s) return 'Check-In';
  // Hikvision sends camelCase ("checkOut"); ZKTeco sends "Check Out", "Overtime Out", "Break Out"
  if (/\b(?:check[-_\s]?out|overtime[-_\s]?out|break[-_\s]?out|out|keluar)\b/i.test(s) || /checkout$/i.test(s)) {
    return 'Check-Out';
  }
  return 'Check-In';
}

function parseEventKaryawanTokens(karyawanRaw) {
  const s = String(karyawanRaw || '').trim();
  if (!s || /Tanpa Relasi/i.test(s)) return null;
  const pinMatch = s.match(/^(-?\d+)-\s*/);
  const kPin = pinMatch ? pinMatch[1].trim() : '';
  const body = pinMatch ? s.slice(pinMatch[0].length) : s;
  const pipeIdx = body.indexOf('|');
  const mainPart = pipeIdx >= 0 ? body.slice(0, pipeIdx).trim() : body;
  const divPart = pipeIdx >= 0 ? body.slice(pipeIdx + 1).trim().toLowerCase() : '';
  const nickMatch = mainPart.match(/\(([^)]+)\)/);
  const nick = nickMatch ? nickMatch[1].trim().toLowerCase() : '';
  const nameRaw = (nickMatch ? mainPart.slice(0, mainPart.indexOf('(')) : mainPart).trim().toLowerCase();
  const words = nameRaw.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length && !nick) return null;
  return { kPin, nick, words, divPart };
}

function buildEmployeeSearchIndex(allEmps) {
  return (allEmps || []).map((e) => {
    const label = String(e.nama_resmi || e.raw_name || '').trim();
    const nickMatch = label.match(/\(([^)]+)\)/);
    const nick = nickMatch ? nickMatch[1].trim().toLowerCase() : '';
    const baseName = (nickMatch ? label.slice(0, label.indexOf('(')) : label).trim().toLowerCase();
    const words = baseName.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    return {
      ...e,
      _outletLow: String(e.nama_outlet || '').toLowerCase().trim(),
      _divLow: String(e.divisi || '').toLowerCase().trim(),
      _nick: nick,
      _words: words
    };
  });
}

function resolveEmployeeForEvent(karyawanRaw, outletName, indexedEmps) {
  const parsed = parseEventKaryawanTokens(karyawanRaw);
  if (!parsed || !indexedEmps.length) return null;
  const targetOutletCanon = normalizeOutletName(outletName) || String(outletName || '').trim();
  const targetOutletLow = targetOutletCanon.toLowerCase();
  const firstWord = parsed.words[0] || '';

  let best = null;
  let bestScore = 0;

  for (const e of indexedEmps) {
    let nameScore = 0;
    const eFirst = e._words[0] || '';
    if (firstWord && eFirst) {
      if (firstWord === eFirst) {
        nameScore += 75;
      } else if (firstWord.length >= 4 && eFirst.length >= 4 && (eFirst.startsWith(firstWord) || firstWord.startsWith(eFirst))) {
        nameScore += 45;
      }
    }
    if (parsed.nick && e._nick && parsed.nick === e._nick) {
      nameScore += 70;
    } else if (parsed.nick && e._words.includes(parsed.nick)) {
      nameScore += 45;
    }
    for (let i = 1; i < parsed.words.length; i++) {
      const w = parsed.words[i];
      if (!w) continue;
      if (w.length >= 2 && e._words.some((ew, idx) => idx > 0 && (ew === w || (ew.length >= 3 && ew.startsWith(w))))) {
        nameScore += 25;
      } else if (w.length === 1 && nameScore > 0 && e._words.some((ew, idx) => idx > 0 && ew.startsWith(w))) {
        nameScore += 15;
      }
    }
    if (nameScore < 45) continue;

    let score = nameScore;
    const eOutletCanon = normalizeOutletName(e._outletLow) || e._outletLow;
    if (targetOutletLow && (e._outletLow === targetOutletLow || eOutletCanon.toLowerCase() === targetOutletLow)) {
      score += 120;
    }
    if (parsed.kPin && String(e.employee_no || '').trim() === parsed.kPin) score += 40;
    if (parsed.divPart && e._divLow && (e._divLow.includes(parsed.divPart) || parsed.divPart.includes(e._divLow))) score += 20;

    if (score >= 95 && score > bestScore) {
      bestScore = score;
      best = e;
    }
  }
  return best;
}

function syncDevicesAndEvents(alatHtml, eventRows, alatRows = []) {
  const modals = [...String(alatHtml || '').matchAll(/<form[^>]*action="([^"]*alat-absen\/\d+)"[^>]*>([\s\S]*?)<\/form>/gi)];
  const deviceMap = {};

  const existingDevs = db.sqlite.prepare('SELECT id, nama_outlet, nama_alat, merk, tipe, connector_code FROM attendance_devices').all();
  for (const d of existingDevs) {
    if (!d.nama_alat) continue;
    deviceMap[d.nama_alat.toLowerCase().trim()] = {
      id: d.id,
      outlet: d.nama_outlet,
      merk: d.merk || 'ZKTeco'
    };
  }

  const findDev = db.sqlite.prepare('SELECT id, nama_outlet, merk, tipe, connector_code FROM attendance_devices WHERE connector_code = ? OR LOWER(nama_alat) = LOWER(?)');
  const updDev = db.sqlite.prepare(`UPDATE attendance_devices SET nama_outlet = ?, merk = ?, tipe = CASE WHEN ? != '' THEN ? ELSE tipe END, connector_code = CASE WHEN ? != '' THEN ? ELSE connector_code END, status_koneksi = ?, last_sync_at = CURRENT_TIMESTAMP WHERE id = ?`);
  const insDev = db.sqlite.prepare(`INSERT INTO attendance_devices (nama_outlet, nama_alat, merk, tipe, connector_code, ip_address, port, status_koneksi, last_sync_at) VALUES (?, ?, ?, ?, ?, 'connector', ?, ?, CURRENT_TIMESTAMP)`);

  let syncedDevices = 0;

  for (const m of modals) {
    const name = (m[2].match(/name="name"\s+value="([^"]*)"/i) || [])[1] || '';
    const brand = (m[2].match(/name="brand"\s+value="([^"]*)"/i) || [])[1] || 'ZKTeco';
    const type = (m[2].match(/name="type"\s+value="([^"]*)"/i) || [])[1] || '';
    const code = (m[2].match(/value="([A-Za-z0-9]{12,24})"\s+readonly/i) || [])[1] || '';
    const rawCompany = cleanText((m[2].match(/<option[^>]*selected[^>]*>([\s\S]*?)<\/option>/i) || [])[1] || '');
    const company = normalizeOutletName(rawCompany) || rawCompany;
    if (!name) continue;

    const ex = findDev.get(code, name);
    if (ex) {
      updDev.run(company || ex.nama_outlet, brand || ex.merk, type, type, code, code, 'Online', ex.id);
      deviceMap[name.toLowerCase().trim()] = { id: ex.id, outlet: company || ex.nama_outlet, merk: brand || ex.merk };
    } else {
      const genCode = code || require('crypto').randomBytes(8).toString('hex');
      const info = insDev.run(company || name, name, brand, type, genCode, /hik/i.test(brand) ? 80 : 4370, 'Online');
      deviceMap[name.toLowerCase().trim()] = { id: Number(info.lastInsertRowid), outlet: company || name, merk: brand };
    }
    syncedDevices++;
  }

  for (const row of (alatRows || [])) {
    const name = String(row['Nama'] || '').trim();
    if (!name) continue;
    const rawCompany = String(row['Badan Usaha'] || '').trim() || name;
    const company = normalizeOutletName(rawCompany) || rawCompany;
    const brandRaw = String(row['Merk'] || '').trim();
    const brand = /hik/i.test(brandRaw) ? 'Hikvision' : (/zk/i.test(brandRaw) ? 'ZKTeco' : (brandRaw || 'ZKTeco'));
    const tipe = String(row['Tipe'] || '').trim();
    const statusText = /offline/i.test(String(row['Status'] || '')) ? 'Offline' : 'Online';
    const key = name.toLowerCase();

    const ex = findDev.get('__no_code__', name);
    if (ex) {
      updDev.run(company, brand, tipe, tipe, '', '', statusText, ex.id);
      deviceMap[key] = { id: ex.id, outlet: company, merk: brand };
    } else {
      const genCode = require('crypto').randomBytes(8).toString('hex');
      const info = insDev.run(company, name, brand, tipe, genCode, brand === 'Hikvision' ? 80 : 4370, statusText);
      deviceMap[key] = { id: Number(info.lastInsertRowid), outlet: company, merk: brand };
    }
    syncedDevices++;
  }

  const allEmps = db.sqlite.prepare('SELECT id, nama_outlet, employee_no, raw_name, nama_resmi, divisi FROM attendance_employees').all();
  const indexedEmps = buildEmployeeSearchIndex(allEmps);

  const pinMap = new Map();
  const existingPins = db.sqlite.prepare('SELECT device_id, device_pin, employee_id FROM attendance_device_pins').all();
  for (const p of existingPins) {
    pinMap.set(`${p.device_id}::${p.device_pin}`, Number(p.employee_id));
  }
  const upsertDevicePin = db.sqlite.prepare(`
    INSERT INTO attendance_device_pins (device_id, device_pin, employee_id, source, updated_at)
    VALUES (?, ?, ?, 'attendapp', CURRENT_TIMESTAMP)
    ON CONFLICT(device_id, device_pin) DO UPDATE SET
      employee_id = excluded.employee_id,
      source = CASE WHEN attendance_device_pins.source = 'manual' THEN attendance_device_pins.source ELSE 'attendapp' END,
      updated_at = CURRENT_TIMESTAMP
  `);

  // Index existing logs to prevent AUTOINCREMENT churn and repair misclassified ZKTeco statuses/merks/employees cleanly
  const existingByKey = new Map();
  const existingRows = db.sqlite.prepare('SELECT id, device_id, employee_no, employee_id, waktu_absen, status_absen, merk, nama_karyawan FROM attendance_logs').all();
  for (const r of existingRows) {
    existingByKey.set(`${r.device_id}::${r.employee_no}::${r.waktu_absen}`, r);
  }

  let logsInserted = 0;
  let logsUpdated = 0;
  const insLog = db.sqlite.prepare(`
    INSERT OR IGNORE INTO attendance_logs (device_id, nama_outlet, merk, employee_no, employee_id, nama_karyawan, waktu_absen, status_absen, verify_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Connector')
  `);
  const updLog = db.sqlite.prepare(`
    UPDATE attendance_logs
    SET device_id = ?,
        nama_outlet = CASE WHEN ? != '' THEN ? ELSE nama_outlet END,
        status_absen = ?,
        employee_id = ?,
        merk = CASE WHEN ? != '' THEN ? ELSE merk END,
        nama_karyawan = CASE WHEN ? != '' THEN ? ELSE nama_karyawan END
    WHERE id = ?
  `);
  const delLogById = db.sqlite.prepare('DELETE FROM attendance_logs WHERE id = ?');

  db.sqlite.exec('BEGIN IMMEDIATE');
  try {
    for (const r of (eventRows || [])) {
      const karyawan = String(r['Karyawan'] || '').trim();
      const person = String(r['Person'] || '').trim();
      const alatName = String(r['Alat Absen'] || '').trim();
      const waktuRaw = String(r['Waktu'] || '').trim();
      const attdStatus = normalizeAttendAppStatus(r['AttdStatus']);
      if (!waktuRaw || (!karyawan && !person)) continue;

      const dev = deviceMap[alatName.toLowerCase()] || { id: 0, outlet: alatName, merk: '' };
      let waktuIso = waktuRaw;
      const dm = waktuRaw.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2})$/);
      if (dm) waktuIso = `${dm[3]}-${dm[2]}-${dm[1]} ${dm[4]}`;
      const empNo = (person.split('-')[0] || karyawan.split('-')[0] || person).trim();
      if (!empNo) continue;

      const resolvedEmp = resolveEmployeeForEvent(karyawan, dev.outlet, indexedEmps);
      let resolvedEmpId = resolvedEmp ? Number(resolvedEmp.id) : null;
      if (resolvedEmpId && dev.id > 0) {
        const pinKey = `${dev.id}::${empNo}`;
        if (pinMap.get(pinKey) !== resolvedEmpId) {
          upsertDevicePin.run(dev.id, empNo, resolvedEmpId);
          pinMap.set(pinKey, resolvedEmpId);
        }
      } else if (!resolvedEmpId && dev.id > 0) {
        resolvedEmpId = pinMap.get(`${dev.id}::${empNo}`) || null;
      }

      const rawLabel = karyawan && !/Tanpa Relasi/i.test(karyawan) ? karyawan : (person || karyawan);
      const targetName = resolvedEmp ? resolvedEmp.nama_resmi : rawLabel;
      const targetKey = `${dev.id}::${empNo}::${waktuIso}`;
      const zeroKey = `0::${empNo}::${waktuIso}`;

      // Remove stale device_id=0 row when resolved device_id already exists
      if (dev.id > 0 && existingByKey.has(zeroKey)) {
        const staleZero = existingByKey.get(zeroKey);
        if (existingByKey.has(targetKey)) {
          delLogById.run(staleZero.id);
          existingByKey.delete(zeroKey);
        } else {
          updLog.run(dev.id, dev.outlet, dev.outlet, attdStatus, resolvedEmpId, dev.merk, dev.merk, targetName, targetName, staleZero.id);
          existingByKey.delete(zeroKey);
          staleZero.device_id = dev.id;
          staleZero.employee_id = resolvedEmpId;
          staleZero.status_absen = attdStatus;
          if (dev.merk) staleZero.merk = dev.merk;
          staleZero.nama_karyawan = targetName;
          existingByKey.set(targetKey, staleZero);
          logsUpdated++;
          continue;
        }
      }

      const existing = existingByKey.get(targetKey);
      if (existing) {
        const existingEmpId = existing.employee_id ? Number(existing.employee_id) : null;
        const needsStatusFix = existing.status_absen !== attdStatus;
        const needsEmpFix = existingEmpId !== resolvedEmpId;
        const needsMerkFix = (!existing.merk || !String(existing.merk).trim()) && Boolean(dev.merk);
        const needsNameFix = targetName && existing.nama_karyawan !== targetName;
        if (needsStatusFix || needsEmpFix || needsMerkFix || needsNameFix) {
          updLog.run(existing.device_id, '', '', attdStatus, resolvedEmpId, dev.merk, dev.merk, targetName, targetName, existing.id);
          existing.status_absen = attdStatus;
          existing.employee_id = resolvedEmpId;
          if (dev.merk) existing.merk = dev.merk;
          if (targetName) existing.nama_karyawan = targetName;
          logsUpdated++;
        }
        continue;
      }

      const info = insLog.run(dev.id, dev.outlet, dev.merk, empNo, resolvedEmpId, targetName, waktuIso, attdStatus);
      if (info.changes > 0) {
        existingByKey.set(targetKey, {
          id: Number(info.lastInsertRowid),
          device_id: dev.id,
          employee_no: empNo,
          employee_id: resolvedEmpId,
          waktu_absen: waktuIso,
          status_absen: attdStatus,
          merk: dev.merk,
          nama_karyawan: targetName
        });
        logsInserted++;
      }
    }
    db.sqlite.exec('COMMIT');
  } catch (err) {
    try { db.sqlite.exec('ROLLBACK'); } catch {}
    throw err;
  }

  return { devices: syncedDevices || Object.keys(deviceMap).length, logsInserted, logsUpdated };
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
    let alatRows = [];
    let companyRows = [];
    let divisionRows = [];
    let eventRows = [];
    let empRows = [];
    let whRows = [];
    let schHeaders = [];
    let schRows = [];

    for (const ep of ATTENDAPP_ENDPOINTS) {
      const res = await httpReq(`${baseUrl}${ep.path}`, { headers: hdr });
      if (ep.key === 'alat_absen') alatHtml = res.body;
      const { headers, rows } = extractFirstTable(res.body);
      if (ep.key === 'alat_absen') alatRows = rows;
      if (ep.key === 'company') companyRows = rows;
      if (ep.key === 'division') divisionRows = rows;
      if (ep.key === 'karyawan') empRows = rows;
      if (ep.key === 'event_absensi') eventRows = rows;
      if (ep.key === 'working_hour') whRows = rows;
      if (ep.key === 'schedules') { schHeaders = headers; schRows = rows; }
      counts[ep.key] = rows.length;
      upsertSnap.run(ep.key, ep.path, rows.length, JSON.stringify(headers), JSON.stringify(rows));
    }

    const empResult = upsertEmployeesFromRows(empRows, companyRows, divisionRows);
    const devResult = syncDevicesAndEvents(alatHtml, eventRows, alatRows);
    reconcileRelations();
    syncWorkingHoursAndSchedules(whRows, schHeaders, schRows, companyRows);
    if ((devResult.logsInserted || 0) > 0 || (devResult.logsUpdated || 0) > 0) {
      try {
        require('./attendanceLeaveService').emitAttendanceChange({ type: 'attendapp_sync', logsInserted: devResult.logsInserted });
      } catch {}
    }
    const summary = `Karyawan: ${empRows.length} (+${empResult.inserted}/${empResult.updated} upd), Alat: ${devResult.devices}, Log Baru: ${devResult.logsInserted}, Diperbaiki: ${devResult.logsUpdated || 0}`;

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

async function pushEmployeeProfileToAttendApp(emp) {
  const baseUrl = (process.env.ATTD_URL || '').replace(/\/+$/, '');
  const email = process.env.ATTD_EMAIL || '';
  const password = process.env.ATTD_PASSWORD || '';
  if (!baseUrl || !email || !password || !emp || !emp.attendapp_id) {
    return { pushed: false, skipped: true, reason: 'AttendApp credentials atau attendapp_id tidak tersedia.' };
  }

  try {
    const snap = getSnapshot('karyawan');
    const matchRow = (snap.rows || []).find((r) => Number(r?._meta?.id) === Number(emp.attendapp_id));
    const meta = matchRow?._meta || {};
    if (!meta.division_id) {
      return { pushed: false, skipped: true, reason: 'Metadata division_id AttendApp belum tersedia.' };
    }

    const lp = await httpReq(`${baseUrl}/login`);
    let cookies = mergeCookies([], lp.headers['set-cookie']);
    const csrf = (lp.body.match(/name="_token"\s+value="([^"]+)"/i) || [])[1];
    if (!csrf) return { pushed: false, reason: 'CSRF token login AttendApp tidak ditemukan.' };

    const loginBody = new URLSearchParams({ _token: csrf, email, password }).toString();
    const lr = await httpReq(`${baseUrl}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(loginBody),
        Cookie: cookies.join('; ')
      },
      body: loginBody
    });
    cookies = mergeCookies(cookies, lr.headers['set-cookie']);
    if (lr.status !== 302) return { pushed: false, reason: `Login AttendApp HTTP ${lr.status}` };

    const dash = await httpReq(`${baseUrl}/employe?company_id=`, { headers: { Cookie: cookies.join('; ') } });
    const patchCsrf = (dash.body.match(/name="csrf-token"\s+content="([^"]+)"/i) || dash.body.match(/name="_token"\s+value="([^"]+)"/i) || [])[1] || csrf;
    const payload = new URLSearchParams({
      _token: patchCsrf,
      _method: 'PATCH',
      name: emp.nama_resmi || meta.name || '',
      gender: meta.gender || (/perempuan/i.test(emp.jenis_kelamin || '') ? 'P' : 'L'),
      division_id: String(meta.division_id),
      ...(meta.position_id ? { position_id: String(meta.position_id) } : {}),
      hired: emp.hired_date || meta.hired || new Date().toISOString().slice(0, 10),
      birth: emp.tanggal_lahir || meta.birth || '',
      email: emp.email || '',
      address: emp.address || '',
      phone: emp.no_hp || '',
      bank: emp.bank || '',
      no_rekening: emp.no_rekening || '',
      nama_rekening: emp.nama_rekening || ''
    }).toString();

    const updRes = await httpReq(`${baseUrl}/employe/${encodeURIComponent(emp.attendapp_id)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(payload),
        Cookie: cookies.join('; ')
      },
      body: payload
    });
    return { pushed: updRes.status >= 200 && updRes.status < 400, status: updRes.status };
  } catch (err) {
    return { pushed: false, reason: err?.message || 'Push gagal' };
  }
}

module.exports = {
  ATTENDAPP_ENDPOINTS,
  normalizeAttendAppStatus,
  resolveEmployeeForEvent,
  syncDevicesAndEvents,
  upsertEmployeesFromRows,
  syncWorkingHoursAndSchedules,
  pushEmployeeProfileToAttendApp,
  syncAllFromAttendApp,
  reconcileRelations,
  getSnapshot,
  getSyncStatus,
  startAutoSyncLoop
};
