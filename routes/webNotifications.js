/**
 * routes/webNotifications.js
 * Session-authenticated REST + SSE routes for Role-Targeted Web App Notifications.
 */
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const {
  listUserWebNotifications,
  getUnreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead,
  deleteUserNotification,
  getRoleNotificationSummary,
  subscribeUserNotificationStream,
  notifyUsers
} = require('../services/webNotificationService');

module.exports = function createWebNotificationRoutes() {
  const router = express.Router();

  router.get('/api/web-notifications', requireAuth, (req, res) => {
    try {
      const uid = req.session.user.id;
      const limit = req.query.limit || 40;
      const unreadOnly = req.query.unread === '1' || req.query.unread === 'true';
      const notifications = listUserWebNotifications(uid, { limit, unreadOnly });
      const unread_count = getUnreadNotificationCount(uid);
      const role_summary = getRoleNotificationSummary(req.session.user);
      res.json({
        success: true,
        unread_count,
        notifications,
        role_summary
      });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Gagal memuat daftar notifikasi.' });
    }
  });

  router.get('/api/web-notifications/stream', requireAuth, (req, res) => {
    subscribeUserNotificationStream(req, res);
  });

  router.post('/api/web-notifications/read-all', requireAuth, (req, res) => {
    try {
      const uid = req.session.user.id;
      const updated = markAllNotificationsRead(uid);
      res.json({
        success: true,
        updated,
        unread_count: getUnreadNotificationCount(uid)
      });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Gagal menandai semua notifikasi.' });
    }
  });

  router.post('/api/web-notifications/:id/read', requireAuth, (req, res) => {
    try {
      const uid = req.session.user.id;
      const ok = markNotificationRead(uid, req.params.id);
      res.json({
        success: true,
        marked: ok,
        unread_count: getUnreadNotificationCount(uid)
      });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Gagal memperbarui status notifikasi.' });
    }
  });

  router.delete('/api/web-notifications/:id', requireAuth, (req, res) => {
    try {
      const uid = req.session.user.id;
      const removed = deleteUserNotification(uid, req.params.id);
      res.json({
        success: true,
        removed,
        unread_count: getUnreadNotificationCount(uid)
      });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Gagal menghapus notifikasi.' });
    }
  });

  router.post('/api/web-notifications/test', requireAuth, async (req, res) => {
    try {
      const u = req.session.user;
      const summary = getRoleNotificationSummary(u);
      const out = await notifyUsers([{ userId: u.id, targetUrl: summary.home_url }], {
        eventType: 'web_notif_test',
        category: 'sistem',
        title: `Tes Notifikasi Web KOV (${String(u.role || '').toUpperCase()})`,
        body: `Notifikasi aktif untuk @${u.username}. Fokus role: ${summary.scopes.join(', ')}.`,
        priority: 'high',
        actorId: u.id,
        actorNama: u.nama || u.username,
        mobileUrl: '/absen-app/',
        tag: `web-test-${u.id}-${Date.now()}`
      });
      res.json({
        success: true,
        delivered: out.count,
        unread_count: getUnreadNotificationCount(u.id),
        role_summary: summary
      });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Gagal mengirim notifikasi uji.' });
    }
  });

  return router;
};
