/**
 * Isolated JSON bootstrap API for the React SPA (/app).
 * Read-only aggregation over SQLite tables so existing EJS routes,
 * PDF/Excel export endpoints, and file upload/download handlers remain 100% untouched.
 */
const express = require('express');
const db = require('../db');
const {
  requireAuth,
  requireHRAuth,
  requireAccountApprover,
  getSessionRole
} = require('../middleware/auth');

const router = express.Router();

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

router.get('/api/react/bootstrap', requireAuth, async (req, res) => {
  try {
    const user = req.session.user;
    const role = getSessionRole(req);
    const isSuperAdmin = role === 'superadmin';
    const userOutlet = (user.nama_outlet || '').trim();
    const todayPrefix = new Date().toISOString().slice(0, 10);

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
      logs30dRaw,
      selfie30dRaw,
      devicesRaw,
      memosRaw,
      mailRaw,
      usersRaw
    ] = await Promise.all([
      queryAll('SELECT id, nama_outlet, nama_perusahaan, alamat, telepon, email, is_holding, status FROM companies ORDER BY is_holding DESC, id ASC'),
      queryAll('SELECT id, posisi_dilamar, nama_lengkap, no_hp, kota_domisili, status_seleksi, created_at FROM candidates ORDER BY id DESC LIMIT 100'),
      queryAll('SELECT id, no_po, tanggal_po, vendor_nama, perihal, unit_kerja, status_po, total_netto FROM purchase_orders ORDER BY id DESC LIMIT 80'),
      queryAll('SELECT id, no_surat, tanggal_pengajuan, nama_pemohon, unit_kerja, status, total_estimasi FROM pengajuan_barang ORDER BY id DESC LIMIT 50'),
      queryAll('SELECT id, no_surat, tanggal_tugas, nama_pelaksana, tujuan_outlet, keperluan, status FROM surat_tugas ORDER BY id DESC LIMIT 50'),
      queryAll('SELECT id, no_transaksi, tanggal, nama_barang, kategori, unit_outlet, total_biaya, vendor_toko, bukti_transaksi FROM it_expenses ORDER BY id DESC LIMIT 100'),
      queryAll('SELECT id, ticket_code, title, nama_outlet, category, priority, reporter_name, status, created_at FROM tickets ORDER BY id DESC LIMIT 100'),
      queryAll('SELECT id, nama_outlet, employee_no, nama_resmi, divisi, jabatan FROM attendance_employees ORDER BY id DESC LIMIT 150'),
      queryAll('SELECT employee_no, nama_outlet, merk, waktu_absen, status_absen FROM attendance_logs WHERE waktu_absen LIKE ? ORDER BY waktu_absen ASC', [`${todayPrefix}%`]),
      queryAll("SELECT substr(waktu_absen, 1, 10) AS day, nama_outlet, COUNT(*) AS total FROM attendance_logs WHERE waktu_absen >= date('now', '-30 days') GROUP BY day, nama_outlet ORDER BY day ASC"),
      queryAll("SELECT substr(waktu_absen, 1, 10) AS day, nama_outlet, COUNT(*) AS total FROM selfie_attendance_logs WHERE waktu_absen >= date('now', '-30 days') GROUP BY day, nama_outlet ORDER BY day ASC"),
      queryAll('SELECT id, nama_outlet, nama_alat, merk, status_koneksi, last_sync_at FROM attendance_devices ORDER BY id ASC'),
      queryAll('SELECT id, kode_memo, posisi, divisi, nama_outlet, invite_token, is_active, created_at FROM hr_memos ORDER BY id DESC LIMIT 50'),
      queryAll('SELECT id, recipient, subject, status, created_at FROM mail_logs ORDER BY id DESC LIMIT 30'),
      isSuperAdmin || role === 'admin_lv2'
        ? queryAll('SELECT id, username, nama, role, nama_outlet, account_status FROM users ORDER BY id ASC')
        : Promise.resolve([])
    ]);

    const scopeMatch = (outletVal) => {
      if (isSuperAdmin || !userOutlet) return true;
      return String(outletVal || '').toLowerCase() === userOutlet.toLowerCase();
    };

    const staffCountByOutlet = new Map();
    employeesRaw.forEach((e) => {
      const key = String(e.nama_outlet || '').trim();
      staffCountByOutlet.set(key, (staffCountByOutlet.get(key) || 0) + 1);
    });

    const enrichedCompanies = companies.map((c) => ({
      ...c,
      staff_count: staffCountByOutlet.get(String(c.nama_outlet || '').trim()) || 0
    }));

    const candidates = candidatesRaw.map((c) => ({
      id: c.id,
      nama: c.nama_lengkap || 'Tanpa Nama',
      posisi: c.posisi_dilamar || '-',
      divisi: '-',
      outlet: userOutlet || 'KOV Head Office',
      tanggal_lamar: String(c.created_at || '').slice(0, 10),
      pengalaman_tahun: 0,
      telepon: c.no_hp || '-',
      domisili: c.kota_domisili || '-',
      catatan: '',
      status: c.status_seleksi || 'Review'
    }));

    const mapStatus = (raw) => {
      const s = String(raw || '').toLowerCase();
      if (/reject|tolak|batal/.test(s)) return 'Ditolak';
      if (/pending|menunggu|draft|diajukan/.test(s)) return 'Pending';
      return 'Disetujui';
    };

    const poApprovals = poRaw
      .filter((p) => scopeMatch(p.unit_kerja))
      .map((p) => ({
        id: p.no_po || `PO-${p.id}`,
        rawId: p.id,
        kind: 'Purchase Order',
        title: p.perihal || p.vendor_nama || 'Purchase Order',
        outlet: p.unit_kerja || '-',
        requester: p.vendor_nama || 'Vendor',
        amount: Number(p.total_netto) || 0,
        date: p.tanggal_po || '',
        status: mapStatus(p.status_po)
      }));

    const baApprovals = pengajuanRaw
      .filter((b) => scopeMatch(b.unit_kerja))
      .map((b) => ({
        id: b.no_surat || `BA-${b.id}`,
        rawId: b.id,
        kind: 'Pengajuan Barang',
        title: `Pengajuan Barang — ${b.unit_kerja || 'Outlet'}`,
        outlet: b.unit_kerja || '-',
        requester: b.nama_pemohon || '-',
        amount: Number(b.total_estimasi) || 0,
        date: b.tanggal_pengajuan || '',
        status: mapStatus(b.status)
      }));

    const stApprovals = suratTugasRaw
      .filter((s) => scopeMatch(s.tujuan_outlet))
      .map((s) => ({
        id: s.no_surat || `ST-${s.id}`,
        rawId: s.id,
        kind: 'Surat Tugas',
        title: s.keperluan || `Surat Tugas — ${s.tujuan_outlet || 'Outlet'}`,
        outlet: s.tujuan_outlet || '-',
        requester: s.nama_pelaksana || '-',
        amount: 0,
        date: s.tanggal_tugas || '',
        status: mapStatus(s.status)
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
        outlet: e.unit_outlet || '-',
        nominal: Number(e.total_biaya) || 0,
        tanggal: e.tanggal || '',
        metode_scan: 'Database',
        file_invoice: e.bukti_transaksi || '-'
      }));

    const tickets = ticketsRaw
      .filter((t) => scopeMatch(t.nama_outlet))
      .map((t) => ({
        id: t.ticket_code || `TKT-${t.id}`,
        rawId: t.id,
        judul: t.title || '-',
        outlet: t.nama_outlet || '-',
        kategori: t.category || '-',
        prioritas: t.priority || 'Sedang',
        pelapor: t.reporter_name || '-',
        tanggal: String(t.created_at || '').slice(0, 10),
        status: t.status === 'closed' ? 'Selesai' : t.status === 'in_progress' ? 'Proses' : 'Terbuka'
      }));

    const firstLogByEmp = new Map();
    logsTodayRaw.forEach((l) => {
      const k = `${l.employee_no}::${l.nama_outlet}`;
      if (!firstLogByEmp.has(k)) firstLogByEmp.set(k, l);
    });

    const employees = employeesRaw
      .filter((e) => scopeMatch(e.nama_outlet))
      .map((e) => {
        const log = firstLogByEmp.get(`${e.employee_no}::${e.nama_outlet}`);
        const jam = log ? String(log.waktu_absen || '').slice(11, 16) : '—';
        return {
          id: e.employee_no || `EMP-${e.id}`,
          nama: e.nama_resmi || '-',
          jabatan: e.jabatan || '-',
          divisi: e.divisi || '-',
          outlet: e.nama_outlet || '-',
          jam_masuk: jam || '—',
          sumber: log ? log.merk || 'Mesin' : 'Belum Tap',
          status_absen: log ? 'Hadir' : 'Izin',
          status_kerja: 'Aktif'
        };
      });

    const devices = devicesRaw
      .filter((d) => scopeMatch(d.nama_outlet))
      .map((d) => ({
        id: `DEV-${d.id}`,
        outlet: d.nama_outlet || '-',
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
      outlet: u.nama_outlet || 'KOV Head Office',
      account_status: u.account_status || 'active'
    }));

    const attendanceTimeline = [...logs30dRaw, ...selfie30dRaw]
      .filter((row) => row.day && scopeMatch(row.nama_outlet))
      .map((row) => ({
        day: row.day,
        outlet: row.nama_outlet || '-',
        total: Number(row.total) || 0
      }));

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
  const status = String((req.body && req.body.status) || '').trim();
  const allowed = ['Review', 'Interview', 'Lolos', 'Ditolak'];
  if (isNaN(id) || !allowed.includes(status)) {
    return res.status(400).json({ success: false, error: 'ID atau status kandidat tidak valid.' });
  }
  db.run('UPDATE candidates SET status_seleksi = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [status, id], function (err) {
    if (err) return res.status(500).json({ success: false, error: 'Gagal memperbarui status kandidat.' });
    if (this.changes === 0) return res.status(404).json({ success: false, error: 'Kandidat tidak ditemukan.' });
    res.json({ success: true, id, status });
  });
});

router.post('/api/react/users/:id/approve', requireAuth, requireAccountApprover, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    return res.status(400).json({ success: false, error: 'ID user tidak valid.' });
  }
  const approver = (req.session && req.session.user && req.session.user.username) || 'superadmin';
  db.run(
    "UPDATE users SET account_status = 'active', approved_by = ?, approved_at = CURRENT_TIMESTAMP WHERE id = ?",
    [approver, id],
    function (err) {
      if (err) return res.status(500).json({ success: false, error: 'Gagal menyetujui akun user.' });
      if (this.changes === 0) return res.status(404).json({ success: false, error: 'User tidak ditemukan.' });
      res.json({ success: true, id, account_status: 'active' });
    }
  );
});

module.exports = router;
