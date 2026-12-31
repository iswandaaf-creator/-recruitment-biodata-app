/**
 * Attendance Device Integration Service (Hikvision ISAPI & ZKTeco TCP)
 * Zero-dependency implementation using Node.js built-in http/https/net/crypto.
 */
const http = require('http');
const https = require('https');
const net = require('net');
const crypto = require('crypto');
const { decryptSecret, assertSafeDeviceHost } = require('../utils/securityHelpers');

const DEFAULT_TIMEOUT_MS = 6000;

/**
 * Compute HTTP Digest Authorization header (RFC 2617) for Hikvision ISAPI.
 */
function buildDigestAuthHeader(method, uri, username, password, wwwAuthHeader) {
  const getParam = (key) => {
    const m = wwwAuthHeader.match(new RegExp(`${key}="([^"]+)"`, 'i'));
    return m ? m[1] : '';
  };
  const realm = getParam('realm');
  const nonce = getParam('nonce');
  const qop = getParam('qop');
  const opaque = getParam('opaque');

  const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
  const ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  const nc = '00000001';
  const cnonce = crypto.randomBytes(8).toString('hex');

  let response;
  if (qop && qop.toLowerCase().includes('auth')) {
    response = md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
  } else {
    response = md5(`${ha1}:${nonce}:${ha2}`);
  }

  let header = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}"`;
  if (qop) header += `, qop=auth, nc=${nc}, cnonce="${cnonce}"`;
  if (opaque) header += `, opaque="${opaque}"`;
  return header;
}

/**
 * Perform HTTP/HTTPS request with automatic Hikvision Digest Auth negotiation.
 */
function requestHikvisionISAPI({ host, port = 80, useHttps = false, path, method = 'GET', username = 'admin', password = '', body = null, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const client = useHttps ? https : http;
    const send = (authHeader) => {
      const headers = {
        'Accept': 'application/json, application/xml',
        'Connection': 'close'
      };
      if (body) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(body);
      }
      if (authHeader) headers['Authorization'] = authHeader;

      const req = client.request({
        hostname: host,
        port: Number(port) || (useHttps ? 443 : 80),
        path,
        method,
        headers,
        rejectUnauthorized: false,
        timeout: timeoutMs
      }, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          if (res.statusCode === 401 && !authHeader && res.headers['www-authenticate']) {
            const wwwAuth = res.headers['www-authenticate'];
            if (wwwAuth.toLowerCase().startsWith('digest')) {
              const digest = buildDigestAuthHeader(method, path, username, password, wwwAuth);
              return send(digest);
            }
            const basic = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
            return send(basic);
          }
          resolve({ statusCode: res.statusCode, body: data, headers: res.headers });
        });
      });

      req.on('timeout', () => {
        req.destroy(new Error(`Timeout menghubungi Hikvision ${host}:${port}`));
      });
      req.on('error', (err) => reject(err));
      if (body) req.write(body);
      req.end();
    };
    send(null);
  });
}

/**
 * ZKTeco TCP Packet Builder & Checksum (Standard Standalone SDK framing).
 */
const ZK_CMD_CONNECT = 1000;
const ZK_CMD_EXIT = 1001;
const ZK_CMD_ACK_OK = 2000;
const ZK_CMD_ACK_UNAUTH = 2005;
const ZK_CMD_AUTH = 1102;
const ZK_CMD_ATTLOG_RRQ = 13;
const ZK_CMD_DATA = 1501;
const ZK_CMD_PREPARE_DATA = 1500;
const ZK_CMD_FREE_DATA = 1502;

function zkChecksum(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i += 2) {
    if (i + 1 < buf.length) {
      sum += buf.readUInt16LE(i);
    } else {
      sum += buf[i];
    }
    if (sum > 0xffff) sum = (sum & 0xffff) + (sum >> 16);
  }
  return (~sum) & 0xffff;
}

function buildZkTcpPacket(command, sessionId, replyId, data = Buffer.alloc(0)) {
  const header = Buffer.alloc(8);
  header.writeUInt16LE(command, 0);
  header.writeUInt16LE(0, 2); // checksum placeholder
  header.writeUInt16LE(sessionId, 4);
  header.writeUInt16LE(replyId, 6);

  const payload = Buffer.concat([header, data]);
  payload.writeUInt16LE(zkChecksum(payload), 2);

  // TCP wrapper: 0x5050, 0x827D, length (4 bytes LE)
  const tcpPrefix = Buffer.alloc(8);
  tcpPrefix.writeUInt16LE(0x5050, 0);
  tcpPrefix.writeUInt16LE(0x827D, 2);
  tcpPrefix.writeUInt32LE(payload.length, 4);

  return Buffer.concat([tcpPrefix, payload]);
}

