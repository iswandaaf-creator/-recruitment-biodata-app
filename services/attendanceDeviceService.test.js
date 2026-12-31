const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDigestAuthHeader, parseZkAttLogs, parseZkAdmsAttLog, parseHikvisionHttpPush, resolveDeviceEndpoint } = require('./attendanceDeviceService');

test('attendanceDeviceService', async (t) => {
  await t.test('buildDigestAuthHeader generates valid RFC 2617 Digest header for Hikvision ISAPI', () => {
    const hdr = buildDigestAuthHeader(
      'POST',
      '/ISAPI/AccessControl/AcsEvent?format=json',
      'admin',
      'kov123',
      'Digest realm="DS-K1T341", nonce="abc123", qop="auth"'
    );
    assert.match(hdr, /^Digest username="admin"/);
    assert.match(hdr, /realm="DS-K1T341"/);
    assert.match(hdr, /nonce="abc123"/);
    assert.match(hdr, /qop=auth/);
    assert.match(hdr, /response="[a-f0-9]{32}"/);
  });

  await t.test('parseZkAttLogs decodes 40-byte ZKTeco binary attendance record', () => {
    const rec = Buffer.alloc(40, 0);
    rec.write('10042', 2, 'ascii'); // PIN
    rec[26] = 1; // Fingerprint
    // Encoded time: 2026-11-30 08:15:30 -> (((26*12 + 10)*31 + 29)*24 + 8)*3600 + 15*60 + 30
    const tVal = (((26 * 12 + 10) * 31 + 29) * 24 + 8) * 3600 + 15 * 60 + 30;
    rec.writeUInt32LE(tVal, 27);
    rec[31] = 0; // Check-In

    const logs = parseZkAttLogs(rec);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].employee_no, '10042');
    assert.equal(logs[0].waktu_absen, '2026-11-30 08:15:30');
    assert.equal(logs[0].status_absen, 'Check-In');
    assert.equal(logs[0].verify_mode, 'Fingerprint');
  });

  await t.test('parseZkAdmsAttLog parses ZKTeco ADMS /iclock/cdata ATTLOG lines', () => {
    const raw = [
      '44\t2026-11-30 08:05:12\t0\t15\t0\t0',
      '44\t2026-11-30 12:00:00\t2\t1\t0\t0',
      '44\t2026-11-30 13:00:00\t3\t1\t0\t0',
      '44\t2026-11-30 17:10:00\t1\t1\t0\t0',
      '44\t2026-11-30 21:15:00\t5\t15\t0\t0',
      'OPLOG 1\t2026-11-30 09:00:00'
    ].join('\n');
    const logs = parseZkAdmsAttLog(raw);
    assert.equal(logs.length, 5);
    assert.equal(logs[0].employee_no, '44');
    assert.equal(logs[0].waktu_absen, '2026-11-30 08:05:12');
    assert.equal(logs[0].status_absen, 'Check-In');
    assert.equal(logs[0].verify_mode, 'Face');
    assert.equal(logs[1].status_absen, 'Break-Out');
    assert.equal(logs[2].status_absen, 'Break-In');
    assert.equal(logs[3].status_absen, 'Check-Out');
    assert.equal(logs[3].verify_mode, 'Fingerprint');
    assert.equal(logs[4].status_absen, 'Check-Out');
  });

  await t.test('parseHikvisionHttpPush parses Hikvision AccessControllerEvent JSON and multipart', () => {
    const payload = '--boundary\r\nContent-Type: application/json\r\n\r\n' + JSON.stringify({
      dateTime: '2026-11-30T14:22:10+07:00',
      AccessControllerEvent: {
        employeeNoString: '88',
        name: 'Budi',
        attendanceStatus: 'checkOut',
        currentVerifyMode: 'face'
      }
    }) + '\r\n--boundary--';
    const logs = parseHikvisionHttpPush(payload);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].employee_no, '88');
    assert.equal(logs[0].nama_karyawan, 'Budi');
    assert.equal(logs[0].waktu_absen, '2026-11-30 14:22:10');
    assert.equal(logs[0].status_absen, 'Check-Out');
    assert.equal(logs[0].verify_mode, 'Face');
  });

  await t.test('resolveDeviceEndpoint parses Ruijie NAT Traversal URLs and plain LAN IPs', () => {
    const nat = resolveDeviceEndpoint({ ip_address: 'https://nat-as.ruijienetworks.com:54321/tunnel', port: 80, merk: 'Hikvision' });
    assert.equal(nat.host, 'nat-as.ruijienetworks.com');
    assert.equal(nat.port, 54321);
    assert.equal(nat.useHttps, true);
    assert.equal(nat.basePath, '/tunnel');

    const lan = resolveDeviceEndpoint({ ip_address: '192.168.110.2', port: 80, merk: 'Hikvision' });
    assert.equal(lan.host, '192.168.110.2');
    assert.equal(lan.port, 80);
    assert.equal(lan.useHttps, false);
  });
});
