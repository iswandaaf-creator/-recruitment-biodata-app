const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const db = require('../db');
const createTicketRoutes = require('../routes/tickets');
const { createMobileToken } = require('./selfieAttendanceService');
const {
  registerPushToken,
  registerWebPushSubscription,
  getVapidPublicKey,
  encryptWebPushPayload,
  buildVapidAuthHeader,
  getApnsJwt,
  buildApnsPayload,
  buildFcmV1Payload,
  getPushConfigStatus,
  getNtfyConfig,
  getNtfyTopicsForUser,
  saveFirebaseServiceAccount,
  loadFirebaseServiceAccount,
  clearFirebaseServiceAccount,
  resetPushCachesForTests
} = require('./pushNotificationService');

test('pushNotificationService', async (t) => {
  const testUserId = 99871;
  const testUser = { id: testUserId, username: 'push_test_user', role: 'it' };

  t.after(() => {
    db.sqlite.prepare('DELETE FROM mobile_push_tokens WHERE user_id = ?').run(testUserId);
    db.sqlite.prepare('DELETE FROM web_push_subscriptions WHERE user_id = ?').run(testUserId);
    db.sqlite.prepare('DELETE FROM push_delivery_logs WHERE user_id = ?').run(testUserId);
  });

  await t.test('registers native FCM, APNs, and legacy Expo tokens with accurate type inference', () => {
    const fcm = registerPushToken(testUser, {
      push_token: 'fcm-device-token-android-123456',
      platform: 'android',
      app_version: '1.0.2'
    });
    assert.equal(fcm.token_type, 'fcm');
    assert.equal(fcm.app_env, 'production');

    const apns = registerPushToken(testUser, {
      push_token: 'a'.repeat(64),
      platform: 'ios',
      app_env: 'sandbox'
    });
    assert.equal(apns.token_type, 'apns');
    assert.equal(apns.app_env, 'sandbox');

    const expo = registerPushToken(testUser, {
      push_token: 'ExponentPushToken[test-legacy-xyz]',
      platform: 'android'
    });
    assert.equal(expo.token_type, 'expo');

    const rows = db.sqlite.prepare('SELECT token_type, app_env FROM mobile_push_tokens WHERE user_id = ?').all(testUserId);
    assert.equal(rows.length, 3);
  });

  await t.test('encrypts Web Push payload per RFC 8291 (aes128gcm) and verifies VAPID ES256 JWT', () => {
    resetPushCachesForTests();
    const vapidPub = getVapidPublicKey();
    assert.ok(vapidPub && vapidPub.length > 40);

    // Verify VAPID JWT signature against public key
    const authHeader = buildVapidAuthHeader('https://web.push.apple.com/QTestEndpoint123');
    assert.match(authHeader, /^vapid t=[^,]+, k=/);
    const jwt = authHeader.split('t=')[1].split(',')[0];
    const [hdr, pay, sig] = jwt.split('.');
    const pubBuf = Buffer.from(vapidPub, 'base64url');
    assert.equal(pubBuf.length, 65);
    const vapidKeyObj = crypto.createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pubBuf.subarray(1, 33).toString('base64url'),
        y: pubBuf.subarray(33, 65).toString('base64url')
      },
      format: 'jwk'
    });
    const sigValid = crypto.verify(
      'sha256',
      Buffer.from(`${hdr}.${pay}`),
      { key: vapidKeyObj, dsaEncoding: 'ieee-p1363' },
      Buffer.from(sig, 'base64url')
    );
    assert.equal(sigValid, true);

    // Generate subscriber ECDH P-256 keys & decrypt encrypted payload
    const subEcdh = crypto.createECDH('prime256v1');
    subEcdh.generateKeys();
    const uaPublicB64 = subEcdh.getPublicKey().toString('base64url');
    const authSecret = crypto.randomBytes(16);
    const authB64 = authSecret.toString('base64url');

    const original = JSON.stringify({
      title: 'Ticket Urgent IT: TKT/KOV/202612/001',
      body: 'WiFi kasir down di KOV Motion Soeta',
      url: '/absen-app/',
      priority: 'high'
    });
    const packet = encryptWebPushPayload(original, uaPublicB64, authB64);

    // Parse RFC 8291 header
    const salt = packet.subarray(0, 16);
    const rs = packet.readUInt32BE(16);
    const idLen = packet.readUInt8(20);
    const asPublic = packet.subarray(21, 21 + idLen);
    const ciphertextAndTag = packet.subarray(21 + idLen);
    assert.equal(rs, 4096);
    assert.equal(idLen, 65);

    const shared = subEcdh.computeSecret(asPublic);
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), subEcdh.getPublicKey(), asPublic]);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12));

    const encData = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);
    const tag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);
    const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(tag);
    const decryptedPadded = Buffer.concat([decipher.update(encData), decipher.final()]);
    assert.equal(decryptedPadded[decryptedPadded.length - 1], 0x02);
    const decryptedText = decryptedPadded.subarray(0, decryptedPadded.length - 1).toString('utf8');
    assert.equal(decryptedText, original);
  });

  await t.test('builds FCM v1 and APNs payloads under 4KB limit and sets time-sensitive priority', () => {
    const hugeBody = 'Gangguan server & jaringan '.repeat(350);

    const fcmStr = buildFcmV1Payload('fcm-tok-1', {
      title: 'Ticket Urgent',
      body: hugeBody,
      priority: 'high',
      channelId: 'tickets',
      data: { type: 'ticket_new', ticketId: 42 }
    });
    assert.ok(Buffer.byteLength(fcmStr, 'utf8') <= 3800);
    const fcmObj = JSON.parse(fcmStr);
    assert.equal(fcmObj.message.android.priority, 'HIGH');
    assert.equal(fcmObj.message.android.notification.channel_id, 'tickets_urgent');
    assert.equal(fcmObj.message.data.ticketId, '42');

    const apnsStr = buildApnsPayload({
      title: 'Ticket Urgent',
      body: hugeBody,
      priority: 'high',
      data: { type: 'ticket_new', ticketId: 42 }
    });
    assert.ok(Buffer.byteLength(apnsStr, 'utf8') <= 3800);
    const apnsObj = JSON.parse(apnsStr);
    assert.equal(apnsObj.aps['interruption-level'], 'time-sensitive');
    assert.equal(apnsObj.aps.sound, 'default');
  });

  await t.test('caches APNs ES256 JWT within 40-minute window and rotates afterwards', () => {
    resetPushCachesForTests();
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const cfg = {
      keyId: 'KEY12345',
      teamId: 'TEAM67890',
      bundleId: 'com.kovgroups.absen',
      privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' })
    };
    const t0 = 1_767_000_000_000;
    const jwt1 = getApnsJwt(cfg, t0);
    const jwt2 = getApnsJwt(cfg, t0 + 15 * 60 * 1000);
    const jwt3 = getApnsJwt(cfg, t0 + 41 * 60 * 1000);
    assert.equal(jwt1, jwt2);
    assert.notEqual(jwt1, jwt3);

    const [h, p, s] = jwt1.split('.');
    assert.equal(
      crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')),
      true
    );
  });

  await t.test('disables third-party ntfy by default and registers web push subscriptions cleanly', () => {
    assert.equal(getNtfyConfig().enabled, false);
    const ntfyInfo = getNtfyTopicsForUser({ canHandleTicket: true, canManageTicket: true }, testUser);
    assert.equal(ntfyInfo.topics.length, 0);

    const subEcdh = crypto.createECDH('prime256v1');
    subEcdh.generateKeys();
    const saved = registerWebPushSubscription(testUser, {
      endpoint: 'https://web.push.apple.com/test-endpoint-kov-99871',
      keys: {
        p256dh: subEcdh.getPublicKey().toString('base64url'),
        auth: crypto.randomBytes(16).toString('base64url')
      }
    }, 'Mozilla/5.0 (iPhone)');
    assert.ok(saved.endpoint.includes('web.push.apple.com'));

    const status = getPushConfigStatus();
    assert.equal(status.web_push_configured, true);
    assert.ok(status.registered_web_subscriptions >= 1);
  });

  await t.test('mobile notification endpoints enforce Bearer auth and persist FCM/WebPush registrations', async () => {
    const activeUser = db.sqlite.prepare("SELECT id, username FROM users WHERE account_status = 'active' ORDER BY id ASC LIMIT 1").get();
    if (!activeUser) return;
    const { token: bearer } = createMobileToken(activeUser.id);

    const app = express();
    app.use(express.json());
    app.use(createTicketRoutes());
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const testFcmTok = `test-http-fcm-${Date.now()}`;
    const testEndpoint = `https://web.push.apple.com/test-http-${Date.now()}`;

    try {
      const vapidRes = await fetch(`${base}/api/mobile/notifications/vapid-public-key`);
      assert.equal(vapidRes.status, 200);
      const vapidJson = await vapidRes.json();
      assert.equal(vapidJson.success, true);
      assert.ok(vapidJson.publicKey.length > 40);

      const unauthRes = await fetch(`${base}/api/mobile/notifications/register-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ push_token: testFcmTok, platform: 'android' })
      });
      assert.equal(unauthRes.status, 401);

      const regRes = await fetch(`${base}/api/mobile/notifications/register-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
        body: JSON.stringify({
          push_token: testFcmTok,
          platform: 'android',
          token_type: 'fcm',
          app_env: 'production',
          app_version: '1.0.2'
        })
      });
      assert.equal(regRes.status, 200);
      const regJson = await regRes.json();
      assert.equal(regJson.success, true);
      assert.equal(regJson.token_type, 'fcm');

      const subEcdh = crypto.createECDH('prime256v1');
      subEcdh.generateKeys();
      const webRes = await fetch(`${base}/api/mobile/notifications/register-web-push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
        body: JSON.stringify({
          subscription: {
            endpoint: testEndpoint,
            keys: {
              p256dh: subEcdh.getPublicKey().toString('base64url'),
              auth: crypto.randomBytes(16).toString('base64url')
            }
          }
        })
      });
      assert.equal(webRes.status, 200);
      const webJson = await webRes.json();
      assert.equal(webJson.success, true);

      const unregRes = await fetch(`${base}/api/mobile/notifications/unregister`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
        body: JSON.stringify({ push_token: testFcmTok, endpoint: testEndpoint })
      });
      assert.equal(unregRes.status, 200);
      const unregJson = await unregRes.json();
      assert.equal(unregJson.success, true);
      assert.equal(unregJson.removed, 2);
    } finally {
      db.sqlite.prepare('DELETE FROM mobile_push_tokens WHERE push_token = ?').run(testFcmTok);
      db.sqlite.prepare('DELETE FROM web_push_subscriptions WHERE endpoint = ?').run(testEndpoint);
      db.sqlite.prepare('DELETE FROM mobile_tokens WHERE token = ?').run(bearer);
      await new Promise((resolve) => server.close(resolve));
    }
  });

  await t.test('encrypts Firebase FCM Service Account JSON at rest and enforces superadmin RBAC routes', async () => {
    const prevEnvJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const prevEnvPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
    const prevRow = db.sqlite.prepare("SELECT value FROM system_settings WHERE key = 'fcm_service_account_json'").get();
    const maxLogIdRow = db.sqlite.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM push_delivery_logs').get();
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_PATH;

    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    });
    const fakeServiceAccount = {
      type: 'service_account',
      project_id: 'kov-test-fcm-project',
      private_key_id: 'test-key-id-01',
      private_key: privateKey,
      client_email: 'firebase-adminsdk-test@kov-test-fcm-project.iam.gserviceaccount.com',
      client_id: '123456789012345678901'
    };

    const app = express();
    app.use(express.json());
    let mockUser = null;
    app.use((req, _res, next) => {
      req.session = mockUser ? { user: mockUser } : {};
      next();
    });
    app.use(createTicketRoutes());
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // Invalid Service Account JSON must reject
      assert.throws(() => saveFirebaseServiceAccount({ project_id: 'missing-fields' }));
      assert.throws(() => saveFirebaseServiceAccount(JSON.stringify({
        project_id: 'bad-key',
        client_email: 'bot@bad-key.iam.gserviceaccount.com',
        private_key: 'not-a-valid-pem-key'
      })));

      // Service save encrypts in SQLite and decrypts via loadFirebaseServiceAccount()
      const savedMeta = saveFirebaseServiceAccount(JSON.stringify(fakeServiceAccount));
      assert.equal(savedMeta.project_id, 'kov-test-fcm-project');
      assert.equal(savedMeta.client_email, fakeServiceAccount.client_email);

      const storedRow = db.sqlite.prepare("SELECT value FROM system_settings WHERE key = 'fcm_service_account_json'").get();
      assert.ok(storedRow && storedRow.value.startsWith('enc:v1:'));
      assert.equal(storedRow.value.includes('BEGIN PRIVATE KEY'), false);

      const loaded = loadFirebaseServiceAccount();
      assert.equal(loaded.project_id, 'kov-test-fcm-project');
      assert.equal(loaded.client_email, fakeServiceAccount.client_email);
      assert.equal(loaded.private_key, privateKey.trim());
      assert.equal(getPushConfigStatus().fcm_configured, true);

      const cleared = clearFirebaseServiceAccount();
      assert.equal(cleared.cleared, true);
      assert.equal(getPushConfigStatus().fcm_configured, false);

      // Unauthenticated -> 401
      const unauthSave = await fetch(`${base}/api/notifications/fcm-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service_account_json: fakeServiceAccount })
      });
      assert.equal(unauthSave.status, 401);

      // Non-superadmin (hr & karyawan) -> 403
      for (const nonAdminRole of ['hr', 'karyawan']) {
        mockUser = { id: 99872, username: `role_${nonAdminRole}`, role: nonAdminRole };
        const deniedSave = await fetch(`${base}/api/notifications/fcm-config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ service_account_json: fakeServiceAccount })
        });
        assert.equal(deniedSave.status, 403);

        const deniedDel = await fetch(`${base}/api/notifications/fcm-config`, { method: 'DELETE' });
        assert.equal(deniedDel.status, 403);

        const deniedTest = await fetch(`${base}/api/notifications/test-devices`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Denied' })
        });
        assert.equal(deniedTest.status, 403);
      }

      // Superadmin -> 400 on malformed JSON, 200 on valid save + test + delete
      mockUser = { id: 1, username: 'superadmin', role: 'superadmin' };
      const badReq = await fetch(`${base}/api/notifications/fcm-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service_account_json: '{bad json' })
      });
      assert.equal(badReq.status, 400);

      const okSave = await fetch(`${base}/api/notifications/fcm-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service_account_json: JSON.stringify(fakeServiceAccount) })
      });
      assert.equal(okSave.status, 200);
      const okSaveJson = await okSave.json();
      assert.equal(okSaveJson.success, true);
      assert.equal(okSaveJson.status.fcm_configured, true);

      const okTest = await fetch(`${base}/api/notifications/test-devices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Test Superadmin Push', body: 'Verifikasi unit test' })
      });
      assert.equal(okTest.status, 200);
      const okTestJson = await okTest.json();
      assert.equal(okTestJson.success, true);
      assert.ok(Array.isArray(okTestJson.logs));

      const okDel = await fetch(`${base}/api/notifications/fcm-config`, { method: 'DELETE' });
      assert.equal(okDel.status, 200);
      const okDelJson = await okDel.json();
      assert.equal(okDelJson.success, true);
      assert.equal(okDelJson.status.fcm_configured, false);
    } finally {
      if (prevEnvJson !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevEnvJson;
      else delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      if (prevEnvPath !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT_PATH = prevEnvPath;
      else delete process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
      if (prevRow && prevRow.value !== undefined) {
        db.sqlite.prepare("INSERT INTO system_settings (key, value) VALUES ('fcm_service_account_json', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(prevRow.value);
      } else {
        db.sqlite.prepare("DELETE FROM system_settings WHERE key = 'fcm_service_account_json'").run();
      }
      db.sqlite.prepare('DELETE FROM push_delivery_logs WHERE id > ?').run(Number(maxLogIdRow?.max_id || 0));
      resetPushCachesForTests();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
