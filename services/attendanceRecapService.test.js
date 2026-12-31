const test = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluateClockIn,
  deduplicateTaps,
  cleanScheduleShiftName,
  resolveShiftForEmployee,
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

test('cleanScheduleShiftName and buildAutoAttendanceRecap resolve AttendApp dropdown/Saving strings against working_hours', () => {
  assert.equal(cleanScheduleShiftName('M M-Morning Saving...'), 'Morning');
  assert.equal(cleanScheduleShiftName('MN MN-Midnight Saving...'), 'Midnight');
  assert.equal(cleanScheduleShiftName('E E-Evening Saving...'), 'Evening');
  assert.equal(cleanScheduleShiftName('OFF OFF Saving...'), 'OFF');
  assert.equal(cleanScheduleShiftName('Pilih Pilih Saving...'), '');
  assert.equal(cleanScheduleShiftName('Morning'), 'Morning');

  const employees = [
    { id: 11, employee_no: '1', nama_resmi: 'SINTA DWI SETYAWATI (SINTA)', nama_outlet: 'KOV HERITAGE', divisi: 'Bar', jabatan: 'Bar' },
    { id: 12, employee_no: '2', nama_resmi: 'BIMA KITCHEN', nama_outlet: 'KOV HERITAGE', divisi: 'Kitchen', jabatan: 'Cook' }
  ];
  const schedules = [
    {
      employee_id: 11,
      employee_name_raw: 'SINTA DWI S (SINTA) Bar | KOV HERITAGE SINTA Bar | KH',
      senin: 'M M-Morning Saving...',
      selasa: 'MN MN-Midnight Saving...',
      rabu: 'OFF OFF Saving...',
      kamis: 'Pilih Pilih Saving...'
    },
    {
      employee_id: 12,
      employee_name_raw: 'BIMA KITCHEN | KOV HERITAGE',
      senin: 'M M-Morning Saving...'
    }
  ];
  const workingHours = [
    { nama_jadwal: 'Morning', kode: 'M', jam_masuk: '07:00', jam_pulang: '16:00', nama_outlet: 'KOV HERITAGE', terkait_dengan: 'KOV HERITAGE->Bar' },
    { nama_jadwal: 'Morning', kode: 'M', jam_masuk: '06:30', jam_pulang: '15:30', nama_outlet: 'KOV HERITAGE', terkait_dengan: 'KOV HERITAGE->Kitchen' },
    { nama_jadwal: 'Midnight', kode: 'MN', jam_masuk: '15:00', jam_pulang: '00:00', nama_outlet: 'KOV HERITAGE', terkait_dengan: 'KOV HERITAGE->Bar' }
  ];

  // Division-aware resolution: Bar Morning is 07:00 while Kitchen Morning is 06:30
  assert.equal(resolveShiftForEmployee('M M-Morning Saving...', employees[0], workingHours).jam_masuk, '07:00');
  assert.equal(resolveShiftForEmployee('M M-Morning Saving...', employees[1], workingHours).jam_masuk, '06:30');

  const rawLogs = [
    // Mon 2026-12-28: Morning 07:00 -> 06:55 Tepat Waktu
    { device_id: 1, nama_outlet: 'KOV HERITAGE', employee_no: '91', employee_id: 11, waktu_absen: '2026-12-28 06:55:00', status_absen: 'Check-In' },
    // Tue 2026-12-29: Midnight 15:00 -> 15:10 Terlambat
    { device_id: 1, nama_outlet: 'KOV HERITAGE', employee_no: '91', employee_id: 11, waktu_absen: '2026-12-29 15:10:00', status_absen: 'Check-In' },
    // Wed 2026-12-30: OFF -> Hadir (Hari Libur)
    { device_id: 1, nama_outlet: 'KOV HERITAGE', employee_no: '91', employee_id: 11, waktu_absen: '2026-12-30 10:00:00', status_absen: 'Check-In' },
    // Thu 2026-12-31: Pilih -> Tanpa Jadwal
    { device_id: 1, nama_outlet: 'KOV HERITAGE', employee_no: '91', employee_id: 11, waktu_absen: '2026-12-31 09:00:00', status_absen: 'Check-In' },
    // Mon 2026-12-28 Kitchen employee: Morning 06:30 -> 06:40 Terlambat
    { device_id: 1, nama_outlet: 'KOV HERITAGE', employee_no: '92', employee_id: 12, waktu_absen: '2026-12-28 06:40:00', status_absen: 'Check-In' }
  ];

  const { rows, summary } = buildAutoAttendanceRecap({ rawLogs, employees, schedules, workingHours });
  assert.equal(summary.tepat_waktu, 1);
  assert.equal(summary.terlambat, 2);
  const wed = rows.find(r => r.employee_id === 11 && r.tanggal === '2026-12-30');
  const thu = rows.find(r => r.employee_id === 11 && r.tanggal === '2026-12-31');
  assert.equal(wed.status_masuk, 'Hadir (Hari Libur)');
  assert.equal(thu.status_masuk, 'Tanpa Jadwal');
});

