# Dokumentasi Arsitektur Foot Worker, Alur Data & Matriks Role Internal KOV

> **Dokumen Pendamping Interaktif:** Buka [KOV_FOOT_WORKER_INTERACTIVE.html](./KOV_FOOT_WORKER_INTERACTIVE.html) di browser desktop, iPad, atau tablet untuk menjelajahi diagram SVG alur data yang dapat diklik serta simulasi visual dashboard per role.

---

## 1. Alur Data End-to-End Pekerja Lapangan (Foot Worker)

Seluruh operasional lapangan (*foot worker* di outlet KOV Koffie & WHIMS maupun tim HRD, Operasional, Engineer, dan IT) terhubung dalam satu basis data SQLite dengan validasi role di sisi server:

1. **Presensi Selfie & GPS Live (`kov-absen-mobile` -> `/api/mobile/absen-selfie/submit`)**
   - Aplikasi memantau koordinat GPS terus-menerus (*watchPosition*), mencocokkan radius titik outlet pada daftar geofence `companies` / `getKovWhimsOutletsGeo()`, dan menyematkan watermark waktu WIB + koordinat di foto (`ViewShot`).
   - Tersimpan di `selfie_attendance_logs` (`validation_status` awal `'Pending'`, menyimpan `within_radius`, `distance_m`, `latitude`, `longitude`).
   - Akun dengan `can_edit_selfie = 0` tidak dapat mengedit outlet, lokasi, maupun jam secara manual.

2. **Mesin Absen Outlet (`ZKTeco ADMS / Hikvision ISAPI`)**
   - Direct push mesin ZKTeco masuk melalui `GET/POST /iclock/cdata` dan `GET /iclock/getrequest`, sedangkan Hikvision melalui `/api/absensi/hikvision/push/:slug` serta tombol sinkronisasi manual `/api/absensi/sync-all`.
   - Tap mentah disimpan pada `attendance_logs` dan ditautkan dengan profil karyawan via `attendance_employees` & `attendance_device_pins`.

3. **Pengajuan Ijin & Terlambat + Foto Wajib (`/api/mobile/absensi/izin`, `/api/absensi/izin`)**
   - Mendukung 4 jenis ijin: `Sakit` (surat dokter), `Terlambat` (disertai estimasi jam tiba), `Acara Keluarga`, dan `Keperluan Lain`.
   - Wajib melampirkan foto dokumen pendukung (`attendance_permissions`), baik lewat kamera langsung maupun galeri.
   - Ketika disetujui oleh role berwenang (`Disetujui`), keterangan hari bersangkutan otomatis tersinkronisasi pada Rekap Absensi Otomatis.

4. **Mesin Rekap Otomatis, Validasi & Override (`services/attendanceLeaveService.js`)**
   - Memadukan jadwal shift (`working_hours`, `employee_schedules`), tap mesin (`attendance_logs`), absen selfie (`selfie_attendance_logs`), status ijin (`attendance_permissions`), dan koreksi manual (`attendance_recap_overrides`).
   - Mendukung shift lintas hari (`+1` hari check-out), hitung menit terlambat, filter harian/mingguan/bulanan/per outlet/per divisi/per karyawan, real-time SSE `/api/absensi/stream`, serta ekspor Excel (`/api/absensi/export/excel`) dan PDF (`/api/absensi/export/pdf`).
   - Validasi selfie luar radius (`Valid` / `Ditolak`) memanggil `/api/mobile/hr/absensi/selfie/:id/validate` atau `/api/absensi/selfie/:id/validate`.

5. **Open Ticket & Job Order (`/api/mobile/tickets/*`, `/admin/tickets`)**
   - Pembuka ticket melampirkan foto kerusakan awal wajib (`storage/tickets/`).
   - Ticket target `IT` otomatis terarah ke user `it`. Ticket target `Engineer` diatur oleh `TICKET_MANAGER_ROLES` ke teknisi secara manual atau mode otomatis (*Engineer Active*).
   - Teknisi (`engineer` / `it`) menekan `Kerjakan` (`On Process`) dan wajib melampirkan `foto_penyelesaian` sebelum menutup ticket (`Closed`).

6. **Profil Karyawan Core (`attendance_employees` <-> `users`)**
   - Pembaruan No. HP, Email, Tanggal Lahir, NIK, Bank/Rekening, dan Alamat melalui `/api/mobile/profile/update` atau `/api/karyawan/profile/update` langsung memperbarui record HR Core di `/admin/karyawan` serta status `core_complete` pada HR Hub.

7. **Notifikasi Multi-Channel (`services/pushNotificationService.js`)**
   - Android menggunakan FCM (`mobile_push_tokens`), browser/iOS Safari PWA menggunakan VAPID Web Push (`web_push_subscriptions`), dan web admin menerima pembaruan instan melalui SSE (`/api/absensi/stream`). Status kirim dicatat pada `push_delivery_logs`.

---

## 2. Aturan Hak Akses Kunci

