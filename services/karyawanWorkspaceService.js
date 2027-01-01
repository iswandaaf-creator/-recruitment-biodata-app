/**
 * Workspace Data Normalization Service for /admin/karyawan
 * Cleans legacy AttendApp snapshot formatting, separates Active vs Resigned staff,
 * filters sandbox test companies (Perusahaan 1 / Karyawan 1), links weekly schedules,
 * and builds unified 360-degree employee payloads for interactive HR drawers.
 */
const { cleanScheduleShiftName, resolveShiftForEmployee } = require('./attendanceRecapService');
const { normalizeOutletName, isDummyOrTestOutlet, getWibWeekdayKey } = require('./outletRegistry');

const DAY_COLS = ['senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu'];
const DAY_LABELS = {
  senin: 'Senin',
  selasa: 'Selasa',
  rabu: 'Rabu',
  kamis: 'Kamis',
  jumat: 'Jumat',
  sabtu: 'Sabtu',
  minggu: 'Minggu'
};

function isPlaceholderVal(v) {
  const s = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
  return !s || s === '-' || s === '—' || s === 'null' || s === 'undefined' || s === 'n/a';
}

function cleanVal(v, fallback = '') {
  return isPlaceholderVal(v) ? fallback : String(v).trim();
}

function isDummyCompanyOrEmployee(outlet = '', name = '') {
  const oLow = String(outlet || '').trim().toLowerCase();
  const nLow = String(name || '').trim().toLowerCase();
  if (oLow === 'perusahaan 1' || oLow === 'p1') return true;
  if (/^\s*karyawan\s*1\b/i.test(nLow) && (!oLow || oLow.includes('perusahaan 1'))) return true;
  return false;
}

function normMatchKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Parses messy AttendApp employee breadcrumbs like:
 * "ARVAN (ARVAN) Kitchen | KOV HERITAGE ARVAN Kitchen | KH"
 */
function parseAttendAppNameMeta(rawNama = '') {
  const raw = String(rawNama || '').trim();
  if (!raw) return { nama: '', outlet: '', divisi: '' };

  const parts = raw.split('|').map((p) => p.trim()).filter(Boolean);
  let leftPart = parts[0] || raw;
  let middleOutlet = '';
  let divisi = '';

  const parenMatch = leftPart.match(/^(.+?\([^)]+\))\s+(.+)$/);
  let nama = leftPart;
  if (parenMatch) {
    nama = parenMatch[1].trim();
    divisi = parenMatch[2].trim();
  }

  if (parts.length >= 2) {
    const mid = parts[1];
    const outletPrefixes = [
      'KOV MONTRE SALATIGA',
      'KOV SULTAN AGUNG',
      'KOV HERITAGE',
      'KOV FACTORY RINJANI',
      'KOV Motion Soekarno Hatta',
      'KOV LAB NGALIYAN',
      'KOV YARD',
      'WHIMS Sultan Agung',
      'WHIMS SOLO',
      'Perusahaan 1'
    ];
    const hit = outletPrefixes.find((o) => mid.toLowerCase().startsWith(o.toLowerCase()));
    if (hit) {
      middleOutlet = hit;
    } else {
      middleOutlet = mid.split(/\s{2,}/)[0] || '';
    }
  }

  return { nama, outlet: middleOutlet, divisi };
}

