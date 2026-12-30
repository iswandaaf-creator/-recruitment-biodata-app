export const INITIAL_COMPANIES = [
  {
    id: 1,
    nama_outlet: 'KOV Head Office',
    nama_perusahaan: 'PT KOV Kreasi Nusantara',
    alamat: 'Jl. Kemang Raya No. 48, Jakarta Selatan',
    telepon: '021-7194820',
    email: 'ho@kovgroups.com',
    is_holding: true,
    status: 'Aktif',
    staff_count: 24
  },
  {
    id: 2,
    nama_outlet: 'KOV Coffee Kemang',
    nama_perusahaan: 'PT KOV Kreasi Nusantara',
    alamat: 'Jl. Kemang Timur No. 12, Jakarta Selatan',
    telepon: '021-7182201',
    email: 'kemang@kovgroups.com',
    is_holding: false,
    status: 'Aktif',
    staff_count: 14
  },
  {
    id: 3,
    nama_outlet: 'KOV Roastery Senopati',
    nama_perusahaan: 'PT KOV Rasa Mandiri',
    alamat: 'Jl. Senopati No. 71, Kebayoran Baru',
    telepon: '021-5290114',
    email: 'senopati@kovgroups.com',
    is_holding: false,
    status: 'Aktif',
    staff_count: 16
  },
  {
    id: 4,
    nama_outlet: 'KOV Kitchen Menteng',
    nama_perusahaan: 'PT KOV Rasa Mandiri',
    alamat: 'Jl. HOS. Cokroaminoto No. 88, Menteng',
    telepon: '021-3192045',
    email: 'menteng@kovgroups.com',
    is_holding: false,
    status: 'Aktif',
    staff_count: 18
  },
  {
    id: 5,
    nama_outlet: 'KOV Express BSD',
    nama_perusahaan: 'PT KOV Ritel Tangerang',
    alamat: 'Ruko The Breeze Unit L-18, BSD City',
    telepon: '021-5089123',
    email: 'bsd@kovgroups.com',
    is_holding: false,
    status: 'Aktif',
    staff_count: 9
  }
];

export const INITIAL_CANDIDATES = [
  {
    id: 101,
    nama: 'Raka Pratama',
    posisi: 'Head Barista',
    divisi: 'Operasional',
    outlet: 'KOV Roastery Senopati',
    tanggal_lamar: '2026-12-28',
    pengalaman_tahun: 4,
    telepon: '0812-8841-2091',
    domisili: 'Jakarta Selatan',
    catatan: 'Berpengalaman kalibrasi mesin 2-group & latte art.',
    status: 'Review'
  },
  {
    id: 102,
    nama: 'Nadia Kusuma',
    posisi: 'HR Generalist',
    divisi: 'HR',
    outlet: 'KOV Head Office',
    tanggal_lamar: '2026-12-27',
    pengalaman_tahun: 3,
    telepon: '0813-9012-4410',
    domisili: 'Depok',
    catatan: 'Terbiasa handle payroll & BPJS multi-outlet.',
    status: 'Interview'
  },
  {
    id: 103,
    nama: 'Dimas Wijaya',
    posisi: 'IT Support',
    divisi: 'IT',
    outlet: 'KOV Head Office',
    tanggal_lamar: '2026-12-26',
    pengalaman_tahun: 2,
    telepon: '0856-7721-9034',
    domisili: 'Tangerang Selatan',
    catatan: 'Menguasai Mikrotik, Hikvision NVR, & mesin absensi ZKTeco.',
    status: 'Lolos'
  },
  {
    id: 104,
    nama: 'Siti Rahmawati',
    posisi: 'Outlet Cashier',
    divisi: 'Operasional',
    outlet: 'KOV Express BSD',
    tanggal_lamar: '2026-12-25',
    pengalaman_tahun: 1,
    telepon: '0819-3310-7821',
    domisili: 'Tangerang',
    catatan: 'Siap shift pagi/malam, domisili dekat BSD.',
    status: 'Review'
  },
  {
    id: 105,
    nama: 'Bagas Santoso',
    posisi: 'Commis Chef',
    divisi: 'Kitchen',
    outlet: 'KOV Kitchen Menteng',
    tanggal_lamar: '2026-12-24',
    pengalaman_tahun: 2,
    telepon: '0821-4409-1182',
    domisili: 'Jakarta Pusat',
    catatan: 'Fokus hot kitchen & food prep harian.',
    status: 'Interview'
  },
  {
    id: 106,
    nama: 'Aulia Putri',
    posisi: 'Finance Staff',
    divisi: 'FAT',
    outlet: 'KOV Head Office',
    tanggal_lamar: '2026-12-22',
    pengalaman_tahun: 3,
    telepon: '0812-7701-5529',
    domisili: 'Jakarta Timur',
    catatan: 'Rekonsiliasi EDC & petty cash outlet.',
    status: 'Lolos'
  }
];

