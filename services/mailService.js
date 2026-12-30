const nodemailer = require('nodemailer');
const db = require('../db');

function ensureMailTables() {
  db.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS mail_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sent',
      message_id TEXT DEFAULT '',
      error TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

ensureMailTables();

function getMailSettings() {
  const defaults = {
    smtp_host: process.env.SMTP_HOST || 'mail.kovgroups.com',
    smtp_port: Number(process.env.SMTP_PORT || 465),
    smtp_secure: String(process.env.SMTP_SECURE || 'true').toLowerCase() !== 'false',
    smtp_user: process.env.SMTP_USER || 'noreply@kovgroups.com',
    mail_from: process.env.MAIL_FROM || 'KOV Internal <noreply@kovgroups.com>',
    webmail_url: process.env.MAIL_WEBMAIL_URL || 'https://mail.kovgroups.com',
    ticket_notify_emails: process.env.TICKET_NOTIFY_EMAILS || ''
  };
  try {
    const row = db.sqlite.prepare('SELECT value FROM app_settings WHERE key = ?').get('mail_settings');
    if (row && row.value) {
      const parsed = JSON.parse(row.value);
      return {
        ...defaults,
        mail_from: parsed.mail_from || defaults.mail_from,
        webmail_url: parsed.webmail_url || defaults.webmail_url,
        ticket_notify_emails: parsed.ticket_notify_emails !== undefined ? String(parsed.ticket_notify_emails) : defaults.ticket_notify_emails
      };
    }
  } catch {
    // Fallback to env defaults
  }
  return defaults;
}

function saveMailSettings(payload = {}) {
  const current = getMailSettings();
  const next = {
    mail_from: String(payload.mail_from || current.mail_from).trim(),
    webmail_url: String(payload.webmail_url || current.webmail_url).trim() || 'https://mail.kovgroups.com',
    ticket_notify_emails: String(payload.ticket_notify_emails ?? current.ticket_notify_emails).trim()
  };
  db.sqlite.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ('mail_settings', ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
  ).run(JSON.stringify(next));
  return getMailSettings();
}

function createTransporter(cfg = getMailSettings()) {
  const pass = process.env.SMTP_PASS || '';
  if (!cfg.smtp_host || !cfg.smtp_user || !pass) {
    return null;
  }
  return nodemailer.createTransport({
    host: cfg.smtp_host,
    port: cfg.smtp_port,
    secure: cfg.smtp_secure,
    auth: {
      user: cfg.smtp_user,
      pass
    },
    tls: {
      rejectUnauthorized: false
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });
}

async function verifyMailConnection() {
  const cfg = getMailSettings();
  const transporter = createTransporter(cfg);
  if (!transporter) {
    return {
      configured: false,
      connected: false,
      host: cfg.smtp_host,
      port: cfg.smtp_port,
      user: cfg.smtp_user,
      webmailUrl: cfg.webmail_url,
      error: 'SMTP_PASS belum dikonfigurasi di environment server.'
    };
  }
  try {
    await transporter.verify();
    return {
      configured: true,
      connected: true,
      host: cfg.smtp_host,
      port: cfg.smtp_port,
      user: cfg.smtp_user,
      webmailUrl: cfg.webmail_url,
      error: null
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      host: cfg.smtp_host,
      port: cfg.smtp_port,
      user: cfg.smtp_user,
      webmailUrl: cfg.webmail_url,
      error: err?.message || 'Gagal terhubung ke SMTP server.'
    };
  }
}

async function sendMail({ to, subject, html, text }) {
  const recipient = String(to || '').trim();
  const cleanSubject = String(subject || '').trim();
  if (!recipient) throw new Error('Alamat email tujuan wajib diisi.');
  if (!cleanSubject) throw new Error('Subjek email wajib diisi.');

  const cfg = getMailSettings();
  const transporter = createTransporter(cfg);
  if (!transporter) {
    throw new Error('Konfigurasi SMTP belum lengkap (SMTP_PASS kosong).');
  }

  try {
    const info = await transporter.sendMail({
      from: cfg.mail_from,
      to: recipient,
      subject: cleanSubject,
      text: text || '',
      html: html || `<p>${String(text || '').replace(/\n/g, '<br>')}</p>`
    });
    db.sqlite.prepare(
      'INSERT INTO mail_logs (recipient, subject, status, message_id) VALUES (?, ?, ?, ?)'
    ).run(recipient, cleanSubject, 'sent', String(info.messageId || ''));
    return { success: true, messageId: info.messageId };
  } catch (err) {
    db.sqlite.prepare(
      'INSERT INTO mail_logs (recipient, subject, status, error) VALUES (?, ?, ?, ?)'
    ).run(recipient, cleanSubject, 'failed', String(err?.message || 'Unknown error'));
    throw err;
  }
}

function listMailLogs(limit = 30) {
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
  return db.sqlite.prepare('SELECT * FROM mail_logs ORDER BY id DESC LIMIT ?').all(safeLimit);
}

async function sendTicketNotificationEmail({ ticket, eventLabel = 'Update Ticket', to = '' } = {}) {
  if (!ticket) return { skipped: true };
  const cfg = getMailSettings();
  const recipients = String(to || cfg.ticket_notify_emails || '').trim();
  if (!recipients) return { skipped: true };

  const subject = `[KOV Ticket] ${eventLabel}: ${ticket.no_ticket || ticket.ticket_code} — ${ticket.outlet}`;
  const html = `
    <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 600px;">
      <h2 style="color: #166534; margin-bottom: 8px;">${eventLabel}</h2>
      <p style="margin-top: 0; color: #475569;">Notifikasi otomatis dari Portal Internal KOV.</p>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; color: #64748b;">No. Ticket</td><td><strong>${ticket.no_ticket || ticket.ticket_code}</strong></td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Outlet</td><td>${ticket.outlet}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Kategori / Divisi</td><td>${ticket.kategori} · ${ticket.target_divisi} (${ticket.prioritas})</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Barang / Kendala</td><td><strong>${ticket.judul || ticket.judul_barang}</strong></td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Status</td><td><strong>${ticket.status}</strong></td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Teknisi / IT</td><td>${ticket.assigned_to_nama || ticket.assigned_to_username || 'Belum ditugaskan'}</td></tr>
      </table>
      <p style="margin-top: 16px;">
        <a href="https://internal.kovgroups.com/admin/tickets/${ticket.id}/report" style="background: #166534; color: #fff; padding: 10px 16px; text-decoration: none; border-radius: 6px; display: inline-block;">
          Lihat Detail &amp; Report Ticket
        </a>
      </p>
    </div>
  `;
  return sendMail({ to: recipients, subject, html, text: `${subject}\nStatus: ${ticket.status}` });
}

module.exports = {
  getMailSettings,
  saveMailSettings,
  verifyMailConnection,
  sendMail,
  listMailLogs,
  sendTicketNotificationEmail
};
