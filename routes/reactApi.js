/**
 * JSON Bootstrap API for KOV Portal real-time operational summary & dashboards.
 * Queries the real SQLite schema accurately in WIB (Asia/Jakarta, UTC+7).
 */
const express = require('express');
const db = require('../db');
const {
  requireAuth,
  requireHRAuth,
  requireAccountApprover,
  getSessionRole
} = require('../middleware/auth');

const {
  isDummyOrTestOutlet,
  normalizeOutletName,
  getWibDateStr: getRegistryWibDateStr
} = require('../services/outletRegistry');

const router = express.Router();
const BOOTSTRAP_ALLOWED_ROLES = new Set(['superadmin', 'admin', 'hr', 'admin_lv2']);

function requireBootstrapRole(req, res, next) {
  const role = getSessionRole(req);
  if (!BOOTSTRAP_ALLOWED_ROLES.has(role)) {
    return res.status(403).json({
      success: false,
      error: 'Akses ditolak: Role Anda tidak memiliki izin melihat ringkasan operasional.'
    });
  }
  return next();
}

function queryAll(sql, params = []) {
  return new Promise((resolve) => {
    db.all(sql, params, (err, rows) => {
      if (err) {
        console.warn('[reactApi] query warning:', err.message);
        return resolve([]);
      }
      resolve(rows || []);
    });
  });
}

function getWibDateStr(offsetDays = 0) {
  return getRegistryWibDateStr(offsetDays);
}

/**
 * Normalize messy outlet names from machines/employees to canonical company outlet names.
 */
function normalizeOutletAlias(raw) {
  if (isDummyOrTestOutlet(raw)) return '';
  return normalizeOutletName(raw);
}