export const INITIAL_HR_MEMOS = [
  {
    id: 'HRM-2026-019',
    posisi: 'Senior Barista',
    divisi: 'Operasional',
    outlet: 'KOV Coffee Kemang',
    invite_token: 'c-9a4f12b0.7e21d8c3',
    status: 'Aktif',
    created_at: '2026-12-28'
  },
  {
    id: 'HRM-2026-018',
    posisi: 'Cook Helper',
    divisi: 'Kitchen',
    outlet: 'KOV Kitchen Menteng',
    invite_token: 'c-3b81e044.11a9c4f2',
    status: 'Terpakai',
    created_at: '2026-12-24'
  }
];

export const INITIAL_EMPLOYEES = [
  {
    id: 'EMP-001',
    nama: 'Hendra Wijaya',
    jabatan: 'Area Manager',
    divisi: 'Operasional',
    outlet: 'KOV Head Office',
    jam_masuk: '08:42',
    sumber: 'ZKTeco ADMS',
    status_absen: 'Hadir',
    status_kerja: 'Tetap'
  },
  {
    id: 'EMP-002',
    nama: 'Fajar Ramadhan',
    jabatan: 'Senior Barista',
    divisi: 'Operasional',
    outlet: 'KOV Coffee Kemang',
    jam_masuk: '07:55',
    sumber: 'Hikvision ISAPI',
    status_absen: 'Hadir',
    status_kerja: 'Tetap'
  },
  {
    id: 'EMP-003',
    nama: 'Larasati Dewi',
    jabatan: 'HR Recruitment',
    divisi: 'HR',
    outlet: 'KOV Head Office',
    jam_masuk: '09:14',
    sumber: 'ZKTeco ADMS',
    status_absen: 'Terlambat',
    status_kerja: 'Tetap'
  },
  {
    id: 'EMP-004',
    nama: 'Rizal Hakim',
    jabatan: 'IT & Network',
    divisi: 'IT',
    outlet: 'KOV Head Office',
    jam_masuk: '08:50',
    sumber: 'Mobile Selfie',
    status_absen: 'Hadir',
    status_kerja: 'Tetap'
  },
  {
    id: 'EMP-005',
    nama: 'Putri Anindita',
    jabatan: 'Outlet Supervisor',
    divisi: 'Operasional',
    outlet: 'KOV Roastery Senopati',
    jam_masuk: '08:03',
    sumber: 'LAN Connector',
    status_absen: 'Hadir',
    status_kerja: 'Kontrak'
  },
  {
    id: 'EMP-006',
    nama: 'Yusuf Maulana',
    jabatan: 'Sous Chef',
    divisi: 'Kitchen',
    outlet: 'KOV Kitchen Menteng',
    jam_masuk: '—',
    sumber: '—',
    status_absen: 'Izin',
    status_kerja: 'Tetap'
  }
];

