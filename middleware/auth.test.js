const test = require('node:test');
const assert = require('node:assert/strict');
const { ROLE_HOME, redirectByRole, requireHRAuth, requireReviewerAuth, requireITAuth } = require('./auth');

function fakeRes() {
  return {
    redirects: [],
    statusCode: null,
    redirect(url) { this.redirects.push(url); return this; },
    status(code) { this.statusCode = code; return this; },
    send() { return this; }
  };
}
function fakeReq(user) {
  return { session: user ? { user } : {}, path: '/' };
}

test('auth middleware', async (t) => {
  await t.test('every known role has a dashboard home', () => {
    for (const role of ['user', 'operasional', 'admin_operasional', 'it', 'hr', 'admin', 'superadmin']) {
      assert.ok(ROLE_HOME[role], role);
    }
  });

  await t.test('redirectByRole sends known role home and clears unknown role to login', () => {
    let res = fakeRes();
    redirectByRole(fakeReq({ role: 'it' }), res);
    assert.deepEqual(res.redirects, ['/admin/it']);

    const req = fakeReq({ role: 'ghost' });
    res = fakeRes();
    redirectByRole(req, res);
    assert.deepEqual(res.redirects, ['/admin/login']);
    assert.equal(req.session.user, undefined);
  });

  await t.test('guards pass allowed roles and bounce others to their own home', () => {
    let nextCalled = false;
    const next = () => { nextCalled = true; };

    requireHRAuth(fakeReq({ role: 'hr' }), fakeRes(), next);
    assert.equal(nextCalled, true);

    nextCalled = false;
    let res = fakeRes();
    requireHRAuth(fakeReq({ role: 'it' }), res, next);
    assert.equal(nextCalled, false);
    assert.deepEqual(res.redirects, ['/admin/it']);

    res = fakeRes();
    requireITAuth(fakeReq(null), res, next);
    assert.deepEqual(res.redirects, ['/admin/login']);
  });

  await t.test('reviewer guard accepts explicit reviewer_divisions on any role', () => {
    let nextCalled = false;
    requireReviewerAuth(fakeReq({ role: 'operasional', reviewer_divisions: 'Kitchen' }), fakeRes(), () => { nextCalled = true; });
    assert.equal(nextCalled, true);
  });
});
