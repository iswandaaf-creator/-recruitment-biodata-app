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

function cleanScheduleShiftName(shiftName) {
  let s = String(shiftName || '')
    .replace(/\s*Saving\.{0,3}\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s === '-' || /^pilih(?:\s+pilih)?$/i.test(s)) return '';
  if (/^(?:off(?:\s+off)?|libur(?:\s+libur)?)$/i.test(s)) return 'OFF';

  // AttendApp renders dropdown cells as "CODE CODE-ShiftName Saving..." (e.g. "M M-Morning", "MN MN-Midnight")
  const dupCodeMatch = s.match(/^([A-Za-z0-9_/+]+)\s+\1\s*-\s*(.+)$/i);
  if (dupCodeMatch && dupCodeMatch[2]) {
    s = dupCodeMatch[2].trim();
  }
  const dupWordMatch = s.match(/^(.+?)\s+\1$/i);
  if (dupWordMatch && dupWordMatch[1]) {
    s = dupWordMatch[1].trim();
  }
  if (/^(?:off|libur)$/i.test(s)) return 'OFF';
  return s;
}

function resolveShiftForEmployee(shiftName, emp, allWh) {
  const s = cleanScheduleShiftName(shiftName);
  if (!s) return null;
  if (/^off$/i.test(s) || /^libur$/i.test(s)) return { nama_jadwal: 'Libur', kode: 'OFF', jam_masuk: null, jam_pulang: null, is_off: true };
  const sLow = s.toLowerCase();
  const codeNameMatch = s.match(/^([A-Za-z0-9_/+]{1,8})\s*-\s*(.+)$/);
  const altCodeLow = codeNameMatch ? codeNameMatch[1].trim().toLowerCase() : '';
  const altNameLow = codeNameMatch ? codeNameMatch[2].trim().toLowerCase() : '';
  const divLow = String((emp && emp.divisi) || '').toLowerCase().trim();
  const posLow = String((emp && emp.jabatan) || '').toLowerCase().trim();
  const outletLow = String((emp && emp.nama_outlet) || '').toLowerCase().trim();
  const compId = emp && emp.company_id ? Number(emp.company_id) : null;

  const candidates = (allWh || []).filter((w) => {
    const wNamaLow = String(w.nama_jadwal || '').toLowerCase().trim();
    const wKodeLow = String(w.kode || '').toLowerCase().trim();
    if (wNamaLow === sLow || (wKodeLow && wKodeLow === sLow)) return true;
    if (altNameLow && wNamaLow === altNameLow && (!altCodeLow || wKodeLow === altCodeLow)) return true;
    return false;
  });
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
    const wOutletLow = String(w.nama_outlet || '').toLowerCase().trim();
    if (compId && w.company_id === compId) score += 4;
    if (outletLow && wOutletLow) {
      if (wOutletLow === outletLow) score += 5;
      else if (outletLow.includes(wOutletLow) || wOutletLow.includes(outletLow)) score += 3;
    }
    if (divLow && tLow.includes(divLow)) score += 3;
    if (posLow && posLow !== divLow && tLow.includes(posLow)) score += 2;
    if (String(w.nama_jadwal || '').toLowerCase().trim() === (altNameLow || sLow)) score += 2;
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

function prevIsoDate(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10)));
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function expandIsoDateRange(startStr, endStr, maxDays = 31) {
  const s = String(startStr || '').trim();
  const e = String(endStr || s).trim();
  const mS = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const mE = e.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!mS) return [];
  const dStart = new Date(Date.UTC(parseInt(mS[1], 10), parseInt(mS[2], 10) - 1, parseInt(mS[3], 10)));
  const dEnd = mE ? new Date(Date.UTC(parseInt(mE[1], 10), parseInt(mE[2], 10) - 1, parseInt(mE[3], 10))) : dStart;
  if (dEnd < dStart) return [s];
  const out = [];
  for (let i = 0; i < maxDays; i++) {
    const cur = new Date(dStart.getTime() + i * 86400000);
    if (cur > dEnd) break;
    out.push(cur.toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Build deduplicated auto-recap rows from raw attendance_logs + employees + schedules + workingHours + permissions + overrides.
 * Handles cross-midnight night-shift Check-Outs and avoids colliding machine PINs against id_on_company.
 */
function buildAutoAttendanceRecap({
  rawLogs = [],
  employees = [],
  schedules = [],
  workingHours = [],
  devicePins = [],
  permissions = [],
  overrides = [],
  startDate = '',
  endDate = '',
  toleranceMinutes = 3
} = {}) {
  const toleranceSeconds = Math.max(0, Number(toleranceMinutes) || 3) * 60;

  // Build quick lookup maps
  const empById = new Map();
  const empByOutletNo = new Map();
  const empByNo = new Map();
  const empByName = new Map();
  for (const e of employees) {
    if (e.id != null) empById.set(Number(e.id), e);
    const outKey = String(e.nama_outlet || '').toLowerCase().trim();
    const noKey = String(e.employee_no || '').trim();
    if (noKey) {
      empByOutletNo.set(`${outKey}::${noKey}`, e);
      if (!empByNo.has(noKey)) empByNo.set(noKey, e);
    }
    const nk = normName(e.nama_resmi || e.raw_name);
    if (nk && !empByName.has(nk)) empByName.set(nk, e);
  }

  const pinToEmpId = new Map();
  for (const p of (devicePins || [])) {
    if (p.device_id != null && p.device_pin != null && p.employee_id != null) {
      pinToEmpId.set(`${p.device_id}::${String(p.device_pin).trim()}`, Number(p.employee_id));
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
    const mappedPinEmpId = (log.device_id > 0 && empNo) ? pinToEmpId.get(`${log.device_id}::${empNo}`) : null;
    const emp = (log.employee_id != null && empById.get(Number(log.employee_id)))
      || (mappedPinEmpId != null && empById.get(mappedPinEmpId))
      || (!log.device_id ? (empByOutletNo.get(`${outlet.toLowerCase()}::${empNo}`) || empByNo.get(empNo)) : null)
      || (log.nama_karyawan && !/Tanpa Relasi/i.test(log.nama_karyawan) ? empByName.get(normName(log.nama_karyawan)) : null)
      || null;

    const identityKey = emp ? `emp:${emp.id}` : `raw:${outlet.toLowerCase()}::${empNo}`;
    // Exact duplicate protection across multiple devices/imports
    const exactKey = `${identityKey}::${tanggal}::${jam}::${String(log.status_absen || '').trim()}`;
    if (seenExactKeys.has(exactKey)) continue;
    seenExactKeys.add(exactKey);

    const groupKey = `${identityKey}::${tanggal}`;
    if (!groups.has(groupKey)) {
      const cleanRawName = (log.nama_karyawan && !/Tanpa Relasi/i.test(log.nama_karyawan)) ? log.nama_karyawan : `PIN #${empNo}`;
      groups.set(groupKey, {
        identityKey,
        tanggal,
        emp,
        nama_outlet: (emp && emp.nama_outlet) || outlet || '-',
        employee_no: empNo || (emp && emp.employee_no) || '-',
        nama_resmi: (emp && emp.nama_resmi) || cleanRawName,
        divisi: (emp && emp.divisi) || 'Operasional',
        jabatan: (emp && emp.jabatan) || '-',
        merk: log.merk || '-',
        hasExplicitLink: Boolean(emp),
        taps: [],
        selfies: []
      });
    }
    const grp = groups.get(groupKey);
    const isRejectedSelfie = Boolean(log.selfie_id) && String(log.validation_status || '') === 'Ditolak';
    if (log.selfie_id) {
      grp.selfies.push({
        id: Number(log.selfie_id),
        status_absen: String(log.status_absen || 'Check-In').trim(),
        waktu: jam,
        foto_selfie: log.foto_selfie || '',
        foto_url: log.foto_selfie ? `/api/absen-selfie/photo/${encodeURIComponent(log.foto_selfie)}` : '',
        lokasi: log.lokasi || outlet || '-',
        detected_outlet: log.detected_outlet || '',
        distance_m: log.distance_m !== undefined && log.distance_m !== null ? Number(log.distance_m) : null,
        radius_m: Number(log.radius_m || 350),
        within_radius: log.within_radius !== undefined && log.within_radius !== null ? Number(log.within_radius) : null,
        latitude: log.latitude !== undefined && log.latitude !== null ? Number(log.latitude) : null,
        longitude: log.longitude !== undefined && log.longitude !== null ? Number(log.longitude) : null,
        validation_status: log.validation_status || 'Pending',
        validated_by_nama: log.validated_by_nama || '',
        validated_by_role: log.validated_by_role || '',
        validation_note: log.validation_note || '',
        catatan: log.catatan || ''
      });
    }
    if (!isRejectedSelfie) {
      grp.taps.push({
        jam,
        waktu_absen: waktu,
        status_absen: String(log.status_absen || 'Check-In').trim(),
        verify_mode: String(log.verify_mode || 'Fingerprint').trim(),
        device_id: log.device_id
      });
    }
  }

  // Pair cross-midnight early-morning Check-Outs (00:00-09:30) back to previous day's unclosed shift
  const sortedGroupKeys = [...groups.keys()].sort((a, b) => groups.get(a).tanggal.localeCompare(groups.get(b).tanggal));
  for (const gKey of sortedGroupKeys) {
    const g = groups.get(gKey);
    g.taps.sort((a, b) => (parseTimeToSeconds(a.jam) || 0) - (parseTimeToSeconds(b.jam) || 0));
    const prevDate = prevIsoDate(g.tanggal);
    if (!prevDate) continue;
    const prevGroup = groups.get(`${g.identityKey}::${prevDate}`);
    if (!prevGroup || !prevGroup.taps.length) continue;

    // Identify leading early-morning Check-Outs before any same-day Check-In
    const carryTaps = [];
    for (const tap of g.taps) {
      const sec = parseTimeToSeconds(tap.jam);
      if (/out/i.test(tap.status_absen) && sec !== null && sec <= 9.5 * 3600) {
        carryTaps.push(tap);
      } else {
        break;
      }
    }
    if (!carryTaps.length) continue;

    // Only carry over if previous day ended with an unclosed Check-In within <= 16 hours
    const prevLast = prevGroup.taps[prevGroup.taps.length - 1];
    const prevFirstIn = prevGroup.taps.find((t) => !/out/i.test(t.status_absen)) || prevGroup.taps[0];
    const prevInSec = parseTimeToSeconds(prevFirstIn.jam) || 0;
    const lastCarrySec = parseTimeToSeconds(carryTaps[carryTaps.length - 1].jam) || 0;
    const elapsedSec = (24 * 3600 - prevInSec) + lastCarrySec;
    if (!/out/i.test(prevLast.status_absen) && elapsedSec <= 16 * 3600) {
      prevGroup.crossMidnightOuts = (prevGroup.crossMidnightOuts || []).concat(carryTaps);
      g.taps = g.taps.slice(carryTaps.length);
    }
  }

  const ensureEmpGroup = ({ emp, identityKey, tanggal, outlet, empNo, nama }) => {
    const groupKey = `${identityKey}::${tanggal}`;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        identityKey,
        tanggal,
        emp: emp || null,
        nama_outlet: (emp && emp.nama_outlet) || outlet || '-',
        employee_no: (emp && emp.employee_no) || empNo || '-',
        nama_resmi: (emp && emp.nama_resmi) || nama || `PIN #${empNo || '-'}`,
        divisi: (emp && emp.divisi) || 'Operasional',
        jabatan: (emp && emp.jabatan) || '-',
        merk: emp ? 'Izin / HR' : '-',
        hasExplicitLink: Boolean(emp),
        taps: [],
        selfies: [],
        synthesizedFromPermissionOrOverride: true
      });
    }
    return groups.get(groupKey);
  };

  // Index overrides & synthesize groups for manually adjusted absent dates
  const overrideByKeyDate = new Map();
  const overrideByEmpDate = new Map();
  for (const ov of (overrides || [])) {
    const tgl = String(ov.tanggal || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) continue;
    if (startDate && tgl < startDate) continue;
    if (endDate && tgl > endDate) continue;
    const emp = ov.employee_id != null ? empById.get(Number(ov.employee_id)) : null;
    const idKey = String(ov.identity_key || (emp ? `emp:${emp.id}` : '')).trim();
    if (idKey) overrideByKeyDate.set(`${idKey}::${tgl}`, ov);
    if (emp) overrideByEmpDate.set(`${emp.id}::${tgl}`, ov);
    if (idKey || emp) {
      ensureEmpGroup({
        emp,
        identityKey: idKey || `emp:${emp.id}`,
        tanggal: tgl,
        outlet: ov.nama_outlet,
        empNo: ov.employee_no,
        nama: emp?.nama_resmi || ''
      });
    }
  }

  // Index permissions (Sakit / Izin / Terlambat) across dates & synthesize missing tap days
  const permByEmpDate = new Map();
  const permByNameDate = new Map();
  const permPriority = (p) => {
    const st = String(p.status || '').toLowerCase();
    if (st === 'disetujui') return 3;
    if (st === 'pending') return 2;
    return 1;
  };
  for (const p of (permissions || [])) {
    const dates = expandIsoDateRange(p.tanggal_mulai, p.tanggal_selesai || p.tanggal_mulai, 31);
    const emp = (p.employee_id != null && empById.get(Number(p.employee_id)))
      || (p.employee_no && p.nama_outlet && empByOutletNo.get(`${String(p.nama_outlet).toLowerCase().trim()}::${String(p.employee_no).trim()}`))
      || (p.nama_karyawan ? empByName.get(normName(p.nama_karyawan)) : null)
      || null;
    const nKey = normName(emp ? emp.nama_resmi : p.nama_karyawan);
    const idKey = emp ? `emp:${emp.id}` : (p.employee_no ? `raw:${String(p.nama_outlet || '').toLowerCase().trim()}::${String(p.employee_no).trim()}` : `perm:${p.id}`);

    for (const tgl of dates) {
      if (startDate && tgl < startDate) continue;
      if (endDate && tgl > endDate) continue;

      if (emp) {
        const cur = permByEmpDate.get(`${emp.id}::${tgl}`);
        if (!cur || permPriority(p) > permPriority(cur) || (permPriority(p) === permPriority(cur) && Number(p.id) > Number(cur.id))) {
          permByEmpDate.set(`${emp.id}::${tgl}`, p);
        }
      }
      if (nKey) {
        const curN = permByNameDate.get(`${nKey}::${tgl}`);
        if (!curN || permPriority(p) > permPriority(curN) || (permPriority(p) === permPriority(curN) && Number(p.id) > Number(curN.id))) {
          permByNameDate.set(`${nKey}::${tgl}`, p);
        }
      }

      if (String(p.status || '').toLowerCase() !== 'ditolak') {
        ensureEmpGroup({
          emp,
          identityKey: idKey,
          tanggal: tgl,
          outlet: p.nama_outlet,
          empNo: p.employee_no,
          nama: p.nama_karyawan
        });
      }
    }
  }

  const recapRows = [];
  for (const g of groups.values()) {
    const selfies = Array.isArray(g.selfies) ? g.selfies : [];
    const hasTaps = g.taps.length > 0 || Boolean(g.crossMidnightOuts && g.crossMidnightOuts.length);
    const hasSelfieRecords = selfies.length > 0;
    if (!hasTaps && !hasSelfieRecords && !g.synthesizedFromPermissionOrOverride) continue;
    g.taps.sort((a, b) => (parseTimeToSeconds(a.jam) || 0) - (parseTimeToSeconds(b.jam) || 0));
    const rawTapCount = g.taps.length + (g.crossMidnightOuts ? g.crossMidnightOuts.length : 0);
    const clusters = deduplicateTaps(g.taps);
    const crossClusters = g.crossMidnightOuts && g.crossMidnightOuts.length ? deduplicateTaps(g.crossMidnightOuts) : [];
    const uniqueTapCount = clusters.length + crossClusters.length;
    const redundantRemoved = rawTapCount - uniqueTapCount;

    const checkIns = clusters.filter(c => /in/i.test(c.first.status_absen) || !/out/i.test(c.first.status_absen));
    const checkOuts = clusters.filter(c => /out/i.test(c.first.status_absen));

    const firstTap = clusters[0] ? clusters[0].first : null;
    const lastTap = clusters[clusters.length - 1] ? clusters[clusters.length - 1].last : null;

    const jamMasukAktual = checkIns.length ? checkIns[0].first.jam : (!checkOuts.length && firstTap ? firstTap.jam : null);
    let jamPulangAktual = null;
    let pulangLintasHari = false;
    if (crossClusters.length) {
      jamPulangAktual = crossClusters[crossClusters.length - 1].last.jam;
      pulangLintasHari = true;
    } else if (checkOuts.length) {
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
    const shiftInfo = resolveShiftForEmployee(shiftRaw, g.emp || { nama_outlet: g.nama_outlet, divisi: g.divisi, jabatan: g.jabatan }, workingHours);

    let evalResult = {
      status_masuk: 'Tanpa Jadwal',
      selisih_detik: null,
      terlambat_menit: 0,
      dalam_toleransi: false
    };

    if (!hasTaps && hasSelfieRecords && selfies.every((s) => s.validation_status === 'Ditolak')) {
      evalResult.status_masuk = 'Selfie Ditolak';
    } else if (shiftInfo && shiftInfo.is_off && jamMasukAktual) {
      evalResult.status_masuk = 'Hadir (Hari Libur)';
    } else if (shiftInfo && shiftInfo.jam_masuk && jamMasukAktual) {
      evalResult = evaluateClockIn(jamMasukAktual, shiftInfo.jam_masuk, toleranceSeconds);
    }

    const perm = (g.emp && permByEmpDate.get(`${g.emp.id}::${g.tanggal}`))
      || permByNameDate.get(`${normName(g.nama_resmi)}::${g.tanggal}`)
      || null;
    const overrideRow = overrideByKeyDate.get(`${g.identityKey}::${g.tanggal}`)
      || (g.emp && overrideByEmpDate.get(`${g.emp.id}::${g.tanggal}`))
      || null;

    if (!hasTaps && !hasSelfieRecords && !overrideRow && (!perm || String(perm.status || '').toLowerCase() === 'ditolak')) {
      continue;
    }

    if (overrideRow && overrideRow.keterangan) {
      evalResult.status_masuk = String(overrideRow.keterangan).trim();
    } else if (perm) {
      const pStatus = String(perm.status || '').trim();
      const jLow = String(perm.jenis_ijin || '').toLowerCase();
      if (pStatus === 'Disetujui') {
        if (perm.approved_keterangan) {
          evalResult.status_masuk = perm.approved_keterangan;
        } else if (jLow.includes('terlambat')) {
          evalResult.status_masuk = 'Izin Terlambat';
        } else if (jLow.includes('sakit')) {
          evalResult.status_masuk = 'Sakit';
        } else {
          evalResult.status_masuk = 'Izin';
        }
      } else if (pStatus === 'Pending' && !jamMasukAktual) {
        if (jLow.includes('terlambat')) {
          evalResult.status_masuk = 'Izin Terlambat (Pending)';
        } else if (jLow.includes('sakit')) {
          evalResult.status_masuk = 'Sakit (Pending)';
        } else {
          evalResult.status_masuk = 'Izin (Pending)';
        }
      }
    }

    const verifyMode = firstTap
      ? firstTap.verify_mode
      : (crossClusters[0]?.first.verify_mode || (selfies[0] ? 'Selfie GPS' : (perm ? `Izin: ${perm.jenis_ijin}` : (overrideRow ? 'Manual HRD' : '—'))));

    const primarySelfie = selfies.find((s) => s.validation_status === 'Pending')
      || selfies.find((s) => s.validation_status === 'Valid')
      || selfies[0]
      || null;
    const daySelfieValStatus = !selfies.length
      ? ''
      : (selfies.every((s) => s.validation_status === 'Ditolak')
        ? 'Ditolak'
        : (selfies.some((s) => s.validation_status === 'Pending') ? 'Pending' : 'Valid'));

    recapRows.push({
      identity_key: g.identityKey,
      tanggal: g.tanggal,
      employee_id: g.emp ? g.emp.id : null,
      company_id: g.emp ? g.emp.company_id : null,
      employee_no: g.employee_no,
      nama_resmi: g.nama_resmi,
      nama_outlet: g.nama_outlet,
      divisi: g.emp ? g.divisi : '',
      jabatan: g.emp ? g.jabatan : '',
      merk: g.merk,
      has_employee_link: g.hasExplicitLink,
      pulang_lintas_hari: pulangLintasHari,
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
      verify_mode: verifyMode,
      selfie_count: selfies.length,
      selfies,
      selfie_primary_id: primarySelfie ? primarySelfie.id : null,
      selfie_validation_status: daySelfieValStatus,
      selfie_foto_url: primarySelfie ? primarySelfie.foto_url : '',
      selfie_distance_m: primarySelfie ? primarySelfie.distance_m : null,
      selfie_within_radius: primarySelfie ? primarySelfie.within_radius : null,
      selfie_lokasi: primarySelfie ? primarySelfie.lokasi : '',
      selfie_lat: primarySelfie ? primarySelfie.latitude : null,
      selfie_lng: primarySelfie ? primarySelfie.longitude : null,
      selfie_validated_by: primarySelfie ? primarySelfie.validated_by_nama : '',
      selfie_validation_note: primarySelfie ? primarySelfie.validation_note : '',
      izin_id: perm ? perm.id : null,
      izin_jenis: perm ? perm.jenis_ijin : '',
      izin_status: perm ? perm.status : '',
      izin_jam_perkiraan: perm ? (perm.jam_perkiraan || '') : '',
      izin_alasan: perm ? (perm.alasan || '') : '',
      izin_dokumen_foto: perm ? (perm.dokumen_foto || '') : '',
      izin_reviewer: perm ? (perm.reviewed_by_nama || '') : '',
      is_manual_override: Boolean(overrideRow),
      override_by: overrideRow ? (overrideRow.updated_by_nama || '') : '',
      override_by_role: overrideRow ? (overrideRow.updated_by_role || '') : '',
      override_note: overrideRow ? (overrideRow.catatan || '') : '',
      override_at: overrideRow ? overrideRow.updated_at : null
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
    terlambat: recapRows.filter(r => r.status_masuk === 'Terlambat').length,
    izin: recapRows.filter(r => ['Izin', 'Cuti', 'Dinas Luar'].includes(r.status_masuk)).length,
    izin_terlambat: recapRows.filter(r => r.status_masuk === 'Izin Terlambat').length,
    sakit: recapRows.filter(r => r.status_masuk === 'Sakit').length,
    izin_pending: recapRows.filter(r => /Pending/i.test(r.status_masuk) || r.izin_status === 'Pending').length,
    hadir_libur: recapRows.filter(r => r.status_masuk === 'Hadir (Hari Libur)').length,
    tanpa_jadwal: recapRows.filter(r => r.status_masuk === 'Tanpa Jadwal').length,
    alpa: recapRows.filter(r => ['Alpa', 'Tanpa Keterangan'].includes(r.status_masuk)).length,
    manual_override: recapRows.filter(r => r.is_manual_override).length
  };

  return { rows: recapRows, summary };
}

module.exports = {
  LATE_TOLERANCE_SECONDS,
  DEDUP_WINDOW_SECONDS,
  parseTimeToSeconds,
  getDayColumnForDate,
  cleanScheduleShiftName,
  resolveShiftForEmployee,
  deduplicateTaps,
  evaluateClockIn,
  buildAutoAttendanceRecap
};