function makeCommKeyBuffer(key, sessionId) {
  let k = 0;
  for (let i = 0; i < 32; i++) {
    if (key & (1 << i)) k = (k << 1) | 1;
    else k = k << 1;
  }
  k += sessionId;
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(k >>> 0, 0);
  buf[0] ^= 0x5A; // 'Z'
  buf[1] ^= 0x4B; // 'K'
  buf[2] ^= 0x53; // 'S'
  buf[3] ^= 0x4F; // 'O'
  const b0 = buf.readUInt16LE(0);
  const b1 = buf.readUInt16LE(2);
  buf.writeUInt16LE(b1, 0);
  buf.writeUInt16LE(b0, 2);
  const ticks = 50;
  buf[0] ^= ticks;
  buf[1] ^= ticks;
  buf[2] = ticks;
  buf[3] ^= ticks;
  return buf;
}

function decodeZkTime(t) {
  const second = t % 60;
  t = Math.floor(t / 60);
  const minute = t % 60;
  t = Math.floor(t / 60);
  const hour = t % 24;
  t = Math.floor(t / 24);
  const day = (t % 31) + 1;
  t = Math.floor(t / 31);
  const month = (t % 12) + 1;
  t = Math.floor(t / 12);
  const year = t + 2000;
  const pad = (n) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

function mapZkVerify(code) {
  const map = { 0: 'Password', 1: 'Fingerprint', 2: 'Card', 15: 'Face' };
  return map[code] || 'Fingerprint';
}

function mapZkStatus(code) {
  const map = { 0: 'Check-In', 1: 'Check-Out', 2: 'Break-Out', 3: 'Break-In', 4: 'Overtime-In', 5: 'Overtime-Out' };
  return map[code] || 'Check-In';
}

/**
 * Low-level ZKTeco TCP session to test connection or pull attendance logs.
 */
function connectZKTecoTCP({ host, port = 4370, commKey = 0, pullLogs = false, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let buffer = Buffer.alloc(0);
    let sessionId = 0;
    let replyId = 0;
    let state = 'CONNECT';
    let expectedDataLen = 0;
    let dataBuffer = Buffer.alloc(0);
    const t0 = Date.now();

    socket.setTimeout(timeoutMs);

    const cleanup = () => {
      try { socket.destroy(); } catch (e) {}
    };

    socket.on('timeout', () => {
      cleanup();
      reject(new Error(`Timeout koneksi TCP ke ZKTeco ${host}:${port}`));
    });
    socket.on('error', (err) => {
      cleanup();
      reject(err);
    });

    socket.connect(Number(port) || 4370, host, () => {
      socket.write(buildZkTcpPacket(ZK_CMD_CONNECT, 0, replyId));
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length >= 16) {
        if (buffer.readUInt16LE(0) !== 0x5050 || buffer.readUInt16LE(2) !== 0x827D) {
          cleanup();
          return reject(new Error('Respons protokol ZKTeco tidak valid'));
        }
        const pktLen = buffer.readUInt32LE(4);
        if (buffer.length < 8 + pktLen) break;

        const pkt = buffer.subarray(8, 8 + pktLen);
        buffer = buffer.subarray(8 + pktLen);

        const cmd = pkt.readUInt16LE(0);
        sessionId = pkt.readUInt16LE(4);
        replyId = pkt.readUInt16LE(6);
        const body = pkt.subarray(8);

        if (state === 'CONNECT') {
          if (cmd === ZK_CMD_ACK_UNAUTH) {
            state = 'AUTH';
            replyId++;
            socket.write(buildZkTcpPacket(ZK_CMD_AUTH, sessionId, replyId, makeCommKeyBuffer(Number(commKey) || 0, sessionId)));
          } else if (cmd === ZK_CMD_ACK_OK) {
            if (!pullLogs) {
              socket.write(buildZkTcpPacket(ZK_CMD_EXIT, sessionId, replyId + 1));
              cleanup();
              return resolve({ online: true, latencyMs: Date.now() - t0, logs: [] });
            }
            state = 'ATTLOG';
            replyId++;
            socket.write(buildZkTcpPacket(ZK_CMD_ATTLOG_RRQ, sessionId, replyId));
          } else {
            cleanup();
            return reject(new Error(`ZKTeco menolak koneksi (cmd=${cmd})`));
          }
        } else if (state === 'AUTH') {
          if (cmd === ZK_CMD_ACK_OK) {
            if (!pullLogs) {
              socket.write(buildZkTcpPacket(ZK_CMD_EXIT, sessionId, replyId + 1));
              cleanup();
              return resolve({ online: true, latencyMs: Date.now() - t0, logs: [] });
            }
            state = 'ATTLOG';
            replyId++;
            socket.write(buildZkTcpPacket(ZK_CMD_ATTLOG_RRQ, sessionId, replyId));
          } else {
            cleanup();
            return reject(new Error('CommKey ZKTeco salah / autentikasi gagal'));
          }
        } else if (state === 'ATTLOG') {
          if (cmd === ZK_CMD_PREPARE_DATA) {
            expectedDataLen = body.length >= 4 ? body.readUInt32LE(0) : 0;
            dataBuffer = Buffer.alloc(0);
            state = 'RECV_DATA';
          } else if (cmd === ZK_CMD_DATA) {
            dataBuffer = Buffer.from(body);
            const logs = parseZkAttLogs(dataBuffer);
            socket.write(buildZkTcpPacket(ZK_CMD_EXIT, sessionId, replyId + 1));
            cleanup();
            return resolve({ online: true, latencyMs: Date.now() - t0, logs });
          } else if (cmd === ZK_CMD_ACK_OK) {
            // Empty attendance log
            socket.write(buildZkTcpPacket(ZK_CMD_EXIT, sessionId, replyId + 1));
            cleanup();
            return resolve({ online: true, latencyMs: Date.now() - t0, logs: [] });
          }
        } else if (state === 'RECV_DATA') {
          if (cmd === ZK_CMD_DATA) {
            dataBuffer = Buffer.concat([dataBuffer, body]);
            if (dataBuffer.length >= expectedDataLen) {
              const logs = parseZkAttLogs(dataBuffer);
              socket.write(buildZkTcpPacket(ZK_CMD_FREE_DATA, sessionId, replyId + 1));
              socket.write(buildZkTcpPacket(ZK_CMD_EXIT, sessionId, replyId + 2));
              cleanup();
              return resolve({ online: true, latencyMs: Date.now() - t0, logs });
            }
          }
        }
      }
    });
  });
}

