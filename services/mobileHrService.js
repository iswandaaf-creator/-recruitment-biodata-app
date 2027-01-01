/**
 * Mobile HR Hub & Team Attendance Monitoring Service
 * Strict RBAC + honest SQLite aggregates for KOV native mobile HR workflows.
 */
const bcrypt = require('bcryptjs');
const db = require('../db');
const {
  getDayColumnForDate,
  resolveShiftForEmployee,
  buildAutoAttendanceRecap
} = require('./attendanceRecapService');
const {
  detectKovWhimsLocation,
  evaluateSelfieGeolocation,
  findMatchingEmployee
} = require('./selfieAttendanceService');

const {
  canManageAttendanceRemarks
} = require('../middleware/auth');

const HR_ACCESS_ROLES = new Set([
  'superadmin',
  'admin',
  'hr',
  'admin_lv2',
  'manager',
  'manager_me',
  'general_manager'
]);
const ACCOUNT_APPROVER_ROLES = new Set(['superadmin', 'admin_lv2']);

function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getHrPermissions(user) {
  if (!user) {
    return {
      hasHrAccess: false,
      canViewTeamAttendance: false,
      canViewEmployees: false,
      canCreateAccounts: false,
      canApproveAccounts: false,
      canManageMemos: false,
      canManageAttendanceRemarks: false
    };
  }
  const role = String(user.role || '').toLowerCase().trim();
  const hasHrAccess = HR_ACCESS_ROLES.has(role);
  return {
    hasHrAccess,
    canViewTeamAttendance: hasHrAccess,
    canViewEmployees: hasHrAccess,
    canCreateAccounts: hasHrAccess,
    canApproveAccounts: ACCOUNT_APPROVER_ROLES.has(role),
    canManageMemos: hasHrAccess,
    canManageAttendanceRemarks: canManageAttendanceRemarks(user)
  };
}

function getWibDateStr(offsetDays = 0) {
  const wibMs = Date.now() + 7 * 60 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000;
  return new Date(wibMs).toISOString().slice(0, 10);
}

function normalizeIsoDate(raw) {
  const clean = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  return '';
}

