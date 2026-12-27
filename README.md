# KOV Management Portal (`recruitment-biodata-app`)

Portal manajemen internal berbasis Node.js, Express, EJS, dan SQLite (WAL mode) untuk pengelolaan rekrutmen kandidat, operasional outlet, pengadaan barang, keuangan IT, serta sinkronisasi absensi mesin outlet.

## Fitur Utama

- **Rekrutmen & Biodata Pelamar (`/`, `/admin`, `/reviewer`)** — Formulir publik bertanda tangan digital berbasis invite token, direktori pelamar, review per divisi, serta export PDF & Excel.
- **Berita Acara Pengajuan Barang (`/pengajuan-barang`, `/admin/operasional`)** — Form pengajuan barang outlet, persetujuan, dan export BA PDF/Excel.
- **Surat Tugas & Perjalanan Dinas (`/surat-tugas`, `/admin/operasional/surat-tugas`)** — Pengajuan surat tugas, realisasi LPJ dengan format tanggal `dd/mm/yyyy`, serta cetak PDF/Excel.
- **Purchase Order (`/admin/operasional/po`)** — Pembuatan PO, tanda tangan digital, dan sinkronisasi otomatis ke rekap pengeluaran IT.
- **Rekap Pengeluaran IT (`/admin/it`)** — Pencatatan belanja IT, penyimpanan invoice privat (`storage/invoices`), OCR (`tesseract.js`) & pemindaian invoice opsional via Gemini API, serta export PDF/Excel.
- **Absensi Outlet (`/admin/absensi`)** — Dukungan tarik data maupun push listener dari mesin ZKTeco (ADMS `/iclock/cdata`), Hikvision (ISAPI), dan agen LAN outlet (`scripts/outlet-attendance-agent.js`).
- **Manajemen Perusahaan & Pengguna (`/admin/companies`, `/admin/users`, `/health`)** — RBAC multi-role (`superadmin`, `admin`, `operasional`, `it`, `user`), proteksi CSRF, rate limiting, dan endpoint health check.

## Prasyarat

- **Node.js >= 22** (menggunakan modul bawaan `node:sqlite`)
- **npm**
- Chromium / Edge / Chrome lokal (atau `PUPPETEER_EXECUTABLE_PATH` di Linux/Docker) untuk export PDF via Puppeteer

## Instalasi & Menjalankan Secara Lokal

1. Salin berkas template environment:
   ```bash
   cp .env.example .env
   ```
   Sesuaikan nilai di `.env` (terutama `SESSION_SECRET` dan `INITIAL_ADMIN_PASSWORD` sebelum pertama kali dijalankan).

2. Pasang dependensi:
   ```bash
   npm install
   ```

3. (Opsional) Build ulang CSS Tailwind:
   ```bash
   npm run build:css
   ```

4. Jalankan server:
   ```bash
   npm start
   ```
   Server berjalan di `http://localhost:3000` (atau sesuai `PORT` pada `.env`).
   - Login Admin: `http://localhost:3000/admin/login`
   - Health Check: `http://localhost:3000/health`

> **Akun Pertama:** Jika tabel `users` masih kosong saat startup pertama, aplikasi otomatis membuat user `admin` (`superadmin`) dengan password dari `INITIAL_ADMIN_PASSWORD` atau password acak yang dicetak sekali di log startup. Segera ubah password setelah login pertama.

## Variabel Environment

Lihat [.env.example](.env.example) untuk daftar lengkap variabel:

| Variabel | Keterangan |
|---|---|
| `PORT` | Port HTTP server (default `3000`) |
| `NODE_ENV` | `development` / `production` / `test` |
| `DATA_DIR` | Direktori penyimpanan SQLite (opsional, default `./db`) |
| `SESSION_SECRET` | Secret signing session Express (wajib diisi saat `NODE_ENV=production`) |
| `ENCRYPTION_KEY` | Kunci enkripsi AES-256-GCM untuk password mesin/API key di DB (opsional, fallback `SESSION_SECRET`) |
| `INITIAL_ADMIN_PASSWORD` | Password awal `admin` saat tabel `users` masih kosong |
| `ALLOWED_ORIGINS` | Daftar origin CORS yang diizinkan (dipisahkan koma) |
| `COOKIE_SECURE` | `auto`, `true`, atau `false` |
| `ATTENDANCE_PUSH_KEY` | Token header `X-Attendance-Key` untuk endpoint push absensi |
| `DEVICE_HOST_ALLOWLIST` | Allowlist host/domain mesin absensi untuk proteksi SSRF (opsional) |
| `GEMINI_API_KEY` | API key Gemini untuk pemindaian invoice otomatis (opsional) |
| `PUPPETEER_EXECUTABLE_PATH` | Path binary Chromium/Chrome kustom untuk Puppeteer (opsional) |

## Pengujian & Utilitas

- Unit test bawaan Node (`node --test`):
  ```bash
  npm test
  ```
- Backup atomik SQLite:
  ```bash
  npm run backup
  ```
- Cek kesehatan endpoint lokal:
  ```bash
  npm run verify:health
  ```

## Deployment (PM2 / Docker)

- **PM2:** Konfigurasi tersedia di [ecosystem.config.js](ecosystem.config.js) (`pm2 start ecosystem.config.js`).
- **Docker:** Konfigurasi tersedia di [Dockerfile](Dockerfile) dan [.dockerignore](.dockerignore).
  ```bash
  docker build -t kov-portal .
  docker run -p 3000:3000 --env-file .env \
    -v kov_db:/app/db \
    -v kov_storage:/app/storage \
    -v kov_uploads:/app/public/uploads \
    kov-portal
  ```
