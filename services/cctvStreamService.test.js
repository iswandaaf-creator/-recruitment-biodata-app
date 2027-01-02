const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeConfigKey,
  makeGo2rtcStreamName,
  buildGo2rtcUrls,
  parseChannelSpec,
  buildRtspUrl
} = require('./cctvStreamService');
const {
  OUTLET_WG_PEERS,
  parseWgDump,
  getClientConfig
} = require('./wireguardService');

test('cctvStreamService & wireguardService', async (t) => {
  await t.test('makeConfigKey builds consistent serial_channel key', () => {
    assert.equal(makeConfigKey('GC3707119', 1), 'GC3707119_1');
    assert.equal(makeConfigKey('GC3707119', '12'), 'GC3707119_12');
    assert.equal(makeConfigKey('BK2797744'), 'BK2797744_1');
  });

  await t.test('makeGo2rtcStreamName and buildGo2rtcUrls generate safe relative proxy URLs', () => {
    const name = makeGo2rtcStreamName('0e6cef62950d', 2);
    assert.equal(name, 'kov_0e6cef62950d_ch2');
    const urls = buildGo2rtcUrls(name);
    assert.equal(urls.webrtcUrl, '/admin/cctv/rtc/stream.html?src=kov_0e6cef62950d_ch2');
    assert.equal(urls.hlsUrl, '/admin/cctv/rtc/api/stream.m3u8?src=kov_0e6cef62950d_ch2');
    assert.equal(urls.wsUrl, '/admin/cctv/rtc/api/ws?src=kov_0e6cef62950d_ch2');
  });

  await t.test('parseChannelSpec expands ranges, lists, and caps at 32 channels', () => {
    assert.deepEqual(parseChannelSpec('1-4'), [1, 2, 3, 4]);
    assert.deepEqual(parseChannelSpec('1, 3, 5-6, 3'), [1, 3, 5, 6]);
    assert.equal(parseChannelSpec('1-64').length, 32);
    assert.deepEqual(parseChannelSpec('abc'), []);
  });

  await t.test('buildRtspUrl builds Hikvision RTSP URL with encoded credentials and fallback IP', () => {
    const dev = { connection: { localIp: '192.168.20.251', wanIp: '43.240.227.5' } };
    const url = buildRtspUrl({
      mode: 'auto_rtsp',
      channelNo: 3,
      rtspUsername: 'admin',
      rtspPassword: 'Pass@word',
      rtspPort: 554,
      streamType: '02'
    }, dev);
    assert.equal(url, 'rtsp://admin:Pass%40word@192.168.20.251:554/Streaming/channels/302');
  });

  await t.test('buildRtspUrl returns custom rtsp:// URL when mode is custom_url', () => {
    const url = buildRtspUrl({
      mode: 'custom_url',
      customUrl: 'rtsp://10.0.0.5:8554/cam1'
    }, {});
    assert.equal(url, 'rtsp://10.0.0.5:8554/cam1');
  });

  await t.test('parseWgDump extracts connected vs stale handshake status without leaking secrets', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const dump = [
      'priv\tpub\t51820\toff',
      `pub_rajiman\t(none)\t119.1.2.3:51820\t10.99.0.11/32, 192.168.20.7/32\t${nowSec - 20}\t1024\t2048\t25`,
      `pub_whims\t(none)\t114.1.2.4:51820\t10.99.0.12/32, 192.168.20.31/32\t${nowSec - 600}\t500\t800\t25`
    ].join('\n');
    const parsed = parseWgDump(dump);
    assert.equal(parsed.interfaceReady, true);
    assert.equal(parsed.peersByIp.get('10.99.0.11').connected, true);
    assert.equal(parsed.peersByIp.get('10.99.0.12').connected, false);
    assert.equal(OUTLET_WG_PEERS.length, 5);
    assert.throws(() => getClientConfig('../etc/passwd'), /tidak ditemukan/i);
  });
});
