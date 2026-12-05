const test = require('node:test');
const assert = require('node:assert/strict');
const { safeJsonParse, safeExcelCell, safeExcelRow, isSafeImg, safeHttpUrl } = require('./securityHelpers');

test('securityHelpers', async (t) => {
  await t.test('safeJsonParse handles valid, empty, and malformed JSON', () => {
    assert.deepEqual(safeJsonParse('{"a":1}', {}), { a: 1 });
    assert.deepEqual(safeJsonParse('', []), []);
    assert.deepEqual(safeJsonParse('{bad json', { fallback: true }), { fallback: true });
    assert.deepEqual(safeJsonParse(null, {}), {});
  });

  await t.test('safeExcelCell neutralizes formula injection', () => {
    assert.equal(safeExcelCell('=CMD()'), "'=CMD()");
    assert.equal(safeExcelCell('+1+1'), "'+1+1");
    assert.equal(safeExcelCell('-1+1'), "'-1+1");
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

  await t.test('safeHttpUrl allows http/https and blocks javascript/file', () => {
    assert.equal(safeHttpUrl('https://kovgroups.com/quote.pdf'), 'https://kovgroups.com/quote.pdf');
    assert.equal(safeHttpUrl('http://example.com'), 'http://example.com');
    assert.equal(safeHttpUrl('javascript:alert(1)'), '#');
    assert.equal(safeHttpUrl('file:///etc/passwd'), '#');
  });
});
