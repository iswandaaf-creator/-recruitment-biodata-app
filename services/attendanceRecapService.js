/**
 * services/attendanceRecapService.js
 * Auto-Recap engine from raw attendance_logs (Hikvision / ZKTeco / Connector)
 * with 3-minute clock-in tolerance and anti-redundancy tap deduplication.
 */

const LATE_TOLERANCE_SECONDS = 3 * 60; // 3 menit toleransi masuk
const DEDUP_WINDOW_SECONDS = 5 * 60;   // 5 menit debounce untuk tap ganda dari mesin

function normName(s) {
  return String(s || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
}

function parseTimeToSeconds(timeStr) {
  const m = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  const sec = m[3] ? parseInt(m[3], 10) : 0;
  if (h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 || sec > 59) return null;
  return h * 3600 + min * 60 + sec;
}

function getDayColumnForDate(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10)));
  const dayIdx = d.getUTCDay(); // 0=Minggu .. 6=Sabtu
  return ['minggu', 'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu'][dayIdx] || null;
}

function resolveShiftForEmployee(shiftName, emp, allWh) {
  const s = String(shiftName || '').trim();
  if (!s || s === '-' || /^pilih/i.test(s)) return null;
  if (/^off$/i.test(s) || /^libur$/i.test(s)) return { nama_jadwal: 'Libur', kode: 'OFF', jam_masuk: null, jam_pulang: null, is_off: true };
  const sLow = s.toLowerCase();
  const divLow = String((emp && emp.divisi) || '').toLowerCase().trim();
  const outletLow = String((emp && emp.nama_outlet) || '').toLowerCase().trim();
  const compId = emp && emp.company_id ? Number(emp.company_id) : null;

  const candidates = (allWh || []).filter((w) =>
    String(w.nama_jadwal || '').toLowerCase() === sLow || String(w.kode || '').toLowerCase() === sLow
  );
  if (!candidates.length) {
    // Fallback jika nama shift mengandung pola jam seperti "Pagi (07:00-15:00)"
    const inlineMatch = s.match(/(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})/);
    if (inlineMatch) {
      return { nama_jadwal: s, kode: '', jam_masuk: inlineMatch[1], jam_pulang: inlineMatch[2], is_off: false };
    }
    return { nama_jadwal: s, kode: '', jam_masuk: null, jam_pulang: null, is_off: false };
  }

  const scored = candidates.map((w) => {
    let score = 0;
    const tLow = String(w.terkait_dengan || '').toLowerCase();
    if (compId && w.company_id === compId) score += 4;
    if (outletLow && String(w.nama_outlet || '').toLowerCase() === outletLow) score += 4;
    if (divLow && tLow.includes(divLow)) score += 3;
    if (String(w.nama_jadwal || '').toLowerCase() === sLow) score += 2;
    return { w, score };
  }).sort((a, b) => b.score - a.score);

  const best = scored[0].w;
  return {
    nama_jadwal: best.nama_jadwal,
    kode: best.kode || '',
    jam_masuk: best.jam_masuk,
    jam_pulang: best.jam_pulang,
    is_off: false
  };
}

/**
 * Deduplicate raw taps within DEDUP_WINDOW_SECONDS (anti-redundansi tap ganda).
 * Keeps the first tap of each cluster, plus tracks the last tap timestamp in the cluster.
 */
function deduplicateTaps(sortedTaps, windowSeconds = DEDUP_WINDOW_SECONDS) {
  if (!Array.isArray(sortedTaps) || sortedTaps.length === 0) return [];
  const clusters = [];
  for (const tap of sortedTaps) {
    const sec = parseTimeToSeconds(tap.jam);
    if (sec === null) continue;
    const prev = clusters[clusters.length - 1];
    if (!prev || (sec - prev.lastSec) > windowSeconds || tap.status_absen !== prev.first.status_absen) {
      clusters.push({
        first: tap,
        last: tap,
        firstSec: sec,
        lastSec: sec,
        count: 1
      });
    } else {
      prev.last = tap;
      prev.lastSec = sec;
      prev.count += 1;
    }
  }
  return clusters;
}

/**
 * Evaluate clock-in against shift start time with 3-minute tolerance.
 */
