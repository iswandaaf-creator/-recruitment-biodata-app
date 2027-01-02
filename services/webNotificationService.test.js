const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const db = require('../db');
const createWebNotificationRoutes = require('../routes/webNotifications');
const { registerWebPushSubscription } = require('./pushNotificationService');
const {
  resolveSafeTargetUrl,
  isRoleAuthorizedForUrl,
  dispatchRoleEvent,
  notifyUsers,
  listUserWebNotifications,
  getUnreadNotificationCount
} = require('./webNotificationService');

test('webNotificationService strict RBAC routing, role isolation, API & SSE stream', async (t) => {
  const prefix = `wn_test_${Date.now()}`;
  const createdUserIds = [];

  const insertUser = (suffix, role, { status = 'active', div = '', empId = null } = {}) => {
    const uname = `${prefix}_${suffix}`;
    const info = db.sqlite.prepare(
      `INSERT INTO users (username, password, nama, role, reviewer_divisions, account_status, employee_id)
       VALUES (?, 'hash_unused', ?, ?, ?, ?, ?)`
    ).run(uname, `Test ${suffix}`, role, div, status, empId);
    const uid = Number(info.lastInsertRowid);
    createdUserIds.push(uid);
    return { id: uid, username: uname, nama: `Test ${suffix}`, role, reviewer_divisions: div, account_status: status };
  };

  const uHr = insertUser('hr', 'hr');
  const uMgr = insertUser('mgr', 'manager');
  const uSup = insertUser('sup', 'superadmin');
  const uLv2 = insertUser('lv2', 'admin_lv2');
  const uKar1 = insertUser('kar1', 'karyawan');
  const uKar2 = insertUser('kar2', 'karyawan');
  const uRevBarista = insertUser('rev_bar', 'user', { div: 'Barista' });
  const uRevKitchen = insertUser('rev_kit', 'user', { div: 'Kitchen' });
  const uOps = insertUser('ops', 'operasional');
  const uIt = insertUser('it', 'it');
  const uEng = insertUser('eng', 'engineer');
  const uPending = insertUser('pending_hr', 'hr', { status: 'pending' });

  t.after(() => {
    if (createdUserIds.length) {
      const ph = createdUserIds.map(() => '?').join(',');
      db.sqlite.prepare(`DELETE FROM web_notifications WHERE user_id IN (${ph})`).run(...createdUserIds);
      db.sqlite.prepare(`DELETE FROM web_push_subscriptions WHERE user_id IN (${ph})`).run(...createdUserIds);
      db.sqlite.prepare(`DELETE FROM users WHERE id IN (${ph})`).run(...createdUserIds);
    }
  });

  await t.test('resolveSafeTargetUrl blocks unauthorized URLs per role and falls back to role home', () => {
    assert.equal(isRoleAuthorizedForUrl(uKar1, '/admin/absensi?tab=tabIzin'), false);
    assert.equal(resolveSafeTargetUrl(uKar1, '/admin/absensi?tab=tabIzin'), '/karyawan');
    assert.equal(resolveSafeTargetUrl(uKar1, '/absensi/izin'), '/absensi/izin');

    assert.equal(resolveSafeTargetUrl(uEng, '/admin/it'), '/admin/tickets');
    assert.equal(resolveSafeTargetUrl(uEng, '/admin/tickets'), '/admin/tickets');

    assert.equal(resolveSafeTargetUrl(uLv2, '/admin/users'), '/admin/users');
    assert.equal(resolveSafeTargetUrl(uLv2, '/admin/karyawan'), '/admin/users');

    assert.equal(resolveSafeTargetUrl(uRevBarista, '/reviewer/candidate/42'), '/reviewer/candidate/42');
    assert.equal(resolveSafeTargetUrl(uRevBarista, '/admin/candidate/42'), '/reviewer');

    assert.equal(resolveSafeTargetUrl(uHr, '/admin/absensi?tab=tabIzin'), '/admin/absensi?tab=tabIzin');
    assert.equal(resolveSafeTargetUrl(uHr, '/admin/users'), '/admin');

    assert.equal(resolveSafeTargetUrl(uOps, '/admin/operasional/detail/9'), '/admin/operasional/detail/9');
    assert.equal(resolveSafeTargetUrl(uOps, '/admin/it'), '/admin/operasional');
  });

  await t.test('dispatchRoleEvent routes izin_submitted only to active approval roles and excludes karyawan/IT/pending', async () => {
    await dispatchRoleEvent('izin_submitted', {
      id: 8801,
      user_id: uKar1.id,
      nama_karyawan: uKar1.nama,
      nama_outlet: 'KOV Heritage',
      jenis_ijin: 'Sakit',
      tanggal_mulai: '2027-01-02',
      tanggal_selesai: '2027-01-02',
      alasan: 'Demam tinggi surat dokter terlampir'
    });

    const hasIzinNotif = (uid) =>
      listUserWebNotifications(uid, { limit: 20 }).some((n) => n.event_type === 'izin_submitted' && n.entity_id === '8801');

    assert.equal(hasIzinNotif(uHr.id), true);
    assert.equal(hasIzinNotif(uMgr.id), true);
    assert.equal(hasIzinNotif(uSup.id), true);
    assert.equal(hasIzinNotif(uLv2.id), true);

    assert.equal(hasIzinNotif(uKar1.id), false);
    assert.equal(hasIzinNotif(uKar2.id), false);
    assert.equal(hasIzinNotif(uIt.id), false);
    assert.equal(hasIzinNotif(uEng.id), false);
    assert.equal(hasIzinNotif(uRevBarista.id), false);
    assert.equal(hasIzinNotif(uPending.id), false);

    const hrNotif = listUserWebNotifications(uHr.id, { limit: 20 }).find((n) => n.event_type === 'izin_submitted' && n.entity_id === '8801');
    assert.equal(hrNotif.target_url, '/admin/absensi?tab=tabIzin');
  });

  await t.test('dispatchRoleEvent isolates izin_reviewed, candidate_applied, account_request_pending, and operasional_po strictly by role', async () => {
    await dispatchRoleEvent('izin_reviewed', {
      id: 8801,
      targetUserId: uKar1.id,
      jenis_ijin: 'Sakit',
      status: 'Disetujui',
      tanggal_mulai: '2027-01-02',
      approved_keterangan: 'Sakit',
      reviewerId: uHr.id,
      reviewerName: uHr.nama
    });

    assert.equal(
      listUserWebNotifications(uKar1.id, { limit: 20 }).some((n) => n.event_type === 'izin_reviewed' && n.target_url === '/absensi/izin'),
      true
    );
    assert.equal(
      listUserWebNotifications(uKar2.id, { limit: 20 }).some((n) => n.event_type === 'izin_reviewed'),
      false
    );

    await dispatchRoleEvent('candidate_applied', {
      id: 9912,
      nama_lengkap: 'Pelamar Barista Test',
      posisi_dilamar: 'Senior Barista',
      divisi: 'Barista'
    });

    const hrCand = listUserWebNotifications(uHr.id, { limit: 20 }).find((n) => n.event_type === 'candidate_applied' && n.entity_id === '9912');
    const barCand = listUserWebNotifications(uRevBarista.id, { limit: 20 }).find((n) => n.event_type === 'candidate_applied' && n.entity_id === '9912');
    const kitCand = listUserWebNotifications(uRevKitchen.id, { limit: 20 }).find((n) => n.event_type === 'candidate_applied' && n.entity_id === '9912');
    assert.equal(hrCand?.target_url, '/admin/candidate/9912');
    assert.equal(barCand?.target_url, '/reviewer/candidate/9912');
    assert.equal(kitCand, undefined);

    await dispatchRoleEvent('account_request_pending', {
      username: 'calon_baru',
      nama: 'Calon Baru',
      nama_outlet: 'KOV Sula'
    });

    const lv2Acc = listUserWebNotifications(uLv2.id, { limit: 20 }).find((n) => n.event_type === 'account_request_pending');
    const hrAcc = listUserWebNotifications(uHr.id, { limit: 20 }).find((n) => n.event_type === 'account_request_pending');
    assert.equal(lv2Acc?.target_url, '/admin/users');
    assert.equal(hrAcc?.target_url, '/admin/karyawan');

    await dispatchRoleEvent('operasional_po', {
      id: 321,
      no_po: 'PO/TEST/0321',
      vendor_nama: 'PT Kopi Jaya',
      perihal: 'Pengadaan Mesin'
    });

    const opsPo = listUserWebNotifications(uOps.id, { limit: 20 }).find((n) => n.event_type === 'operasional_po' && n.entity_id === '321');
    const itPo = listUserWebNotifications(uIt.id, { limit: 20 }).find((n) => n.event_type === 'operasional_po' && n.entity_id === '321');
    const karPo = listUserWebNotifications(uKar1.id, { limit: 20 }).find((n) => n.event_type === 'operasional_po' && n.entity_id === '321');
    assert.equal(opsPo?.target_url, '/admin/operasional/po/detail/321');
    assert.equal(itPo?.target_url, '/admin/it');
    assert.equal(karPo, undefined);
  });

  await t.test('stores portal vs mobile web push subscription scopes cleanly', () => {
    const p256dh = Buffer.concat([Buffer.from([0x04]), Buffer.alloc(64, 1)]).toString('base64url');
    const auth = Buffer.alloc(16, 2).toString('base64url');

    const portalSaved = registerWebPushSubscription(uHr, {
      endpoint: `https://push.example.com/portal/${prefix}`,
      keys: { p256dh, auth }
    }, 'Chrome Desktop', 'portal');
    assert.equal(portalSaved.app_scope, 'portal');

    const mobileSaved = registerWebPushSubscription(uKar1, {
      endpoint: `https://push.example.com/mobile/${prefix}`,
      keys: { p256dh, auth }
    }, 'Safari iPhone', 'mobile');
    assert.equal(mobileSaved.app_scope, 'mobile');
  });

  await t.test('REST endpoints isolate per user and SSE streams real-time role notifications', async () => {
    let activeSessionUser = uKar1;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.session = { user: activeSessionUser };
      next();
    });
    app.use('/', createWebNotificationRoutes());

    const server = await new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Cross-account read/mark isolation: uKar2 cannot mark uKar1's notification
      const k1Notifs = listUserWebNotifications(uKar1.id);
      assert.ok(k1Notifs.length >= 1);
      const targetId = k1Notifs[0].id;

      activeSessionUser = uKar2;
      const forbiddenReadRes = await fetch(`${base}/api/web-notifications/${targetId}/read`, { method: 'POST' });
      const forbiddenReadJson = await forbiddenReadRes.json();
      assert.equal(forbiddenReadJson.marked, false);

      // uKar1 sees & marks own notification
      activeSessionUser = uKar1;
      const listRes = await fetch(`${base}/api/web-notifications`);
      const listJson = await listRes.json();
      assert.equal(listJson.success, true);
      assert.ok(listJson.unread_count >= 1);
      assert.equal(listJson.role_summary.role, 'karyawan');

      const testRes = await fetch(`${base}/api/web-notifications/test`, { method: 'POST' });
      const testJson = await testRes.json();
      assert.equal(testJson.success, true);
      assert.equal(testJson.delivered, 1);

      // Live SSE test on uKar1
      const ssePromise = new Promise((resolve, reject) => {
        const req = http.get(`${base}/api/web-notifications/stream`, (res) => {
          let buf = '';
          let triggered = false;
          res.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            if (!triggered && buf.includes('event: connected')) {
              triggered = true;
              notifyUsers([{ userId: uKar1.id, targetUrl: '/karyawan' }], {
                eventType: 'sse_live_probe',
                category: 'absensi',
                title: 'Notif SSE Live Test',
                body: 'Stream check',
                sendPush: false
              });
            }
            if (buf.includes('Notif SSE Live Test')) {
              req.destroy();
              resolve(buf);
            }
          });
        });
        req.on('error', (e) => {
          if (e && e.code === 'ECONNRESET') return;
          reject(e);
        });
        setTimeout(() => {
          req.destroy();
          reject(new Error('SSE notification timeout'));
        }, 4000);
      });

      const streamOutput = await ssePromise;
      assert.match(streamOutput, /event: notification/);
      assert.match(streamOutput, /Notif SSE Live Test/);

      // Mark all read
      const readAllRes = await fetch(`${base}/api/web-notifications/read-all`, { method: 'POST' });
      const readAllJson = await readAllRes.json();
      assert.equal(readAllJson.unread_count, 0);
      assert.equal(getUnreadNotificationCount(uKar1.id), 0);
    } finally {
      server.close();
    }
  });
});
