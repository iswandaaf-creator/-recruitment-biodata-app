const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ROLE_HOME,
  redirectByRole,
  requireHRAuth,
  requireReviewerAuth,
  requireITAuth,
  requireAccountApprover,
  requireOperasionalAuth,
  requireTicketAuth,
  requireSuperAdmin
} = require('./auth');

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

  await t.test('admin_lv2 ROLE_HOME lands cleanly on /admin/users without redirect loop and non-superadmin 403 does not redirect to /admin', () => {
    assert.equal(ROLE_HOME.admin_lv2, '/admin/users');

    const lv2Res = fakeRes();
    redirectByRole(fakeReq({ role: 'admin_lv2' }), lv2Res);
    assert.deepEqual(lv2Res.redirects, ['/admin/users']);

    let approverNext = false;
    requireAccountApprover(fakeReq({ role: 'admin_lv2' }), fakeRes(), () => { approverNext = true; });
    assert.equal(approverNext, true);

    let ticketNext = false;
    requireTicketAuth(fakeReq({ role: 'admin_lv2' }), fakeRes(), () => { ticketNext = true; });
    assert.equal(ticketNext, true);

    let opsNext = false;
    requireOperasionalAuth(fakeReq({ role: 'operasional' }), fakeRes(), () => { opsNext = true; });
    assert.equal(opsNext, true);

    const rendered = [];
    const companyDeniedRes = {
      statusCode: null,
      status(code) { this.statusCode = code; return this; },
      render(view, locals) { rendered.push({ view, locals }); return this; },
      send() { return this; }
    };
    requireSuperAdmin(fakeReq({ role: 'admin_lv2', username: 'lv2', nama: 'Lv2 Admin' }), companyDeniedRes, () => {
      assert.fail('admin_lv2 must not pass requireSuperAdmin');
    });
    assert.equal(companyDeniedRes.statusCode, 403);
    assert.equal(rendered.length, 1);
    assert.equal(rendered[0].view, 'forbidden');
    assert.equal(rendered[0].locals.homeUrl, '/admin/users');
  });
});
