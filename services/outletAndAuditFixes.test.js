const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const db = require('../db');
const outletRegistry = require('./outletRegistry');
const {
  upsertEmployeesFromRows,
  syncWorkingHoursAndSchedules
} = require('./attendAppSyncService');
const { buildKaryawanWorkspaceData } = require('./karyawanWorkspaceService');
const { listSelfieLogsForValidation } = require('./selfieAttendanceService');

test('outletRegistry enforces 9 canonical outlets, filters dummies, and computes WIB dates accurately', () => {
  const list = outletRegistry.getCanonicalOutletsList();
  assert.equal(list.length, 9);
  assert.ok(list.includes('KOV YARD'));
  assert.ok(list.includes('KOV Koffie Sula / Holding'));
  assert.ok(list.includes('WHIMS Solo'));

  assert.equal(outletRegistry.isDummyOrTestOutlet('Perusahaan 1'), true);
  assert.equal(outletRegistry.isDummyOrTestOutlet('Divisi 1'), true);
  assert.equal(outletRegistry.isDummyOrTestOutlet('Outlet Pekalongan'), true);
  assert.equal(outletRegistry.isDummyOrTestOutlet('KOV Lab Ngaliyan'), false);

  assert.equal(outletRegistry.normalizeOutletName('KOV Yard Solo'), 'KOV YARD');
  assert.equal(outletRegistry.normalizeOutletName('Office Dr. Wahidin'), 'KOV Koffie Sula / Holding');
  assert.equal(outletRegistry.normalizeOutletName('KOV Lab Semarang'), 'KOV Lab Ngaliyan');
  assert.equal(outletRegistry.normalizeOutletName('Perusahaan 1'), '');

  // 2027-01-01 18:56 UTC == 2027-01-02 01:56 WIB (Saturday!)
  const wibEarlyMorningSatUtcMs = Date.UTC(2027, 0, 1, 18, 56, 0);
  assert.equal(outletRegistry.getWibDateStr(0, wibEarlyMorningSatUtcMs), '2027-01-02');
  assert.equal(outletRegistry.getWibWeekdayKey(wibEarlyMorningSatUtcMs), 'sabtu');
});