router.get('/api/react/bootstrap', requireAuth, requireBootstrapRole, async (req, res) => {
  try {
    const user = req.session.user;
    const role = getSessionRole(req);
    const isSuperAdmin = role === 'superadmin';
    const canViewHrData = isSuperAdmin || role === 'admin' || role === 'hr' || role === 'admin_lv2';
    const userOutlet = (user.nama_outlet || '').trim();
    const todayPrefix = getWibDateStr(0);
    const startTimelineWindow = getWibDateStr(-60);

    const [
      companies,
      candidatesRaw,
      poRaw,
      pengajuanRaw,
      suratTugasRaw,
      expensesRaw,
      ticketsRaw,
      employeesRaw,
      logsTodayRaw,
      selfieTodayRaw,
      logs30dRaw,
      selfie30dRaw,
      devicesRaw,
      memosRaw,
      mailRaw,
      usersRaw
    ] = await Promise.all([
      queryAll("SELECT id, nama_outlet, nama_perusahaan, alamat, telepon, email, is_holding, status FROM companies WHERE LOWER(TRIM(COALESCE(nama_outlet, ''))) NOT IN ('perusahaan 1', 'test', 'demo') ORDER BY is_holding DESC, id ASC"),
      canViewHrData
        ? queryAll('SELECT id, posisi_dilamar, divisi, nama_lengkap, no_hp, kota_domisili, kesimpulan_status, created_at FROM candidates ORDER BY id DESC LIMIT 200')
        : Promise.resolve([]),
      queryAll("SELECT id, no_po, tanggal_po, vendor_nama, perihal, unit_kerja, status_po, total_netto FROM purchase_orders WHERE UPPER(COALESCE(no_po, '')) NOT LIKE 'PO/TEST/%' ORDER BY id DESC LIMIT 100"),
      queryAll('SELECT id, no_ba, tanggal_pengajuan, pic_pengajuan, outlet_divisi, status_approval, total_estimasi FROM pengajuan_barang ORDER BY id DESC LIMIT 100'),
      queryAll('SELECT id, no_surat, tanggal_surat, user_pembuat_nama, lokasi_tujuan, keperluan, status_surat, total_biaya FROM surat_tugas ORDER BY id DESC LIMIT 100'),
      queryAll("SELECT id, no_transaksi, tanggal, nama_barang, kategori, unit_outlet, total_biaya, vendor_toko, bukti_transaksi FROM it_expenses WHERE UPPER(COALESCE(no_transaksi, '')) NOT LIKE 'PO/TEST/%' AND LOWER(TRIM(COALESCE(unit_outlet, ''))) NOT IN ('outlet pekalongan', 'perusahaan 1', 'test') ORDER BY id DESC LIMIT 200"),
      queryAll("SELECT id, no_ticket, judul, outlet, kategori, prioritas, created_by_nama, status, created_at FROM tickets WHERE LOWER(TRIM(COALESCE(outlet, ''))) NOT IN ('perusahaan 1', 'test') ORDER BY id DESC LIMIT 150"),
      queryAll("SELECT id, nama_outlet, employee_no, nama_resmi, divisi, jabatan FROM attendance_employees WHERE COALESCE(is_resigned, 0) = 0 AND LOWER(TRIM(COALESCE(employee_no, ''))) != 'r' AND LOWER(TRIM(COALESCE(nama_outlet, ''))) NOT IN ('perusahaan 1', 'divisi 1', 'test') ORDER BY id DESC"),
      queryAll("SELECT employee_id, employee_no, nama_outlet, merk, waktu_absen, status_absen FROM attendance_logs WHERE waktu_absen LIKE ? AND COALESCE(merk, '') != 'Selfie GPS' ORDER BY waktu_absen ASC", [`${todayPrefix}%`]),
      queryAll("SELECT employee_id, employee_no, nama_karyawan, outlet, waktu, status_absen FROM selfie_attendance_logs WHERE tanggal = ? AND COALESCE(validation_status, 'Pending') != 'Ditolak' ORDER BY waktu ASC", [todayPrefix]),
      queryAll("SELECT substr(waktu_absen, 1, 10) AS day, nama_outlet, COUNT(*) AS total FROM attendance_logs WHERE substr(waktu_absen, 1, 10) >= ? AND COALESCE(merk, '') != 'Selfie GPS' GROUP BY day, nama_outlet ORDER BY day ASC", [startTimelineWindow]),
      queryAll("SELECT tanggal AS day, outlet AS nama_outlet, COUNT(*) AS total FROM selfie_attendance_logs WHERE tanggal >= ? AND COALESCE(validation_status, 'Pending') != 'Ditolak' GROUP BY day, outlet ORDER BY day ASC", [startTimelineWindow]),
      queryAll('SELECT id, nama_outlet, nama_alat, merk, status_koneksi, last_sync_at FROM attendance_devices ORDER BY id ASC'),
      canViewHrData
        ? queryAll('SELECT id, tanggal, waktu, kategori, judul, catatan, pic, selesai, created_at FROM hr_memos ORDER BY id DESC LIMIT 50')
        : Promise.resolve([]),
      isSuperAdmin
        ? queryAll('SELECT id, recipient, subject, status, created_at FROM mail_logs ORDER BY id DESC LIMIT 30')
        : Promise.resolve([]),
      isSuperAdmin || role === 'admin_lv2'
        ? queryAll('SELECT id, username, nama, role, nama_outlet, account_status FROM users ORDER BY id ASC')
        : Promise.resolve([])
    ]);

    const userCanonOutlet = normalizeOutletAlias(userOutlet);
    const scopeMatch = (outletVal) => {
      if (isSuperAdmin) return true;
      // Non-superadmin accounts without an assigned outlet must not bypass scoping.
      if (!userOutlet) return false;
      const val = String(outletVal || '').trim();
      if (!val) return false;
      if (val.toLowerCase() === userOutlet.toLowerCase()) return true;
      return normalizeOutletAlias(val).toLowerCase() === userCanonOutlet.toLowerCase();
    };

    const staffCountByOutlet = new Map();
    employeesRaw.forEach((e) => {
      const canon = normalizeOutletAlias(e.nama_outlet) || String(e.nama_outlet || '').trim();
      if (canon) {
        staffCountByOutlet.set(canon, (staffCountByOutlet.get(canon) || 0) + 1);
      }
    });

    const enrichedCompanies = companies.map((c) => {
      const exact = String(c.nama_outlet || '').trim();
      const canon = normalizeOutletAlias(exact);
      return {
        ...c,
        staff_count: staffCountByOutlet.get(exact) || staffCountByOutlet.get(canon) || 0
      };
    });

    const mapCandidateStatus = (raw) => {
      const s = String(raw || '').toLowerCase();
      if (/diterima|lolos|lulus/.test(s)) return 'Lolos';
      if (/dipertimbangkan|interview/.test(s)) return 'Interview';
      if (/ditolak|tolak|gugur/.test(s)) return 'Ditolak';
      return 'Review';
    };

    const candidates = candidatesRaw.map((c) => ({
      id: c.id,
      nama: c.nama_lengkap || 'Tanpa Nama',
      posisi: c.posisi_dilamar || '-',
      divisi: c.divisi || '-',
      outlet: userOutlet || 'KOV Koffie Sula / Holding',
      tanggal_lamar: String(c.created_at || '').slice(0, 10),
      pengalaman_tahun: 0,
      telepon: c.no_hp || '-',
      domisili: c.kota_domisili || '-',
      catatan: '',
      status: mapCandidateStatus(c.kesimpulan_status)
    }));

    const mapApprovalStatus = (raw) => {
      const s = String(raw || '').toLowerCase();
      if (/reject|tolak|batal/.test(s)) return 'Ditolak';
      if (/pending|menunggu|review|draft|diajukan/.test(s)) return 'Pending';
      return 'Disetujui';
    };

    const poApprovals = poRaw
      .filter((p) => scopeMatch(p.unit_kerja))
      .map((p) => ({
        id: p.no_po || `PO-${p.id}`,
        rawId: p.id,
        kind: 'Purchase Order',
        title: p.perihal || p.vendor_nama || 'Purchase Order',
        outlet: normalizeOutletAlias(p.unit_kerja) || p.unit_kerja || '-',
        requester: p.vendor_nama || 'Vendor',
        amount: Number(p.total_netto) || 0,
        date: p.tanggal_po || '',
        status: mapApprovalStatus(p.status_po)
      }));

    const baApprovals = pengajuanRaw
      .filter((b) => scopeMatch(b.outlet_divisi))
      .map((b) => ({
        id: b.no_ba || `BA-${b.id}`,
        rawId: b.id,
        kind: 'Pengajuan Barang',
        title: `Pengajuan Barang — ${b.outlet_divisi || 'Outlet'}`,
        outlet: normalizeOutletAlias(b.outlet_divisi) || b.outlet_divisi || '-',
        requester: b.pic_pengajuan || '-',
        amount: Number(b.total_estimasi) || 0,
        date: b.tanggal_pengajuan || '',
        status: mapApprovalStatus(b.status_approval)
      }));

    const stApprovals = suratTugasRaw
      .filter((s) => scopeMatch(s.lokasi_tujuan))
      .map((s) => ({
        id: s.no_surat || `ST-${s.id}`,
        rawId: s.id,
        kind: 'Surat Tugas',
        title: s.keperluan || `Surat Tugas — ${s.lokasi_tujuan || 'Outlet'}`,
        outlet: normalizeOutletAlias(s.lokasi_tujuan) || s.lokasi_tujuan || '-',
        requester: s.user_pembuat_nama || '-',
        amount: Number(s.total_biaya) || 0,
        date: s.tanggal_surat || '',
        status: mapApprovalStatus(s.status_surat)
      }));

    const approvals = [...poApprovals, ...baApprovals, ...stApprovals].sort((a, b) =>
      String(b.date || '').localeCompare(String(a.date || ''))
    );

    const itExpenses = expensesRaw
      .filter((e) => scopeMatch(e.unit_outlet))
      .map((e) => ({
        id: e.no_transaksi || `IT-${e.id}`,
        rawId: e.id,
        vendor: e.vendor_toko || '-',
        deskripsi: e.nama_barang || '-',
        outlet: normalizeOutletAlias(e.unit_outlet) || e.unit_outlet || '-',
        nominal: Number(e.total_biaya) || 0,
        tanggal: e.tanggal || '',
        metode_scan: 'Database',
        file_invoice: e.bukti_transaksi || '-'
      }));

    const mapTicketStatus = (raw) => {
      const s = String(raw || '').toLowerCase().trim();
      if (s === 'closed' || s === 'selesai') return 'Selesai';
      if (s === 'on process' || s === 'in_progress' || s === 'proses') return 'Proses';
      return 'Terbuka';
    };

    const tickets = ticketsRaw
      .filter((t) => scopeMatch(t.outlet))
      .map((t) => ({
        id: t.no_ticket || `TKT-${t.id}`,
        rawId: t.id,
        judul: t.judul || '-',
        outlet: normalizeOutletAlias(t.outlet) || t.outlet || '-',
        kategori: t.kategori || '-',
        prioritas: t.prioritas || 'Normal',
        pelapor: t.created_by_nama || '-',
        tanggal: String(t.created_at || '').slice(0, 10),
        status: mapTicketStatus(t.status)
      }));

    const firstLogByEmp = new Map();
    logsTodayRaw.forEach((l) => {
      const jam = String(l.waktu_absen || '').slice(11, 16);
      const sumber = l.merk || 'Mesin';
      if (l.employee_id) {
        const ke = `emp:${Number(l.employee_id)}`;
        if (!firstLogByEmp.has(ke)) firstLogByEmp.set(ke, { jam, sumber });
      }
      const canonOutlet = normalizeOutletAlias(l.nama_outlet);
      const k1 = `${String(l.employee_no || '').trim()}::${String(l.nama_outlet || '').toLowerCase()}`;
      const k2 = `${String(l.employee_no || '').trim()}::${canonOutlet.toLowerCase()}`;
      if (!firstLogByEmp.has(k1)) firstLogByEmp.set(k1, { jam, sumber });
      if (canonOutlet && !firstLogByEmp.has(k2)) firstLogByEmp.set(k2, { jam, sumber });
    });
    selfieTodayRaw.forEach((s) => {
      const jam = String(s.waktu || '').slice(0, 5);
      if (s.employee_id) {
        const ke = `emp:${Number(s.employee_id)}`;
        if (!firstLogByEmp.has(ke)) firstLogByEmp.set(ke, { jam, sumber: 'Selfie GPS' });
      }
      const empNo = String(s.employee_no || '').trim();
      if (!empNo) return;
      const canonOutlet = normalizeOutletAlias(s.outlet);
      const k1 = `${empNo}::${String(s.outlet || '').toLowerCase()}`;
      const k2 = `${empNo}::${canonOutlet.toLowerCase()}`;
      if (!firstLogByEmp.has(k1)) firstLogByEmp.set(k1, { jam, sumber: 'Selfie GPS' });
      if (canonOutlet && !firstLogByEmp.has(k2)) firstLogByEmp.set(k2, { jam, sumber: 'Selfie GPS' });
    });

    const employees = employeesRaw
      .filter((e) => !isDummyOrTestOutlet(e.nama_outlet) && scopeMatch(e.nama_outlet))
      .map((e) => {
        const empNo = String(e.employee_no || '').trim();
        const rawOutlet = String(e.nama_outlet || '').trim();
        const canonOutlet = normalizeOutletAlias(rawOutlet);
        const log =
          firstLogByEmp.get(`emp:${Number(e.id)}`) ||
          firstLogByEmp.get(`${empNo}::${rawOutlet.toLowerCase()}`) ||
          firstLogByEmp.get(`${empNo}::${canonOutlet.toLowerCase()}`);
        return {
          id: empNo || `EMP-${e.id}`,
          nama: e.nama_resmi || '-',
          jabatan: e.jabatan || '-',
          divisi: e.divisi || '-',
          outlet: canonOutlet || rawOutlet || '-',
          jam_masuk: (log && log.jam) || '—',
          sumber: (log && log.sumber) || 'Belum Tap',
          status_absen: log ? 'Hadir' : 'Belum Tap',
          status_kerja: 'Aktif'
        };
      });

    const devices = devicesRaw
      .filter((d) => scopeMatch(d.nama_outlet))
      .map((d) => ({
        id: `DEV-${d.id}`,
        outlet: normalizeOutletAlias(d.nama_outlet) || d.nama_outlet || '-',
        merk: d.merk || '-',
        sn: d.nama_alat || '-',
        status: /ok|online|terhubung/i.test(d.status_koneksi || '') ? 'Online' : 'Offline',
        last_sync: d.last_sync_at || 'Belum pernah'
      }));

    const mailLogs = mailRaw.map((m) => ({
      id: `MAIL-${m.id}`,
      tujuan: m.recipient || '-',
      subjek: m.subject || '-',
      kanal: 'SMTP',
      status: m.status || 'Terkirim',
      waktu: String(m.created_at || '').slice(11, 16) || '-'
    }));

    const users = usersRaw.map((u) => ({
      id: u.id,
      username: u.username,
      nama: u.nama,
      role: u.role,
      outlet: normalizeOutletAlias(u.nama_outlet) || u.nama_outlet || 'KOV Koffie Sula / Holding',
      account_status: u.account_status || 'active'
    }));

    const timelineMap = new Map();
    [...logs30dRaw, ...selfie30dRaw]
      .filter((row) => row.day && !isDummyOrTestOutlet(row.nama_outlet) && scopeMatch(row.nama_outlet))
      .forEach((row) => {
        const outletName = normalizeOutletAlias(row.nama_outlet) || String(row.nama_outlet || '').trim() || '-';
        const key = `${row.day}::${outletName}`;
        const prev = timelineMap.get(key) || { day: row.day, outlet: outletName, total: 0 };
        prev.total += Number(row.total) || 0;
        timelineMap.set(key, prev);
      });
    const attendanceTimeline = Array.from(timelineMap.values())
      .sort((a, b) => a.day.localeCompare(b.day) || a.outlet.localeCompare(b.outlet));

    res.json({
      success: true,
      user,
      companies: enrichedCompanies,
      candidates,
      hrMemos: memosRaw,
      employees,
      attendanceTimeline,
      devices,
      approvals,
      itExpenses,
      tickets,
      mailLogs,
      users
    });
  } catch (err) {
    console.error('[reactApi] bootstrap error:', err);
    res.status(500).json({ success: false, error: 'Gagal memuat data workspace.' });
  }
});

router.post('/api/react/candidates/:id/status', requireAuth, requireHRAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const status = String(req.body?.status || '').trim();
  if (!Number.isFinite(id) || !status) {
    return res.status(400).json({ success: false, error: 'Parameter status tidak valid.' });
  }
  db.run('UPDATE candidates SET kesimpulan_status = ? WHERE id = ?', [status, id], function (err) {
    if (err) {
      return res.status(500).json({ success: false, error: 'Gagal memperbarui status kandidat.' });
    }
    res.json({ success: true, id, status });
  });
});

router.post('/api/react/users/:id/approve', requireAuth, requireAccountApprover, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ success: false, error: 'ID user tidak valid.' });
  }
  const approver = req.session.user.username;
  const now = new Date().toISOString();
  db.run(
    "UPDATE users SET account_status = 'active', approved_by = ?, approved_at = ? WHERE id = ?",
    [approver, now, id],
    function (err) {
      if (err) {
        return res.status(500).json({ success: false, error: 'Gagal menyetujui akun.' });
      }
      res.json({ success: true, id, account_status: 'active' });
    }
  );
});

module.exports = router;