function cleanEvalKehadiranText(rawText = '') {
  const cleanText = String(rawText || '')
    .replace(/\s+\bedit\b\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (isPlaceholderVal(cleanText)) {
    return { cleanText: '', summaryLabel: 'Tertib', hasIssue: false, ulCount: 0, lateCount: 0 };
  }
  const ulMatch = cleanText.match(/Unpaid\s*Leave\s*=?\s*(\d+)/i);
  const lateMatch = cleanText.match(/Terlambat\s*=?\s*(\d+)/i);
  const ulCount = ulMatch ? Number(ulMatch[1]) : 0;
  const lateCount = lateMatch ? Number(lateMatch[1]) : 0;
  const chips = [];
  if (lateCount > 0) chips.push(`Telat ${lateCount}x`);
  if (ulCount > 0) chips.push(`UL ${ulCount} hari`);
  const summaryLabel = chips.length ? chips.join(' · ') : cleanText.slice(0, 48);
  return { cleanText, summaryLabel, hasIssue: ulCount > 0 || lateCount > 0 || Boolean(cleanText), ulCount, lateCount };
}

function cleanBonusCellSummary(rawCell = '') {
  const s = String(rawCell || '').replace(/\s+/g, ' ').trim();
  if (isPlaceholderVal(s)) return { badge: '—', summary: '', fullDetail: '', isEligible: null };
  const sLow = s.toLowerCase();
  if (sLow === 'layak') return { badge: 'Layak', summary: 'Memenuhi syarat bonus', fullDetail: s, isEligible: true };
  if (sLow === 'tdk layak' || sLow === 'tidak layak') {
    return { badge: 'Tdk Layak', summary: 'Tidak memenuhi syarat', fullDetail: s, isEligible: false };
  }

  const lateMatch = s.match(/Terlambat\s*=\s*(\d+)/i);
  const ulMatch = s.match(/Unpaid\s*Leave\s*=\s*(\d+)/i);
  const parts = [];
  if (lateMatch) parts.push(`Telat ${lateMatch[1]}x`);
  if (ulMatch) parts.push(`Unpaid Leave ${ulMatch[1]} hr`);
  if (/lebih dari 2 kali/i.test(s) && !parts.length) parts.push('Indisipliner > 2x');
  const isIneligible = /tdk|tidak|indisipliner|unpaid|terlambat/i.test(s);
  return {
    badge: isIneligible ? 'Tdk Layak' : 'Layak',
    summary: parts.length ? parts.join(' · ') : s.slice(0, 64),
    fullDetail: s,
    isEligible: !isIneligible
  };
}

function getTodayWibColumn() {
  return getWibWeekdayKey();
}

function computeEmployeeCompleteness(emp) {
  const checks = [
    { key: 'no_hp', label: 'No HP', filled: !isPlaceholderVal(emp.no_hp) },
    { key: 'email', label: 'Email', filled: !isPlaceholderVal(emp.email) },
    { key: 'nik', label: 'NIK', filled: !isPlaceholderVal(emp.nik) },
    { key: 'no_rekening', label: 'Rekening', filled: !isPlaceholderVal(emp.no_rekening) },
    { key: 'tanggal_lahir', label: 'Tgl Lahir', filled: !isPlaceholderVal(emp.tanggal_lahir) }
  ];
  const filledCount = checks.filter((c) => c.filled).length;
  const missing = checks.filter((c) => !c.filled).map((c) => c.label);
  const pct = Math.round((filledCount / checks.length) * 100);
  return { filledCount, totalCount: checks.length, pct, missing, isComplete: missing.length === 0 };
}

function buildEmployeeLookup(employees) {
  const byId = new Map();
  const byAttendAppId = new Map();
  const byNameOutlet = new Map();
  const byNameOnly = new Map();
  for (const emp of employees) {
    byId.set(Number(emp.id), emp);
    if (emp.attendapp_id) byAttendAppId.set(Number(emp.attendapp_id), emp);
    const nKey = normMatchKey(emp.nama_resmi || emp.raw_name || '');
    const oKey = String(emp.nama_outlet || '').toLowerCase().trim();
    if (nKey && oKey) byNameOutlet.set(`${oKey}::${nKey}`, emp);
    if (nKey && !byNameOnly.has(nKey)) byNameOnly.set(nKey, emp);
  }
  return {
    byId,
    byAttendAppId,
    resolve(rawNama = '', rawIdOrNo = '', fallbackOutlet = '') {
      const parsed = parseAttendAppNameMeta(rawNama);
      const nKey = normMatchKey(parsed.nama || rawNama);
      const oKey = String(fallbackOutlet || parsed.outlet || '').toLowerCase().trim();
      if (nKey && oKey && byNameOutlet.has(`${oKey}::${nKey}`)) {
        return byNameOutlet.get(`${oKey}::${nKey}`);
      }
      if (nKey && byNameOnly.has(nKey)) {
        return byNameOnly.get(nKey);
      }
      return null;
    }
  };
}

function deduplicateWorkingHoursCatalog(workingHours = []) {
  const seen = new Map();
  for (const w of workingHours) {
    const nama = cleanScheduleShiftName(w.nama_jadwal || '');
    if (!nama) continue;
    const kode = cleanVal(w.kode, '');
    const jamMasuk = cleanVal(w.jam_masuk, '—');
    const jamPulang = cleanVal(w.jam_pulang, '—');
    const rawOutlet = cleanVal(w.nama_outlet, 'Semua Outlet');
    if (isDummyCompanyOrEmployee(rawOutlet) || isDummyOrTestOutlet(rawOutlet)) continue;
    const outlet = normalizeOutletName(rawOutlet) || rawOutlet;
    const key = `${outlet.toLowerCase()}::${nama.toLowerCase()}::${jamMasuk}::${jamPulang}`;
    if (!seen.has(key)) {
      seen.set(key, {
        outlet,
        nama_jadwal: nama,
        kode,
        jam_masuk: jamMasuk,
        jam_pulang: jamPulang,
        target: cleanVal(w.terkait_dengan, '')
      });
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.outlet.localeCompare(b.outlet) || a.nama_jadwal.localeCompare(b.nama_jadwal));
}

function hasAnyShiftDay(row) {
  return DAY_COLS.some((d) => Boolean(cleanScheduleShiftName(row?.[d])));
}

function sortSchedulesByPriority(dbSchedules = []) {
  return [...dbSchedules].sort((a, b) => {
    const scoreA = (hasAnyShiftDay(a) ? 4 : 0) + (a.employee_id ? 2 : 0);
    const scoreB = (hasAnyShiftDay(b) ? 4 : 0) + (b.employee_id ? 2 : 0);
    if (scoreB !== scoreA) return scoreB - scoreA;
    return Number(b.id || 0) - Number(a.id || 0);
  });
}

function buildKaryawanWorkspaceData({
  employees = [],
  employeeAccounts = [],
  dbSchedules = [],
  workingHours = [],
  snapshots = {}
} = {}) {
  const todayCol = getTodayWibColumn();
  const whAll = Array.isArray(workingHours) ? workingHours : [];

  // Map snapshot karyawan _meta by attendapp_id for termination_date, gender, tgl_gajian, bpjs
  const metaByAttendAppId = new Map();
  const metaByEmpNoOutlet = new Map();
  const karyawanSnapRows = snapshots.karyawan?.rows || [];
  for (const kr of karyawanSnapRows) {
    const meta = kr._meta || {};
    if (meta.id) metaByAttendAppId.set(Number(meta.id), { row: kr, meta });
    const empNo = cleanVal(kr['ID'] || meta.id_on_company, '');
    const parsed = parseAttendAppNameMeta(kr['Nama'] || '');
    if (empNo && empNo !== 'R' && parsed.outlet) {
      metaByEmpNoOutlet.set(`${parsed.outlet.toLowerCase()}::${empNo}`, { row: kr, meta });
    }
  }

  const orderedSchedules = sortSchedulesByPriority(dbSchedules);

  // Index dbSchedules by employee_id (preferring populated, linked, newest row)
  const schedByEmpId = new Map();
  for (const s of orderedSchedules) {
    if (s.employee_id && !schedByEmpId.has(Number(s.employee_id))) {
      schedByEmpId.set(Number(s.employee_id), s);
    }
  }

  // Index employeeAccounts safely (NEVER map shared 'R' code by employee_no alone!)
  const accountByEmpId = new Map();
  const accountByNameOutlet = new Map();
  for (const acc of employeeAccounts) {
    if (acc.employee_id) accountByEmpId.set(Number(acc.employee_id), acc);
    const nKey = normMatchKey(acc.nama || '');
    const oKey = String(acc.nama_outlet || '').toLowerCase().trim();
    if (nKey && oKey && !accountByNameOutlet.has(`${oKey}::${nKey}`)) {
      accountByNameOutlet.set(`${oKey}::${nKey}`, acc);
    }
  }

  const normalizedEmployees = [];
  let dummyExcluded = 0;

  for (const rawEmp of employees) {
    const rawOutlet = cleanVal(rawEmp.nama_outlet, 'KOV Group');
    const nama = cleanVal(rawEmp.nama_resmi || rawEmp.raw_name, '');
    if (isDummyCompanyOrEmployee(rawOutlet, nama) || isDummyOrTestOutlet(rawOutlet)) {
      dummyExcluded += 1;
      continue;
    }
    const outlet = normalizeOutletName(rawOutlet) || rawOutlet;

    const snapInfo = (rawEmp.attendapp_id && metaByAttendAppId.get(Number(rawEmp.attendapp_id))) ||
      (rawEmp.employee_no && rawEmp.employee_no !== 'R' && metaByEmpNoOutlet.get(`${outlet.toLowerCase()}::${rawEmp.employee_no}`)) ||
      null;
    const meta = snapInfo?.meta || {};
    const terminationDate = cleanVal(meta.termination || rawEmp.termination_date, '');
    const isResigned = Boolean(rawEmp.is_resigned) || Boolean(terminationDate) || String(rawEmp.employee_no || '').trim().toUpperCase() === 'R';

    const cleanEmp = {
      id: rawEmp.id,
      employee_no: cleanVal(rawEmp.employee_no, ''),
      nama_resmi: nama,
      nama_outlet: outlet,
      divisi: cleanVal(rawEmp.divisi, 'Operasional'),
      jabatan: cleanVal(rawEmp.jabatan, 'Staff'),
      email: cleanVal(rawEmp.email, ''),
      no_hp: cleanVal(rawEmp.no_hp, ''),
      nik: cleanVal(rawEmp.nik, ''),
      tanggal_lahir: cleanVal(rawEmp.tanggal_lahir, ''),
      bank: cleanVal(rawEmp.bank, ''),
      no_rekening: cleanVal(rawEmp.no_rekening, ''),
      nama_rekening: cleanVal(rawEmp.nama_rekening, ''),
      address: cleanVal(rawEmp.address, ''),
      hired_date: cleanVal(rawEmp.hired_date, ''),
      lama_bekerja: cleanVal(rawEmp.lama_bekerja, ''),
      jenis_kelamin: cleanVal(rawEmp.jenis_kelamin || (meta.gender === 'L' ? 'Laki-laki' : meta.gender === 'P' ? 'Perempuan' : ''), ''),
      bpjs_kesehatan: cleanVal(rawEmp.bpjs_kesehatan, ''),
      bpjs_tk: cleanVal(rawEmp.bpjs_tk, ''),
      tgl_gajian: rawEmp.tgl_gajian || meta.tgl_gajian || 25,
      attendapp_id: rawEmp.attendapp_id || null,
      company_id: rawEmp.company_id || null,
      termination_date: terminationDate,
      is_resigned: isResigned
    };

    cleanEmp.completeness = computeEmployeeCompleteness(cleanEmp);

    const nKey = normMatchKey(cleanEmp.nama_resmi);
    const linkedAccount = accountByEmpId.get(Number(cleanEmp.id)) ||
      accountByNameOutlet.get(`${outlet.toLowerCase()}::${nKey}`) ||
      null;
    cleanEmp.portal_account = linkedAccount ? {
      id: linkedAccount.id,
      username: linkedAccount.username,
      account_status: linkedAccount.account_status || 'pending'
    } : null;

    const schedRow = schedByEmpId.get(Number(cleanEmp.id));
    const todayRawShift = schedRow ? cleanScheduleShiftName(schedRow[todayCol]) : '';
    const resolvedToday = todayRawShift ? resolveShiftForEmployee(todayRawShift, cleanEmp, whAll) : null;
    cleanEmp.has_schedule = Boolean(schedRow && DAY_COLS.some((d) => cleanScheduleShiftName(schedRow[d])));
    cleanEmp.today_shift = resolvedToday
      ? (resolvedToday.is_off ? 'OFF' : resolvedToday.nama_jadwal)
      : (todayRawShift || '');
    cleanEmp.today_hours = resolvedToday && !resolvedToday.is_off && resolvedToday.jam_masuk
      ? `${resolvedToday.jam_masuk}–${resolvedToday.jam_pulang}`
      : '';

    normalizedEmployees.push(cleanEmp);
  }

  const lookup = buildEmployeeLookup(normalizedEmployees);

  // Build normalized weekly schedules (strictly linked to verified employees, 1:1 reconciled, zero orphan ghosts)
  const cleanSchedules = [];
  const seenSchedKeys = new Set();
  let schedPeriodLabel = '';
  for (const s of orderedSchedules) {
    const matchedEmp = s.employee_id ? lookup.byId.get(Number(s.employee_id)) : null;
    if (!matchedEmp) continue;
    const outlet = cleanVal(matchedEmp.nama_outlet, '');
    const nama = cleanVal(matchedEmp.nama_resmi, '');
    if (!outlet || isDummyCompanyOrEmployee(outlet, nama) || isDummyOrTestOutlet(outlet)) continue;

    const days = {};
    let hasAnyDay = false;
    for (const d of DAY_COLS) {
      const cleanedShift = cleanScheduleShiftName(s[d]);
      if (cleanedShift) hasAnyDay = true;
      days[d] = cleanedShift || '—';
    }

    const dedupKey = `emp:${matchedEmp.id}`;
    if (seenSchedKeys.has(dedupKey)) continue;
    seenSchedKeys.add(dedupKey);

    if (!schedPeriodLabel && s.periode_label) schedPeriodLabel = s.periode_label;

    cleanSchedules.push({
      employee_id: matchedEmp.id,
      employee_no: matchedEmp.employee_no || '',
      nama,
      outlet,
      divisi: cleanVal(matchedEmp.divisi, 'Operasional'),
      is_resigned: matchedEmp.is_resigned || false,
      has_any_day: hasAnyDay,
      days
    });
  }

  // Clean Evaluasi Karyawan
  const evalRowsRaw = snapshots.evaluasi_karyawan?.rows || [];
  const cleanEvaluasi = [];
  for (const er of evalRowsRaw) {
    const parsed = parseAttendAppNameMeta(er['Nama'] || '');
    const emp = lookup.resolve(er['Nama'] || '');
    const outlet = normalizeOutletName(cleanVal(emp?.nama_outlet || parsed.outlet, '')) || '';
    const nama = cleanVal(emp?.nama_resmi || parsed.nama || er['Nama'], '');
    if (!nama || isDummyCompanyOrEmployee(outlet, nama) || isDummyOrTestOutlet(outlet)) continue;
    const kehad = cleanEvalKehadiranText(er['Kehadiran']);
    const attitude = cleanVal(er['Attitude'], '—');
    const jobdesc = cleanVal(er['Jobdesc'], '—');
    const jml = cleanVal(er['Jml'], '—');
    const usulan = cleanVal(er['Usulan'], '—');
    const kelayakan = cleanVal(er['Kelayakan'], '—');
    cleanEvaluasi.push({
      employee_id: emp?.id || null,
      nama,
      outlet: outlet || 'KOV Group',
      divisi: cleanVal(emp?.divisi || parsed.divisi, 'Operasional'),
      is_resigned: Boolean(emp?.is_resigned),
      kehadiran_label: kehad.summaryLabel,
      kehadiran_detail: kehad.cleanText,
      has_issue: kehad.hasIssue,
      attitude,
      jobdesc,
      jml,
      usulan,
      kelayakan
    });
  }

  // Clean Rekap Bonus
  const bonusRowsRaw = snapshots.rekap_bonus?.rows || [];
  const bonusHeaders = snapshots.rekap_bonus?.headers || [];
  const monthCols = bonusHeaders.filter((h) => !['#', 'ID', 'Nama', 'Tgl Gabung', 'Tgl Resign', 'Kelayakan', 'Keterangan', ''].includes(String(h || '').trim()));
  const prevMonthCol = monthCols[0] || 'Periode Lalu';
  const currMonthCol = monthCols[1] || monthCols[0] || 'Periode Ini';
  const cleanBonus = [];
  for (const br of bonusRowsRaw) {
    const parsed = parseAttendAppNameMeta(br['Nama'] || '');
    const emp = lookup.resolve(br['Nama'] || '');
    const outlet = normalizeOutletName(cleanVal(emp?.nama_outlet || parsed.outlet, '')) || '';
    const nama = cleanVal(emp?.nama_resmi || parsed.nama || br['Nama'], '');
    if (!nama || isDummyCompanyOrEmployee(outlet, nama) || isDummyOrTestOutlet(outlet)) continue;
    const prevSum = cleanBonusCellSummary(br[prevMonthCol]);
    const currSum = cleanBonusCellSummary(br[currMonthCol]);
    cleanBonus.push({
      employee_id: emp?.id || null,
      nama,
      outlet: outlet || 'KOV Group',
      divisi: cleanVal(emp?.divisi || parsed.divisi, 'Operasional'),
      is_resigned: Boolean(emp?.is_resigned),
      tgl_gabung: cleanVal(br['Tgl Gabung'], '—'),
      tgl_resign: cleanVal(br['Tgl Resign'], '—'),
      prev_month_label: prevMonthCol,
      prev_badge: prevSum.badge,
      prev_eligible: prevSum.isEligible,
      curr_month_label: currMonthCol,
      curr_badge: currSum.badge,
      curr_summary: currSum.summary,
      curr_detail: currSum.fullDetail,
      curr_eligible: currSum.isEligible
    });
  }

  // Clean Overtimes & Cuti (drop placeholder "Tidak ada data..." rows cleanly)
  const cleanOvertimes = (snapshots.overtimes?.rows || []).filter((r) => {
    const first = String(r['#'] || r['Tanggal'] || r['Karyawan'] || '').trim();
    return first && !/^tidak ada data/i.test(first);
  }).map((r) => {
    const emp = lookup.resolve(r['Karyawan'] || '');
    const parsed = parseAttendAppNameMeta(r['Karyawan'] || '');
    return {
      employee_id: emp?.id || null,
      tanggal: cleanVal(r['Tanggal'], '—'),
      karyawan: cleanVal(emp?.nama_resmi || parsed.nama || r['Karyawan'], '—'),
      outlet: cleanVal(emp?.nama_outlet || parsed.outlet, 'KOV Group'),
      keterangan: cleanVal(r['Keterangan'], '—')
    };
  });

  const cleanCuti = (snapshots.cuti?.rows || []).filter((r) => {
    const first = String(r['#'] || r['Nama Karyawan'] || '').trim();
    return first && !/^tidak ada data/i.test(first);
  }).map((r) => {
    const emp = lookup.resolve(r['Nama Karyawan'] || '');
    const parsed = parseAttendAppNameMeta(r['Nama Karyawan'] || '');
    return {
      employee_id: emp?.id || null,
      nama: cleanVal(emp?.nama_resmi || parsed.nama || r['Nama Karyawan'], '—'),
      outlet: cleanVal(emp?.nama_outlet || parsed.outlet, 'KOV Group'),
      divisi: cleanVal(r['Divisi'] || emp?.divisi, '—'),
      tgl_cuti: cleanVal(r['Tgl Cuti'], '—'),
      lama: cleanVal(r['Lama'], '—'),
      keterangan: cleanVal(r['Keterangan'], '—'),
      status: cleanVal(r['Status'], 'Pending'),
      disetujui: cleanVal(r['Disetujui'], '—')
    };
  });

  // Clean Payroll (filter out dummy Perusahaan 1)
  const cleanPayroll = (snapshots.payroll_data?.rows || [])
    .filter((p) => !isDummyCompanyOrEmployee(p['Badan Usaha'] || p['Outlet'] || ''))
    .map((p) => ({
      periode: cleanVal(p['Periode Payroll'], '—'),
      outlet: cleanVal(p['Badan Usaha'], 'KOV Group'),
      jumlah_karyawan: Number(p['Jumlah Karyawan']) || 0,
      jumlah_bpjs: Number(p['Jumlah BPJS']) || 0,
      committed: cleanVal(p['Committed'], 'Draft'),
      status: cleanVal(p['Status'], 'Berjalan')
    }));

  // Summary Metrics (Strictly reconciled from cleaned arrays)
  const activeEmps = normalizedEmployees.filter((e) => !e.is_resigned);
  const resignedEmps = normalizedEmployees.filter((e) => e.is_resigned);
  const activeCoreComplete = activeEmps.filter((e) => e.completeness.isComplete).length;
  const activeScheduled = activeEmps.filter((e) => e.has_schedule).length;
  const activeTodayScheduled = activeEmps.filter((e) => Boolean(e.today_shift)).length;
  const cleanActiveSchedulesCount = cleanSchedules.filter((s) => !s.is_resigned).length;
  const cleanPopulatedSchedulesCount = cleanSchedules.filter((s) => !s.is_resigned && s.has_any_day).length;
  const avgCorePct = activeEmps.length
    ? Math.round(activeEmps.reduce((sum, e) => sum + e.completeness.pct, 0) / activeEmps.length)
    : 0;

  const outletStatsMap = new Map();
  for (const e of normalizedEmployees) {
    if (!outletStatsMap.has(e.nama_outlet)) {
      outletStatsMap.set(e.nama_outlet, { outlet: e.nama_outlet, active: 0, resigned: 0, core_complete: 0, total: 0 });
    }
    const bucket = outletStatsMap.get(e.nama_outlet);
    bucket.total += 1;
    if (e.is_resigned) bucket.resigned += 1;
    else {
      bucket.active += 1;
      if (e.completeness.isComplete) bucket.core_complete += 1;
    }
  }
  const outletStats = Array.from(outletStatsMap.values()).sort((a, b) => b.active - a.active || a.outlet.localeCompare(b.outlet));

  const accountsActive = employeeAccounts.filter((a) => a.account_status === 'active').length;
  const accountsPending = employeeAccounts.filter((a) => a.account_status === 'pending').length;

  return {
    todayCol,
    todayLabel: DAY_LABELS[todayCol] || 'Hari Ini',
    schedPeriodLabel,
    employees: normalizedEmployees,
    cleanSchedules,
    workingHoursCatalog: deduplicateWorkingHoursCatalog(whAll),
    cleanEvaluasi,
    cleanBonus,
    bonusMeta: { prevMonthCol, currMonthCol },
    cleanOvertimes,
    cleanCuti,
    cleanPayroll,
    summary: {
      total_all: normalizedEmployees.length,
      active_count: activeEmps.length,
      resigned_count: resignedEmps.length,
      dummy_excluded: dummyExcluded,
      active_core_complete: activeCoreComplete,
      active_core_incomplete: Math.max(0, activeEmps.length - activeCoreComplete),
      avg_core_pct: avgCorePct,
      active_scheduled: activeScheduled,
      active_today_scheduled: activeTodayScheduled,
      active_unscheduled: Math.max(0, activeEmps.length - activeScheduled),
      clean_schedules_active: cleanActiveSchedulesCount,
      clean_schedules_populated: cleanPopulatedSchedulesCount,
      accounts_active: accountsActive,
      accounts_pending: accountsPending,
      bonus_eligible_curr: cleanBonus.filter((b) => b.curr_eligible === true).length,
      eval_issues_count: cleanEvaluasi.filter((ev) => ev.has_issue).length
    },
    outletStats
  };
}

function getEmployeeDetailPayload(employeeId, {
  workspaceData,
  dbSchedules = [],
  workingHours = [],
  attendanceRecent = [],
  permissions = []
} = {}) {
  const emp = (workspaceData?.employees || []).find((e) => Number(e.id) === Number(employeeId));
  if (!emp) return null;

  const schedRow = sortSchedulesByPriority(dbSchedules).find((s) => Number(s.employee_id) === Number(emp.id));
  const todayCol = getTodayWibColumn();
  const weeklySchedule = DAY_COLS.map((d) => {
    const rawShift = schedRow ? cleanScheduleShiftName(schedRow[d]) : '';
    const resolved = rawShift ? resolveShiftForEmployee(rawShift, emp, workingHours) : null;
    return {
      dayKey: d,
      dayLabel: DAY_LABELS[d],
      isToday: d === todayCol,
      shiftName: resolved ? (resolved.is_off ? 'OFF' : resolved.nama_jadwal) : (rawShift || '—'),
      kode: resolved?.kode || '',
      jamMasuk: resolved?.jam_masuk || '',
      jamPulang: resolved?.jam_pulang || '',
      isOff: Boolean(resolved?.is_off)
    };
  });

  const evaluasi = (workspaceData?.cleanEvaluasi || []).find(
    (ev) => Number(ev.employee_id) === Number(emp.id) || normMatchKey(ev.nama) === normMatchKey(emp.nama_resmi)
  ) || null;
  const bonus = (workspaceData?.cleanBonus || []).find(
    (b) => Number(b.employee_id) === Number(emp.id) || normMatchKey(b.nama) === normMatchKey(emp.nama_resmi)
  ) || null;

  return {
    employee: emp,
    weekly_schedule: weeklySchedule,
    attendance_recent: Array.isArray(attendanceRecent) ? attendanceRecent.slice(0, 14) : [],
    permissions: Array.isArray(permissions) ? permissions.slice(0, 10) : [],
    evaluasi,
    bonus
  };
}

module.exports = {
  DAY_COLS,
  DAY_LABELS,
  isPlaceholderVal,
  cleanVal,
  isDummyCompanyOrEmployee,
  parseAttendAppNameMeta,
  cleanEvalKehadiranText,
  cleanBonusCellSummary,
  computeEmployeeCompleteness,
  deduplicateWorkingHoursCatalog,
  buildKaryawanWorkspaceData,
  getEmployeeDetailPayload
};