test('buildAutoAttendanceRecap integrates approved permissions, pending sick days, and HR overrides cleanly', () => {
  const employees = [
    { id: 21, employee_no: '1', nama_resmi: 'Rina Barista', nama_outlet: 'KOV HERITAGE', divisi: 'Bar', jabatan: 'Barista' },
    { id: 22, employee_no: '2', nama_resmi: 'Doni Kitchen', nama_outlet: 'KOV HERITAGE', divisi: 'Kitchen', jabatan: 'Cook' }
  ];
  const schedules = [
    { employee_id: 21, employee_name_raw: 'Rina Barista', senin: 'Morning', selasa: 'Morning' },
    { employee_id: 22, employee_name_raw: 'Doni Kitchen', senin: 'Morning', selasa: 'Morning' }
  ];
  const workingHours = [
    { nama_jadwal: 'Morning', kode: 'M', jam_masuk: '08:00', jam_pulang: '16:00', nama_outlet: 'KOV HERITAGE', terkait_dengan: 'KOV HERITAGE->Bar' }
  ];
  const rawLogs = [
    // Mon 2026-12-28 Rina taps at 08:45 (late), approved Izin Terlambat
    { device_id: 1, nama_outlet: 'KOV HERITAGE', employee_no: '1', employee_id: 21, waktu_absen: '2026-12-28 08:45:00', status_absen: 'Check-In' }
  ];
  const permissions = [
    {
      id: 501,
      employee_id: 21,
      nama_karyawan: 'Rina Barista',
      nama_outlet: 'KOV HERITAGE',
      jenis_ijin: 'Terlambat',
      tanggal_mulai: '2026-12-28',
      tanggal_selesai: '2026-12-28',
      alasan: 'Hujan deras',
      dokumen_foto: 'izin-1-abc.jpg',
      status: 'Disetujui',
      approved_keterangan: 'Izin Terlambat',
      reviewed_by_nama: 'HRD KOV'
    },
    {
      id: 502,
      employee_id: 22,
      nama_karyawan: 'Doni Kitchen',
      nama_outlet: 'KOV HERITAGE',
      jenis_ijin: 'Sakit',
      tanggal_mulai: '2026-12-28',
      tanggal_selesai: '2026-12-29',
      alasan: 'Surat dokter terlampir',
      dokumen_foto: 'izin-2-def.jpg',
      status: 'Disetujui',
      approved_keterangan: 'Sakit'
    }
  ];
  const overrides = [
    {
      identity_key: 'emp:22',
      employee_id: 22,
      tanggal: '2026-12-29',
      keterangan: 'Cuti',
      catatan: 'Dialihkan ke cuti tahunan oleh Manager',
      updated_by_nama: 'Manager KOV',
      updated_by_role: 'manager'
    }
  ];

  const { rows, summary } = buildAutoAttendanceRecap({
    rawLogs,
    employees,
    schedules,
    workingHours,
    permissions,
    overrides
  });

  const rinaRow = rows.find(r => r.employee_id === 21 && r.tanggal === '2026-12-28');
  const doniMon = rows.find(r => r.employee_id === 22 && r.tanggal === '2026-12-28');
  const doniTue = rows.find(r => r.employee_id === 22 && r.tanggal === '2026-12-29');

  assert.equal(rinaRow.status_masuk, 'Izin Terlambat');
  assert.equal(rinaRow.izin_dokumen_foto, 'izin-1-abc.jpg');
  assert.equal(doniMon.status_masuk, 'Sakit');
  assert.equal(doniTue.status_masuk, 'Cuti');
  assert.equal(doniTue.is_manual_override, true);
  assert.equal(summary.izin_terlambat, 1);
  assert.equal(summary.sakit, 1);
  assert.equal(summary.izin, 1);
  assert.equal(summary.manual_override, 1);
});
