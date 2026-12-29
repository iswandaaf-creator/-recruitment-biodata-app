const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  getNetworkInventory,
  saveNetworkInventoryItem,
  deleteNetworkInventoryItem,
  probeNatEndpoint
} = require('./networkInventoryService');

describe('networkInventoryService', () => {
  it('getNetworkInventory returns all 14 NVR & attendance devices accurately', async () => {
    const list = await getNetworkInventory();
    assert.equal(Array.isArray(list), true);
    assert.equal(list.length, 14);
    assert.equal(list[0].project, 'KOV_YARD_RAJIMAN_SOLO');
    assert.equal(list[0].localIp, '192.168.20.7');
    assert.equal(list[0].mac, '04:EE:CD:0C:7F:41');
    assert.equal(list[0].natHost, '8.219.141.174');
    assert.equal(list[0].natPort, 65286);
  });

  it('saveNetworkInventoryItem persists create/update to SQLite and deleteNetworkInventoryItem cleans up', async () => {
    const created = await saveNetworkInventoryItem({
      project: 'TEST_OUTLET',
      device: 'DS-TEST-NVR',
      category: 'NVR',
      vendor: 'Hikvision',
      localIp: '192.168.88.10',
      mac: 'aa:bb:cc:dd:ee:ff',
      natHost: '8.219.141.174',
      natPort: 65432,
      natUrl: 'http://8.219.141.174:65432/doc/index.html',
      notes: 'Uji simpan'
    });
    assert.equal(created.item.project, 'TEST_OUTLET');
    assert.equal(created.item.mac, 'AA:BB:CC:DD:EE:FF');
    assert.equal(created.list.length, 15);

    const updated = await saveNetworkInventoryItem({
      ...created.item,
      localIp: '192.168.88.20'
    });
    assert.equal(updated.item.localIp, '192.168.88.20');
    assert.equal(updated.list.length, 15);

    const afterDelete = await deleteNetworkInventoryItem(created.item.id);
    assert.equal(afterDelete.length, 14);
  });

  it('saveNetworkInventoryItem rejects invalid host or unsafe natUrl', async () => {
    await assert.rejects(
      () => saveNetworkInventoryItem({ project: 'X', device: 'Y', localIp: '127.0.0.1' }),
      /ditolak|localhost|loopback|tidak diizinkan/i
    );
    await assert.rejects(
      () => saveNetworkInventoryItem({ project: 'X', device: 'Y', localIp: '192.168.1.10', natUrl: 'javascript:alert(1)' }),
      /URL NAT/i
    );
  });

  it('probeNatEndpoint rejects loopback and metadata hosts via assertSafeDeviceHost', async () => {
    const loopback = await probeNatEndpoint('127.0.0.1', 80, 500);
    assert.equal(loopback.reachable, false);
    assert.ok(loopback.error);

    const metadata = await probeNatEndpoint('169.254.169.254', 80, 500);
    assert.equal(metadata.reachable, false);
    assert.ok(metadata.error);
  });

  it('probeNatEndpoint validates invalid ports cleanly without throwing', async () => {
    const bad = await probeNatEndpoint('8.219.141.174', 99999, 500);
    assert.equal(bad.reachable, false);
    assert.match(bad.error, /tidak valid/i);
  });
});
