const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const {
  normalizeAttendAppStatus,
  syncDevicesAndEvents,
  upsertEmployeesFromRows,
  syncWorkingHoursAndSchedules
} = require('./attendAppSyncService');

test('attendAppSyncService ZKTeco status & device reconciliation', async (t) => {
  const testAlat = `Absen Test ZKTeco ${Date.now()}`;
  const testOutlet = `KOV TEST OUTLET ${Date.now()}`;
  const testPin = `99${String(Date.now()).slice(-4)}`;
  const synthAidBase = 900000 + Math.floor(Math.random() * 90000);

  t.after(() => {
    const dev = db.sqlite.prepare('SELECT id FROM attendance_devices WHERE nama_alat = ?').get(testAlat);
    if (dev) {
      db.sqlite.prepare('DELETE FROM attendance_device_pins WHERE device_id = ?').run(dev.id);
    }
    db.sqlite.prepare('DELETE FROM attendance_logs WHERE nama_outlet = ? OR employee_no = ?').run(testOutlet, testPin);
    db.sqlite.prepare('DELETE FROM employee_schedules WHERE nama_outlet = ?').run(testOutlet);
    db.sqlite.prepare('DELETE FROM working_hours WHERE nama_outlet = ?').run(testOutlet);
    db.sqlite.prepare('DELETE FROM attendance_devices WHERE nama_alat = ?').run(testAlat);
    db.sqlite.prepare('DELETE FROM attendance_employees WHERE nama_outlet = ?').run(testOutlet);
  });

  await t.test('normalizes both Hikvision and ZKTeco Check-In / Check-Out variants cleanly', () => {
    assert.equal(normalizeAttendAppStatus('checkIn'), 'Check-In');
    assert.equal(normalizeAttendAppStatus('Check In'), 'Check-In');
    assert.equal(normalizeAttendAppStatus('checkOut'), 'Check-Out');
    assert.equal(normalizeAttendAppStatus('Check Out'), 'Check-Out');
    assert.equal(normalizeAttendAppStatus('Overtime Out'), 'Check-Out');
    assert.equal(normalizeAttendAppStatus('Break Out'), 'Check-Out');
    assert.equal(normalizeAttendAppStatus(''), 'Check-In');
  });

  await t.test('registers missing device from alatRows, repairs misclassified ZKTeco Check-Outs & empty merk, and avoids repeat churn', () => {
    const alatRows = [{
      '#': '1',
      Nama: testAlat,
      Status: 'Online',
      'Badan Usaha': testOutlet,
      Merk: 'ZKTeco',
      Tipe: 'SenseFace 3A'
    }];

    // First insert a simulated broken legacy row (device_id=0, empty merk, wrong Check-In status for a Check Out tap)
    db.sqlite.prepare(
      `INSERT INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode)
       VALUES (0, ?, '', ?, '- Tanpa Relasi Karyawan', '2026-12-31 23:10:00', 'Check-In', 'Connector')`
    ).run(testAlat, testPin);

    const events = [
      {
        Karyawan: `${testPin}-Zyxwvut TestOnly`,
        Person: `${testPin}-Zyx`,
        'Alat Absen': testAlat,
        Waktu: '31/12/2026 07:05:00',
        AttdStatus: 'Check In'
      },
      {
        Karyawan: `${testPin}-Zyxwvut TestOnly`,
        Person: `${testPin}-Zyx`,
        'Alat Absen': testAlat,
        Waktu: '31/12/2026 16:08:00',
        AttdStatus: 'Check Out'
      },
      {
        Karyawan: `${testPin}-Zyxwvut TestOnly`,
        Person: `${testPin}-Zyx`,
        'Alat Absen': testAlat,
        Waktu: '31/12/2026 23:10:00',
        AttdStatus: 'Overtime Out'
      }
    ];

    const firstRes = syncDevicesAndEvents('', events, alatRows);
    assert.equal(firstRes.logsInserted, 2);
    assert.equal(firstRes.logsUpdated, 1);

    const dev = db.sqlite.prepare('SELECT id, merk, nama_outlet FROM attendance_devices WHERE nama_alat = ?').get(testAlat);
    assert.ok(dev && dev.id > 0);
    assert.equal(dev.merk, 'ZKTeco');

    const saved = db.sqlite.prepare(
      'SELECT device_id, nama_outlet, merk, status_absen, waktu_absen, nama_karyawan FROM attendance_logs WHERE device_id = ? ORDER BY waktu_absen ASC'
    ).all(dev.id);
    assert.equal(saved.length, 3);
    assert.equal(saved[0].status_absen, 'Check-In');
    assert.equal(saved[1].status_absen, 'Check-Out');
    assert.equal(saved[2].status_absen, 'Check-Out');
    assert.equal(saved[2].merk, 'ZKTeco');
    assert.equal(saved[2].nama_karyawan, `${testPin}-Zyxwvut TestOnly`);

    // Second run on identical data must produce zero inserts and zero updates (no AUTOINCREMENT churn)
    const secondRes = syncDevicesAndEvents('', events, alatRows);
    assert.equal(secondRes.logsInserted, 0);
    assert.equal(secondRes.logsUpdated, 0);
  });

  await t.test('keeps duplicate division IDs distinct and resolves ZKTeco machine PINs without cross-employee collisions', () => {
    const empRows = [
      {
        ID: '1',
        Nama: `MOCHAMAD YP (YOGHA) LEADER KITCHEN | Kitchen | ${testOutlet} YOGHA LEADER KITCHEN | Kitchen | KTO`,
        _meta: { id: synthAidBase + 1, id_on_company: 1, name: 'MOCHAMAD YOGHA PRATAMA', initial_name: 'YOGHA' }
      },
      {
        ID: '1',
        Nama: `DIMAS RIZAL A (DIMAS) lead bar | Bar | ${testOutlet} DIMAS lead bar | Bar | KTO`,
        _meta: { id: synthAidBase + 2, id_on_company: 1, name: 'DIMAS RIZAL ARDIANSYAH', initial_name: 'DIMAS' }
      },
      {
        ID: '8',
        Nama: `RAMA APRILIA P (RAMA) Bar | ${testOutlet} RAMA Bar | KTO`,
        _meta: { id: synthAidBase + 3, id_on_company: 8, name: 'RAMA APRILIA PRATAMA', initial_name: 'RAMA' }
      },
      {
        ID: '65',
        Nama: `ZEELDA CHRISTINE A (ZEELDA) Bar | ${testOutlet} ZEELDA Bar | KTO`,
        _meta: { id: synthAidBase + 4, id_on_company: 65, name: 'ZEELDA CHRISTINE ADELINE', initial_name: 'ZEELDA' }
      }
    ];
    const companyRows = [{ '#': '99', 'Nama Perusahaan': testOutlet, Inisial: 'KTO' }];
    const upRes = upsertEmployeesFromRows(empRows, companyRows);
    assert.equal(upRes.inserted, 4);

    const empYogha = db.sqlite.prepare('SELECT id, nama_resmi FROM attendance_employees WHERE attendapp_id = ?').get(synthAidBase + 1);
    const empDimas = db.sqlite.prepare('SELECT id, nama_resmi FROM attendance_employees WHERE attendapp_id = ?').get(synthAidBase + 2);
    const empRama = db.sqlite.prepare('SELECT id, nama_resmi FROM attendance_employees WHERE attendapp_id = ?').get(synthAidBase + 3);
    const empZeelda = db.sqlite.prepare('SELECT id, nama_resmi FROM attendance_employees WHERE attendapp_id = ?').get(synthAidBase + 4);
    assert.ok(empYogha && empDimas && empRama && empZeelda);

    const alatRows = [{ '#': '1', Nama: testAlat, Status: 'Online', 'Badan Usaha': testOutlet, Merk: 'ZKTeco', Tipe: 'SenseFace 3A' }];
    // Simulate a legacy broken log where PIN 65 (Rama's machine PIN) was wrongly attached to Zeelda
    const dev = db.sqlite.prepare('SELECT id FROM attendance_devices WHERE nama_alat = ?').get(testAlat);
    db.sqlite.prepare(
      `INSERT INTO attendance_logs (device_id, nama_outlet, merk, employee_no, employee_id, nama_karyawan, waktu_absen, status_absen, verify_mode)
       VALUES (?, ?, 'ZKTeco', '65', ?, 'ZEELDA CHRISTINE ADELINE (ZEELDA)', '2026-12-31 07:10:00', 'Check-In', 'Connector')`
    ).run(dev.id, testOutlet, empZeelda.id);

    const events = [
      { Karyawan: '8-RAMA APRILIA P (RAMA) Bar', Person: '65-RAMA AP', 'Alat Absen': testAlat, Waktu: '31/12/2026 07:10:00', AttdStatus: 'Check In' },
      { Karyawan: '1-MOCHAMAD YP (YOGHA) LEADER KITCHEN | Kitchen', Person: '11-YOGHA', 'Alat Absen': testAlat, Waktu: '31/12/2026 08:00:00', AttdStatus: 'Check In' },
      { Karyawan: '1-DIMAS RIZAL A (DIMAS) lead bar | Bar', Person: '45-DIMAS', 'Alat Absen': testAlat, Waktu: '31/12/2026 09:00:00', AttdStatus: 'Check In' },
      { Karyawan: '- Tanpa Relasi Karyawan', Person: '999-TAMU', 'Alat Absen': testAlat, Waktu: '31/12/2026 10:00:00', AttdStatus: 'Check In' }
    ];

    syncDevicesAndEvents('', events, alatRows);

    const log65 = db.sqlite.prepare('SELECT employee_id, nama_karyawan FROM attendance_logs WHERE device_id = ? AND employee_no = ?').get(dev.id, '65');
    const log11 = db.sqlite.prepare('SELECT employee_id, nama_karyawan FROM attendance_logs WHERE device_id = ? AND employee_no = ?').get(dev.id, '11');
    const log45 = db.sqlite.prepare('SELECT employee_id, nama_karyawan FROM attendance_logs WHERE device_id = ? AND employee_no = ?').get(dev.id, '45');
    const log999 = db.sqlite.prepare('SELECT employee_id, nama_karyawan FROM attendance_logs WHERE device_id = ? AND employee_no = ?').get(dev.id, '999');

    assert.equal(log65.employee_id, empRama.id);
    assert.equal(log65.nama_karyawan, empRama.nama_resmi);
    assert.equal(log11.employee_id, empYogha.id);
    assert.equal(log45.employee_id, empDimas.id);
    assert.equal(log999.employee_id, null);
  });

  await t.test('infers employee divisi accurately and cleans/links AttendApp schedules cleanly while purging stale duplicates', () => {
    const empRama = db.sqlite.prepare('SELECT id, divisi FROM attendance_employees WHERE attendapp_id = ?').get(synthAidBase + 3);
    assert.ok(empRama);
    assert.equal(empRama.divisi, 'Bar');

    // Insert an old stale unlinked/duplicated schedule label for Rama that must be superseded
    db.sqlite.prepare(
      `INSERT INTO employee_schedules (employee_id, employee_name_raw, nama_outlet, senin)
       VALUES (?, ?, ?, '-')`
    ).run(empRama.id, `RAMA LEGACY OLD ${testOutlet}`, testOutlet);

    const companyRows = [{ '#': '99', 'Nama Perusahaan': testOutlet, Inisial: 'KTO' }];
    const whRows = [
      { Nama: 'Morning', Singkatan: 'M', 'Jam Masuk': '07:00', 'Jam Keluar': '16:00', Untuk: 'Divisi', 'Terkait dengan': `${testOutlet}->Bar` },
      { Nama: 'Midnight', Singkatan: 'MN', 'Jam Masuk': '15:00', 'Jam Keluar': '00:00', Untuk: 'Divisi', 'Terkait dengan': `${testOutlet}->Bar` }
    ];
    const schHeaders = ['#', 'Nama', '28 senin', '29 selasa', '30 rabu', '31 kamis', '1 jumat', '2 sabtu', '3 minggu'];
    const schRows = [
      {
        '#': '1',
        Nama: `RAMA APRILIA P (RAMA) Bar | ${testOutlet} RAMA Bar | KTO`,
        '28 senin': 'M M-Morning Saving...',
        '29 selasa': 'MN MN-Midnight Saving...',
        '30 rabu': 'OFF OFF Saving...',
        '31 kamis': 'Pilih Pilih Saving...',
        '1 jumat': 'M M-Morning Saving...',
        '2 sabtu': 'M M-Morning Saving...',
        '3 minggu': 'OFF OFF Saving...'
      }
    ];

    syncWorkingHoursAndSchedules(whRows, schHeaders, schRows, companyRows);

    const savedRows = db.sqlite.prepare('SELECT * FROM employee_schedules WHERE employee_id = ?').all(empRama.id);
    assert.equal(savedRows.length, 1);
    assert.equal(savedRows[0].senin, 'Morning');
    assert.equal(savedRows[0].selasa, 'Midnight');
    assert.equal(savedRows[0].rabu, 'OFF');
    assert.equal(savedRows[0].kamis, '-');
    assert.equal(savedRows[0].nama_outlet, testOutlet);

    const whSaved = db.sqlite.prepare('SELECT * FROM working_hours WHERE nama_outlet = ? ORDER BY jam_masuk ASC').all(testOutlet);
    assert.equal(whSaved.length, 2);
    assert.equal(whSaved[0].jam_masuk, '07:00');
  });
});