function normName(s) {
  return String(s || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeOutletAlias(raw) {
  const s = String(raw || '').trim();
  const low = s.toLowerCase();
  if (!low) return '';
  if (low.includes('sultan agung') || low.includes('sula')) {
    return low.includes('whims') ? 'WHIMS Sula' : 'KOV Koffie Sula / Holding';
  }
  if (low.includes('heritage')) return 'KOV Heritage Kota Lama';
  if (low.includes('motion')) return 'KOV Motion Soeta';
  if (low.includes('rinjani') || low.includes('factory')) return 'KOV Factory Rinjani';
  if (low.includes('ngaliyan') || low.includes('lab')) return 'KOV Lab Ngaliyan';
  if (low.includes('whims') && low.includes('solo')) return 'WHIMS Solo';
  if (low.includes('salatiga') || low.includes('montre')) return 'KOV Montre Salatiga';
  if (low.includes('yard') || low.includes('wahidin')) return 'KOV Koffie Sula / Holding';
  return s;
}

function outletMatches(candidateOutlet, filterOutlet) {
  const filterClean = String(filterOutlet || '').trim();
  if (!filterClean || filterClean.toUpperCase() === 'ALL') return true;
  const candClean = String(candidateOutlet || '').trim();
  if (!candClean) return false;
  if (candClean.toLowerCase() === filterClean.toLowerCase()) return true;
  return normalizeOutletAlias(candClean).toLowerCase() === normalizeOutletAlias(filterClean).toLowerCase();
}

function isDeviceOnline(statusKoneksi) {
  return /ok|online|terhubung/i.test(String(statusKoneksi || '').trim());
}

function getCoreMissingFields(emp = {}) {
  const missing = [];
  if (!String(emp.no_hp || '').trim()) missing.push('No. HP');
  if (!String(emp.email || '').trim()) missing.push('Email');
  if (!String(emp.tanggal_lahir || '').trim()) missing.push('Tgl Lahir');
  if (!String(emp.bank || '').trim() || !String(emp.no_rekening || '').trim()) missing.push('Rekening');
  return missing;
}

function mapCandidateStage(kesimpulanStatus) {
  const s = String(kesimpulanStatus || '').toLowerCase();
  if (/diterima|lolos|lulus/.test(s)) return 'Lolos';
  if (/dipertimbangkan|interview/.test(s)) return 'Interview';
  if (/ditolak|tolak|gugur/.test(s)) return 'Ditolak';
  return 'Review';
}

function getScheduleMaps() {
  const schedules = db.sqlite.prepare('SELECT * FROM employee_schedules ORDER BY id ASC').all();
  const workingHours = db.sqlite.prepare('SELECT * FROM working_hours ORDER BY id ASC').all();
  const byEmpId = new Map();
  const byName = new Map();
  for (const s of schedules) {
    if (s.employee_id != null) byEmpId.set(Number(s.employee_id), s);
    const key = normName(s.employee_name_raw);
    if (key) byName.set(key, s);
  }
  return { schedules, workingHours, byEmpId, byName };
}

function resolveEmployeeDayShift(emp, dayCol, schedMaps) {
  if (!emp || !dayCol) return { shift_nama: '-', jam_shift: '', is_scheduled: false };
  const sched = schedMaps.byEmpId.get(Number(emp.id)) || schedMaps.byName.get(normName(emp.nama_resmi || emp.raw_name));
  const rawShift = sched ? String(sched[dayCol] || '').trim() : '';
  if (!rawShift || rawShift === '-' || /^off$/i.test(rawShift) || /^libur$/i.test(rawShift)) {
    return {
      shift_nama: /^off$/i.test(rawShift) || /^libur$/i.test(rawShift) ? 'Libur' : '-',
      jam_shift: '',
      is_scheduled: false
    };
  }
  const info = resolveShiftForEmployee(rawShift, emp, schedMaps.workingHours);
  const jam = info && info.jam_masuk && info.jam_pulang ? `${info.jam_masuk} - ${info.jam_pulang}` : '';
  return {
    shift_nama: info ? info.nama_jadwal : rawShift,
    jam_shift: jam,
    is_scheduled: !(info && info.is_off)
  };
}

function getCombinedDateLogsForRecap(targetDate) {
  const machineLogs = db.sqlite.prepare(
    `SELECT id, device_id, nama_outlet, merk, employee_no, employee_id, nama_karyawan, waktu_absen, status_absen, verify_mode
     FROM attendance_logs
     WHERE waktu_absen LIKE ? AND COALESCE(merk, '') != 'Selfie GPS'
     ORDER BY waktu_absen ASC, id ASC`
  ).all(`${targetDate}%`);

  const selfieLogs = db.sqlite.prepare(
    `SELECT s.id, s.user_id, s.username, s.employee_id, s.nama_karyawan, s.outlet, s.status_absen, s.tanggal, s.waktu, s.employee_no,
            s.validation_status, u.employee_id AS user_emp_id
     FROM selfie_attendance_logs s
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.tanggal = ? AND COALESCE(s.validation_status, 'Pending') != 'Ditolak'
     ORDER BY s.waktu ASC, s.id ASC`
  ).all(targetDate);

  const normalizedSelfies = selfieLogs.map((s) => ({
    id: `selfie-${s.id}`,
    device_id: 0,
    nama_outlet: s.outlet || '',
    merk: 'Selfie GPS',
    employee_no: s.employee_no || `USR-${s.user_id || s.id}`,
    employee_id: s.employee_id || s.user_emp_id || null,
    nama_karyawan: s.nama_karyawan || s.username || '',
    waktu_absen: `${s.tanggal} ${s.waktu}`,
    status_absen: s.status_absen || 'Check-In',
    verify_mode: 'Selfie GPS'
  }));

  return [...machineLogs, ...normalizedSelfies];
}

function enrichEmployeeIdentityOnTaps(rawTaps, employees) {
  const byName = new Map();
  for (const e of employees) {
    const key = normName(e.nama_resmi || e.raw_name);
    if (key && !byName.has(key)) byName.set(key, e);
  }
  return rawTaps.map((t) => {
    if (t.employee_id) return t;
    const byMatchedName = byName.get(normName(t.nama_karyawan));
    return byMatchedName ? { ...t, employee_id: byMatchedName.id, employee_no: t.employee_no || byMatchedName.employee_no } : t;
  });
}

function getHrOverview({ outlet = '', date = '' } = {}) {
  const targetDate = normalizeIsoDate(date) || getWibDateStr(0);
  const filterOutlet = String(outlet || '').trim();
  const dayCol = getDayColumnForDate(targetDate);

  const companies = db.sqlite.prepare(
    `SELECT id, nama_outlet, nama_perusahaan, brand, is_holding, status
     FROM companies
     ORDER BY is_holding DESC, id ASC`
  ).all();

  const allEmployees = db.sqlite.prepare(
    `SELECT e.*
     FROM attendance_employees e
     ORDER BY e.nama_outlet ASC, e.nama_resmi ASC`
  ).all();

  const schedMaps = getScheduleMaps();
  const dateTaps = enrichEmployeeIdentityOnTaps(getCombinedDateLogsForRecap(targetDate), allEmployees);

  const filteredEmployees = allEmployees.filter((e) => outletMatches(e.nama_outlet, filterOutlet));
  const filteredTaps = dateTaps.filter((t) => {
    if (t.employee_id) {
      const emp = allEmployees.find((e) => Number(e.id) === Number(t.employee_id));
      if (emp) return outletMatches(emp.nama_outlet, filterOutlet);
    }
    return outletMatches(t.nama_outlet, filterOutlet);
  });

  const devicePins = db.sqlite.prepare('SELECT device_id, device_pin, employee_id FROM attendance_device_pins').all();
  const recap = buildAutoAttendanceRecap({
    rawLogs: filteredTaps,
    employees: filteredEmployees,
    schedules: schedMaps.schedules,
    workingHours: schedMaps.workingHours,
    devicePins,
    toleranceMinutes: 3
  });

  const presentEmpIds = new Set();
  const presentNameKeys = new Set();
  for (const r of recap.rows) {
    if (r.employee_id != null) presentEmpIds.add(Number(r.employee_id));
    presentNameKeys.add(normName(r.nama_resmi));
  }

  let scheduledCount = 0;
  const notCheckedInList = [];
  for (const emp of filteredEmployees) {
    const shift = resolveEmployeeDayShift(emp, dayCol, schedMaps);
    if (shift.is_scheduled) {
      scheduledCount += 1;
      const isPresent = presentEmpIds.has(Number(emp.id)) || presentNameKeys.has(normName(emp.nama_resmi));
      if (!isPresent) {
        notCheckedInList.push({
          id: emp.id,
          nama_resmi: emp.nama_resmi,
          nama_outlet: emp.nama_outlet,
          divisi: emp.divisi || '-',
          shift_nama: shift.shift_nama,
          jam_shift: shift.jam_shift,
          no_hp: emp.no_hp || ''
        });
      }
    }
  }

  const devicesAll = db.sqlite.prepare(
    `SELECT id, nama_outlet, nama_alat, merk, status_koneksi, last_sync_at
     FROM attendance_devices
     ORDER BY nama_outlet ASC, id ASC`
  ).all();
  const devicesFiltered = devicesAll.filter((d) => outletMatches(d.nama_outlet, filterOutlet));
  const devices = devicesFiltered.map((d) => ({
    ...d,
    online: isDeviceOnline(d.status_koneksi)
  }));
  const devicesOnlineCount = devices.filter((d) => d.online).length;
  const devicesOfflineCount = devices.length - devicesOnlineCount;

  const pendingAccounts = db.sqlite.prepare(
    `SELECT id, username, nama, role, employee_no, nama_outlet, account_status, created_at
     FROM users
     WHERE account_status = 'pending'
     ORDER BY id DESC LIMIT 50`
  ).all();

  const memos = db.sqlite.prepare(
    `SELECT id, tanggal, waktu, kategori, judul, catatan, pic, selesai, created_by_id
     FROM hr_memos
     ORDER BY selesai ASC, tanggal ASC, waktu ASC, id DESC
     LIMIT 30`
  ).all();

  const candidatesRaw = db.sqlite.prepare(
    `SELECT id, nama_lengkap, posisi_dilamar, divisi, no_hp, kota_domisili, kesimpulan_status, created_at
     FROM candidates
     ORDER BY id DESC LIMIT 40`
  ).all();
  const candidates = candidatesRaw.map((c) => ({
    id: c.id,
    nama_lengkap: c.nama_lengkap || 'Pelamar KOV',
    posisi_dilamar: c.posisi_dilamar || '-',
    divisi: c.divisi || '-',
    no_hp: c.no_hp || '',
    kota_domisili: c.kota_domisili || '-',
    stage: mapCandidateStage(c.kesimpulan_status),
    kesimpulan_status: c.kesimpulan_status || '',
    created_at: c.created_at || ''
  }));
  const activeCandidatesCount = candidates.filter((c) => c.stage === 'Review' || c.stage === 'Interview').length;

  const incompleteCoreCount = filteredEmployees.filter((e) => getCoreMissingFields(e).length > 0).length;

  // Outlet switcher chips with honest headcount
  const outletChips = companies
    .filter((c) => !c.status || String(c.status).toLowerCase() === 'aktif')
    .map((c) => {
      const outletEmps = allEmployees.filter((e) => outletMatches(e.nama_outlet, c.nama_outlet));
      return {
        nama_outlet: c.nama_outlet,
        brand: c.brand || (/\bwhims\b/i.test(c.nama_outlet) ? 'WHIMS' : 'KOV'),
        staff_count: outletEmps.length
      };
    });

  let pendingIzinCount = 0;
  try {
    pendingIzinCount = Number(
      db.sqlite.prepare("SELECT COUNT(*) AS c FROM attendance_permissions WHERE status = 'Pending'").get()?.c || 0
    );
  } catch {}

  let pendingSelfieCount = 0;
  try {
    pendingSelfieCount = Number(
      db.sqlite.prepare("SELECT COUNT(*) AS c FROM selfie_attendance_logs WHERE COALESCE(validation_status, 'Pending') = 'Pending'").get()?.c || 0
    );
  } catch {}

  return {
    date: targetDate,
    outlet_filter: filterOutlet || 'ALL',
    summary: {
      total_employees: filteredEmployees.length,
      scheduled_today: scheduledCount,
      present_today: recap.rows.length,
      late_today: recap.summary.terlambat,
      on_time_today: recap.summary.tepat_waktu + recap.summary.toleransi,
      not_checked_in: notCheckedInList.length,
      devices_total: devices.length,
      devices_online: devicesOnlineCount,
      devices_offline: devicesOfflineCount,
      pending_accounts_count: pendingAccounts.length,
      pending_izin_count: pendingIzinCount,
      pending_selfie_count: pendingSelfieCount,
      memos_open_count: memos.filter((m) => Number(m.selesai) === 0).length,
      candidates_active_count: activeCandidatesCount,
      incomplete_core_count: incompleteCoreCount
    },
    outlets: outletChips,
    not_checked_in_list: notCheckedInList.slice(0, 20),
    devices,
    pending_accounts: pendingAccounts,
    memos,
    candidates: candidates.slice(0, 20)
  };
}

function getHrTeamAttendance({ outlet = '', date = '', source = 'ALL', status = '', search = '', limit = 120 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 120, 1), 300);
  const targetDate = date === 'ALL' ? '' : normalizeIsoDate(date);
  const cleanSource = ['Selfie', 'Mesin'].includes(source) ? source : 'ALL';
  const cleanStatus = ['Check-In', 'Check-Out'].includes(status) ? status : '';
  const queryText = String(search || '').trim().toLowerCase();
  const filterOutlet = String(outlet || '').trim();

  const items = [];

  if (cleanSource === 'ALL' || cleanSource === 'Selfie') {
    const selfieSql = targetDate
      ? 'SELECT * FROM selfie_attendance_logs WHERE tanggal = ? ORDER BY tanggal DESC, waktu DESC, id DESC LIMIT 350'
      : 'SELECT * FROM selfie_attendance_logs ORDER BY tanggal DESC, waktu DESC, id DESC LIMIT 250';
    const selfieRows = targetDate
      ? db.sqlite.prepare(selfieSql).all(targetDate)
      : db.sqlite.prepare(selfieSql).all();

    for (const s of selfieRows) {
      let distanceM = s.distance_m !== null && s.distance_m !== undefined ? Number(s.distance_m) : null;
      let withinRadius = s.within_radius !== null && s.within_radius !== undefined ? Number(s.within_radius) === 1 : null;
      let detectedOutlet = s.detected_outlet || '';
      if ((distanceM === null || withinRadius === null) && s.latitude !== null && s.latitude !== undefined && s.longitude !== null && s.longitude !== undefined) {
        const geo = evaluateSelfieGeolocation(s.latitude, s.longitude, {
          accuracyM: s.accuracy_m || 0,
          preferredOutlet: s.outlet
        });
        if (geo) {
          distanceM = geo.distance_m;
          withinRadius = geo.within_radius === 1;
          detectedOutlet = detectedOutlet || geo.detected_outlet;
        }
      }
      items.push({
        uid: `selfie-${s.id}`,
        id: s.id,
        source: 'Selfie',
        user_id: s.user_id || null,
        username: s.username || '',
        employee_id: s.employee_id || null,
        employee_no: s.employee_no || '',
        nama_karyawan: s.nama_karyawan || s.username || 'Karyawan',
        outlet: normalizeOutletAlias(s.outlet) || s.outlet || '-',
        detected_outlet: detectedOutlet,
        status_absen: s.status_absen === 'Check-Out' ? 'Check-Out' : 'Check-In',
        tanggal: s.tanggal,
        waktu: s.waktu,
        lokasi: s.lokasi || s.outlet || '-',
        latitude: s.latitude,
        longitude: s.longitude,
        accuracy_m: s.accuracy_m ?? null,
        distance_m: distanceM,
        radius_m: Number(s.radius_m || 350),
        within_radius: withinRadius,
        verify_mode: 'Selfie GPS',
        foto_selfie: s.foto_selfie || '',
        catatan: s.catatan || '',
        validation_status: s.validation_status || 'Pending',
        validated_by_nama: s.validated_by_nama || '',
        validated_by_role: s.validated_by_role || '',
        validation_note: s.validation_note || '',
        is_edited: Number(s.is_edited) || 0,
        edited_by: s.edited_by || ''
      });
    }
  }

  if (cleanSource === 'ALL' || cleanSource === 'Mesin') {
    const machineSql = targetDate
      ? `SELECT l.*, e.nama_resmi AS emp_nama_resmi, e.nama_outlet AS emp_outlet, d.nama_alat
         FROM attendance_logs l
         LEFT JOIN attendance_employees e ON e.id = l.employee_id
         LEFT JOIN attendance_devices d ON d.id = l.device_id
         WHERE COALESCE(l.verify_mode, '') != 'Selfie GPS' AND COALESCE(l.merk, '') != 'Selfie GPS' AND l.waktu_absen LIKE ?
         ORDER BY l.waktu_absen DESC, l.id DESC LIMIT 350`
      : `SELECT l.*, e.nama_resmi AS emp_nama_resmi, e.nama_outlet AS emp_outlet, d.nama_alat
         FROM attendance_logs l
         LEFT JOIN attendance_employees e ON e.id = l.employee_id
         LEFT JOIN attendance_devices d ON d.id = l.device_id
         WHERE COALESCE(l.verify_mode, '') != 'Selfie GPS' AND COALESCE(l.merk, '') != 'Selfie GPS'
         ORDER BY l.waktu_absen DESC, l.id DESC LIMIT 250`;
    const machineRows = targetDate
      ? db.sqlite.prepare(machineSql).all(`${targetDate}%`)
      : db.sqlite.prepare(machineSql).all();

    for (const m of machineRows) {
      const waktuFull = String(m.waktu_absen || '').trim();
      const tgl = waktuFull.slice(0, 10);
      const jam = waktuFull.slice(11, 19) || '00:00:00';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) continue;
      const outletLabel = normalizeOutletAlias(m.emp_outlet || m.nama_outlet) || m.emp_outlet || m.nama_outlet || '-';
      items.push({
        uid: `mesin-${m.id}`,
        id: m.id,
        source: 'Mesin',
        user_id: null,
        username: '',
        employee_no: m.employee_no || '',
        nama_karyawan: m.emp_nama_resmi || m.nama_karyawan || `PIN #${m.employee_no}`,
        outlet: outletLabel,
        status_absen: /out/i.test(String(m.status_absen || '')) ? 'Check-Out' : 'Check-In',
        tanggal: tgl,
        waktu: jam,
        lokasi: m.nama_alat ? `Mesin ${m.merk || ''} · ${m.nama_alat}`.trim() : (m.merk ? `Mesin ${m.merk}` : 'Mesin Fingerprint'),
        latitude: null,
        longitude: null,
        distance_m: null,
        within_radius: true,
        verify_mode: m.verify_mode || m.merk || 'Fingerprint',
        foto_selfie: '',
        catatan: '',
        is_edited: 0,
        edited_by: ''
      });
    }
  }

  const filtered = items
    .filter((item) => {
      if (!outletMatches(item.outlet, filterOutlet)) return false;
      if (cleanStatus && item.status_absen !== cleanStatus) return false;
      if (queryText) {
        const hay = `${item.nama_karyawan} ${item.outlet} ${item.lokasi} ${item.employee_no} ${item.username}`.toLowerCase();
        if (!hay.includes(queryText)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const ka = `${a.tanggal} ${a.waktu}`;
      const kb = `${b.tanggal} ${b.waktu}`;
      if (ka !== kb) return kb.localeCompare(ka);
      return b.id - a.id;
    });

  const sliced = filtered.slice(0, safeLimit);

  return {
    summary: {
      total: sliced.length,
      total_matched: filtered.length,
      selfie_count: sliced.filter((x) => x.source === 'Selfie').length,
      mesin_count: sliced.filter((x) => x.source === 'Mesin').length,
      check_in_count: sliced.filter((x) => x.status_absen === 'Check-In').length,
      check_out_count: sliced.filter((x) => x.status_absen === 'Check-Out').length,
      outside_radius_count: sliced.filter((x) => x.source === 'Selfie' && x.within_radius === false).length,
      pending_validation_count: sliced.filter((x) => x.source === 'Selfie' && x.validation_status === 'Pending').length
    },
    logs: sliced
  };
}

function listHrEmployees({ outlet = '', filter = 'ALL', search = '', limit = 250 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 250, 1), 500);
  const filterOutlet = String(outlet || '').trim();
  const queryText = String(search || '').trim().toLowerCase();
  const today = getWibDateStr(0);
  const dayCol = getDayColumnForDate(today);

  const rows = db.sqlite.prepare(
    `SELECT e.*,
            u.username AS portal_username,
            u.account_status AS portal_account_status,
            COALESCE(u.can_edit_selfie, 0) AS can_edit_selfie
     FROM attendance_employees e
     LEFT JOIN users u ON u.id = (
       SELECT u2.id FROM users u2
       WHERE u2.employee_id = e.id
          OR (u2.employee_no != '' AND u2.employee_no = e.employee_no AND (u2.nama_outlet = '' OR LOWER(u2.nama_outlet) = LOWER(e.nama_outlet)))
       ORDER BY u2.id ASC LIMIT 1
     )
     ORDER BY e.nama_outlet ASC, e.nama_resmi ASC`
  ).all();

  const schedMaps = getScheduleMaps();
  const dateTaps = enrichEmployeeIdentityOnTaps(getCombinedDateLogsForRecap(today), rows);
  const presentEmpIds = new Set();
  const presentNames = new Set();
  const latestTapByEmpId = new Map();
  for (const t of dateTaps) {
    if (t.employee_id != null) {
      presentEmpIds.add(Number(t.employee_id));
      latestTapByEmpId.set(Number(t.employee_id), t.waktu_absen.slice(11, 16));
    }
    presentNames.add(normName(t.nama_karyawan));
  }

  const mapped = rows
    .filter((e) => outletMatches(e.nama_outlet, filterOutlet))
    .map((e) => {
      const shift = resolveEmployeeDayShift(e, dayCol, schedMaps);
      const presentToday = presentEmpIds.has(Number(e.id)) || presentNames.has(normName(e.nama_resmi));
      const missingFields = getCoreMissingFields(e);
      return {
        id: e.id,
        employee_no: e.employee_no || '',
        nama_resmi: e.nama_resmi || e.raw_name || 'Karyawan',
        nama_outlet: normalizeOutletAlias(e.nama_outlet) || e.nama_outlet || '-',
        divisi: e.divisi || 'Operasional',
        jabatan: e.jabatan || '',
        no_hp: e.no_hp || '',
        email: e.email || '',
        tanggal_lahir: e.tanggal_lahir || '',
        nik: e.nik || '',
        bank: e.bank || '',
        no_rekening: e.no_rekening || '',
        nama_rekening: e.nama_rekening || '',
        address: e.address || '',
        hired_date: e.hired_date || '',
        profile_updated_at: e.profile_updated_at || null,
        portal_username: e.portal_username || '',
        portal_account_status: e.portal_account_status || '',
        today_shift: shift.shift_nama,
        today_hours: shift.jam_shift,
        is_scheduled_today: shift.is_scheduled,
        present_today: presentToday,
        first_tap_today: latestTapByEmpId.get(Number(e.id)) || '',
        core_complete: missingFields.length === 0,
        missing_fields: missingFields
      };
    });

  const filtered = mapped.filter((emp) => {
    if (filter === 'INCOMPLETE_CORE' && emp.core_complete) return false;
    if (filter === 'NO_ACCOUNT' && emp.portal_username) return false;
    if (filter === 'PENDING_ACCOUNT' && emp.portal_account_status !== 'pending') return false;
    if (filter === 'PRESENT_TODAY' && !emp.present_today) return false;
    if (filter === 'ABSENT_TODAY' && (!emp.is_scheduled_today || emp.present_today)) return false;
    if (queryText) {
      const hay = `${emp.nama_resmi} ${emp.employee_no} ${emp.nama_outlet} ${emp.divisi} ${emp.jabatan} ${emp.portal_username}`.toLowerCase();
      if (!hay.includes(queryText)) return false;
    }
    return true;
  });

  return {
    summary: {
      total: mapped.length,
      matched: filtered.length,
      incomplete_core: mapped.filter((e) => !e.core_complete).length,
      no_account: mapped.filter((e) => !e.portal_username).length,
      present_today: mapped.filter((e) => e.present_today).length
    },
    employees: filtered.slice(0, safeLimit)
  };
}

function getHrEmployeeDetail(empId) {
  const numId = parseInt(empId, 10);
  if (!Number.isFinite(numId)) throw createHttpError('ID karyawan tidak valid.', 400);

  const emp = db.sqlite.prepare(
    `SELECT e.*,
            u.username AS portal_username,
            u.account_status AS portal_account_status,
            u.id AS portal_user_id
     FROM attendance_employees e
     LEFT JOIN users u ON u.id = (
       SELECT u2.id FROM users u2
       WHERE u2.employee_id = e.id
          OR (u2.employee_no != '' AND u2.employee_no = e.employee_no AND (u2.nama_outlet = '' OR LOWER(u2.nama_outlet) = LOWER(e.nama_outlet)))
       ORDER BY u2.id ASC LIMIT 1
     )
     WHERE e.id = ?`
  ).get(numId);

  if (!emp) throw createHttpError('Data karyawan tidak ditemukan.', 404);

  const sched = db.sqlite.prepare('SELECT * FROM employee_schedules WHERE employee_id = ? LIMIT 1').get(numId);
  const recentMachine = db.sqlite.prepare(
    `SELECT waktu_absen, status_absen, verify_mode, nama_outlet, merk
     FROM attendance_logs
     WHERE employee_id = ? OR (employee_no = ? AND (? = '' OR LOWER(nama_outlet) = LOWER(?)))
     ORDER BY waktu_absen DESC LIMIT 15`
  ).all(numId, emp.employee_no || '', emp.nama_outlet || '', emp.nama_outlet || '');

  const recentSelfies = db.sqlite.prepare(
    `SELECT id, tanggal, waktu, status_absen, lokasi, outlet, foto_selfie, distance_m, within_radius, validation_status, validation_note
     FROM selfie_attendance_logs
     WHERE (employee_id IS NOT NULL AND employee_id = ?)
        OR (employee_no != '' AND employee_no = ?)
        OR LOWER(nama_karyawan) = LOWER(?)
     ORDER BY tanggal DESC, waktu DESC LIMIT 15`
  ).all(numId, emp.employee_no || '', emp.nama_resmi || '');

  const missingFields = getCoreMissingFields(emp);

  return {
    employee: {
      ...emp,
      nama_outlet: normalizeOutletAlias(emp.nama_outlet) || emp.nama_outlet || '-',
      core_complete: missingFields.length === 0,
      missing_fields: missingFields
    },
    schedule: sched
      ? {
          senin: sched.senin || '-',
          selasa: sched.selasa || '-',
          rabu: sched.rabu || '-',
          kamis: sched.kamis || '-',
          jumat: sched.jumat || '-',
          sabtu: sched.sabtu || '-',
          minggu: sched.minggu || '-'
        }
      : null,
    recent_logs: [
      ...recentSelfies.map((s) => ({
        uid: `s-${s.id}`,
        id: s.id,
        source: 'Selfie',
        waktu_absen: `${s.tanggal} ${s.waktu}`,
        status_absen: s.status_absen,
        lokasi: s.lokasi || s.outlet || '-',
        foto_selfie: s.foto_selfie || '',
        distance_m: s.distance_m ?? null,
        within_radius: s.within_radius ?? null,
        validation_status: s.validation_status || 'Pending',
        validation_note: s.validation_note || ''
      })),
      ...recentMachine
        .filter((m) => !String(m.verify_mode || '').startsWith('Selfie GPS'))
        .map((m, idx) => ({
          uid: `m-${idx}-${m.waktu_absen}`,
          source: 'Mesin',
          waktu_absen: m.waktu_absen,
          status_absen: m.status_absen || 'Check-In',
          lokasi: `${m.merk || 'Mesin'} · ${m.nama_outlet || '-'}`,
          foto_selfie: ''
        }))
    ]
      .sort((a, b) => String(b.waktu_absen).localeCompare(String(a.waktu_absen)))
      .slice(0, 15)
  };
}

async function submitEmployeeAccountRequest(actorUser = {}, payload = {}) {
  const perms = getHrPermissions(actorUser);
  if (!perms.canCreateAccounts) {
    throw createHttpError('Akses ditolak: Hanya HRD atau Super Admin yang dapat mengajukan akun karyawan.', 403);
  }

  const username = String(payload.username || '').trim().toLowerCase();
  const nama = String(payload.nama || '').trim();
  const password = String(payload.password || '');
  const employeeNo = String(payload.employee_no || '').trim();
  const namaOutlet = String(payload.nama_outlet || '').trim();
  const divisi = String(payload.divisi || '').trim();

  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    throw createHttpError('Username harus 3-32 karakter (huruf kecil, angka, titik, underscore, atau strip).', 400);
  }
  if (!nama || password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw createHttpError('Nama lengkap dan password (minimal 8 karakter dengan huruf & angka) wajib diisi.', 400);
  }

  const existing = db.sqlite.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) {
    throw createHttpError(`Username @${username} sudah digunakan.`, 409);
  }

  const actorRole = String(actorUser.role || '').toLowerCase().trim();
  const isSuper = actorRole === 'superadmin';
  const accountStatus = isSuper ? 'active' : 'pending';
  const approvedBy = isSuper ? (actorUser.username || 'superadmin') : '';

  const matchedEmp = findMatchingEmployee({
    employee_id: payload.employee_id,
    employee_no: employeeNo,
    nama
  });
  let companyId = matchedEmp?.company_id || null;
  const finalOutlet = namaOutlet || matchedEmp?.nama_outlet || '';
  if (!companyId && finalOutlet) {
    const comp = db.sqlite.prepare('SELECT id FROM companies WHERE LOWER(nama_outlet) = LOWER(?) LIMIT 1').get(finalOutlet);
    if (comp) companyId = comp.id;
  }

  const hash = await bcrypt.hash(password, 10);
  const info = db.sqlite.prepare(
    `INSERT INTO users (username, password, nama, role, reviewer_divisions, account_status, employee_no, nama_outlet, employee_id, company_id, approved_by, approved_at)
     VALUES (?, ?, ?, 'karyawan', ?, ?, ?, ?, ?, ?, ?, ${isSuper ? 'CURRENT_TIMESTAMP' : 'NULL'})`
  ).run(
    username,
    hash,
    nama,
    divisi || matchedEmp?.divisi || '',
    accountStatus,
    employeeNo || matchedEmp?.employee_no || '',
    finalOutlet,
    matchedEmp?.id || null,
    companyId,
    approvedBy
  );

  const created = db.sqlite.prepare(
    'SELECT id, username, nama, role, employee_no, nama_outlet, account_status, created_at FROM users WHERE id = ?'
  ).get(Number(info.lastInsertRowid));

  if (!isSuper) {
    try {
      require('./webNotificationService').dispatchRoleEvent('account_request_pending', {
        userId: created.id,
        username: created.username,
        nama: created.nama,
        nama_outlet: created.nama_outlet
      }).catch(() => {});
    } catch {}
  }

  return {
    account: created,
    message: isSuper
      ? `Akun karyawan @${username} langsung aktif (ACC oleh Super Admin).`
      : `Pengajuan akun @${username} dibuat dan menunggu ACC Super Admin.`
  };
}