function evaluateClockIn(jamMasukAktual, jamMasukShift, toleranceSeconds = LATE_TOLERANCE_SECONDS) {
  const actualSec = parseTimeToSeconds(jamMasukAktual);
  const shiftSec = parseTimeToSeconds(jamMasukShift);
  if (actualSec === null || shiftSec === null) {
    return {
      status_masuk: 'Tanpa Jadwal',
      selisih_detik: null,
      terlambat_menit: 0,
      dalam_toleransi: false
    };
  }
  const diff = actualSec - shiftSec;
  if (diff <= 0) {
    return {
      status_masuk: 'Tepat Waktu',
      selisih_detik: diff,
      terlambat_menit: 0,
      dalam_toleransi: false
    };
  }
  if (diff <= toleranceSeconds) {
    return {
      status_masuk: 'Toleransi',
      selisih_detik: diff,
      terlambat_menit: Math.ceil(diff / 60),
      dalam_toleransi: true
    };
  }
  return {
    status_masuk: 'Terlambat',
    selisih_detik: diff,
    terlambat_menit: Math.ceil((diff - toleranceSeconds) / 60) + Math.floor(toleranceSeconds / 60),
    dalam_toleransi: false
  };
}

/**
 * Build deduplicated auto-recap rows from raw attendance_logs + employees + schedules + workingHours.
 */
