const test = require('node:test');
const assert = require('node:assert/strict');
const { inferDivisi, getUserReviewerDivisions } = require('./divisi');

test('divisi helpers', async (t) => {
  await t.test('inferDivisi maps position titles to divisions', () => {
    assert.equal(inferDivisi('Head Barista'), 'Barista');
    assert.equal(inferDivisi('Chef de Partie'), 'Kitchen');
    assert.equal(inferDivisi('Staff IT / Programmer'), 'IT');
    assert.equal(inferDivisi('Programmer'), 'IT'); // legacy substring bug: 'me' in programmer -> was Teknisi
    assert.equal(inferDivisi('Waiters'), 'Operasional'); // legacy substring bug: 'it' in waiters -> was IT
    assert.equal(inferDivisi('Staff ME'), 'Teknisi');
    assert.equal(inferDivisi('Staff HRD'), 'HR');
    assert.equal(inferDivisi('Crew Outlet'), 'Operasional');
    assert.equal(inferDivisi(''), 'Operasional');
    assert.equal(inferDivisi(null), 'Operasional');
    assert.equal(inferDivisi(undefined), 'Operasional');
  });

  await t.test('getUserReviewerDivisions respects explicit setting and admin role', () => {
    assert.deepEqual(getUserReviewerDivisions(null), []);
    assert.deepEqual(getUserReviewerDivisions({ role: 'user', reviewer_divisions: 'Kitchen, Barista' }), ['Kitchen', 'Barista']);
    assert.equal(getUserReviewerDivisions({ role: 'superadmin', reviewer_divisions: '' }).length, 7);
    assert.deepEqual(getUserReviewerDivisions({ role: 'hr', reviewer_divisions: '' }), []);
  });
});
