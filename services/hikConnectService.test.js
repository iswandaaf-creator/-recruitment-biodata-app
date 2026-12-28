const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeHikAccount,
  parseDiskCapacity,
  mapPagelistPayload
} = require('./hikConnectService');

test('hikConnectService', async (t) => {
  await t.test('normalizeHikAccount normalizes Indonesian phone numbers and preserves emails', () => {
    assert.equal(normalizeHikAccount('+628562721889'), '628562721889');
    assert.equal(normalizeHikAccount('08562721889'), '628562721889');
    assert.equal(normalizeHikAccount('62-856-2721-889'), '628562721889');
    assert.equal(normalizeHikAccount('admin@kov.id'), 'admin@kov.id');
    assert.equal(normalizeHikAccount(''), '');
  });

  await t.test('parseDiskCapacity parses MB list into total GB and disk slots', () => {
    const parsed = parseDiskCapacity('59646,-1,-1,-1', '0,-1,-1,-1');
    assert.equal(parsed.totalMB, 59646);
    assert.equal(parsed.totalGB, 58.2);
    assert.equal(parsed.disks.length, 1);
    assert.equal(parsed.disks[0].slot, 1);
    assert.equal(parsed.disks[0].healthCode, 0);

    const empty = parseDiskCapacity('', '');
    assert.equal(empty.totalGB, 0);
    assert.deepEqual(empty.disks, []);
  });

  await t.test('mapPagelistPayload maps devices, channels, status, and connection info', () => {
    const rawDevices = [
      {
        deviceSerial: 'GC3707119',
        fullSerial: 'NVR-GC3707119',
        name: 'KOV LAB NGALIYAN',
        deviceType: 'NVR-32-E-X',
        deviceCategory: 'NVR',
        version: 'V4.71.005',
        status: 1,
        channelNumber: 32,
        mac: 'aa:bb:cc:dd:ee:ff'
      }
    ];
    const rawResources = [
      {
        resourceId: 'res-2',
        resourceName: 'Barista Area',
        deviceSerial: 'GC3707119',
        localIndex: '2',
        resourceCategory: 'Video',
        videoLevel: 2,
        globalState: 1
      },
      {
        resourceId: 'res-1',
        resourceName: 'Pintu Masuk',
        deviceSerial: 'GC3707119',
        localIndex: '1',
        resourceCategory: 'Video',
        videoLevel: 2,
        globalState: 1
      }
    ];
    const statusMap = {
      GC3707119: {
        isEncrypt: 1,
        diskNum: 1,
        diskCapacity: '2048000,-1',
        diskHealth: '0,-1',
        optionals: {
          StorageFirstRecordTime: '2026-12-01T00:00:00',
          timeZone: 'UTC+07:00'
        }
      }
    };
    const connMap = {
      GC3707119: {
        localIp: '192.168.20.251',
        wanIp: '43.240.227.5',
        localCmdPort: 9010,
        netCmdPort: 40620
      }
    };

    const mapped = mapPagelistPayload(rawDevices, rawResources, statusMap, connMap, {});
    assert.equal(mapped.length, 1);
    const dev = mapped[0];
    assert.equal(dev.deviceSerial, 'GC3707119');
    assert.equal(dev.online, true);
    assert.equal(dev.connection.localIp, '192.168.20.251');
    assert.equal(dev.connection.wanIp, '43.240.227.5');
    assert.equal(dev.health.isEncrypt, true);
    assert.equal(dev.health.diskTotalGB, 2000);
    // Channels sorted by channelNo ascending
    assert.equal(dev.channels.length, 2);
    assert.equal(dev.channels[0].channelNo, 1);
    assert.equal(dev.channels[0].name, 'Pintu Masuk');
    assert.equal(dev.channels[1].channelNo, 2);
  });
});
