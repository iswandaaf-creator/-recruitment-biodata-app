const test = require('node:test');
const assert = require('node:assert/strict');
const { safeCompare, safeJsonParse, safeExcelCell, safeExcelRow, isSafeImg, safeHttpUrl, encryptSecret, decryptSecret, assertSafeDeviceHost, detectFileKind } = require('./securityHelpers');

test('securityHelpers', async (t) => {
  await t.test('safeJsonParse handles valid, empty, and malformed JSON', () => {
    assert.deepEqual(safeJsonParse('{"a":1}', {}), { a: 1 });
    assert.deepEqual(safeJsonParse('', []), []);
    assert.deepEqual(safeJsonParse('{bad json', { fallback: true }), { fallback: true });
    assert.deepEqual(safeJsonParse(null, {}), {});
  });

  await t.test('safeCompare compares strings in constant time', () => {
    assert.equal(safeCompare('abc', 'abc'), true);
    assert.equal(safeCompare('abc', 'abd'), false);
    assert.equal(safeCompare('a', 'ab'), false);
    assert.equal(safeCompare(null, 'a'), false);
    assert.equal(safeCompare(123, 123), false);
  });

  await t.test('safeExcelCell neutralizes formula injection and keeps standalone dash', () => {
    assert.equal(safeExcelCell('=CMD()'), "'=CMD()");
    assert.equal(safeExcelCell('+1+1'), "'+1+1");
    assert.equal(safeExcelCell('-1+1'), "'-1+1");
    assert.equal(safeExcelCell('-'), '-');
    assert.equal(safeExcelCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(safeExcelCell('\t=1'), "'\t=1");
    assert.equal(safeExcelCell('Normal Text'), 'Normal Text');
    assert.equal(safeExcelCell(12345), 12345);
    assert.deepEqual(safeExcelRow({ name: '=1+1', qty: 5 }), { name: "'=1+1", qty: 5 });
  });

  await t.test('isSafeImg allows raster data URIs and local relative paths only', () => {
    assert.equal(isSafeImg('data:image/png;base64,iVBORw0KGgo='), true);
    assert.equal(isSafeImg('data:image/jpeg;base64,/9j/4AAQ'), true);
    assert.equal(isSafeImg('/uploads/logos/logo-1.png'), true);
    assert.equal(isSafeImg('data:image/svg+xml;base64,PHN2Zz4='), false);
    assert.equal(isSafeImg('http://127.0.0.1:8080/secret'), false);
    assert.equal(isSafeImg('//evil.com/x.png'), false);
    assert.equal(isSafeImg('/uploads/../etc/passwd'), false);
  });

  await t.test('encryptSecret/decryptSecret round-trip, legacy plaintext passthrough', () => {
    const enc = encryptSecret('s3cret-device-pw');
    assert.ok(enc.startsWith('enc:v1:'));
    assert.ok(!enc.includes('s3cret-device-pw'));
    assert.equal(decryptSecret(enc), 's3cret-device-pw');
    assert.equal(decryptSecret('legacy-plain'), 'legacy-plain');
    assert.equal(encryptSecret(''), '');
    assert.equal(decryptSecret(''), '');
    assert.equal(decryptSecret('enc:v1:bad:bad:bad'), '');
    assert.notEqual(encryptSecret('x'), encryptSecret('x')); // random IV
  });

  await t.test('assertSafeDeviceHost blocks metadata/link-local/loopback, allows LAN & NAT hosts', () => {
    assert.equal(assertSafeDeviceHost('192.168.1.50'), '192.168.1.50');
    assert.equal(assertSafeDeviceHost('nat-as.ruijienetworks.com'), 'nat-as.ruijienetworks.com');
    assert.throws(() => assertSafeDeviceHost('169.254.169.254'), /diblokir/);
    assert.throws(() => assertSafeDeviceHost('100.100.100.200'), /diblokir/);
    assert.throws(() => assertSafeDeviceHost('metadata.google.internal'), /diblokir/);
    assert.throws(() => assertSafeDeviceHost('127.0.0.1'), /diblokir/);
    assert.throws(() => assertSafeDeviceHost('localhost'), /diblokir/);
    assert.throws(() => assertSafeDeviceHost('::1'), /diblokir/);
    assert.throws(() => assertSafeDeviceHost('2130706433'), /diblokir/);
    assert.throws(() => assertSafeDeviceHost(''), /kosong/);
  });

  await t.test('detectFileKind sniffs magic bytes and rejects spoofed content', () => {
    assert.equal(detectFileKind(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0])), 'jpeg');
    assert.equal(detectFileKind(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A])), 'png');
    assert.equal(detectFileKind(Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ')), 'webp');
    assert.equal(detectFileKind(Buffer.from('%PDF-1.7 blah')), 'pdf');
    assert.equal(detectFileKind(Buffer.from('<script>alert(1)</script>')), null);
    assert.equal(detectFileKind(Buffer.from('MZ\x90\x00')), null);
    assert.equal(detectFileKind(Buffer.alloc(0)), null);
  });

  await t.test('safeHttpUrl allows http/https and blocks javascript/file', () => {
    assert.equal(safeHttpUrl('https://kovgroups.com/quote.pdf'), 'https://kovgroups.com/quote.pdf');
    assert.equal(safeHttpUrl('http://example.com'), 'http://example.com');
    assert.equal(safeHttpUrl('javascript:alert(1)'), '#');
    assert.equal(safeHttpUrl('file:///etc/passwd'), '#');
  });
});
