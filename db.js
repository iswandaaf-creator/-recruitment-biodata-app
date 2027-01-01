const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const dataDir = process.env.DATA_DIR || 
                process.env.RAILWAY_VOLUME_MOUNT_PATH || 
                (fs.existsSync('/data') ? '/data' : path.join(__dirname, 'db'));

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'database.sqlite');
console.log('[DATABASE] Connecting to SQLite database at:', dbPath);
const sqlite = new DatabaseSync(dbPath);
try {
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA synchronous = NORMAL;');
  sqlite.exec('PRAGMA busy_timeout = 5000;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA cache_size = -16000;');
  sqlite.exec('PRAGMA temp_store = MEMORY;');
  sqlite.exec('PRAGMA wal_autocheckpoint = 1000;');
  sqlite.exec('PRAGMA wal_checkpoint(PASSIVE);');
} catch (e) {
  console.warn('[DATABASE] PRAGMA init warning:', e.message);
}

// Async Callback Wrapper for better-sqlite3 (100% compatible with sqlite3 API)
const db = {
  serialize: function(fn) {
    if (fn) fn();
  },
  run: function(sql, params = [], callback) {
    if (typeof params === 'function') {
      callback = params;
      params = [];
    }
    try {
      const stmt = sqlite.prepare(sql);
      const cleanParams = (Array.isArray(params) ? params : [params]).map(p => (p === undefined ? null : p));
      const info = stmt.run(...cleanParams);
      if (callback) {
        callback.call({ lastID: Number(info.lastInsertRowid), changes: info.changes }, null);
      }
    } catch (err) {
      if (callback) callback(err);
      else console.error('DB Run Error:', err);
    }
  },
  get: function(sql, params = [], callback) {
    if (typeof params === 'function') {
      callback = params;
      params = [];
    }
    try {
      const stmt = sqlite.prepare(sql);
      const cleanParams = (Array.isArray(params) ? params : [params]).map(p => (p === undefined ? null : p));
      const row = stmt.get(...cleanParams);
      if (callback) callback(null, row);
    } catch (err) {
      if (callback) callback(err);
      else console.error('DB Get Error:', err);
    }
  },
  all: function(sql, params = [], callback) {
    if (typeof params === 'function') {
      callback = params;
      params = [];
    }
    try {
      const stmt = sqlite.prepare(sql);
      const cleanParams = (Array.isArray(params) ? params : [params]).map(p => (p === undefined ? null : p));
      const rows = stmt.all(...cleanParams);
      if (callback) callback(null, rows);
    } catch (err) {
      if (callback) callback(err);
      else console.error('DB All Error:', err);
    }
  }
};