function reviewEmployeeAccountRequest(actorUser = {}, targetId, decision) {
  const perms = getHrPermissions(actorUser);
  if (!perms.canApproveAccounts) {
    throw createHttpError('Akses ditolak: Hanya Super Admin atau Admin Lv 2 yang dapat melakukan ACC/penolakan akun.', 403);
  }
  const uid = parseInt(targetId, 10);
  if (!Number.isFinite(uid)) {
    throw createHttpError('ID akun tidak valid.', 400);
  }
  const cleanDecision = String(decision || '').toLowerCase().trim();
  if (!['approve', 'reject'].includes(cleanDecision)) {
    throw createHttpError('Aksi harus approve atau reject.', 400);
  }
  const existing = db.sqlite.prepare('SELECT id, username, role, account_status FROM users WHERE id = ?').get(uid);
  if (!existing) {
    throw createHttpError('Akun tidak ditemukan.', 404);
  }
  if (String(existing.role || '').toLowerCase().trim() === 'superadmin') {
    throw createHttpError('Akun Super Admin tidak dapat diubah melalui antrean ini.', 403);
  }

  const nextStatus = cleanDecision === 'approve' ? 'active' : 'rejected';
  const approver = actorUser.username || 'superadmin';
  db.sqlite.prepare(
    'UPDATE users SET account_status = ?, approved_by = ?, approved_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).run(nextStatus, approver, uid);

  const updated = db.sqlite.prepare(
    'SELECT id, username, nama, role, employee_no, nama_outlet, account_status, approved_by, approved_at FROM users WHERE id = ?'
  ).get(uid);

  try {
    require('./webNotificationService').dispatchRoleEvent('account_request_reviewed', {
      userId: updated.id,
      username: updated.username,
      statusLabel: nextStatus === 'active' ? 'disetujui (Aktif)' : 'ditolak',
      approver
    }).catch(() => {});
  } catch {}

  return {
    account: updated,
    message: nextStatus === 'active'
      ? `Akun @${existing.username} disetujui dan aktif.`
      : `Pengajuan akun @${existing.username} ditolak.`
  };
}

function createHrMemo(actorUser = {}, payload = {}) {
  const perms = getHrPermissions(actorUser);
  if (!perms.canManageMemos) {
    throw createHttpError('Akses ditolak.', 403);
  }
  const judul = String(payload.judul || '').trim();
  const tanggal = normalizeIsoDate(payload.tanggal) || getWibDateStr(0);
  const waktu = /^\d{2}:\d{2}$/.test(String(payload.waktu || '').trim()) ? String(payload.waktu).trim() : '09:00';
  const kategori = String(payload.kategori || 'Memo HRD').trim() || 'Memo HRD';
  const catatan = String(payload.catatan || '').trim();
  const pic = String(payload.pic || actorUser.nama || actorUser.username || 'Tim HRD').trim();

  if (!judul) {
    throw createHttpError('Judul memo atau agenda HRD wajib diisi.', 400);
  }

  const info = db.sqlite.prepare(
    'INSERT INTO hr_memos (tanggal, waktu, kategori, judul, catatan, pic, selesai, created_by_id) VALUES (?, ?, ?, ?, ?, ?, 0, ?)'
  ).run(tanggal, waktu, kategori, judul, catatan, pic, actorUser.id || null);

  const memo = db.sqlite.prepare('SELECT * FROM hr_memos WHERE id = ?').get(Number(info.lastInsertRowid));
  try {
    require('./webNotificationService').dispatchRoleEvent('hr_memo_created', memo).catch(() => {});
  } catch {}
  return memo;
}

function toggleHrMemo(actorUser = {}, memoId) {
  const perms = getHrPermissions(actorUser);
  if (!perms.canManageMemos) {
    throw createHttpError('Akses ditolak.', 403);
  }
  const id = parseInt(memoId, 10);
  if (!Number.isFinite(id)) throw createHttpError('ID memo tidak valid.', 400);

  const row = db.sqlite.prepare('SELECT * FROM hr_memos WHERE id = ?').get(id);
  if (!row) throw createHttpError('Memo tidak ditemukan.', 404);

  const nextVal = Number(row.selesai) === 1 ? 0 : 1;
  db.sqlite.prepare('UPDATE hr_memos SET selesai = ? WHERE id = ?').run(nextVal, id);
  return db.sqlite.prepare('SELECT * FROM hr_memos WHERE id = ?').get(id);
}

function getHrPushRecipientIds() {
  try {
    return db.sqlite
      .prepare(
        `SELECT id FROM users
         WHERE LOWER(role) IN ('superadmin', 'admin', 'hr', 'admin_lv2', 'manager', 'manager_me', 'general_manager')
           AND account_status = 'active'`
      )
      .all()
      .map((r) => r.id);
  } catch {
    return [];
  }
}

module.exports = {
  HR_ACCESS_ROLES,
  ACCOUNT_APPROVER_ROLES,
  getHrPermissions,
  getWibDateStr,
  normalizeOutletAlias,
  getHrOverview,
  getHrTeamAttendance,
  listHrEmployees,
  getHrEmployeeDetail,
  submitEmployeeAccountRequest,
  reviewEmployeeAccountRequest,
  createHrMemo,
  toggleHrMemo,
  getHrPushRecipientIds
};
