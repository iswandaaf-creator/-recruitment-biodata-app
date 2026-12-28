const test = require('node:test');
const assert = require('node:assert/strict');
const { makeConfigKey, buildRtspUrl } = require('./cctvStreamService');

test('cctvStreamService', async (t) => {
  await t.test('makeConfigKey builds consistent serial_channel key', () => {
    assert.equal(makeConfigKey('GC3707119', 1), 'GC3707119_1');
    assert.equal(makeConfigKey('GC3707119', '12'), 'GC3707119_12');
    assert.equal(makeConfigKey('BK2797744'), 'BK2797744_1');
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
});