function buildAutoAttendanceRecap({ rawLogs = [], employees = [], schedules = [], workingHours = [], toleranceMinutes = 3 } = {}) {
  const toleranceSeconds = Math.max(0, Number(toleranceMinutes) || 3) * 60;

  // Build quick lookup maps
  const empById = new Map();
  const empByOutletNo = new Map();
  const empByNo = new Map();
  for (const e of employees) {
    if (e.id != null) empById.set(Number(e.id), e);
    const outKey = String(e.nama_outlet || '').toLowerCase().trim();
    const noKey = String(e.employee_no || '').trim();
    if (noKey) {
      empByOutletNo.set(`${outKey}::${noKey}`, e);
      if (!empByNo.has(noKey)) empByNo.set(noKey, e);
    }
  }

  const schedByEmpId = new Map();
  const schedByName = new Map();
  for (const s of schedules) {
    if (s.employee_id != null) schedByEmpId.set(Number(s.employee_id), s);
    const n = normName(s.employee_name_raw);
    if (n) schedByName.set(n, s);
  }

  // Group raw logs by (employee identity + tanggal) for anti-redundancy
  const groups = new Map();
  const seenExactKeys = new Set();

  for (const log of rawLogs) {
    const waktu = String(log.waktu_absen || '').trim();
    if (waktu.length < 16) continue;
    const tanggal = waktu.slice(0, 10);
    const jam = waktu.slice(11, 19);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal) || parseTimeToSeconds(jam) === null) continue;

    const outlet = String(log.nama_outlet || '').trim();
    const empNo = String(log.employee_no || '').trim();
    const emp = (log.employee_id != null && empById.get(Number(log.employee_id)))
      || empByOutletNo.get(`${outlet.toLowerCase()}::${empNo}`)
      || empByNo.get(empNo)
      || null;

    const identityKey = emp ? `emp:${emp.id}` : `raw:${outlet.toLowerCase()}::${empNo}`;
    // Exact duplicate protection across multiple devices/imports
    const exactKey = `${identityKey}::${tanggal}::${jam}::${String(log.status_absen || '').trim()}`;
    if (seenExactKeys.has(exactKey)) continue;
    seenExactKeys.add(exactKey);

    const groupKey = `${identityKey}::${tanggal}`;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        tanggal,
        emp,
        nama_outlet: (emp && emp.nama_outlet) || outlet || '-',
        employee_no: (emp && emp.employee_no) || empNo,
        nama_resmi: (emp && emp.nama_resmi) || log.nama_karyawan || `PIN #${empNo}`,
        divisi: (emp && emp.divisi) || 'Operasional',
        jabatan: (emp && emp.jabatan) || '-',
        merk: log.merk || '-',
        taps: []
      });
    }
    groups.get(groupKey).taps.push({
      jam,
      waktu_absen: waktu,
      status_absen: String(log.status_absen || 'Check-In').trim(),
      verify_mode: String(log.verify_mode || 'Fingerprint').trim(),
      device_id: log.device_id
    });
  }

  const recapRows = [];
  for (const g of groups.values()) {
    g.taps.sort((a, b) => (parseTimeToSeconds(a.jam) || 0) - (parseTimeToSeconds(b.jam) || 0));
    const rawTapCount = g.taps.length;
    const clusters = deduplicateTaps(g.taps);
    const uniqueTapCount = clusters.length;
    const redundantRemoved = rawTapCount - uniqueTapCount;

    const checkIns = clusters.filter(c => /in/i.test(c.first.status_absen));
    const checkOuts = clusters.filter(c => /out/i.test(c.first.status_absen));

    const firstTap = clusters[0] ? clusters[0].first : null;
    const lastTap = clusters[clusters.length - 1] ? clusters[clusters.length - 1].last : null;

    const jamMasukAktual = checkIns.length ? checkIns[0].first.jam : (firstTap ? firstTap.jam : null);
    let jamPulangAktual = null;
    if (checkOuts.length) {
      jamPulangAktual = checkOuts[checkOuts.length - 1].last.jam;
    } else if (clusters.length >= 2 && lastTap && jamMasukAktual) {
      const diffInOut = (parseTimeToSeconds(lastTap.jam) || 0) - (parseTimeToSeconds(jamMasukAktual) || 0);
      if (diffInOut >= 30 * 60) {
        jamPulangAktual = lastTap.jam;
      }
    }

    // Resolve schedule for this day
    const dayCol = getDayColumnForDate(g.tanggal);
    const sched = (g.emp && schedByEmpId.get(Number(g.emp.id))) || schedByName.get(normName(g.nama_resmi)) || null;
    const shiftRaw = (sched && dayCol) ? sched[dayCol] : '';
    const shiftInfo = resolveShiftForEmployee(shiftRaw, g.emp || { nama_outlet: g.nama_outlet, divisi: g.divisi }, workingHours);

    let evalResult = {
      status_masuk: 'Tanpa Jadwal',
      selisih_detik: null,
      terlambat_menit: 0,
      dalam_toleransi: false
    };

    if (shiftInfo && shiftInfo.is_off) {
      evalResult.status_masuk = 'Hadir (Hari Libur)';
    } else if (shiftInfo && shiftInfo.jam_masuk && jamMasukAktual) {
      evalResult = evaluateClockIn(jamMasukAktual, shiftInfo.jam_masuk, toleranceSeconds);
    }

    recapRows.push({
      tanggal: g.tanggal,
      employee_id: g.emp ? g.emp.id : null,
      employee_no: g.employee_no,
      nama_resmi: g.nama_resmi,
      nama_outlet: g.nama_outlet,
      divisi: g.divisi,
      jabatan: g.jabatan,
      shift_nama: shiftInfo ? shiftInfo.nama_jadwal : '—',
      shift_jam_masuk: shiftInfo ? (shiftInfo.jam_masuk || '—') : '—',
      shift_jam_pulang: shiftInfo ? (shiftInfo.jam_pulang || '—') : '—',
      jam_masuk_aktual: jamMasukAktual || '—',
      jam_pulang_aktual: jamPulangAktual || '—',
      raw_tap_count: rawTapCount,
      unique_tap_count: uniqueTapCount,
      redundant_removed: redundantRemoved,
      status_masuk: evalResult.status_masuk,
      terlambat_menit: evalResult.terlambat_menit,
      dalam_toleransi: evalResult.dalam_toleransi,
      verify_mode: firstTap ? firstTap.verify_mode : '—'
    });
  }

  recapRows.sort((a, b) => {
    if (a.tanggal !== b.tanggal) return b.tanggal.localeCompare(a.tanggal);
    if (a.nama_outlet !== b.nama_outlet) return a.nama_outlet.localeCompare(b.nama_outlet);
    return a.nama_resmi.localeCompare(b.nama_resmi);
  });

  const summary = {
    total_rekap: recapRows.length,
    total_raw_taps: recapRows.reduce((s, r) => s + r.raw_tap_count, 0),
    total_redundant_removed: recapRows.reduce((s, r) => s + r.redundant_removed, 0),
    tepat_waktu: recapRows.filter(r => r.status_masuk === 'Tepat Waktu').length,
    toleransi: recapRows.filter(r => r.status_masuk === 'Toleransi').length,
    terlambat: recapRows.filter(r => r.status_masuk === 'Terlambat').length
  };

  return { rows: recapRows, summary };
}

module.exports = {
  LATE_TOLERANCE_SECONDS,
  DEDUP_WINDOW_SECONDS,
  parseTimeToSeconds,
  getDayColumnForDate,
  resolveShiftForEmployee,
  deduplicateTaps,
  evaluateClockIn,
  buildAutoAttendanceRecap
};
