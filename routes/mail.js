const express = require('express');
const { requireAuth, requireAccountApprover } = require('../middleware/auth');
const {
  getMailSettings,
  saveMailSettings,
  verifyMailConnection,
  sendMail,
  listMailLogs
} = require('../services/mailService');

module.exports = function createMailRoutes() {
  const router = express.Router();

  router.get('/admin/mail', requireAuth, requireAccountApprover, async (req, res) => {
    try {
      const settings = getMailSettings();
      const status = await verifyMailConnection();
      const logs = listMailLogs(30);
      res.render('mail_settings', {
        active: 'mail',
        user: req.session.user,
        settings,
        status,
        logs
      });
    } catch (err) {
      res.status(500).send('Gagal memuat halaman integrasi mail server.');
    }
  });

  router.post('/api/mail/settings', requireAuth, requireAccountApprover, (req, res) => {
    try {
      const saved = saveMailSettings(req.body || {});
      res.json({ success: true, settings: saved, message: 'Pengaturan mail server disimpan.' });
    } catch (err) {
      res.status(400).json({ success: false, error: err?.message || 'Gagal menyimpan pengaturan.' });
    }
  });

  router.post('/api/mail/test', requireAuth, requireAccountApprover, async (req, res) => {
    try {
      const to = String(req.body?.to || '').trim();
      const subject = String(req.body?.subject || 'Uji Koneksi KOV Internal -> mail.kovgroups.com').trim();
      const text = String(req.body?.message || 'Email ini dikirim otomatis dari portal https://internal.kovgroups.com melalui mail.kovgroups.com.').trim();
      const result = await sendMail({ to, subject, text });
      res.json({
        success: true,
        messageId: result.messageId,
        message: `Email uji coba berhasil dikirim ke ${to}!`
      });
    } catch (err) {
      res.status(400).json({ success: false, error: err?.message || 'Gagal mengirim email uji coba.' });
    }
  });

  return router;
};