export const INITIAL_ATTENDANCE_DEVICES = [
  { id: 'DEV-01', outlet: 'KOV Head Office', merk: 'ZKTeco ADMS', sn: 'ZK-HO-99210', status: 'Online', last_sync: '2 menit lalu' },
  { id: 'DEV-02', outlet: 'KOV Coffee Kemang', merk: 'Hikvision ISAPI', sn: 'HK-KMG-44102', status: 'Online', last_sync: '1 menit lalu' },
  { id: 'DEV-03', outlet: 'KOV Roastery Senopati', merk: 'LAN Connector', sn: 'LAN-SNP-1182', status: 'Online', last_sync: '3 menit lalu' },
  { id: 'DEV-04', outlet: 'KOV Express BSD', merk: 'ZKTeco ADMS', sn: 'ZK-BSD-7731', status: 'Offline', last_sync: '42 menit lalu' }
];

export const INITIAL_APPROVALS = [
  {
    id: 'PO-2026-114',
    kind: 'Purchase Order',
    title: 'Mesin Espresso 2-Group — Kemang',
    outlet: 'KOV Coffee Kemang',
    requester: 'Hendra (Operasional)',
    amount: 28500000,
    date: '2026-12-29',
    sync_it: false,
    status: 'Pending'
  },
  {
    id: 'PO-2026-113',
    kind: 'Purchase Order',
    title: 'NVR Hikvision 8-Channel + HDD 4TB — Menteng',
    outlet: 'KOV Kitchen Menteng',
    requester: 'Rizal (IT)',
    amount: 6400000,
    date: '2026-12-29',
    sync_it: true,
    status: 'Pending'
  },
  {
    id: 'BA-2026-072',
    kind: 'Pengajuan Barang',
    title: 'Seragam Barista & Apron 15 Set',
    outlet: 'KOV Roastery Senopati',
    requester: 'Putri (Operasional)',
    amount: 2250000,
    date: '2026-12-28',
    sync_it: false,
    status: 'Pending'
  },
  {
    id: 'ST-2026-041',
    kind: 'Surat Tugas',
    title: 'Audit Stok & CCTV Outlet BSD (LPJ Siap)',
    outlet: 'KOV Express BSD',
    requester: 'Rizal (IT)',
    amount: 650000,
    date: '2026-12-28',
    sync_it: false,
    status: 'Pending'
  },
  {
    id: 'PO-2026-112',
    kind: 'Purchase Order',
    title: 'Biji Kopi Arabica 40 kg — Senopati',
    outlet: 'KOV Roastery Senopati',
    requester: 'Putri (Barista)',
    amount: 6800000,
    date: '2026-12-27',
    sync_it: false,
    status: 'Disetujui'
  }
];

export const INITIAL_IT_EXPENSES = [
  {
    id: 'INV-IT-094',
    vendor: 'PT Jaringan Prima',
    deskripsi: 'Router Mikrotik RB4011 + SFP Module',
    outlet: 'KOV Head Office',
    nominal: 4250000,
    tanggal: '2026-12-28',
    metode_scan: 'AI Gemini',
    file_invoice: 'inv_mikrotik_20261228.pdf'
  },
  {
    id: 'INV-IT-093',
    vendor: 'Toko Kamera Sentral',
    deskripsi: '2x IP Camera Hikvision 4MP Outdoor',
    outlet: 'KOV Express BSD',
    nominal: 2800000,
    tanggal: '2026-12-26',
    metode_scan: 'OCR Tesseract',
    file_invoice: 'inv_hikvision_bsd.pdf'
  },
  {
    id: 'INV-IT-092',
    vendor: 'Biznet Home/Office',
    deskripsi: 'Tagihan Internet Dedicated Desember 2026',
    outlet: 'KOV Coffee Kemang',
    nominal: 1650000,
    tanggal: '2026-12-20',
    metode_scan: 'Manual',
    file_invoice: 'biznet_des_kemang.pdf'
  }
];

