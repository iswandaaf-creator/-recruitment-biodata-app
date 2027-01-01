/**
 * Multi-Dimensional Attendance Recap Aggregation & Date Preset Service
 * Computes reconciled summaries by Employee, Outlet, Division, Week, Month, and Date,
 * plus clean calendar presets (Hari Ini, Minggu Ini, 7H, Bulan Ini, 30H, Cut-off 26-25, Month YYYY-MM).
 */

const MONTH_NAMES_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const SHORT_MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function getWibTodayStr(offsetDays = 0) {
  const d = new Date(Date.now() + 7 * 60 * 60 * 1000 + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

function normalizeIsoDateStrict(raw) {
  const s = String(raw || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
  return s;
}

function getMonthBounds(yearMonth) {
  const m = String(yearMonth || '').trim().match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  return { startDate: `${ym}-01`, endDate: `${ym}-${String(lastDay).padStart(2, '0')}` };
}

/**
 * Resolve clean startDate & endDate from explicit dates, YYYY-MM month, or quick preset.
 */
function resolveRecapDateRange({ startDate = '', endDate = '', month = '', preset = '' } = {}) {
  const cleanMonth = getMonthBounds(month);
  if (cleanMonth) return cleanMonth;

  const todayStr = getWibTodayStr(0);
  const [ty, tm, td] = todayStr.split('-').map(Number);
  const cleanPreset = String(preset || '').toLowerCase().trim();

  if (cleanPreset === 'today') {
    return { startDate: todayStr, endDate: todayStr };
  }
  if (cleanPreset === 'week') {
    const dt = new Date(Date.UTC(ty, tm - 1, td));
    const day = dt.getUTCDay(); // 0=Sun, 1=Mon
    const diffToMon = day === 0 ? 6 : day - 1;
    const mon = new Date(dt.getTime() - diffToMon * 86400000);
    const sun = new Date(mon.getTime() + 6 * 86400000);
    return { startDate: mon.toISOString().slice(0, 10), endDate: sun.toISOString().slice(0, 10) };
  }
  if (cleanPreset === '7d') {
    return { startDate: getWibTodayStr(-6), endDate: todayStr };
  }
  if (cleanPreset === '30d') {
    return { startDate: getWibTodayStr(-29), endDate: todayStr };
  }
  if (cleanPreset === 'month') {
    const bounds = getMonthBounds(`${ty}-${String(tm).padStart(2, '0')}`);
    return { startDate: bounds.startDate, endDate: bounds.endDate };
  }
  if (cleanPreset === 'cutoff') {
    // KOV payroll period: 26th to 25th
    let startD;
    let endD;
    if (td >= 26) {
      startD = new Date(Date.UTC(ty, tm - 1, 26));
      endD = new Date(Date.UTC(ty, tm, 25));
    } else {
      startD = new Date(Date.UTC(ty, tm - 2, 26));
      endD = new Date(Date.UTC(ty, tm - 1, 25));
    }
    return { startDate: startD.toISOString().slice(0, 10), endDate: endD.toISOString().slice(0, 10) };
  }

  const s = normalizeIsoDateStrict(startDate);
  const e = normalizeIsoDateStrict(endDate);
  if (s && e) return s <= e ? { startDate: s, endDate: e } : { startDate: e, endDate: s };
  if (s && !e) return { startDate: s, endDate: s > todayStr ? s : todayStr };
  if (!s && e) return { startDate: getWibTodayStr(-13), endDate: e };

  return { startDate: getWibTodayStr(-13), endDate: todayStr };
}

function classifyRecapStatusBucket(row) {
  const st = String(row?.status_masuk || '').trim();
  const stLow = st.toLowerCase();
  if (stLow.includes('pending') || String(row?.izin_status || '').toLowerCase() === 'pending') return 'pending';
  if (st === 'Tepat Waktu') return 'tepat_waktu';
  if (st === 'Toleransi') return 'toleransi';
  if (st === 'Terlambat') return 'terlambat';
  if (st === 'Izin Terlambat') return 'izin_terlambat';
  if (st === 'Sakit') return 'sakit';
  if (['Izin', 'Cuti', 'Dinas Luar'].includes(st)) return 'izin_cuti';
  if (st === 'Hadir (Hari Libur)') return 'hadir_libur';
  if (['Alpa', 'Tanpa Keterangan', 'Selfie Ditolak'].includes(st)) return 'alpa';
  return 'tanpa_jadwal';
}

function createEmptyBucket(extra = {}) {
  return {
    ...extra,
    _empKeys: new Set(),
    _outletSet: new Set(),
    total_hari: 0,
    hadir_kerja: 0,
    tepat_waktu: 0,
    toleransi: 0,
    terlambat: 0,
    total_terlambat_menit: 0,
    izin_terlambat: 0,
    izin_cuti: 0,
    sakit: 0,
    izin_sakit_total: 0,
    pending: 0,
    hadir_libur: 0,
    alpa: 0,
    tanpa_jadwal: 0
  };
}

function addRowToBucket(bucket, row) {
  if (row.identity_key) bucket._empKeys.add(row.identity_key);
  if (row.nama_outlet) bucket._outletSet.add(row.nama_outlet);
  bucket.total_hari += 1;

  const hasTap = (row.jam_masuk_aktual && row.jam_masuk_aktual !== '—') || (row.jam_pulang_aktual && row.jam_pulang_aktual !== '—');
  const code = classifyRecapStatusBucket(row);

  if (hasTap || ['tepat_waktu', 'toleransi', 'terlambat', 'izin_terlambat', 'hadir_libur'].includes(code)) {
    bucket.hadir_kerja += 1;
  }

  if (code === 'tepat_waktu') bucket.tepat_waktu += 1;
  else if (code === 'toleransi') bucket.toleransi += 1;
  else if (code === 'terlambat') {
    bucket.terlambat += 1;
    bucket.total_terlambat_menit += Number(row.terlambat_menit || 0);
  } else if (code === 'izin_terlambat') {
    bucket.izin_terlambat += 1;
    bucket.izin_sakit_total += 1;
  } else if (code === 'sakit') {
    bucket.sakit += 1;
    bucket.izin_sakit_total += 1;
  } else if (code === 'izin_cuti') {
    bucket.izin_cuti += 1;
    bucket.izin_sakit_total += 1;
  } else if (code === 'pending') {
    bucket.pending += 1;
  } else if (code === 'hadir_libur') {
    bucket.hadir_libur += 1;
  } else if (code === 'alpa') {
    bucket.alpa += 1;
  } else {
    bucket.tanpa_jadwal += 1;
  }
}

function finalizeBucket(bucket) {
  const scheduledChecked = bucket.tepat_waktu + bucket.toleransi + bucket.terlambat;
  const pct = scheduledChecked > 0
    ? Math.round(((bucket.tepat_waktu + bucket.toleransi) / scheduledChecked) * 100)
    : null;
  const out = { ...bucket };
  out.karyawan_unik = bucket._empKeys.size;
  out.outlet_count = bucket._outletSet.size;
  out.pct_tepat_waktu = pct;
  delete out._empKeys;
  delete out._outletSet;
  return out;
}

function formatShortDate(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso || '';
  return `${parseInt(m[3], 10)} ${SHORT_MONTHS_ID[parseInt(m[2], 10) - 1] || m[2]}`;
}

function getMondayWeekInfo(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { key: 'unknown', start: '', end: '', label: 'Lainnya' };
  const dt = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10)));
  const day = dt.getUTCDay();
  const diffToMon = day === 0 ? 6 : day - 1;
  const mon = new Date(dt.getTime() - diffToMon * 86400000);
  const sun = new Date(mon.getTime() + 6 * 86400000);
  const weekStart = mon.toISOString().slice(0, 10);
  const weekEnd = sun.toISOString().slice(0, 10);
  return {
    key: weekStart,
    start: weekStart,
    end: weekEnd,
    label: `${formatShortDate(weekStart)} – ${formatShortDate(weekEnd)} ${weekEnd.slice(0, 4)}`
  };
}

