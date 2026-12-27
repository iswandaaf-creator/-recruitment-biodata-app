const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePagination, limitClause, limitParams } = require('./pagination');

test('pagination', async (t) => {
  await t.test('no params = not paginated (backward compatible)', () => {
    const p = parsePagination({});
    assert.equal(p.paginated, false);
    assert.equal(limitClause(p), '');
    assert.deepEqual(limitParams(p), []);
  });

  await t.test('page/limit produce clamped clause and params', () => {
    const p = parsePagination({ page: '3', limit: '25' });
    assert.equal(p.paginated, true);
    assert.equal(p.offset, 50);
    assert.equal(limitClause(p), ' LIMIT ? OFFSET ?');
    assert.deepEqual(limitParams(p), [25, 50]);
  });

  await t.test('invalid/oversized values are clamped', () => {
    assert.equal(parsePagination({ limit: '999999' }).limit, 500);
    assert.equal(parsePagination({ limit: '-5' }).limit, 50);
    assert.equal(parsePagination({ page: '0', limit: '10' }).page, 1);
    assert.equal(parsePagination({ page: 'abc', limit: '10' }).offset, 0);
  });
});
