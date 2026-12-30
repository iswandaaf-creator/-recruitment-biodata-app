const test = require('node:test');
const assert = require('node:assert/strict');
const { getMailSettings, saveMailSettings } = require('./mailService');

test('mailService', async (t) => {
  await t.test('reads default mail.kovgroups.com settings and persists updates', () => {
    const prev = getMailSettings();
    const saved = saveMailSettings({
      mail_from: 'KOV Internal <noreply@kovgroups.com>',
      webmail_url: 'https://mail.kovgroups.com',
      ticket_notify_emails: 'iswanda.ad@kovgroups.com'
    });
    assert.equal(saved.smtp_host, 'mail.kovgroups.com');
    assert.equal(saved.webmail_url, 'https://mail.kovgroups.com');
    assert.equal(saved.ticket_notify_emails, 'iswanda.ad@kovgroups.com');

    saveMailSettings({
      mail_from: prev.mail_from,
      webmail_url: prev.webmail_url,
      ticket_notify_emails: prev.ticket_notify_emails
    });
  });
});