function parseZkAttLogs(buf) {
  const logs = [];
  if (!buf || buf.length < 40) return logs;
  // Standard 40-byte ZKTeco attendance record (after optional 4-byte size prefix)
  let offset = (buf.length % 40 === 4) ? 4 : 0;
  while (offset + 40 <= buf.length) {
    const rec = buf.subarray(offset, offset + 40);
    const pinRaw = rec.subarray(2, 26);
    const nullIdx = pinRaw.indexOf(0);
    const employeeNo = (nullIdx >= 0 ? pinRaw.subarray(0, nullIdx) : pinRaw).toString('ascii').trim();
    const verifyCode = rec[26];
    const timeVal = rec.readUInt32LE(27);
    const statusCode = rec[31];

    if (employeeNo) {
      logs.push({
        employee_no: employeeNo,
        nama_karyawan: '',
        waktu_absen: decodeZkTime(timeVal),
        status_absen: mapZkStatus(statusCode),
        verify_mode: mapZkVerify(verifyCode)
      });
    }
    offset += 40;
  }
  return logs;
}

/**
 * Resolve host, port, TLS, and optional basePath from IP, hostname, or Ruijie NAT Traversal URL.
 */
function resolveDeviceEndpoint(device) {
  const raw = String(device.ip_address || '').trim();
  const defaultPort = Number(device.port) || ((device.merk || '').toLowerCase().includes('hik') ? 80 : 4370);
  if (/^https?:\/\//i.test(raw)) {
    const u = new URL(raw);
    if (u.username || u.password) throw new Error('URL perangkat tidak boleh mengandung kredensial.');
    const useHttps = u.protocol === 'https:';
    const port = u.port ? Number(u.port) : (Number(device.port) || (useHttps ? 443 : 80));
    const basePath = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '';
    return { host: assertSafeDeviceHost(u.hostname), port, useHttps, basePath };
  }
  return {
    host: assertSafeDeviceHost(raw),
    port: defaultPort,
    useHttps: defaultPort === 443,
    basePath: ''
  };
}