// Initialize Tables
db.serialize(() => {
  // Candidate Submissions Table
  db.run(`
    CREATE TABLE IF NOT EXISTS candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      
      -- Top Header
      posisi_dilamar TEXT,
      posisi_lain TEXT,
      sumber_info TEXT,
      punya_kerabat TEXT,
      nama_kerabat_posisi TEXT,

      -- Identitas Diri
      nama_lengkap TEXT,
      nama_panggilan TEXT,
      email TEXT,
      jenis_kelamin TEXT,
      kewarganegaraan TEXT,
      suku TEXT,
      tempat_lahir TEXT,
      tanggal_lahir TEXT,
      agama TEXT,
      golongan_darah TEXT,
      nomor_ktp TEXT,
      alamat_ktp TEXT,
      kota_ktp TEXT,
      kode_pos_ktp TEXT,
      alamat_domisili TEXT,
      kota_domisili TEXT,
      kode_pos_domisili TEXT,
      status_alamat_domisili TEXT,
      no_telp_rumah TEXT,
      no_hp TEXT,
      status_perkawinan TEXT,
      hobby TEXT,

      -- Family JSONs
      keluarga_kandung TEXT,
      keluarga_menikah TEXT,

      -- Pendidikan JSONs
      pendidikan_formal TEXT,
      pendidikan_non_formal TEXT,

      -- Referensi JSON
      referensi TEXT,

      -- Riwayat Pekerjaan JSON
      riwayat_pekerjaan TEXT,

      -- Informasi Pribadi Lainnya
      alasan_rekrutmen TEXT,
      minat_passion TEXT,
      rencana_3_5_tahun TEXT,
      prestasi TEXT,
      melamar_perusahaan_lain TEXT,
      social_media TEXT,
      riwayat_kesehatan TEXT,

      -- Lain-Lain
      perkiraan_bergabung TEXT,
      gaji_diharapkan TEXT,
      kota_ttd TEXT,
      tanggal_ttd TEXT,
      signature_data TEXT,

      -- Diisi Oleh Pewawancara (Page 5) & HR Kepegawaian
      catatan_wawancara_1 TEXT,
      catatan_wawancara_2 TEXT,
      catatan_wawancara_3 TEXT,
      kesimpulan_status TEXT,
      kesimpulan_catatan TEXT,
      share_token TEXT,

      -- Kolom Kepegawaian & Finansial Baru
      nomor_kk TEXT,
      gaji_pokok TEXT,
      produktivitas TEXT,
      tgl_join TEXT,
      tgl_resign TEXT,
      no_rekening TEXT,
      foto_kandidat TEXT,
      divisi TEXT,
      catatan_reviewer TEXT
    )
  `);

  ['share_token', 'nomor_kk', 'gaji_pokok', 'produktivitas', 'tgl_join', 'tgl_resign', 'no_rekening', 'foto_kandidat', 'divisi', 'catatan_reviewer'].forEach(col => {
    try {
      sqlite.exec(`ALTER TABLE candidates ADD COLUMN ${col} TEXT`);
    } catch (e) {
      // Column already exists
    }
  });

  // Operasional: Berita Acara Pengajuan Barang Table
  db.run(`
    CREATE TABLE IF NOT EXISTS pengajuan_barang (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      no_ba TEXT UNIQUE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,

      -- A. IDENTITAS PENGAJUAN
      tanggal_pengajuan TEXT,
      outlet_divisi TEXT,
      departemen TEXT,
      pic_pengajuan TEXT,
      prioritas TEXT DEFAULT 'Normal',
      barang_dibutuhkan_paling_lambat TEXT,

      -- B. INFORMASI BARANG
      nama_barang TEXT,
      status_barang TEXT,
      kategori_barang TEXT,
      merk_tipe_model TEXT,
      spesifikasi TEXT,
      lokasi_penempatan TEXT,
      pic_pengguna TEXT,
      jumlah INTEGER DEFAULT 1,
      satuan TEXT,
      harga_satuan_estimasi REAL DEFAULT 0,
      total_estimasi REAL DEFAULT 0,
      link_quotation TEXT,

      -- C. KEBUTUHAN & JUSTIFIKASI PENGAJUAN
      tujuan_kebutuhan TEXT,
      alasan_pengajuan TEXT,
      dampak_operasional TEXT,
      alternatif_dipertimbangkan TEXT,

      -- D. KHUSUS BARANG RUSAK
      kronologi_kerusakan TEXT,
      tgl_kerusakan TEXT,
      jam_kerusakan TEXT,
      diketahui_oleh TEXT,
      kondisi_barang_saat_ini TEXT,
      dampak_kerusakan TEXT,
      tindakan_awal TEXT,
      analisa_penyebab TEXT,
      keterangan_kerusakan TEXT,

      -- E. EVALUASI REPAIR VS REPLACEMENT
      riwayat_repair_status TEXT,
      riwayat_repair_kali TEXT,
      estimasi_biaya_repair REAL DEFAULT 0,
      estimasi_biaya_replacement REAL DEFAULT 0,
      kondisi_umur_barang TEXT,
      rekomendasi TEXT,
      alasan_rekomendasi TEXT,

      -- F. INFORMASI VENDOR & ANGGARAN
      vendor_pembelian TEXT,
      pic_vendor TEXT,
      no_quotation TEXT,
      sumber_budget TEXT,
      ketersediaan_budget TEXT,
      estimasi_waktu_pengadaan TEXT,

      -- G. TREATMENT / TINDAK LANJUT
      treatment TEXT,
      vendor_service TEXT,
      estimasi_harga_service REAL DEFAULT 0,
      target_penyelesaian TEXT,
      keterangan_tindak_lanjut TEXT,

      -- H. DOKUMENTASI & DOKUMEN PENDUKUNG
      lampiran_foto INTEGER DEFAULT 0,
      lampiran_quotation INTEGER DEFAULT 0,
      lampiran_spesifikasi INTEGER DEFAULT 0,
      lampiran_dokumen_lain INTEGER DEFAULT 0,
      link_dokumen_pendukung TEXT,
      catatan_dokumentasi TEXT,
      foto_list TEXT,
      items_json TEXT,

      -- I. PERSETUJUAN / APPROVAL (4 OTORISATOR)
      dibuat_oleh TEXT,
      signature_dibuat TEXT,
      mengetahui_1 TEXT DEFAULT 'Andre Antariza',
      status_mengetahui_1 TEXT DEFAULT 'Pending',
      tgl_mengetahui_1 TEXT,
      mengetahui_2 TEXT DEFAULT 'Chusnaeni M',
      status_mengetahui_2 TEXT DEFAULT 'Pending',
      tgl_mengetahui_2 TEXT,
      mengetahui_3 TEXT DEFAULT 'Setyo Adhi P',
      status_mengetahui_3 TEXT DEFAULT 'Pending',
      tgl_mengetahui_3 TEXT,
      menyetujui_owner TEXT DEFAULT 'Owner',
      status_menyetujui_owner TEXT DEFAULT 'Pending',
      tgl_menyetujui_owner TEXT,
      menyetujui_1 TEXT DEFAULT 'Christian Octo',
      status_approval_1 TEXT DEFAULT 'Pending',
      tgl_approval_1 TEXT,
      menyetujui_2 TEXT DEFAULT 'Aldo Widarta',
      status_approval_2 TEXT DEFAULT 'Pending',
      tgl_approval_2 TEXT,
      status_approval TEXT DEFAULT 'Menunggu Approval',
      catatan_approval TEXT,
      share_token TEXT
    )
  `, () => {
    // Add columns dynamically for existing databases
    const columns = [
      "ALTER TABLE pengajuan_barang ADD COLUMN foto_list TEXT",
      "ALTER TABLE pengajuan_barang ADD COLUMN items_json TEXT",
      "ALTER TABLE pengajuan_barang ADD COLUMN mengetahui_1 TEXT DEFAULT 'Andre Antariza'",
      "ALTER TABLE pengajuan_barang ADD COLUMN status_mengetahui_1 TEXT DEFAULT 'Pending'",
      "ALTER TABLE pengajuan_barang ADD COLUMN tgl_mengetahui_1 TEXT",
      "ALTER TABLE pengajuan_barang ADD COLUMN mengetahui_2 TEXT DEFAULT 'Chusnaeni M'",
      "ALTER TABLE pengajuan_barang ADD COLUMN status_mengetahui_2 TEXT DEFAULT 'Pending'",
      "ALTER TABLE pengajuan_barang ADD COLUMN tgl_mengetahui_2 TEXT",
      "ALTER TABLE pengajuan_barang ADD COLUMN mengetahui_3 TEXT DEFAULT 'Setyo Adhi P'",
      "ALTER TABLE pengajuan_barang ADD COLUMN status_mengetahui_3 TEXT DEFAULT 'Pending'",
      "ALTER TABLE pengajuan_barang ADD COLUMN tgl_mengetahui_3 TEXT",
      "ALTER TABLE pengajuan_barang ADD COLUMN menyetujui_owner TEXT DEFAULT 'Owner'",
      "ALTER TABLE pengajuan_barang ADD COLUMN status_menyetujui_owner TEXT DEFAULT 'Pending'",
      "ALTER TABLE pengajuan_barang ADD COLUMN tgl_menyetujui_owner TEXT",
      "ALTER TABLE pengajuan_barang ADD COLUMN created_by_id INTEGER DEFAULT NULL"
    ];
    columns.forEach(sql => db.run(sql, () => {}));
    try { sqlite.exec("ALTER TABLE pengajuan_barang ADD COLUMN created_by_id INTEGER DEFAULT NULL;"); } catch (e) {}
  });

  // Operasional: Purchase Orders Table
  db.run(`
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      no_po TEXT UNIQUE,
      tanggal_po TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,

      -- Header & Vendor
      vendor_nama TEXT,
      vendor_nama_dagang TEXT,
      perihal TEXT,
      unit_kerja TEXT,
      status_po TEXT DEFAULT 'Reguler / Approved',

      -- Detail Pengiriman & Pembayaran
      lokasi_kirim TEXT,
      tgl_pengiriman TEXT,
      termin_bayar TEXT,
      mata_uang TEXT DEFAULT 'IDR (Rupiah)',

      -- Item Barang (JSON Array)
      items_json TEXT,

      -- Ringkasan Total
      subtotal REAL DEFAULT 0,
      ppn_persen REAL DEFAULT 0,
      ppn_nominal REAL DEFAULT 0,
      diskon_nominal REAL DEFAULT 0,
      total_netto REAL DEFAULT 0,

      -- Syarat & Ketentuan Pengadaan
      catatan_syarat TEXT,

      -- Lembar Otorisasi
      dibuat_oleh_nama TEXT DEFAULT 'ISWANDA ADITYA F.',
      dibuat_oleh_jabatan TEXT DEFAULT 'Procurement / Staff IT',
      signature_dibuat TEXT,

      disetujui_oleh_nama TEXT DEFAULT 'KEN',
      disetujui_oleh_jabatan TEXT DEFAULT 'Finance Manager',

      vendor_konfirmasi_nama TEXT DEFAULT 'PT AGRES INFO TEKNOLOGI',
      vendor_konfirmasi_jabatan TEXT DEFAULT 'Perwakilan Resmi',

      share_token TEXT,
      created_by_id INTEGER DEFAULT NULL
    )
  `, () => {
    try { sqlite.exec("ALTER TABLE purchase_orders ADD COLUMN created_by_id INTEGER DEFAULT NULL;"); } catch (e) {}
  });

  // Operasional: Surat Tugas & Form Pertanggungjawaban Table
  db.run(`
    CREATE TABLE IF NOT EXISTS surat_tugas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      no_surat TEXT UNIQUE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,

      -- Header Surat Tugas
      tanggal_surat TEXT,
      kota_surat TEXT DEFAULT 'Semarang',
      pemberi_tugas_nama TEXT,
      pemberi_tugas_jabatan TEXT,

      -- Petugas (JSON Array: [{ no: 1, nama: '', jabatan: '', divisi: '' }])
      petugas_json TEXT,
      divisi_terkait TEXT,

      -- Rincian Penugasan Luar Kota
      lokasi_tujuan TEXT,
      kota_tujuan TEXT,
      tanggal_berangkat TEXT,
      tanggal_kembali TEXT,
      keperluan TEXT,

      -- Otorisasi Pembuat (User: KA Outlet)
      user_pembuat_nama TEXT,
      user_pembuat_jabatan TEXT,
      signature_pembuat TEXT,

      -- Otorisasi Pemeriksa (KA Divisi)
      ka_divisi_nama TEXT,
      ka_divisi_jabatan TEXT,
      status_ka_divisi TEXT DEFAULT 'Pending',
      tgl_ka_divisi TEXT,
      catatan_ka_divisi TEXT,

      -- Otorisasi Penyetuju (GM)
      gm_nama TEXT DEFAULT 'Aldo Widarta',
      gm_jabatan TEXT DEFAULT 'GENERAL MANAGER',
      status_gm TEXT DEFAULT 'Pending',
      tgl_gm TEXT,
      catatan_gm TEXT,

      -- Status Keseluruhan Surat Tugas
      status_surat TEXT DEFAULT 'Menunggu Approval',

      -- Form Pertanggungjawaban Perjalanan Dinas (LPJ)
      lpj_diisi INTEGER DEFAULT 0,
      lpj_nama TEXT,
      lpj_jabatan_divisi TEXT,
      realisasi_tgl_berangkat TEXT,
      realisasi_jam_berangkat TEXT,
      realisasi_tgl_kembali TEXT,
      realisasi_jam_kembali TEXT,
      realisasi_jumlah_hari INTEGER DEFAULT 0,
      
      -- Pelaksanaan Tugas (JSON Array: [{ tugas: '', hasil: '', status: 'Selesai' }])
      pelaksanaan_tugas_json TEXT,
      bukti_dokumen_keterangan TEXT,
      bukti_dokumen_link TEXT,

      -- Perhitungan Biaya
      uang_dinas_hari INTEGER DEFAULT 0,
      uang_dinas_total REAL DEFAULT 0,
      uang_menginap_malam INTEGER DEFAULT 0,
      uang_menginap_total REAL DEFAULT 0,
      biaya_transportasi REAL DEFAULT 0,
      biaya_penginapan REAL DEFAULT 0,
      biaya_lainnya REAL DEFAULT 0,
      keterangan_biaya_lain TEXT,
      total_biaya REAL DEFAULT 0,

      -- Status LPJ
      status_lpj TEXT DEFAULT 'Draft',

      share_token TEXT
    )
  `, () => {
    try { sqlite.exec("ALTER TABLE surat_tugas ADD COLUMN gm_jabatan TEXT DEFAULT 'GENERAL MANAGER';"); } catch (e) {}
    try { sqlite.exec("ALTER TABLE surat_tugas ADD COLUMN bukti_files_json TEXT DEFAULT '[]';"); } catch (e) {}
    try { sqlite.exec("ALTER TABLE surat_tugas ADD COLUMN signers_json TEXT DEFAULT '[]';"); } catch (e) {}
    try { sqlite.exec("ALTER TABLE surat_tugas ADD COLUMN created_by_id INTEGER DEFAULT NULL;"); } catch (e) {}
  });

  // Per-Person LPJ Table (1 Surat Tugas -> Many LPJ, 1 per assigned person)
  db.run(`
    CREATE TABLE IF NOT EXISTS surat_tugas_lpj (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      surat_tugas_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      nama_pelapor TEXT,
      jabatan_divisi TEXT,
      realisasi_tgl_berangkat TEXT,
      realisasi_jam_berangkat TEXT,
      realisasi_tgl_kembali TEXT,
      realisasi_jam_kembali TEXT,
      realisasi_jumlah_hari INTEGER DEFAULT 1,
      pelaksanaan_tugas_json TEXT DEFAULT '[]',
      bukti_dokumen_keterangan TEXT,
      bukti_dokumen_link TEXT,
      bukti_files_json TEXT DEFAULT '[]',
      uang_dinas_hari INTEGER DEFAULT 0,
      uang_dinas_total REAL DEFAULT 0,
      uang_menginap_malam INTEGER DEFAULT 0,
      uang_menginap_total REAL DEFAULT 0,
      biaya_transportasi REAL DEFAULT 0,
      biaya_penginapan REAL DEFAULT 0,
      biaya_lainnya REAL DEFAULT 0,
      keterangan_biaya_lain TEXT,
      total_biaya REAL DEFAULT 0,
      status_lpj TEXT DEFAULT 'Menunggu Approval LPJ',
      FOREIGN KEY (surat_tugas_id) REFERENCES surat_tugas(id) ON DELETE CASCADE
    )
  `);

  // Admin Users Table
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      nama TEXT,
      role TEXT DEFAULT 'admin',
      reviewer_divisions TEXT DEFAULT '',
      account_status TEXT DEFAULT 'active',
      employee_no TEXT DEFAULT '',
      nama_outlet TEXT DEFAULT '',
      employee_id INTEGER DEFAULT NULL,
      company_id INTEGER DEFAULT NULL,
      approved_by TEXT DEFAULT '',
      approved_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => {
    const userMigrations = [
      `ALTER TABLE users ADD COLUMN reviewer_divisions TEXT DEFAULT ''`,
      `ALTER TABLE users ADD COLUMN account_status TEXT DEFAULT 'active'`,
      `ALTER TABLE users ADD COLUMN employee_no TEXT DEFAULT ''`,
      `ALTER TABLE users ADD COLUMN nama_outlet TEXT DEFAULT ''`,
      `ALTER TABLE users ADD COLUMN employee_id INTEGER DEFAULT NULL`,
      `ALTER TABLE users ADD COLUMN company_id INTEGER DEFAULT NULL`,
      `ALTER TABLE users ADD COLUMN approved_by TEXT DEFAULT ''`,
      `ALTER TABLE users ADD COLUMN approved_at DATETIME DEFAULT NULL`
    ];
    for (const sql of userMigrations) {
      try { sqlite.exec(sql); } catch (e) {}
    }

    if (!err) {
      // Security: Only create initial administrator if the users table is completely empty (zero users)
      db.get('SELECT COUNT(*) as total FROM users', [], (err, row) => {
        if (!err && row && row.total === 0) {
          const bcrypt = require('bcryptjs');
          const crypto = require('crypto');
          const initialPassword = process.env.INITIAL_ADMIN_PASSWORD || (crypto.randomBytes(6).toString('hex') + '@Kov26');
          const initialHash = bcrypt.hashSync(initialPassword, 12);
          db.run(
            'INSERT INTO users (username, password, nama, role, reviewer_divisions) VALUES (?, ?, ?, ?, ?)',
            ['admin', initialHash, 'Super Administrator', 'superadmin', 'Kitchen, Barista, Operasional, HR, Teknisi, FAT, IT'],
            (err) => {
              if (err) {
                console.error('[SECURITY] Error initializing superadmin:', err);
              } else {
                // Never print the seed password to (PM2-archived) logs: write once to a 0600 file instead.
                try { fs.writeFileSync(path.join(dataDir, 'initial-admin-password.txt'), initialPassword, { mode: 0o600, flag: 'wx' }); } catch (e) {}
                console.log('[SECURITY SETUP] Akun admin pertama dibuat. Password awal ada di initial-admin-password.txt (folder data) bila INITIAL_ADMIN_PASSWORD tidak diset.');
              }
            }
          );
        }
      });
    }
  });

  // Candidate Reviews / Catatan Evaluasi Reviewer per Divisi
  db.run(`
    CREATE TABLE IF NOT EXISTS candidate_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      candidate_id INTEGER NOT NULL,
      user_id INTEGER,
      reviewer_name TEXT,
      reviewer_username TEXT,
      reviewer_role TEXT,
      divisi TEXT,
      rekomendasi TEXT,
      catatan TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (candidate_id) REFERENCES candidates (id) ON DELETE CASCADE
    )
  `);

  // System Settings Table (for API keys, global configurations)
  db.run(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Rekap Pembelanjaan Khusus IT Table (Mendukung Multi-Item per Pembelian & Berbasis Outlet)
  db.run(`
    CREATE TABLE IF NOT EXISTS it_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      no_transaksi TEXT UNIQUE,
      tanggal TEXT NOT NULL,
      nama_barang TEXT NOT NULL,
      kategori TEXT NOT NULL,
      unit_outlet TEXT DEFAULT 'Kantor Pusat Semarang',
      qty INTEGER DEFAULT 1,
      satuan TEXT DEFAULT 'Unit',
      harga_satuan REAL DEFAULT 0,
      total_biaya REAL DEFAULT 0,
      vendor_toko TEXT,
      metode_bayar TEXT DEFAULT 'Transfer Bank',
      status_bayar TEXT DEFAULT 'Lunas',
      keterangan TEXT,
      bukti_transaksi TEXT,
      items_json TEXT,
      created_by TEXT DEFAULT 'IT',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => {
    if (!err) {
      try {
        sqlite.exec('ALTER TABLE it_expenses ADD COLUMN items_json TEXT;');
      } catch (e) {
        // column already exists
      }
      try {
        sqlite.exec('ALTER TABLE it_expenses ADD COLUMN created_by_id INTEGER DEFAULT NULL;');
      } catch (e) {}
    }
  });

  // Master Data Perusahaan & Outlet KOV Groups
  db.run(`
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nama_outlet TEXT NOT NULL,
      nama_perusahaan TEXT NOT NULL,
      alamat TEXT NOT NULL,
      logo_url TEXT DEFAULT '',
      telepon TEXT DEFAULT '',
      email TEXT DEFAULT '',
      is_holding INTEGER DEFAULT 0,
      status TEXT DEFAULT 'Aktif',
      brand TEXT DEFAULT 'KOV',
      lat REAL,
      lng REAL,
      radius_m INTEGER DEFAULT 350,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => {
    if (!err) {
      [
        { col: 'brand', sql: "ALTER TABLE companies ADD COLUMN brand TEXT DEFAULT 'KOV'" },
        { col: 'lat', sql: 'ALTER TABLE companies ADD COLUMN lat REAL' },
        { col: 'lng', sql: 'ALTER TABLE companies ADD COLUMN lng REAL' },
        { col: 'radius_m', sql: 'ALTER TABLE companies ADD COLUMN radius_m INTEGER DEFAULT 350' }
      ].forEach((m) => {
        try { sqlite.exec(m.sql); } catch {}
      });

      const defaultOutletCoords = [
        { match: 'kov koffie sula', brand: 'KOV', lat: -7.023690, lng: 110.421010, radius_m: 350 },
        { match: 'kov heritage', brand: 'KOV', lat: -6.968746, lng: 110.425976, radius_m: 350 },
        { match: 'kov motion', brand: 'KOV', lat: -6.981300, lng: 110.452700, radius_m: 350 },
        { match: 'kov factory', brand: 'KOV', lat: -6.999740, lng: 110.407550, radius_m: 350 },
        { match: 'kov lab', brand: 'KOV', lat: -7.009070, lng: 110.337895, radius_m: 400 },
        { match: 'whims sula', brand: 'WHIMS', lat: -7.009800, lng: 110.415800, radius_m: 350 },
        { match: 'whims solo', brand: 'WHIMS', lat: -7.568600, lng: 110.816300, radius_m: 350 },
        { match: 'kov montre', brand: 'KOV', lat: -7.322500, lng: 110.501200, radius_m: 350 },
        { match: 'kov yard', brand: 'KOV', lat: -7.572400, lng: 110.819500, radius_m: 350 }
      ];
      try {
        const existingRows = sqlite.prepare('SELECT id, nama_outlet, lat, lng, radius_m, brand FROM companies').all();
        const updStmt = sqlite.prepare('UPDATE companies SET brand = ?, lat = ?, lng = ?, radius_m = ? WHERE id = ?');
        for (const row of existingRows) {
          const lowName = String(row.nama_outlet || '').toLowerCase();
          const preset = defaultOutletCoords.find((p) => lowName.includes(p.match));
          const expectedBrand = preset ? preset.brand : (/\bwhims\b/i.test(lowName) ? 'WHIMS' : (row.brand || 'KOV'));
          const missingGeo = !(row.lat !== null && row.lat !== undefined && Number(row.lat) !== 0 && row.lng !== null && row.lng !== undefined && Number(row.lng) !== 0);
          if (missingGeo && preset) {
            updStmt.run(expectedBrand, preset.lat, preset.lng, Number(row.radius_m) || preset.radius_m, row.id);
          } else if (row.brand !== expectedBrand && /\bwhims\b/i.test(lowName)) {
            sqlite.prepare('UPDATE companies SET brand = ? WHERE id = ?').run('WHIMS', row.id);
          }
        }
      } catch {}

      db.get('SELECT COUNT(*) as total FROM companies', [], (err, row) => {
        if (!err && row && row.total === 0) {
          console.log('[DATABASE] Seeding master index data perusahaan & outlet KOV Groups...');
          const initialCompanies = [
            {
              nama_outlet: 'KOV Koffie Sula / Holding',
              nama_perusahaan: 'PT Puteri Seruput Indonesia',
              alamat: 'Jl. Sultan Agung No.135, Kaliwiru, Kec. Candisari, Kota Semarang, Jawa Tengah 50232',
              is_holding: 1,
              telepon: '(024) 845-xxxx',
              email: 'holding@kovgroups.com'
            },
            {
              nama_outlet: 'KOV Heritage Kota Lama',
              nama_perusahaan: 'PT Samasta Kopi Indonesia',
              alamat: 'Jl. Letjen Suprapto No.3, Tj. Mas, Kec. Semarang Utara, Kota Semarang, Jawa Tengah 50137',
              is_holding: 0,
              telepon: '',
              email: 'kotalama@kovgroups.com'
            },
            {
              nama_outlet: 'KOV Motion Soeta',
              nama_perusahaan: 'CV Lintas Aroma Bumi',
              alamat: 'Jl. Soekarno Hatta No.37, Sambirejo, Kec. Gayamsari, Kota Semarang, Jawa Tengah 50166',
              is_holding: 0,
              telepon: '',
              email: 'soeta@kovgroups.com'
            },
            {
              nama_outlet: 'KOV Factory Rinjani',
              nama_perusahaan: 'CV Fajar Anugrah Ciptana',
              alamat: 'Jl. Rinjani No.9, Bendungan, Kec. Gajahmungkur, Kota Semarang, Jawa Tengah 50231',
              is_holding: 0,
              telepon: '',
              email: 'rinjani@kovgroups.com'
            },
            {
              nama_outlet: 'KOV Lab Ngaliyan',
              nama_perusahaan: 'CV Orika Nanda Esensia',
              alamat: 'Jl. Prof. Dr. Hamka No.3 a, Bringin, Kec. Ngaliyan, Kota Semarang, Jawa Tengah 50189',
              is_holding: 0,
              telepon: '',
              email: 'ngaliyan@kovgroups.com'
            },
            {
              nama_outlet: 'WHIMS Sula',
              nama_perusahaan: 'CV Prana Indo Raya',
              alamat: 'Jl. Sultan Agung No.1, Gajahmungkur, Kec. Gajahmungkur, Kota Semarang, Jawa Tengah 50232',
              is_holding: 0,
              telepon: '',
              email: 'whimssula@kovgroups.com'
            },
            {
              nama_outlet: 'WHIMS Solo',
              nama_perusahaan: 'PT Sumber Cita Indonesia',
              alamat: 'Slamet Riyadi St No.191, Kemlayan, Serengan, Surakarta City, Central Java 57151',
              is_holding: 0,
              telepon: '',
              email: 'whimssolo@kovgroups.com'
            },
            {
              nama_outlet: 'KOV Montre Salatiga',
              nama_perusahaan: 'CV Seduhan Inti Prima',
              alamat: 'Jl. Diponegoro No.24, Salatiga, Kec. Sidorejo, Kota Salatiga, Jawa Tengah 50711',
              is_holding: 0,
              telepon: '',
              email: 'montresalatiga@kovgroups.com'
            }
          ];

          try {
            const stmt = sqlite.prepare(`
              INSERT INTO companies (nama_outlet, nama_perusahaan, alamat, is_holding, telepon, email, status)
              VALUES (?, ?, ?, ?, ?, ?, 'Aktif')
            `);
            for (const c of initialCompanies) {
              stmt.run(c.nama_outlet, c.nama_perusahaan, c.alamat, c.is_holding, c.telepon, c.email);
            }
            console.log('[DATABASE] Berhasil memasukkan master data outlet & perusahaan.');
          } catch (insertErr) {
            console.error('[DATABASE ERROR] Gagal melakukan seeder companies:', insertErr);
          }
        }
        try {
          const hasYard = sqlite.prepare("SELECT id FROM companies WHERE LOWER(TRIM(nama_outlet)) = 'kov yard' LIMIT 1").get();
          if (!hasYard) {
            sqlite.prepare(`
              INSERT INTO companies (nama_outlet, nama_perusahaan, alamat, is_holding, telepon, email, status, brand)
              VALUES ('KOV YARD', 'KOV Group Solo (KOV Yard)', 'Jl. Dr. Rajiman, Kemlayan, Kec. Serengan, Kota Surakarta, Jawa Tengah 57152', 0, '', 'yard@kovgroups.com', 'Aktif', 'KOV')
            `).run();
          }
        } catch (yardErr) {
          console.warn('[DATABASE] Seeder KOV YARD warning:', yardErr.message);
        }
      });
    }
  });

  // Performance Indexes for SQLite Speed & Multi-User Concurrency
  const indexStatements = [
    'CREATE INDEX IF NOT EXISTS idx_candidates_created_at ON candidates(created_at);',
    'CREATE INDEX IF NOT EXISTS idx_candidates_status ON candidates(kesimpulan_status);',
    'CREATE INDEX IF NOT EXISTS idx_candidates_divisi ON candidates(divisi);',
    'CREATE INDEX IF NOT EXISTS idx_candidates_share_token ON candidates(share_token);',
    'CREATE INDEX IF NOT EXISTS idx_candidates_ktp ON candidates(nomor_ktp);',
    'CREATE INDEX IF NOT EXISTS idx_candidates_hp ON candidates(no_hp);',
    'CREATE INDEX IF NOT EXISTS idx_reviews_candidate_id ON candidate_reviews(candidate_id);',
    'CREATE INDEX IF NOT EXISTS idx_po_no_po ON purchase_orders(no_po);',
    'CREATE INDEX IF NOT EXISTS idx_po_status ON purchase_orders(status_po);',
    'CREATE INDEX IF NOT EXISTS idx_it_no_transaksi ON it_expenses(no_transaksi);',
    'CREATE INDEX IF NOT EXISTS idx_it_tanggal ON it_expenses(tanggal);',
    'CREATE INDEX IF NOT EXISTS idx_surat_tugas_no ON surat_tugas(no_surat);',
    'CREATE INDEX IF NOT EXISTS idx_pengajuan_barang_status ON pengajuan_barang(status_barang);',
    'CREATE INDEX IF NOT EXISTS idx_pengajuan_barang_tanggal ON pengajuan_barang(tanggal_pengajuan);',
    'CREATE INDEX IF NOT EXISTS idx_surat_tugas_status ON surat_tugas(status_surat);',
    'CREATE INDEX IF NOT EXISTS idx_surat_tugas_tanggal ON surat_tugas(tanggal_surat);',
    'CREATE INDEX IF NOT EXISTS idx_companies_status ON companies(status);'
  ];
  for (const idxSql of indexStatements) {
    try {
      sqlite.exec(idxSql);
    } catch (idxErr) {
      console.warn('[DATABASE] Index creation warning:', idxErr.message);
    }
  }

  // Tabel Memo & Agenda Kalender HRD
  db.run(`
    CREATE TABLE IF NOT EXISTS hr_memos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tanggal TEXT NOT NULL,
      waktu TEXT DEFAULT '09:00',
      kategori TEXT DEFAULT 'Interview',
      judul TEXT NOT NULL,
      catatan TEXT DEFAULT '',
      pic TEXT DEFAULT 'Tim HRD',
      selesai INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => {
    if (!err) {
      try {
        sqlite.exec('ALTER TABLE hr_memos ADD COLUMN created_by_id INTEGER DEFAULT NULL;');
      } catch (e) {}
      try {
        sqlite.exec('CREATE INDEX IF NOT EXISTS idx_hr_memos_tanggal ON hr_memos(tanggal);');
      } catch (e) {}
      db.get('SELECT COUNT(*) as count FROM hr_memos', [], (cntErr, row) => {
        if (!cntErr && row && row.count === 0) {
          const initialMemos = [
            ['2026-10-24', '10:00', 'Interview', 'Interview User Head Barista — Budi Santoso', 'Evaluasi praktik kalibrasi espresso & latte art bersama SPV Bar di KOV Koffie Sula.', 'Admin HR', 0],
            ['2026-10-24', '14:00', 'Memo HRD', 'Verifikasi Berkas & Referensi Kerja Siti Rahma', 'Hubungi HR tempat kerja sebelumnya untuk konfirmasi masa kerja & kedisiplinan.', 'Admin HR', 0],
            ['2026-10-26', '09:30', 'Onboarding', 'Orientasi Karyawan Baru Batch Oktober', 'Pembagian seragam kerja, briefing SOP grooming, dan penandatanganan PKWT.', 'People & Culture', 0],
            ['2026-10-28', '15:00', 'Deadline', 'Batas Akhir Rekap Evaluasi Probation Outlet Rinjani', 'Kumpulkan form penilaian 3 bulan pertama dari Store Manager Rinjani.', 'Admin HR', 1]
          ];
          try {
            const stmt = sqlite.prepare('INSERT INTO hr_memos (tanggal, waktu, kategori, judul, catatan, pic, selesai) VALUES (?, ?, ?, ?, ?, ?, ?)');
            for (const m of initialMemos) stmt.run(...m);
          } catch (e) {}
        }
      });
    }
  });

  // Tabel Mesin Absensi Outlet (Hikvision & ZKTeco)
  db.run(`
    CREATE TABLE IF NOT EXISTS attendance_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nama_outlet TEXT NOT NULL,
      nama_alat TEXT NOT NULL,
      merk TEXT NOT NULL,
      tipe TEXT DEFAULT '',
      connector_code TEXT DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT 'connector',
      port INTEGER NOT NULL DEFAULT 4370,
      username TEXT DEFAULT 'admin',
      password_enc TEXT DEFAULT '',
      comm_key INTEGER DEFAULT 0,
      status_koneksi TEXT DEFAULT 'Belum Diuji',
      last_sync_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, () => {
    try { sqlite.exec("ALTER TABLE attendance_devices ADD COLUMN tipe TEXT DEFAULT '';"); } catch (e) {}
    try { sqlite.exec("ALTER TABLE attendance_devices ADD COLUMN connector_code TEXT DEFAULT '';"); } catch (e) {}
    // Backfill: device lama tanpa connector_code digenerate otomatis (dipakai sbg kredensial push).
    try { sqlite.exec("UPDATE attendance_devices SET connector_code = lower(hex(randomblob(16))) WHERE connector_code IS NULL OR connector_code = '';"); } catch (e) {}
  });

  // Tabel Log Absensi Karyawan dari Mesin Outlet
  db.run(`
    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id INTEGER NOT NULL,
      nama_outlet TEXT DEFAULT '',
      merk TEXT DEFAULT '',
      employee_no TEXT NOT NULL,
      nama_karyawan TEXT DEFAULT '',
      waktu_absen TEXT NOT NULL,
      status_absen TEXT DEFAULT 'Check-In',
      verify_mode TEXT DEFAULT 'Fingerprint',
      raw_payload TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(device_id, employee_no, waktu_absen)
    )
  `, (attErr) => {
    if (!attErr) {
      try {
        sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_logs_waktu ON attendance_logs(waktu_absen);');
        sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_logs_outlet ON attendance_logs(nama_outlet);');
        sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_logs_emp ON attendance_logs(employee_no);');
      } catch (e) {}
    }
  });

  // Tabel Relasi Karyawan Mesin Absen <-> Nama Resmi & Divisi
  db.run(`
    CREATE TABLE IF NOT EXISTS attendance_employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nama_outlet TEXT NOT NULL DEFAULT '',
      employee_no TEXT NOT NULL,
      raw_name TEXT DEFAULT '',
      nama_resmi TEXT NOT NULL,
      divisi TEXT NOT NULL DEFAULT 'Operasional',
      jabatan TEXT DEFAULT '',
      email TEXT DEFAULT '',
      nik TEXT DEFAULT '',
      jenis_kelamin TEXT DEFAULT '',
      lama_bekerja TEXT DEFAULT '',
      bank TEXT DEFAULT '',
      no_rekening TEXT DEFAULT '',
      nama_rekening TEXT DEFAULT '',
      bpjs_kesehatan TEXT DEFAULT '',
      bpjs_tk TEXT DEFAULT '',
      attendapp_id INTEGER DEFAULT NULL,
      company_id INTEGER DEFAULT NULL,
      hired_date TEXT DEFAULT '',
      address TEXT DEFAULT '',
      no_hp TEXT DEFAULT '',
      tanggal_lahir TEXT DEFAULT '',
      tgl_gajian INTEGER DEFAULT 25,
      candidate_id INTEGER DEFAULT NULL,
      profile_updated_at DATETIME DEFAULT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, () => {
    const empMigrations = [
      `ALTER TABLE attendance_employees ADD COLUMN email TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN nik TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN jenis_kelamin TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN lama_bekerja TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN bank TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN no_rekening TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN nama_rekening TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN bpjs_kesehatan TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN bpjs_tk TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN attendapp_id INTEGER DEFAULT NULL`,
      `ALTER TABLE attendance_employees ADD COLUMN company_id INTEGER DEFAULT NULL`,
      `ALTER TABLE attendance_employees ADD COLUMN hired_date TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN address TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN no_hp TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN tanggal_lahir TEXT DEFAULT ''`,
      `ALTER TABLE attendance_employees ADD COLUMN tgl_gajian INTEGER DEFAULT 25`,
      `ALTER TABLE attendance_employees ADD COLUMN profile_updated_at DATETIME DEFAULT NULL`,
      `ALTER TABLE attendance_employees ADD COLUMN is_resigned INTEGER DEFAULT 0`,
      `ALTER TABLE attendance_employees ADD COLUMN termination_date TEXT DEFAULT ''`,
      `ALTER TABLE attendance_devices ADD COLUMN company_id INTEGER DEFAULT NULL`,
      `ALTER TABLE attendance_logs ADD COLUMN employee_id INTEGER DEFAULT NULL`,
      `ALTER TABLE attendance_logs ADD COLUMN company_id INTEGER DEFAULT NULL`
    ];
    for (const sql of empMigrations) {
      try { sqlite.exec(sql); } catch (e) {}
    }
    // Remove legacy UNIQUE(nama_outlet, employee_no) constraint because AttendApp resets employee IDs per division
    try {
      const schemaRow = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attendance_employees'").get();
      if (schemaRow && /UNIQUE\s*\(\s*nama_outlet\s*,\s*employee_no\s*\)/i.test(schemaRow.sql || '')) {
        sqlite.exec('PRAGMA foreign_keys = OFF;');
        sqlite.exec('BEGIN IMMEDIATE;');
        try {
          sqlite.exec(`
            CREATE TABLE attendance_employees_v2 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              nama_outlet TEXT NOT NULL DEFAULT '',
              employee_no TEXT NOT NULL,
              raw_name TEXT DEFAULT '',
              nama_resmi TEXT NOT NULL,
              divisi TEXT NOT NULL DEFAULT 'Operasional',
              jabatan TEXT DEFAULT '',
              email TEXT DEFAULT '',
              nik TEXT DEFAULT '',
              jenis_kelamin TEXT DEFAULT '',
              lama_bekerja TEXT DEFAULT '',
              bank TEXT DEFAULT '',
              no_rekening TEXT DEFAULT '',
              nama_rekening TEXT DEFAULT '',
              bpjs_kesehatan TEXT DEFAULT '',
              bpjs_tk TEXT DEFAULT '',
              attendapp_id INTEGER DEFAULT NULL,
              company_id INTEGER DEFAULT NULL,
              hired_date TEXT DEFAULT '',
              address TEXT DEFAULT '',
              no_hp TEXT DEFAULT '',
              tanggal_lahir TEXT DEFAULT '',
              tgl_gajian INTEGER DEFAULT 25,
              candidate_id INTEGER DEFAULT NULL,
              profile_updated_at DATETIME DEFAULT NULL,
              updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            INSERT INTO attendance_employees_v2 (
              id, nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan,
              email, nik, jenis_kelamin, lama_bekerja, bank, no_rekening, nama_rekening,
              bpjs_kesehatan, bpjs_tk, attendapp_id, company_id, hired_date, address,
              no_hp, tanggal_lahir, tgl_gajian, candidate_id, profile_updated_at, updated_at
            )
            SELECT id, nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan,
              email, nik, jenis_kelamin, lama_bekerja, bank, no_rekening, nama_rekening,
              bpjs_kesehatan, bpjs_tk, attendapp_id, company_id, hired_date, address,
              no_hp, tanggal_lahir, tgl_gajian, candidate_id, profile_updated_at, updated_at
            FROM attendance_employees;
            DROP TABLE attendance_employees;
            ALTER TABLE attendance_employees_v2 RENAME TO attendance_employees;
          `);
          sqlite.exec('COMMIT;');
        } catch (migErr) {
          try { sqlite.exec('ROLLBACK;'); } catch {}
          throw migErr;
        } finally {
          sqlite.exec('PRAGMA foreign_keys = ON;');
        }
      }
    } catch (e) {
      console.warn('[DATABASE] attendance_employees migration note:', e.message);
    }
    // Deduplicate any stale rows sharing the same attendapp_id (e.g. 'KOV Group' fallback rows)
    try {
      const dupIds = sqlite.prepare(
        'SELECT attendapp_id FROM attendance_employees WHERE attendapp_id IS NOT NULL GROUP BY attendapp_id HAVING COUNT(*) > 1'
      ).all();
      for (const { attendapp_id: aid } of dupIds) {
        const rows = sqlite.prepare(
          `SELECT id, nama_outlet, profile_updated_at FROM attendance_employees
           WHERE attendapp_id = ?
           ORDER BY (CASE WHEN LOWER(nama_outlet) = 'kov group' THEN 1 ELSE 0 END) ASC,
                    (CASE WHEN profile_updated_at IS NOT NULL THEN 0 ELSE 1 END) ASC,
                    id ASC`
        ).all(aid);
        const keep = rows[0];
        if (!keep) continue;
        for (const dup of rows.slice(1)) {
          try { sqlite.prepare('UPDATE users SET employee_id = ? WHERE employee_id = ?').run(keep.id, dup.id); } catch {}
          try { sqlite.prepare('UPDATE attendance_logs SET employee_id = ? WHERE employee_id = ?').run(keep.id, dup.id); } catch {}
          try { sqlite.prepare('UPDATE selfie_attendance_logs SET employee_id = ? WHERE employee_id = ?').run(keep.id, dup.id); } catch {}
          try { sqlite.prepare('UPDATE employee_schedules SET employee_id = ? WHERE employee_id = ?').run(keep.id, dup.id); } catch {}
          sqlite.prepare('DELETE FROM attendance_employees WHERE id = ?').run(dup.id);
        }
      }
    } catch (e) {}
    try {
      sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_emp_company ON attendance_employees(company_id);');
      sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_emp_no ON attendance_employees(employee_no);');
      sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_emp_outlet_no ON attendance_employees(nama_outlet, employee_no);');
      sqlite.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_att_emp_attendapp_id ON attendance_employees(attendapp_id) WHERE attendapp_id IS NOT NULL;');
      sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_logs_emp_id ON attendance_logs(employee_id);');
      sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_logs_comp_id ON attendance_logs(company_id);');
    } catch (e) {}
  });

  // Peta PIN Perangkat (Hardware Device PIN -> attendance_employees.id) agar PIN mesin tidak tertukar dengan ID karyawan
  db.run(`
    CREATE TABLE IF NOT EXISTS attendance_device_pins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id INTEGER NOT NULL,
      device_pin TEXT NOT NULL,
      employee_id INTEGER NOT NULL,
      source TEXT DEFAULT 'auto',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(device_id, device_pin)
    )
  `, () => {
    try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_dev_pins_emp ON attendance_device_pins(employee_id);'); } catch (e) {}
  });

  // Snapshot seluruh modul sinkronisasi realtime dari AttendApp (attd.kovcc.web.id)
  db.run(`
    CREATE TABLE IF NOT EXISTS attendapp_snapshots (
      module_key TEXT PRIMARY KEY,
      source_path TEXT NOT NULL,
      row_count INTEGER DEFAULT 0,
      headers_json TEXT DEFAULT '[]',
      rows_json TEXT DEFAULT '[]',
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS attendapp_sync_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trigger_type TEXT DEFAULT 'auto',
      status TEXT NOT NULL,
      summary TEXT DEFAULT '',
      error TEXT DEFAULT '',
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Master Jam Kerja (Working Hours) dari AttendApp
  db.run(`
    CREATE TABLE IF NOT EXISTS working_hours (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nama_jadwal TEXT NOT NULL,
      kode TEXT DEFAULT '',
      jam_masuk TEXT NOT NULL,
      jam_pulang TEXT NOT NULL,
      scope_level TEXT DEFAULT '',
      terkait_dengan TEXT DEFAULT '',
      nama_outlet TEXT DEFAULT '',
      company_id INTEGER DEFAULT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(nama_jadwal, kode, jam_masuk, jam_pulang, terkait_dengan)
    )
  `);

  // Jadwal Mingguan Karyawan terstruktur + relasi ke attendance_employees & companies
  db.run(`
    CREATE TABLE IF NOT EXISTS employee_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER DEFAULT NULL,
      employee_name_raw TEXT UNIQUE NOT NULL,
      nama_outlet TEXT DEFAULT '',
      company_id INTEGER DEFAULT NULL,
      periode_label TEXT DEFAULT '',
      senin TEXT DEFAULT '-',
      selasa TEXT DEFAULT '-',
      rabu TEXT DEFAULT '-',
      kamis TEXT DEFAULT '-',
      jumat TEXT DEFAULT '-',
      sabtu TEXT DEFAULT '-',
      minggu TEXT DEFAULT '-',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Pengajuan Ijin & Ijin Terlambat Karyawan (wajib foto dokumen pendukung + relasi ke karyawan/outlet/reviewer)
  db.run(`
    CREATE TABLE IF NOT EXISTS attendance_permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT NULL,
      employee_id INTEGER DEFAULT NULL,
      employee_no TEXT DEFAULT '',
      nama_karyawan TEXT NOT NULL,
      nama_outlet TEXT DEFAULT '',
      company_id INTEGER DEFAULT NULL,
      divisi TEXT DEFAULT '',
      jenis_ijin TEXT NOT NULL,
      tanggal_mulai TEXT NOT NULL,
      tanggal_selesai TEXT NOT NULL,
      jam_perkiraan TEXT DEFAULT '',
      alasan TEXT NOT NULL,
      dokumen_foto TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending',
      approved_keterangan TEXT DEFAULT '',
      catatan_reviewer TEXT DEFAULT '',
      reviewed_by_id INTEGER DEFAULT NULL,
      reviewed_by_nama TEXT DEFAULT '',
      reviewed_by_role TEXT DEFAULT '',
      reviewed_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `, () => {
    try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_perm_dates ON attendance_permissions(tanggal_mulai, tanggal_selesai);'); } catch (e) {}
    try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_perm_emp ON attendance_permissions(employee_id);'); } catch (e) {}
    try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_perm_status ON attendance_permissions(status);'); } catch (e) {}
    try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_perm_outlet ON attendance_permissions(nama_outlet);'); } catch (e) {}
  });

  // Override Keterangan Rekap Absen Harian (khusus HRD, Manager, atau Superadmin)
  db.run(`
    CREATE TABLE IF NOT EXISTS attendance_recap_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identity_key TEXT NOT NULL,
      tanggal TEXT NOT NULL,
      employee_id INTEGER DEFAULT NULL,
      employee_no TEXT DEFAULT '',
      nama_outlet TEXT DEFAULT '',
      divisi TEXT DEFAULT '',
      keterangan TEXT NOT NULL,
      catatan TEXT DEFAULT '',
      permission_id INTEGER DEFAULT NULL,
      updated_by_id INTEGER DEFAULT NULL,
      updated_by_nama TEXT DEFAULT '',
      updated_by_role TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(identity_key, tanggal)
    )
  `, () => {
    try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_ov_date ON attendance_recap_overrides(tanggal);'); } catch (e) {}
    try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_att_ov_emp ON attendance_recap_overrides(employee_id);'); } catch (e) {}
  });
});

// Expose raw handle for the SQLite session store (services/sqliteSessionStore.js).
db.sqlite = sqlite;
db.dbPath = dbPath;

module.exports = db;