test('attendAppSyncService assigns unique employee_no, marks resigned R flags, and protects populated schedules', (t) => {
  const aid1 = 970101;
  const aid2 = 970102;
  const aidResign = 970103;
  const aidDummy = 970104;
  const aidOrphan = 970105;

  t.after(() => {
    db.sqlite.prepare('DELETE FROM employee_schedules WHERE employee_id IN (?, ?, ?) OR employee_name_raw LIKE ?')
      .run(aid1, aid2, aidResign, '%AUDIT_EMP_9701%');
    db.sqlite.prepare('DELETE FROM attendance_employees WHERE attendapp_id IN (?, ?, ?, ?, ?)')
      .run(aid1, aid2, aidResign, aidDummy, aidOrphan);
  });

  const companyRows = [
    { '#': '1', 'Nama Perusahaan': 'KOV Lab Ngaliyan', Inisial: 'KLN' },
    { '#': '2', 'Nama Perusahaan': 'Perusahaan 1', Inisial: 'P1' }
  ];

  const empRows = [
    {
      ID: '9',
      Nama: 'AUDIT_EMP_9701_ONE (SATU) Bar | Bar | KOV Lab Ngaliyan SATU Bar | Bar | KLN',
      _meta: { id: aid1, id_on_company: 9, name: 'AUDIT_EMP_9701_ONE', initial_name: 'SATU' }
    },
    {
      ID: '9',
      Nama: 'AUDIT_EMP_9701_TWO (DUA) Kitchen | Kitchen | KOV Lab Ngaliyan DUA Kitchen | Kitchen | KLN',
      _meta: { id: aid2, id_on_company: 9, name: 'AUDIT_EMP_9701_TWO', initial_name: 'DUA' }
    },
    {
      ID: 'R',
      Nama: 'AUDIT_EMP_9701_RESIGN (EX) Bar | Bar | KOV Lab Ngaliyan EX Bar | Bar | KLN',
      _meta: { id: aidResign, id_on_company: 'R', name: 'AUDIT_EMP_9701_RESIGN', initial_name: 'EX' }
    },
    {
      ID: '1',
      Nama: 'Karyawan 1 | Divisi 1 | Perusahaan 1 Karyawan 1 | Divisi 1 | P1',
      _meta: { id: aidDummy, id_on_company: 1, name: 'Karyawan 1', initial_name: 'Karyawan 1' }
    }
  ];

  const res = upsertEmployeesFromRows(empRows, companyRows);
  assert.equal(res.inserted >= 3, true);

  const e1 = db.sqlite.prepare('SELECT id, employee_no, nama_outlet, is_resigned FROM attendance_employees WHERE attendapp_id = ?').get(aid1);
  const e2 = db.sqlite.prepare('SELECT id, employee_no, nama_outlet, is_resigned FROM attendance_employees WHERE attendapp_id = ?').get(aid2);
  const eR = db.sqlite.prepare('SELECT id, employee_no, nama_outlet, is_resigned FROM attendance_employees WHERE attendapp_id = ?').get(aidResign);
  const eD = db.sqlite.prepare('SELECT id FROM attendance_employees WHERE attendapp_id = ?').get(aidDummy);

  assert.ok(e1 && e2 && eR);
  assert.equal(eD, undefined, 'Dummy Perusahaan 1 employee must not be inserted');
  assert.notEqual(e1.employee_no, e2.employee_no, 'Duplicate ID 9 must yield distinct employee_no values');
  assert.equal(e1.employee_no, `KLN-${aid1}`);
  assert.equal(e2.employee_no, `KLN-${aid2}`);
  assert.equal(eR.is_resigned, 1);
  assert.equal(eR.employee_no, `KLN-${aidResign}`);

  // Pre-seed populated portal schedule for e1 and an unlinked orphan row
  db.sqlite.prepare(`
    INSERT INTO employee_schedules (employee_id, employee_name_raw, nama_outlet, senin, selasa, rabu, kamis, jumat, sabtu, minggu)
    VALUES (?, ?, 'KOV Lab Ngaliyan', 'Morning', 'Morning', 'Morning', 'Morning', 'Morning', 'OFF', 'OFF')
  `).run(e1.id, `AUDIT_EMP_9701_ONE (SATU) Bar | KOV Lab Ngaliyan`);
  db.sqlite.prepare(`
    INSERT INTO employee_schedules (employee_id, employee_name_raw, nama_outlet, senin)
    VALUES (NULL, 'AUDIT_EMP_9701_ORPHAN_ROW', 'Perusahaan 1', 'Morning')
  `).run();

  // Incoming AttendApp schedule has all 'Pilih' (-) -> must NOT wipe existing portal schedule!
  const schHeaders = ['#', 'Nama', '28 senin', '29 selasa', '30 rabu', '31 kamis', '1 jumat', '2 sabtu', '3 minggu'];
  const schRows = [
    {
      '#': '1',
      Nama: 'AUDIT_EMP_9701_ONE (SATU) Bar | KOV Lab Ngaliyan SATU Bar | KLN',
      '28 senin': 'Pilih Pilih Saving...',
      '29 selasa': 'Pilih Pilih Saving...',
      '30 rabu': 'Pilih Pilih Saving...',
      '31 kamis': 'Pilih Pilih Saving...',
      '1 jumat': 'Pilih Pilih Saving...',
      '2 sabtu': 'Pilih Pilih Saving...',
      '3 minggu': 'Pilih Pilih Saving...'
    }
  ];
  syncWorkingHoursAndSchedules([], schHeaders, schRows, companyRows);

  const schedAfter = db.sqlite.prepare('SELECT senin FROM employee_schedules WHERE employee_id = ?').get(e1.id);
  assert.equal(schedAfter.senin, 'Morning', 'Existing populated schedule must not be erased by empty AttendApp placeholders');

  const orphanDummyLeft = db.sqlite.prepare("SELECT COUNT(*) AS cnt FROM employee_schedules WHERE employee_name_raw = 'AUDIT_EMP_9701_ORPHAN_ROW'").get().cnt;
  assert.equal(orphanDummyLeft, 0, 'Dummy / orphan unlinked schedules must be purged on schedule sync');

  const ws = buildKaryawanWorkspaceData();
  const hasOrphanOrResignInSched = ws.cleanSchedules.some((s) => s.employee_id === eR.id || !s.employee_id);
  assert.equal(hasOrphanOrResignInSched, false, 'cleanSchedules must only include active linked employees');
});