/**
 * Test connection directly to Hikvision (ISAPI) or ZKTeco (TCP 4370).
 */
async function testDeviceConnection(device) {
  const merk = (device.merk || '').toLowerCase();
  const t0 = Date.now();

  if (!device.ip_address || device.ip_address === 'connector') {
    throw new Error(`Mesin "${device.nama_alat}" memakai mode Direct Push (Connector ${device.connector_code || '-'}). Isi IP lokal mesin untuk tes koneksi langsung, atau kirim data dari outlet ke /api/absensi/connector/push.`);
  }

  const ep = resolveDeviceEndpoint(device);
  if (merk.includes('hikvision')) {
    const res = await requestHikvisionISAPI({
      host: ep.host,
      port: ep.port,
      useHttps: ep.useHttps,
      path: `${ep.basePath}/ISAPI/System/deviceInfo`,
      method: 'GET',
      username: device.username || 'admin',
      password: decryptSecret(device.password_enc || '')
    });
    if (res.statusCode >= 200 && res.statusCode < 300) {
      return { online: true, latencyMs: Date.now() - t0, detail: 'Hikvision ISAPI Terhubung' };
    }
    throw new Error(`Hikvision merespons HTTP ${res.statusCode}`);
  }

  const zkRes = await connectZKTecoTCP({
    host: ep.host,
    port: ep.port,
    commKey: device.comm_key || 0,
    pullLogs: false
  });
  return { online: zkRes.online, latencyMs: zkRes.latencyMs, detail: `ZKTeco TCP ${ep.port} Terhubung` };
}

/**
 * Pull attendance logs directly from Hikvision ISAPI or ZKTeco TCP.
 */
async function pullDeviceLogs(device, { startTime, endTime } = {}) {
  if (!device.ip_address || device.ip_address === 'connector') {
    throw new Error(`Mesin "${device.nama_alat}" belum memiliki IP lokal langsung (mode Direct Push). Jalankan scripts/outlet-connector.js di outlet atau arahkan ADMS/HTTP Listening mesin ke server ini.`);
  }

  const ep = resolveDeviceEndpoint(device);
  const merk = (device.merk || '').toLowerCase();
  if (merk.includes('hikvision')) {
    const now = new Date();
    const start = startTime || new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19) + '+07:00';
    const end = endTime || now.toISOString().slice(0, 19) + '+07:00';

    const allLogs = [];
    let searchPosition = 0;
    let hasMore = true;

    while (hasMore && searchPosition < 2000) {
      const payload = JSON.stringify({
        AcsEventCond: {
          searchID: 'kov_' + Date.now(),
          searchResultPosition: searchPosition,
          maxResults: 30,
          major: 5,
          minor: 0,
          startTime: start,
          endTime: end
        }
      });

      const res = await requestHikvisionISAPI({
        host: ep.host,
        port: ep.port,
        useHttps: ep.useHttps,
        path: `${ep.basePath}/ISAPI/AccessControl/AcsEvent?format=json`,
        method: 'POST',
        username: device.username || 'admin',
        password: decryptSecret(device.password_enc || ''),
        body: payload
      });

      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw new Error(`Hikvision ISAPI gagal (HTTP ${res.statusCode})`);
      }

      const parsed = JSON.parse(res.body || '{}');
      const acs = parsed.AcsEvent || {};
      const infoList = Array.isArray(acs.InfoList) ? acs.InfoList : [];
      for (const item of infoList) {
        if (!item.employeeNoString && !item.employeeNo) continue;
        const empNo = String(item.employeeNoString || item.employeeNo);
        const rawTime = String(item.time || '').replace('T', ' ').slice(0, 19);
        const modeMap = { face: 'Face', fp: 'Fingerprint', card: 'Card', pw: 'Password' };
        allLogs.push({
          employee_no: empNo,
          nama_karyawan: item.name || '',
          waktu_absen: rawTime,
          status_absen: item.attendanceStatus === 'checkOut' ? 'Check-Out' : 'Check-In',
          verify_mode: modeMap[(item.currentVerifyMode || '').toLowerCase()] || (item.currentVerifyMode || 'Face/FP')
        });
      }

      if (acs.responseStatusStrg === 'MORE' && infoList.length > 0) {
        searchPosition += infoList.length;
      } else {
        hasMore = false;
      }
    }
    return allLogs;
  }

  const zkRes = await connectZKTecoTCP({
    host: ep.host,
    port: ep.port,
    commKey: device.comm_key || 0,
    pullLogs: true
  });
  return zkRes.logs || [];
}

