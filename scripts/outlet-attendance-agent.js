/**
 * Outlet Local LAN Attendance Agent (Untuk Outlet Tanpa IP Publik / VPN)
 * Jalankan di PC Kasir / Admin di dalam jaringan WiFi/LAN outlet:
 *
 * Contoh penggunaan:
 *   set PORTAL_URL=https://internal.kovgroups.com
 *   set ATTENDANCE_PUSH_KEY=isi_token_rahasia_anda
 *   set OUTLET_NAME=KOV Heritage Kota Lama
 *   set DEVICE_MERK=ZKTeco
 *   set DEVICE_IP=192.168.1.201
 *   set DEVICE_PORT=4370
 *   node scripts/outlet-attendance-agent.js
 */
const http = require('http');
const https = require('https');
const { pullDeviceLogs } = require('../services/attendanceDeviceService');

const PORTAL_URL = (process.env.PORTAL_URL || 'http://localhost:3000').replace(/\/+$/, '');
const PUSH_KEY = process.env.ATTENDANCE_PUSH_KEY || '';
const DEVICE = {
  id: Number(process.env.DEVICE_ID || 1),
  nama_outlet: process.env.OUTLET_NAME || 'Outlet Lokal',
  merk: process.env.DEVICE_MERK || 'ZKTeco',
  ip_address: process.env.DEVICE_IP || '192.168.1.201',
  port: Number(process.env.DEVICE_PORT || (String(process.env.DEVICE_MERK || '').toLowerCase().includes('hikvision') ? 80 : 4370)),
  username: process.env.DEVICE_USER || 'admin',
  password_enc: process.env.DEVICE_PASS || '',
  comm_key: Number(process.env.DEVICE_COMM_KEY || 0)
};

function postJson(urlStr, payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const body = JSON.stringify(payload);
    const client = u.protocol === 'https:' ? https : http;
    const req = client.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...headers
      },
      timeout: 15000
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function run() {
  console.log(`[OUTLET AGENT] Menarik data dari [${DEVICE.merk}] ${DEVICE.ip_address}:${DEVICE.port} (${DEVICE.nama_outlet})...`);
  const logs = await pullDeviceLogs(DEVICE);
  console.log(`[OUTLET AGENT] Berhasil menarik ${logs.length} log. Mengirim ke ${PORTAL_URL}...`);

  const res = await postJson(
    `${PORTAL_URL}/api/absensi/push`,
    {
      device_id: DEVICE.id,
      nama_outlet: DEVICE.nama_outlet,
      merk: DEVICE.merk,
      ip_address: DEVICE.ip_address,
      logs
    },
    { 'X-Attendance-Key': PUSH_KEY }
  );
  console.log(`[OUTLET AGENT] Respons Portal (${res.status}):`, res.body);
}

run().catch((err) => {
  console.error('[OUTLET AGENT] Error:', err.message);
  process.exit(1);
});