test('listSelfieLogsForValidation reconciles pending breakdown and views meet accessibility standards', (t) => {
  const today = outletRegistry.getWibDateStr(0);
  const tag = 'audit-selfie-reconcile-' + Date.now();
  const ids = [];

  t.after(() => {
    for (const id of ids) {
      db.sqlite.prepare('DELETE FROM selfie_attendance_logs WHERE id = ?').run(id);
    }
  });

  const ins = db.sqlite.prepare(`
    INSERT INTO selfie_attendance_logs
      (username, nama_karyawan, outlet, status_absen, tanggal, waktu, lokasi, latitude, longitude, distance_m, radius_m, within_radius, validation_status)
    VALUES (?, ?, ?, 'Check-In', ?, '08:05:00', ?, ?, ?, ?, 350, ?, 'Pending')
  `);
  ids.push(Number(ins.run('audit1', `${tag} Within`, 'KOV YARD', today, 'KOV YARD', -7.5724, 110.8195, 25, 1).lastInsertRowid));
  ids.push(Number(ins.run('audit2', `${tag} Outside`, 'KOV YARD', today, 'Luar', -7.5000, 110.8000, 950, 0).lastInsertRowid));
  ids.push(Number(ins.run('audit3', `${tag} NoGPS`, 'KOV YARD', today, 'Manual', null, null, null, null).lastInsertRowid));

  const res = listSelfieLogsForValidation({ startDate: today, endDate: today, search: tag });
  assert.equal(res.summary.pending, 3);
  assert.equal(res.summary.pending_within_radius, 1);
  assert.equal(res.summary.pending_outside_radius, 1);
  assert.equal(res.summary.pending_no_gps, 1);
  assert.equal(
    res.summary.pending,
    res.summary.pending_within_radius + res.summary.pending_outside_radius + res.summary.pending_no_gps
  );

  const viewsDir = path.join(__dirname, '..', 'views');
  const absensiHtml = fs.readFileSync(path.join(viewsDir, 'absensi_admin.ejs'), 'utf8');
  const karyawanHtml = fs.readFileSync(path.join(viewsDir, 'karyawan_admin.ejs'), 'utf8');
  const opSummaryHtml = fs.readFileSync(path.join(viewsDir, 'partials', 'operational_summary.ejs'), 'utf8');
  const cssText = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'css', 'kov-portal.css'), 'utf8');

  assert.match(absensiHtml, /role="tab"[^>]*aria-selected=/);
  assert.match(absensiHtml, /id="empRecapDrawer"[^>]*\binert\b/);
  assert.match(absensiHtml, /id="lateTabTbody"/);
  assert.match(karyawanHtml, /role="tab"[^>]*aria-selected=/);
  assert.match(karyawanHtml, /id="empDrawer"[^>]*\binert\b/);
  assert.match(karyawanHtml, /id="drawerScheduleForm"/);
  assert.match(opSummaryHtml, /Data Awal/);
  assert.match(cssText, /\.ab-drawer:not\(\.open\)/);
  assert.match(cssText, /min-height:\s*44px\s*!important/);
});