/**
 * Parse ZKTeco ADMS /iclock/cdata ATTLOG tab-separated text payload.
 */
function parseZkAdmsAttLog(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  const statusMap = {
    '0': 'Check-In',
    '1': 'Check-Out',
    '2': 'Break-Out',
    '3': 'Break-In',
    '4': 'Check-In',
    '5': 'Check-Out'
  };
  const verifyMap = {
    '0': 'Password',
    '1': 'Fingerprint',
    '2': 'Card',
    '3': 'Password',
    '4': 'Card',
    '15': 'Face',
    '25': 'Palm'
  };
  const logs = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('OPLOG') || trimmed.startsWith('USER')) continue;
    const cols = trimmed.split(/\t+/);
    if (cols.length < 2) continue;
    const empNo = String(cols[0] || '').trim();
    const waktu = String(cols[1] || '').trim().replace('T', ' ').slice(0, 19);
    if (!empNo || !/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/.test(waktu)) continue;
    const statusCode = String(cols[2] || '0').trim();
    const verifyCode = String(cols[3] || '').trim();
    logs.push({
      employee_no: empNo,
      nama_karyawan: '',
      waktu_absen: waktu,
      status_absen: statusMap[statusCode] || 'Check-In',
      verify_mode: verifyMap[verifyCode] || 'ADMS'
    });
  }
  return logs;
}

/**
 * Parse Hikvision HTTP Listening / ISAPI Event Push (JSON or multipart text).
 */
function parseHikvisionHttpPush(rawBody) {
  let obj = null;
  if (rawBody && typeof rawBody === 'object') {
    obj = rawBody;
  } else if (typeof rawBody === 'string') {
    const trimmed = rawBody.trim();
    if (trimmed.startsWith('{')) {
      try { obj = JSON.parse(trimmed); } catch (e) { obj = null; }
    } else {
      const jsonMatch = trimmed.match(/\{[\s\S]*"AccessControllerEvent"[\s\S]*\}/) || trimmed.match(/\{[\s\S]*"AcsEvent"[\s\S]*\}/);
      if (jsonMatch) {
        try { obj = JSON.parse(jsonMatch[0]); } catch (e) { obj = null; }
      }
    }
  }
  if (!obj) return [];

  const modeMap = { face: 'Face', fp: 'Fingerprint', card: 'Card', pw: 'Password' };
  const items = [];
  if (obj.AccessControllerEvent) {
    items.push({ ...obj.AccessControllerEvent, _topTime: obj.dateTime });
  } else if (obj.AcsEvent && Array.isArray(obj.AcsEvent.InfoList)) {
    items.push(...obj.AcsEvent.InfoList);
  }

  const logs = [];
  for (const item of items) {
    const empNo = String(item.employeeNoString || item.employeeNo || '').trim();
    const rawTime = String(item.time || item._topTime || '').replace('T', ' ').slice(0, 19);
    if (!empNo || !rawTime) continue;
    const vMode = String(item.currentVerifyMode || '').toLowerCase();
    logs.push({
      employee_no: empNo,
      nama_karyawan: String(item.name || '').trim(),
      waktu_absen: rawTime,
      status_absen: item.attendanceStatus === 'checkOut' ? 'Check-Out' : 'Check-In',
      verify_mode: modeMap[vMode] || (item.currentVerifyMode || 'Hikvision Push')
    });
  }
  return logs;
}

module.exports = {
  testDeviceConnection,
  pullDeviceLogs,
  resolveDeviceEndpoint,
  buildDigestAuthHeader,
  parseZkAttLogs,
  parseZkAdmsAttLog,
  parseHikvisionHttpPush
};