| Mekanisme / Aturan | Role yang Diizinkan | Sumber Verifikasi |
| --- | --- | --- |
| **Otoritas Keterangan Rekap & Validasi Selfie (`canManageAttendanceRemarks`)** | `superadmin`, `hr`, `admin`, `manager`, `manager_me`, `general_manager`, `admin_lv2` | `middleware/auth.js` (`ATTENDANCE_REMARK_MANAGER_ROLES`) |
| **Akses HR Hub Native App (`HR_ACCESS_ROLES`)** | `superadmin`, `admin`, `hr`, `admin_lv2`, `manager`, `manager_me`, `general_manager` | `services/mobileHrService.js` |
| **Approval / Penolakan Akun Baru (`requireAccountApprover`)** | `superadmin`, `admin_lv2` | `middleware/auth.js`, `routes/users.js`, `services/mobileHrService.js` |
| **Kebijakan Selfie Global (`/api/absen-selfie/settings`)** | `superadmin` (eksak) | `middleware/auth.js` (`requireExactSuperAdmin`) |
| **Melihat Layar Web Alat & Data Absen (`/admin/absensi`)** | `superadmin`, `admin`, `hr`, `manager`, `manager_me`, `general_manager`, `admin_lv2`, `operasional`, `admin_operasional`, `it` | `server.js` (`requireAttendanceAuth`) |
| **Pembuka Ticket (`TICKET_OPENER_ROLES`)** | `superadmin`, `admin_lv2`, `manager_me`, `general_manager`, `operasional`, `admin_operasional`, `head`, `leader`, `hr`, `admin`, `fat` (+ cek judul `Head/Leader/SPV/Ops/HR/FAT`) | `services/ticketService.js` |
| **Manager Penugasan JO (`TICKET_MANAGER_ROLES`)** | `superadmin`, `admin_lv2`, `manager_me`, `general_manager`, `operasional`, `admin_operasional` | `services/ticketService.js` |
| **Eksekutor JO (`TICKET_HANDLER_ROLES`)** | `engineer`, `it` | `services/ticketService.js` |
| **Batas Ketat Akun IT** | Maksimal **1 akun** dengan `role = 'it'` di seluruh sistem | `routes/users.js` |

---

## 3. Ringkasan 16 Role & Dashboard

| Role | Home Web (`ROLE_HOME`) | Tab Native App | Ringkasan Visual & Kewenangan |
| --- | --- | --- | --- |
| `superadmin` | `/admin` | `Absen`, `Riwayat`, `HR`, `Ticket`, `Akun` | Akses seluruh modul Web & Native, aturan selfie, kelola outlet, hapus akun/PO, ACC akun. |
| `admin_lv2` | `/admin` | `Absen`, `Riwayat`, `HR`, `Ticket`, `Akun` | ACC/Tolak akun, HR Hub, validasi selfie, override rekap, atur JO Engineer, akses absensi web. |
| `hr` | `/admin` | `Absen`, `Riwayat`, `HR`, `Ticket`, `Akun` | Rekrutmen kandidat, data & jadwal karyawan, ACC ijin, validasi selfie, override rekap, buat memo & ajukan akun. |
| `admin` | `/admin` | `Absen`, `Riwayat`, `HR`, `Ticket`, `Akun` | Hak manajemen HR, rekrutmen, jadwal karyawan, absensi, ACC ijin/remark, dan buka ticket. |
| `manager` | `/admin/absensi` | `Absen`, `Riwayat`, `HR`, (`Ticket` jika jabatan cocok), `Akun` | Monitor kehadiran tim di `/admin/absensi` & HR Hub, ACC ijin, validasi selfie, override keterangan. |
| `general_manager` | `/admin/tickets` | `Absen`, `Riwayat`, `HR`, `Ticket`, `Akun` | Gabungan HR Hub/validasi absensi dan Service Desk (buka ticket & atur JO Engineer). |
| `manager_me` | `/admin/tickets` | `Absen`, `Riwayat`, `HR`, `Ticket`, `Akun` | Koordinator Engineering: buka & atur JO Engineer + HR Hub/validasi ijin & absensi. |
| `operasional` | `/admin/operasional` | `Absen`, `Ijin`, `Riwayat`, `Ticket`, `Akun` | Berita Acara, PO, Surat Tugas, LPJ, CCTV, lihat rekap absensi, buka & atur JO Engineer. |
| `admin_operasional` | `/admin/operasional` | `Absen`, `Ijin`, `Riwayat`, `Ticket`, `Akun` | Administrasi BA/PO/ST/LPJ, CCTV, lihat rekap absensi, buka & atur JO Engineer. |
| `head` | `/admin/tickets` | `Absen`, `Ijin`, `Riwayat`, `Ticket`, `Akun` | Buka ticket gangguan outlet, presensi selfie, ijin + foto bukti. |
| `leader` | `/admin/tickets` | `Absen`, `Ijin`, `Riwayat`, `Ticket`, `Akun` | Buka ticket gangguan outlet, presensi selfie, ijin + foto bukti. |
| `fat` | `/admin/tickets` | `Absen`, `Ijin`, `Riwayat`, `Ticket`, `Akun` | Buka ticket perbaikan/IT, presensi selfie, ijin + foto bukti. |
| `engineer` | `/admin/tickets` | `Absen`, `Ijin`, `Riwayat`, `Ticket`, `Akun` | Kerjakan & tutup JO Engineer dengan foto penyelesaian wajib, presensi selfie, ijin. |
| `it` | `/admin/it` | `Absen`, `Ijin`, `Riwayat`, `Ticket`, `Akun` | Rekap Belanja IT, CCTV, lihat absensi web, otomatis terima & selesaikan ticket IT, edit URL Server app. |
| `karyawan` | `/karyawan` | `Absen`, `Ijin`, `Riwayat`, `Akun` | Absen selfie GPS, pengajuan ijin + foto, riwayat pribadi, dan update profil core. |
| `user` | `/reviewer` | `Absen`, `Ijin`, `Riwayat`, `Akun` | Evaluasi kandidat sesuai `reviewer_divisions`, presensi selfie, ijin pribadi. |
