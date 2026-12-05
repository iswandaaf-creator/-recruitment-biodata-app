/**
 * Central Attendance Sync Script (Hikvision ISAPI & ZKTeco TCP)
 * Usage: node scripts/sync-attendance.js
 * Dapat dijadwalkan di Windows Task Scheduler / Cron tiap 15 menit
 * untuk outlet yang terhubung via VPN / Tailscale / Port Forwarding.
 */
if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(); } catch (e) {}
}

const db = require('../db');
const { pullDeviceLogs } = require('../services/attendanceDeviceService');

async function main() {
  console.log('[ATTENDANCE SYNC] Memulai sinkronisasi mesin absensi outlet...');
  const devices = await new Promise((resolve, reject) => {
    db.all('SELECT * FROM attendance_devices ORDER BY id ASC', [], (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });

  if (devices.length === 0) {
    console.log('[ATTENDANCE SYNC] Belum ada mesin terdaftar di tabel attendance_devices.');
    process.exit(0);
  }

  let totalInserted = 0;
  for (const dev of devices) {
    console.log(`-> Menghubungi [${dev.merk}] ${dev.nama_outlet} (${dev.ip_address}:${dev.port})...`);
    try {
      const logs = await pullDeviceLogs(dev);
      let inserted = 0;
      for (const log of logs) {
        await new Promise((resolve) => {
          db.run(
            `INSERT OR IGNORE INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [dev.id, dev.nama_outlet, dev.merk, log.employee_no, log.nama_karyawan || '', log.waktu_absen, log.status_absen || 'Check-In', log.verify_mode || 'Fingerprint'],
            function (insErr) {
              if (!insErr && this && this.changes > 0) inserted++;
              resolve();
            }
          );
        });
      }
      totalInserted += inserted;
      await new Promise((resolve) => {
        db.run(
          `UPDATE attendance_devices SET status_koneksi = 'Online', last_sync_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [dev.id],
          () => resolve()
        );
      });
      console.log(`   ✔ Sukses: ${logs.length} log ditarik, ${inserted} log baru disimpan.`);
    } catch (err) {
      await new Promise((resolve) => {
        db.run(`UPDATE attendance_devices SET status_koneksi = 'Offline' WHERE id = ?`, [dev.id], () => resolve());
      });
      console.error(`   ✘ Gagal [${dev.nama_outlet}]: ${err.message}`);
    }
  }

  console.log(`[ATTENDANCE SYNC] Selesai. Total log baru tersimpan: ${totalInserted}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[ATTENDANCE SYNC] Fatal error:', err);
  process.exit(1);
});
