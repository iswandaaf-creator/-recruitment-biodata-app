const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveRecapDateRange,
  classifyRecapStatusBucket,
  buildRecapAggregations
} = require('./attendanceSummaryService');

test('attendanceSummaryService date presets & multi-dimensional aggregations', async (t) => {
  await t.test('resolveRecapDateRange handles YYYY-MM full month, 30d, week, cutoff, and swapped dates', () => {
    const dec = resolveRecapDateRange({ month: '2026-12' });
    assert.deepEqual(dec, { startDate: '2026-12-01', endDate: '2026-12-31' });

    const feb = resolveRecapDateRange({ month: '2028-02' });
    assert.deepEqual(feb, { startDate: '2028-02-01', endDate: '2028-02-29' });

    const swapped = resolveRecapDateRange({ startDate: '2026-12-31', endDate: '2026-12-01' });
    assert.deepEqual(swapped, { startDate: '2026-12-01', endDate: '2026-12-31' });

    const p30 = resolveRecapDateRange({ preset: '30d' });
    assert.ok(p30.startDate < p30.endDate);
    assert.equal(Math.round((Date.parse(p30.endDate) - Date.parse(p30.startDate)) / 86400000), 29);

    const pWeek = resolveRecapDateRange({ preset: 'week' });
    assert.equal(Math.round((Date.parse(pWeek.endDate) - Date.parse(pWeek.startDate)) / 86400000), 6);

    const pCutoff = resolveRecapDateRange({ preset: 'cutoff' });
    assert.ok(pCutoff.startDate.endsWith('-26'));
    assert.ok(pCutoff.endDate.endsWith('-25'));
  });

  await t.test('buildRecapAggregations reconciles employee, outlet, division, week, and month sums accurately', () => {
    const sampleRows = [
      {
        identity_key: 'emp:1', employee_id: 1, employee_no: '101', nama_resmi: 'Sinta', nama_outlet: 'KOV HERITAGE',
        divisi: 'Bar', jabatan: 'Barista', has_employee_link: true,
        tanggal: '2026-12-28', jam_masuk_aktual: '06:58:00', jam_pulang_aktual: '16:02:00',
        status_masuk: 'Tepat Waktu', terlambat_menit: 0, izin_status: ''
      },
      {
        identity_key: 'emp:1', employee_id: 1, employee_no: '101', nama_resmi: 'Sinta', nama_outlet: 'KOV HERITAGE',
        divisi: 'Bar', jabatan: 'Barista', has_employee_link: true,
        tanggal: '2026-12-29', jam_masuk_aktual: '07:12:00', jam_pulang_aktual: '16:05:00',
        status_masuk: 'Terlambat', terlambat_menit: 12, izin_status: ''
      },
      {
        identity_key: 'emp:2', employee_id: 2, employee_no: '102', nama_resmi: 'Budi', nama_outlet: 'WHIMS SOLO',
        divisi: 'Kitchen', jabatan: 'Cook', has_employee_link: true,
        tanggal: '2027-01-01', jam_masuk_aktual: '—', jam_pulang_aktual: '—',
        status_masuk: 'Sakit', terlambat_menit: 0, izin_status: 'Disetujui'
      },
      {
        identity_key: 'raw:kov yard::66', employee_id: null, employee_no: '66', nama_resmi: '66-BAR GATOT', nama_outlet: 'KOV YARD',
        divisi: '', jabatan: '', has_employee_link: false,
        tanggal: '2027-01-01', jam_masuk_aktual: '07:05:00', jam_pulang_aktual: '—',
        status_masuk: 'Tanpa Jadwal', terlambat_menit: 0, izin_status: ''
      }
    ];

    assert.equal(classifyRecapStatusBucket(sampleRows[0]), 'tepat_waktu');
    assert.equal(classifyRecapStatusBucket(sampleRows[1]), 'terlambat');
    assert.equal(classifyRecapStatusBucket(sampleRows[2]), 'sakit');
    assert.equal(classifyRecapStatusBucket(sampleRows[3]), 'tanpa_jadwal');

    const agg = buildRecapAggregations(sampleRows);
    assert.equal(agg.overall.total_hari, 4);
    assert.equal(agg.overall.karyawan_unik, 3);
    assert.equal(agg.overall.tepat_waktu, 1);
    assert.equal(agg.overall.terlambat, 1);
    assert.equal(agg.overall.total_terlambat_menit, 12);
    assert.equal(agg.overall.sakit, 1);
    assert.equal(agg.overall.izin_sakit_total, 1);
    assert.equal(agg.overall.tanpa_jadwal, 1);
    assert.equal(agg.overall.pct_tepat_waktu, 50);

    // By employee
    const sinta = agg.by_employee.find((e) => e.employee_id === 1);
    assert.equal(sinta.hadir_kerja, 2);
    assert.equal(sinta.tepat_waktu, 1);
    assert.equal(sinta.terlambat, 1);
    assert.equal(sinta.total_terlambat_menit, 12);
    assert.equal(sinta.pct_tepat_waktu, 50);

    const gatot = agg.by_employee.find((e) => e.employee_no === '66');
    assert.equal(gatot.divisi, 'Belum Terrelasi');

    // By outlet, division, week, month
    assert.equal(agg.by_outlet.length, 3);
    assert.equal(agg.by_division.length, 3);
    assert.equal(agg.by_week.length, 1); // 2026-12-28 (Mon) .. 2027-01-03 (Sun) is same Monday week
    assert.equal(agg.by_month.length, 2); // 2026-12 and 2027-01
    assert.equal(agg.by_month[0].month_key, '2027-01');
    assert.equal(agg.by_month[1].month_label, 'Desember 2026');
  });
});
