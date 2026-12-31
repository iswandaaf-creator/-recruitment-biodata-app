const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { normalizeAttendAppStatus, syncDevicesAndEvents } = require('./attendAppSyncService');

test('attendAppSyncService ZKTeco status & device reconciliation', async (t) => {
  const testAlat = `Absen Test ZKTeco ${Date.now()}`;
  const testOutlet = `KOV TEST OUTLET ${Date.now()}`;
  const testPin = `99${String(Date.now()).slice(-4)}`;

  t.after(() => {
    db.sqlite.prepare('DELETE FROM attendance_logs WHERE nama_outlet = ? OR employee_no = ?').run(testOutlet, testPin);
    db.sqlite.prepare('DELETE FROM attendance_devices WHERE nama_alat = ?').run(testAlat);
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
        Karyawan: `${testPin}-Budi Bar`,
        Person: `${testPin}-Budi`,
        'Alat Absen': testAlat,
        Waktu: '31/12/2026 07:05:00',
        AttdStatus: 'Check In'
      },
      {
        Karyawan: `${testPin}-Budi Bar`,
        Person: `${testPin}-Budi`,
        'Alat Absen': testAlat,
        Waktu: '31/12/2026 16:08:00',
        AttdStatus: 'Check Out'
      },
      {
        Karyawan: `${testPin}-Budi Bar`,
        Person: `${testPin}-Budi`,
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
    assert.equal(saved[2].nama_karyawan, `${testPin}-Budi Bar`);

    // Second run on identical data must produce zero inserts and zero updates (no AUTOINCREMENT churn)
    const secondRes = syncDevicesAndEvents('', events, alatRows);
    assert.equal(secondRes.logsInserted, 0);
    assert.equal(secondRes.logsUpdated, 0);
  });
});