function formatMonthLabel(ym) {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return ym || 'Lainnya';
  return `${MONTH_NAMES_ID[parseInt(m[2], 10) - 1] || m[2]} ${m[1]}`;
}

/**
 * Compute reconciled multi-dimensional summaries from full filtered daily rows.
 */
function buildRecapAggregations(filteredRows = []) {
  const overallBucket = createEmptyBucket();
  const empMap = new Map();
  const outletMap = new Map();
  const divMap = new Map();
  const weekMap = new Map();
  const monthMap = new Map();
  const dateMap = new Map();

  for (const r of filteredRows) {
    addRowToBucket(overallBucket, r);

    // 1. Per Karyawan
    const eKey = r.identity_key || `${r.nama_outlet}::${r.employee_no}`;
    if (!empMap.has(eKey)) {
      empMap.set(eKey, createEmptyBucket({
        identity_key: eKey,
        employee_id: r.employee_id || null,
        employee_no: r.employee_no || '-',
        nama_resmi: r.nama_resmi || `PIN #${r.employee_no}`,
        nama_outlet: r.nama_outlet || '-',
        divisi: r.divisi || 'Belum Terrelasi',
        jabatan: r.jabatan || '',
        has_employee_link: Boolean(r.has_employee_link),
        last_date: r.tanggal || ''
      }));
    }
    const eb = empMap.get(eKey);
    addRowToBucket(eb, r);
    if (r.tanggal && r.tanggal > eb.last_date) eb.last_date = r.tanggal;

    // 2. Per Outlet
    const oKey = r.nama_outlet || 'Lainnya';
    if (!outletMap.has(oKey)) {
      outletMap.set(oKey, createEmptyBucket({ nama_outlet: oKey }));
    }
    addRowToBucket(outletMap.get(oKey), r);

    // 3. Per Divisi
    const dKey = String(r.divisi || '').trim() || 'Belum Terrelasi';
    if (!divMap.has(dKey)) {
      divMap.set(dKey, createEmptyBucket({ divisi: dKey }));
    }
    addRowToBucket(divMap.get(dKey), r);

    // 4. Per Minggu
    const wk = getMondayWeekInfo(r.tanggal);
    if (!weekMap.has(wk.key)) {
      weekMap.set(wk.key, createEmptyBucket({
        week_key: wk.key,
        week_start: wk.start,
        week_end: wk.end,
        week_label: wk.label
      }));
    }
    addRowToBucket(weekMap.get(wk.key), r);

    // 5. Per Bulan
    const moKey = String(r.tanggal || '').slice(0, 7) || 'unknown';
    if (!monthMap.has(moKey)) {
      monthMap.set(moKey, createEmptyBucket({
        month_key: moKey,
        month_label: formatMonthLabel(moKey)
      }));
    }
    addRowToBucket(monthMap.get(moKey), r);

    // 6. Per Tanggal
    const dtKey = r.tanggal || '';
    if (dtKey) {
      if (!dateMap.has(dtKey)) {
        dateMap.set(dtKey, createEmptyBucket({ tanggal: dtKey }));
      }
      addRowToBucket(dateMap.get(dtKey), r);
    }
  }

  return {
    overall: finalizeBucket(overallBucket),
    by_employee: Array.from(empMap.values()).map(finalizeBucket)
      .sort((a, b) => a.nama_outlet.localeCompare(b.nama_outlet) || a.nama_resmi.localeCompare(b.nama_resmi)),
    by_outlet: Array.from(outletMap.values()).map(finalizeBucket)
      .sort((a, b) => b.total_hari - a.total_hari || a.nama_outlet.localeCompare(b.nama_outlet)),
    by_division: Array.from(divMap.values()).map(finalizeBucket)
      .sort((a, b) => b.total_hari - a.total_hari || a.divisi.localeCompare(b.divisi)),
    by_week: Array.from(weekMap.values()).map(finalizeBucket)
      .sort((a, b) => b.week_key.localeCompare(a.week_key)),
    by_month: Array.from(monthMap.values()).map(finalizeBucket)
      .sort((a, b) => b.month_key.localeCompare(a.month_key)),
    by_date: Array.from(dateMap.values()).map(finalizeBucket)
      .sort((a, b) => b.tanggal.localeCompare(a.tanggal))
  };
}

module.exports = {
  resolveRecapDateRange,
  classifyRecapStatusBucket,
  buildRecapAggregations
};
