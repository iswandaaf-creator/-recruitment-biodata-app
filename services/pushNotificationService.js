const http = require('http');
const https = require('https');
const db = require('../db');

function ensurePushTokensTable() {
  db.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS mobile_push_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      push_token TEXT NOT NULL UNIQUE,
      platform TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_mobile_push_user ON mobile_push_tokens(user_id);
  `);
}

ensurePushTokensTable();

function registerPushToken(user, { push_token, platform = '' } = {}) {
  const token = String(push_token || '').trim();
  if (!user || !user.id || !token) {
    throw new Error('User dan push_token wajib diisi.');
  }
  db.sqlite.prepare(
    `INSERT INTO mobile_push_tokens (user_id, username, push_token, platform, updated_at)
     VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(push_token) DO UPDATE SET
       user_id = excluded.user_id,
       username = excluded.username,
       platform = excluded.platform,
       updated_at = CURRENT_TIMESTAMP`
  ).run(user.id, String(user.username || ''), token, String(platform || ''));
  return { user_id: user.id, push_token: token, platform };
}

async function dispatchExpoMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return { sent: 0 };
  const chunks = [];
  for (let i = 0; i < messages.length; i += 90) {
    chunks.push(messages.slice(i, i + 90));
  }
  let sent = 0;
  for (const chunk of chunks) {
    try {
      const res = await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-encoding': 'gzip, deflate',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(chunk)
      });
      if (res.ok) sent += chunk.length;
    } catch (err) {
      console.warn('[PUSH] Gagal mengirim push Expo:', err?.message || err);
    }
  }
  return { sent };
}

async function sendPushToUsers(userIds, { title, body, data = {}, channelId = 'tickets' } = {}) {
  const cleanIds = Array.from(new Set((userIds || []).map((id) => parseInt(id, 10)).filter(Number.isFinite)));
  if (!cleanIds.length) return { sent: 0 };
  const placeholders = cleanIds.map(() => '?').join(',');
  const rows = db.sqlite.prepare(
    `SELECT DISTINCT push_token FROM mobile_push_tokens WHERE user_id IN (${placeholders})`
  ).all(...cleanIds);
  const messages = rows
    .filter((r) => /^ExponentPushToken\[|^ExpoPushToken\[/.test(String(r.push_token || '')))
    .map((r) => ({
      to: r.push_token,
      sound: 'default',
      priority: 'high',
      channelId,
      title: String(title || 'Internal KOV Absen'),
      body: String(body || ''),
      data
    }));
  return dispatchExpoMessages(messages);
}

async function sendPushToAll({ title, body, data = {}, channelId = 'updates' } = {}) {
  const rows = db.sqlite.prepare('SELECT DISTINCT push_token FROM mobile_push_tokens').all();
  const messages = rows
    .filter((r) => /^ExponentPushToken\[|^ExpoPushToken\[/.test(String(r.push_token || '')))
    .map((r) => ({
      to: r.push_token,
      sound: 'default',
      priority: 'high',
      channelId,
      title: String(title || 'Internal KOV Absen'),
      body: String(body || ''),
      data
    }));
  return dispatchExpoMessages(messages);
}

function getNtfyConfig() {
  const baseUrl = String(process.env.NTFY_BASE_URL || 'https://ntfy.sh').replace(/\/+$/, '');
  const prefix = String(process.env.NTFY_TOPIC_PREFIX || 'kov-internal-9c4e7a').trim();
  return {
    baseUrl,
    prefix,
    topics: {
      engineer: `${prefix}-eng`,
      it: `${prefix}-it`,
      manager: `${prefix}-mgr`
    }
  };
}

function getNtfyTopicsForUser(perms = {}, user = {}) {
  const cfg = getNtfyConfig();
  const role = String(user.role || '').toLowerCase();
  const div = String(user.divisi || user.reviewer_divisions || '').toLowerCase();
  const list = [];
  if (perms.canHandleTicket) {
    if (role === 'it' || /\bit\b/.test(div)) {
      list.push({ label: 'Notif Ticket & JO IT', topic: cfg.topics.it, url: `${cfg.baseUrl}/${cfg.topics.it}` });
    } else {
      list.push({ label: 'Notif Ticket & JO Engineer', topic: cfg.topics.engineer, url: `${cfg.baseUrl}/${cfg.topics.engineer}` });
    }
  }
  if (perms.canManageTicket) {
    list.push({ label: 'Notif Semua Ticket (Manager)', topic: cfg.topics.manager, url: `${cfg.baseUrl}/${cfg.topics.manager}` });
  }
  return { baseUrl: cfg.baseUrl, topics: list };
}

async function sendNtfyPush({ topic, title, message, priority = 4, tags = 'wrench,bell', clickUrl = 'https://internal.kovgroups.com/admin/tickets' } = {}) {
  if (!topic || !message) return { skipped: true };
  const cfg = getNtfyConfig();
  const targetUrl = `${cfg.baseUrl}/${encodeURIComponent(topic)}`;
  const client = targetUrl.startsWith('http://') ? http : https;
  return new Promise((resolve) => {
    try {
      const req = client.request(
        targetUrl,
        {
          method: 'POST',
          family: 4,
          timeout: 8000,
          headers: {
            Title: String(title || 'KOV Internal Ticket').slice(0, 120),
            Priority: String(priority),
            Tags: String(tags),
            Click: String(clickUrl)
          }
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode }));
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error('ntfy request timeout'));
      });
      req.on('error', (err) => {
        console.warn('[NTFY] Gagal kirim notifikasi ntfy:', err?.message || err);
        resolve({ ok: false, error: err?.message });
      });
      req.write(String(message));
      req.end();
    } catch (err) {
      console.warn('[NTFY] Gagal kirim notifikasi ntfy:', err?.message || err);
      resolve({ ok: false, error: err?.message });
    }
  });
}

module.exports = {
  registerPushToken,
  sendPushToUsers,
  sendPushToAll,
  getNtfyConfig,
  getNtfyTopicsForUser,
  sendNtfyPush
};