export const INITIAL_TICKETS = [
  {
    id: 'TKT-089',
    judul: 'Suhu Chiller Dapur Naik ke 12°C',
    outlet: 'KOV Kitchen Menteng',
    kategori: 'ME / Pendingin',
    prioritas: 'Tinggi',
    pelapor: 'Yusuf Maulana (leader)',
    tanggal: '2026-12-30',
    status: 'Terbuka'
  },
  {
    id: 'TKT-088',
    judul: 'Kamera CCTV Kasir Offline',
    outlet: 'KOV Express BSD',
    kategori: 'IT / CCTV',
    prioritas: 'Sedang',
    pelapor: 'Siti Rahmawati (head)',
    tanggal: '2026-12-29',
    status: 'Proses'
  },
  {
    id: 'TKT-087',
    judul: 'Mesin Absensi Fingerprint Tidak Sync',
    outlet: 'KOV Coffee Kemang',
    kategori: 'IT / Absensi',
    prioritas: 'Tinggi',
    pelapor: 'Fajar Ramadhan (engineer)',
    tanggal: '2026-12-28',
    status: 'Proses'
  },
  {
    id: 'TKT-086',
    judul: 'Kran Sink Bar Bocor Halus',
    outlet: 'KOV Roastery Senopati',
    kategori: 'GA / Plumbing',
    prioritas: 'Rendah',
    pelapor: 'Putri Anindita (operasional)',
    tanggal: '2026-12-26',
    status: 'Selesai'
  }
];

export const INITIAL_CCTV_STREAMS = [
  { id: 'CAM-01', outlet: 'KOV Head Office', channel: 'CH-1 Lobby Utama', provider: 'Hik-Connect', status: 'Online' },
  { id: 'CAM-02', outlet: 'KOV Coffee Kemang', channel: 'CH-1 Kasir & Bar', provider: 'RTSP Local', status: 'Online' },
  { id: 'CAM-03', outlet: 'KOV Roastery Senopati', channel: 'CH-2 Gudang Roasting', provider: 'Hik-Connect', status: 'Online' },
  { id: 'CAM-04', outlet: 'KOV Express BSD', channel: 'CH-1 Area Kasir', provider: 'Hik-Connect', status: 'Offline' }
];

export const INITIAL_MAIL_LOGS = [
  { id: 'MAIL-41', tujuan: 'hr@kovgroups.com', subjek: 'Notifikasi Pelamar Baru: Raka Pratama', kanal: 'SMTP', status: 'Terkirim', waktu: '10:14' },
  { id: 'MAIL-40', tujuan: 'kov-alerts', subjek: '[URGENT] TKT-089 Chiller Menteng', kanal: 'ntfy.sh', status: 'Terkirim', waktu: '09:40' }
];

export const INITIAL_USERS = [
  { id: 1, username: 'superadmin', nama: 'Nanda (Super Admin)', role: 'superadmin', outlet: 'KOV Head Office', account_status: 'active' },
  { id: 2, username: 'hr_kov', nama: 'Larasati Dewi', role: 'hr', outlet: 'KOV Head Office', account_status: 'active' },
  { id: 3, username: 'ops_hendra', nama: 'Hendra Wijaya', role: 'operasional', outlet: 'KOV Head Office', account_status: 'active' },
  { id: 4, username: 'it_rizal', nama: 'Rizal Hakim', role: 'it', outlet: 'KOV Head Office', account_status: 'active' },
  { id: 5, username: 'eng_budi', nama: 'Budi Santoso', role: 'engineer', outlet: 'KOV Kitchen Menteng', account_status: 'active' },
  { id: 6, username: 'spv_senopati', nama: 'Putri Anindita', role: 'user', outlet: 'KOV Roastery Senopati', account_status: 'pending' }
];

export const ALL_ROLES = [
  'superadmin', 'admin_lv2', 'admin', 'hr', 'operasional', 'admin_operasional',
  'it', 'fat', 'head', 'leader', 'engineer', 'manager_me', 'general_manager',
  'karyawan', 'user'
];

export const WEEKLY_ACTIVITY_SERIES = [
  { day: 'Sen', candidates: 4, tickets: 2 },
  { day: 'Sel', candidates: 7, tickets: 3 },
  { day: 'Rab', candidates: 5, tickets: 1 },
  { day: 'Kam', candidates: 9, tickets: 4 },
  { day: 'Jum', candidates: 6, tickets: 2 },
  { day: 'Sab', candidates: 3, tickets: 1 },
  { day: 'Min', candidates: 2, tickets: 1 }
];
