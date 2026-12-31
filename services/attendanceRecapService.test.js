const test = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluateClockIn,
  deduplicateTaps,
  buildAutoAttendanceRecap
} = require('./attendanceRecapService');

test('evaluateClockIn enforces exact 3-minute tolerance', () => {
  assert.equal(evaluateClockIn('06:58:00', '07:00').status_masuk, 'Tepat Waktu');
  assert.equal(evaluateClockIn('07:00:00', '07:00').status_masuk, 'Tepat Waktu');

  const tol1 = evaluateClockIn('07:02:15', '07:00');
  assert.equal(tol1.status_masuk, 'Toleransi');
  assert.equal(tol1.dalam_toleransi, true);

  const tolBoundary = evaluateClockIn('07:03:00', '07:00');
  assert.equal(tolBoundary.status_masuk, 'Toleransi');
  assert.equal(tolBoundary.dalam_toleransi, true);

  const lateBoundary = evaluateClockIn('07:03:01', '07:00');
  assert.equal(lateBoundary.status_masuk, 'Terlambat');
  assert.equal(lateBoundary.dalam_toleransi, false);

  const late5 = evaluateClockIn('07:05:00', '07:00');
  assert.equal(late5.status_masuk, 'Terlambat');
  assert.equal(late5.terlambat_menit, 5);
});

test('deduplicateTaps collapses redundant taps within 5-minute window', () => {
  const clusters = deduplicateTaps([
    { jam: '07:01:05', status_absen: 'Check-In' },
    { jam: '07:01:20', status_absen: 'Check-In' },
    { jam: '07:02:10', status_absen: 'Check-In' },
    { jam: '15:02:00', status_absen: 'Check-Out' },
    { jam: '15:02:30', status_absen: 'Check-Out' }
  ]);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].first.jam, '07:01:05');
  assert.equal(clusters[0].count, 3);
  assert.equal(clusters[1].last.jam, '15:02:30');
  assert.equal(clusters[1].count, 2);
});

test('buildAutoAttendanceRecap eliminates redundancy & applies schedule tolerance', () => {
  // 2026-12-28 is a Monday (senin)
  const employees = [
    { id: 1, employee_no: '101', nama_resmi: 'Richy Pratama', nama_outlet: 'WHIMS Sultan Agung', divisi: 'Barista', jabatan: 'Head Barista', company_id: 10 }
  ];
  const schedules = [
    { employee_id: 1, employee_name_raw: 'Richy Pratama', senin: 'Shift Pagi' }
  ];
  const workingHours = [
    { nama_jadwal: 'Shift Pagi', kode: 'PG', jam_masuk: '07:00', jam_pulang: '15:00', nama_outlet: 'WHIMS Sultan Agung', company_id: 10, terkait_dengan: 'Barista' }
  ];
  const rawLogs = [
    { device_id: 1, nama_outlet: 'WHIMS Sultan Agung', employee_no: '101', employee_id: 1, waktu_absen: '2026-12-28 07:02:10', status_absen: 'Check-In', verify_mode: 'Face' },
    { device_id: 1, nama_outlet: 'WHIMS Sultan Agung', employee_no: '101', employee_id: 1, waktu_absen: '2026-12-28 07:02:10', status_absen: 'Check-In', verify_mode: 'Face' },
    { device_id: 1, nama_outlet: 'WHIMS Sultan Agung', employee_no: '101', employee_id: 1, waktu_absen: '2026-12-28 07:02:45', status_absen: 'Check-In', verify_mode: 'Face' },
    { device_id: 1, nama_outlet: 'WHIMS Sultan Agung', employee_no: '101', employee_id: 1, waktu_absen: '2026-12-28 15:05:12', status_absen: 'Check-Out', verify_mode: 'Face' }
  ];

  const { rows, summary } = buildAutoAttendanceRecap({ rawLogs, employees, schedules, workingHours, toleranceMinutes: 3 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].jam_masuk_aktual, '07:02:10');
  assert.equal(rows[0].jam_pulang_aktual, '15:05:12');
  assert.equal(rows[0].status_masuk, 'Toleransi');
  assert.equal(rows[0].raw_tap_count, 3); // exact duplicate removed before clustering
  assert.equal(rows[0].unique_tap_count, 2);
  assert.equal(rows[0].redundant_removed, 1);
  assert.equal(summary.toleransi, 1);
});

test('buildAutoAttendanceRecap pairs cross-midnight Check-Outs to previous shift date and avoids leaking Check-Out into Jam Masuk', () => {
  const employees = [
    { id: 2, employee_no: '10', nama_resmi: 'Arvan Kitchen', nama_outlet: 'KOV Heritage Kota Lama', divisi: 'Kitchen', company_id: 2 }
  ];
  const rawLogs = [
    // Unlinked Check-Out on Jan 01 with no prior shift (must not fill jam_masuk_aktual!)
    { device_id: 5, nama_outlet: 'KOV Motion Soeta', employee_no: '777', employee_id: null, nama_karyawan: '- Tanpa Relasi Karyawan', waktu_absen: '2027-01-01 01:40:00', status_absen: 'Check-Out', verify_mode: 'Connector' },
    // Cross-midnight shift for Arvan: Check-In Dec 31 14:46, Check-Out Jan 01 00:12
    { device_id: 4, nama_outlet: 'KOV Heritage Kota Lama', employee_no: '228', employee_id: 2, nama_karyawan: 'Arvan Kitchen', waktu_absen: '2026-12-31 14:46:07', status_absen: 'Check-In', verify_mode: 'Connector' },
    { device_id: 4, nama_outlet: 'KOV Heritage Kota Lama', employee_no: '228', employee_id: 2, nama_karyawan: 'Arvan Kitchen', waktu_absen: '2027-01-01 00:12:37', status_absen: 'Check-Out', verify_mode: 'Connector' }
  ];

  const { rows } = buildAutoAttendanceRecap({ rawLogs, employees, toleranceMinutes: 3 });
  assert.equal(rows.length, 2);

  const orphanOut = rows.find((r) => r.employee_no === '777');
  assert.ok(orphanOut);
  assert.equal(orphanOut.has_employee_link, false);
  assert.equal(orphanOut.jam_masuk_aktual, '—');
  assert.equal(orphanOut.jam_pulang_aktual, '01:40:00');

  const arvanShift = rows.find((r) => r.employee_id === 2);
  assert.ok(arvanShift);
  assert.equal(arvanShift.tanggal, '2026-12-31');
  assert.equal(arvanShift.jam_masuk_aktual, '14:46:07');
  assert.equal(arvanShift.jam_pulang_aktual, '00:12:37');
  assert.equal(arvanShift.pulang_lintas_hari, true);
});
