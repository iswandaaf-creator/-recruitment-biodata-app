/**
 * Persistent express-session store backed by the app's SQLite database.
 * Replaces the default MemoryStore (sessions lost on restart, RAM leak).
 * Uses the shared DatabaseSync handle from db.js; all ops are synchronous
 * internally and reported via nextTick callbacks per express-session API.
 */
const session = require('express-session');
const db = require('../db');

const sqlite = db.sqlite;
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
`);

function expiryOf(sess) {
  if (sess && sess.cookie && sess.cookie.expires) return new Date(sess.cookie.expires).getTime();
  return Date.now() + 2 * 60 * 60 * 1000;
}

class SqliteSessionStore extends session.Store {
  constructor(options = {}) {
    super(options);
    this.purgeExpired();
    const intervalMs = options.cleanupIntervalMs || 15 * 60 * 1000;
    this._cleanupTimer = setInterval(() => this.purgeExpired(), intervalMs);
    if (this._cleanupTimer && typeof this._cleanupTimer.unref === 'function') {
      this._cleanupTimer.unref();
    }
  }

  purgeExpired() {
    try {
      sqlite.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
    } catch (e) {}
  }

  get(sid, cb) {
    try {
      const row = sqlite.prepare('SELECT data, expires_at FROM sessions WHERE sid = ?').get(sid);
      if (!row) return process.nextTick(() => cb(null, null));
      if (row.expires_at <= Date.now()) {
        sqlite.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
        return process.nextTick(() => cb(null, null));
      }
      process.nextTick(() => cb(null, JSON.parse(row.data)));
    } catch (e) {
      process.nextTick(() => cb(e));
    }
  }

  set(sid, sess, cb) {
    try {
      sqlite.prepare(
        'INSERT INTO sessions (sid, expires_at, data) VALUES (?, ?, ?) ' +
        'ON CONFLICT(sid) DO UPDATE SET expires_at = excluded.expires_at, data = excluded.data'
      ).run(sid, expiryOf(sess), JSON.stringify(sess));
      if (cb) process.nextTick(() => cb(null));
    } catch (e) {
      if (cb) process.nextTick(() => cb(e));
    }
  }

  destroy(sid, cb) {
    try {
      sqlite.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
      if (cb) process.nextTick(() => cb(null));
    } catch (e) {
      if (cb) process.nextTick(() => cb(e));
    }
  }

  touch(sid, sess, cb) {
    try {
      sqlite.prepare('UPDATE sessions SET expires_at = ? WHERE sid = ?').run(expiryOf(sess), sid);
      if (cb) process.nextTick(() => cb(null));
    } catch (e) {
      if (cb) process.nextTick(() => cb(e));
    }
  }
}

module.exports = SqliteSessionStore;
