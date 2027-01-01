const express = require('express');
const fs = require('fs');
const path = require('path');
const { requireAuth, requireTicketAuth, requireSuperAdmin } = require('../middleware/auth');
const {
  getKovWhimsOutletsGeo,
  getUserByMobileToken,
  getMobileUserProfile
} = require('../services/selfieAttendanceService');
const {
  TICKET_DIR,
  getTicketPermissions,
  getTicketById,
  canUserViewTicket,
  createTicket,
  assignTicket,
  startTicket,
  closeTicket,
  listTicketsForUser,
  listAssignableTechnicians,
  listTicketManagerIds
} = require('../services/ticketService');
const {
  registerPushToken,
  registerWebPushSubscription,
  unregisterPushForUser,
  getVapidPublicKey,
  getPushConfigStatus,
  getRecentPushDeliveryLogs,
  saveFirebaseServiceAccount,
  clearFirebaseServiceAccount,
  sendPushToUsers,
  sendPushToAll,
  getNtfyConfig,
  getNtfyTopicsForUser,
  sendNtfyPush
} = require('../services/pushNotificationService');
const { notifyUsers } = require('../services/webNotificationService');
const { sendTicketNotificationEmail } = require('../services/mailService');

function notifyOnTicketCreated(ticket) {
  if (!ticket) return;
  sendTicketNotificationEmail({ ticket, eventLabel: 'Ticket Baru Dibuka' }).catch(() => {});

  const cfg = getNtfyConfig();
  const isIt = String(ticket.target_divisi || '').toLowerCase() === 'it';
  const priorityLevel = ticket.prioritas === 'Urgent' ? 'high' : 'normal';
  if (cfg.enabled) {
    const targetTopic = isIt ? cfg.topics.it : cfg.topics.engineer;
    const prio = ticket.prioritas === 'Urgent' ? 5 : 4;
    const ntfyTitle = `${ticket.assigned_to_id ? 'Job Order' : 'Ticket Baru'} ${ticket.target_divisi}: ${ticket.no_ticket}`;
    const ntfyMsg = `${ticket.kategori} (${ticket.prioritas}) · ${ticket.outlet}\n${ticket.judul}`;
    sendNtfyPush({ topic: targetTopic, title: ntfyTitle, message: ntfyMsg, priority: prio, clickUrl: `https://internal.kovgroups.com/admin/tickets/${ticket.id}/report` }).catch(() => {});
    sendNtfyPush({ topic: cfg.topics.manager, title: ntfyTitle, message: ntfyMsg, priority: prio, clickUrl: `https://internal.kovgroups.com/admin/tickets/${ticket.id}/report` }).catch(() => {});
  }

  const managerIds = listTicketManagerIds();
  if (ticket.assigned_to_id) {
    const recipients = Array.from(new Set([ticket.assigned_to_id, ...managerIds]));
    notifyUsers(
      recipients.map((id) => ({ userId: id, targetUrl: '/admin/tickets' })),
      {
        eventType: 'ticket_jo',
        category: 'ticket',
        title: `Job Order ${ticket.target_divisi}: ${ticket.no_ticket}`,
        body: `${ticket.kategori} (${ticket.prioritas}) · ${ticket.outlet} — ${ticket.judul}`,
        priority: priorityLevel,
        entityType: 'ticket',
        entityId: ticket.id,
        actorId: ticket.created_by_id || null,
        actorNama: ticket.created_by_nama || ticket.created_by_username || '',
        tag: `ticket-${ticket.id}`,
        mobileUrl: '/absen-app/',
        data: { type: 'ticket_jo', ticketId: ticket.id, priority: priorityLevel }
      }
    ).catch(() => {});
    return;
  }

  const targetRole = isIt ? 'it' : 'engineer';
  const techs = listAssignableTechnicians().filter((t) => t.role === targetRole);
  const recipients = Array.from(new Set([...techs.map((t) => t.id), ...managerIds]));
  if (recipients.length) {
    notifyUsers(
      recipients.map((id) => ({ userId: id, targetUrl: '/admin/tickets' })),
      {
        eventType: 'ticket_created',
        category: 'ticket',
        title: `Ticket Baru ${ticket.target_divisi}: ${ticket.no_ticket}`,
        body: `${ticket.kategori} (${ticket.prioritas}) · ${ticket.outlet} — ${ticket.judul}`,
        priority: priorityLevel,
        entityType: 'ticket',
        entityId: ticket.id,
        actorId: ticket.created_by_id || null,
        actorNama: ticket.created_by_nama || ticket.created_by_username || '',
        tag: `ticket-${ticket.id}`,
        mobileUrl: '/absen-app/',
        data: { type: 'ticket_new', ticketId: ticket.id, priority: priorityLevel }
      }
    ).catch(() => {});
  }
}

function notifyOnTicketAssigned(ticket) {
  if (!ticket || !ticket.assigned_to_id) return;
  sendTicketNotificationEmail({ ticket, eventLabel: 'Penugasan Job Order (JO)' }).catch(() => {});
  const cfg = getNtfyConfig();
  const isIt = String(ticket.target_divisi || '').toLowerCase() === 'it';
  const priorityLevel = ticket.prioritas === 'Urgent' ? 'high' : 'normal';
  if (cfg.enabled) {
    sendNtfyPush({
      topic: isIt ? cfg.topics.it : cfg.topics.engineer,
      title: `Job Order Baru: ${ticket.no_ticket}`,
      message: `${ticket.kategori} · ${ticket.outlet} — ${ticket.judul} (Teknisi: ${ticket.assigned_to_nama || ticket.assigned_to_username})`,
      priority: ticket.prioritas === 'Urgent' ? 5 : 4,
      clickUrl: `https://internal.kovgroups.com/admin/tickets/${ticket.id}/report`
    }).catch(() => {});
  }
  notifyUsers(
    [{ userId: ticket.assigned_to_id, targetUrl: '/admin/tickets' }],
    {
      eventType: 'ticket_jo',
      category: 'ticket',
      title: `Job Order Baru: ${ticket.no_ticket}`,
      body: `${ticket.kategori} (${ticket.prioritas}) · ${ticket.outlet} — ${ticket.judul}`,
      priority: priorityLevel,
      entityType: 'ticket',
      entityId: ticket.id,
      tag: `ticket-${ticket.id}`,
      mobileUrl: '/absen-app/',
      data: { type: 'ticket_jo', ticketId: ticket.id, priority: priorityLevel }
    }
  ).catch(() => {});
}

function notifyOnTicketStarted(ticket) {
  if (!ticket) return;
  const recipients = Array.from(new Set([ticket.created_by_id, ...listTicketManagerIds()].filter(Boolean)));
  if (!recipients.length) return;
  notifyUsers(
    recipients.map((id) => ({ userId: id, targetUrl: '/admin/tickets' })),
    {
      eventType: 'ticket_started',
      category: 'ticket',
      title: `Ticket Diproses: ${ticket.no_ticket}`,
      body: `${ticket.outlet} — ${ticket.judul} sedang ditangani oleh ${ticket.assigned_to_nama || ticket.assigned_to_username || 'Teknisi'}.`,
      priority: 'normal',
      entityType: 'ticket',
      entityId: ticket.id,
      actorId: ticket.assigned_to_id || null,
      actorNama: ticket.assigned_to_nama || ticket.assigned_to_username || '',
      tag: `ticket-start-${ticket.id}`,
      mobileUrl: '/absen-app/',
      data: { type: 'ticket_started', ticketId: ticket.id }
    }
  ).catch(() => {});
}

function notifyOnTicketClosed(ticket) {
  if (!ticket) return;
  sendTicketNotificationEmail({ ticket, eventLabel: 'Ticket Selesai (Closed)' }).catch(() => {});
  const recipients = Array.from(new Set([ticket.created_by_id, ...listTicketManagerIds()].filter(Boolean)));
  if (!recipients.length) return;
  notifyUsers(
    recipients.map((id) => ({ userId: id, targetUrl: `/admin/tickets/${ticket.id}/report` })),
    {
      eventType: 'ticket_closed',
      category: 'ticket',
      title: `Ticket Selesai: ${ticket.no_ticket}`,
      body: `${ticket.outlet} — ${ticket.judul} telah diselesaikan.`,
      priority: 'normal',
      entityType: 'ticket',
      entityId: ticket.id,
      actorId: ticket.assigned_to_id || null,
      actorNama: ticket.assigned_to_nama || ticket.assigned_to_username || '',
      tag: `ticket-${ticket.id}`,
      mobileUrl: '/absen-app/',
      data: { type: 'ticket_closed', ticketId: ticket.id }
    }
  ).catch(() => {});
}

const requireMobileBearer = (req, res, next) => {
  const authHeader = String(req.headers.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const user = getUserByMobileToken(token);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Sesi mobile tidak valid atau kedaluwarsa.' });
  }
  req.mobileUser = { ...user, ...getMobileUserProfile(user) };
  next();
};

const handleError = (res, err) => {
  const code = err?.statusCode || (err?.message ? 400 : 500);
  return res.status(code).json({ success: false, error: err?.message || 'Terjadi kesalahan pada server.' });
};

module.exports = function createTicketRoutes() {
  const router = express.Router();

  // Web Page: Ticket Perbaikan / Gangguan / Service & Job Order
  router.get('/admin/tickets', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const user = req.session.user;
      const perms = getTicketPermissions(user);
      const status = String(req.query.status || '').trim();
      const target_divisi = String(req.query.target_divisi || '').trim();
      const tickets = listTicketsForUser(user, { status, target_divisi, limit: 150 });
      const technicians = perms.canManageTicket ? listAssignableTechnicians() : [];
      const counts = {
        total: tickets.length,
        open: tickets.filter((t) => t.status === 'Open').length,
        on_process: tickets.filter((t) => t.status === 'On Process').length,
        closed: tickets.filter((t) => t.status === 'Closed').length
      };
      res.render('tickets_admin', {
        user,
        perms,
        tickets,
        technicians,
        outlets: getKovWhimsOutletsGeo(),
        counts,
        statusFilter: status,
        divisiFilter: target_divisi
      });
    } catch (err) {
      res.status(500).send('Gagal memuat halaman tiket.');
    }
  });

  // Web Page: Printable / Saveable PDF Report for a Ticket
  router.get('/admin/tickets/:id/report', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const ticket = getTicketById(req.params.id);
      if (!ticket) {
        return res.status(404).send('Ticket tidak ditemukan.');
      }
      if (!canUserViewTicket(req.session.user, ticket)) {
        return res.status(403).send('<h3>403 Forbidden: Ticket ini bukan milik akun Anda.</h3><a href="/admin/tickets">Kembali</a>');
      }
      res.render('ticket_report', {
        user: req.session.user,
        ticket
      });
    } catch (err) {
      res.status(500).send('Gagal memuat laporan ticket.');
    }
  });

  // Web API: Create / Assign / Start / Close
  router.post('/api/tickets/create', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const ticket = createTicket(req.body || {}, req.session.user);
      notifyOnTicketCreated(ticket);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/tickets/:id/assign', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const ticket = assignTicket(req.params.id, req.body?.assignee_id || 'auto', req.session.user);
      notifyOnTicketAssigned(ticket);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/tickets/:id/start', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const ticket = startTicket(req.params.id, req.session.user);
      notifyOnTicketStarted(ticket);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/tickets/:id/close', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const ticket = closeTicket(req.params.id, req.body || {}, req.session.user);
      notifyOnTicketClosed(ticket);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Ticket completion photo serving
  router.get('/api/tickets/photo/:filename', (req, res) => {
    const webUser = req.session && req.session.user ? req.session.user : null;
    const auth = String(req.headers.authorization || '');
    const bearerUser = auth.startsWith('Bearer ') ? getUserByMobileToken(auth.slice(7).trim()) : null;
    const currentUser = webUser || bearerUser;
    if (!currentUser) return res.status(401).send('Unauthorized');
    const safeName = path.basename(String(req.params.filename || ''));
    if (!safeName) return res.status(400).send('Invalid filename');
    const filePath = path.join(TICKET_DIR, safeName);
    if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
    res.sendFile(filePath);
  });

  // Mobile Bearer API
  router.get('/api/mobile/tickets/bootstrap', requireMobileBearer, (req, res) => {
    try {
      const perms = getTicketPermissions(req.mobileUser);
      if (!perms.hasTicketAccess) {
        return res.status(403).json({ success: false, error: 'Akun Anda tidak memiliki akses fitur Ticket.' });
      }
      const status = String(req.query.status || '').trim();
      const target_divisi = String(req.query.target_divisi || '').trim();
      const tickets = listTicketsForUser(req.mobileUser, { status, target_divisi, limit: 120 });
      const technicians = perms.canManageTicket ? listAssignableTechnicians() : [];
      const ntfy = getNtfyTopicsForUser(perms, req.mobileUser);
      res.json({
        success: true,
        permissions: perms,
        tickets,
        technicians,
        outlets: getKovWhimsOutletsGeo(),
        ntfy
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/api/mobile/notifications/vapid-public-key', (req, res) => {
    try {
      res.json({ success: true, publicKey: getVapidPublicKey() });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/notifications/register-token', requireMobileBearer, (req, res) => {
    try {
      const saved = registerPushToken(req.mobileUser, req.body || {});
      res.json({ success: true, ...saved });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/notifications/register-web-push', requireMobileBearer, (req, res) => {
    try {
      const sub = req.body?.subscription || req.body || {};
      const saved = registerWebPushSubscription(req.mobileUser, sub, req.headers['user-agent'] || '', 'mobile');
      res.json({ success: true, ...saved });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/notifications/unregister', requireMobileBearer, (req, res) => {
    try {
      const removed = unregisterPushForUser(req.mobileUser, req.body || {});
      res.json({ success: true, ...removed });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/notifications/test', requireMobileBearer, async (req, res) => {
    try {
      const result = await sendPushToUsers([req.mobileUser.id], {
        title: 'Tes Notifikasi KOV Absen',
        body: `Notifikasi push aktif untuk @${req.mobileUser.username}.`,
        priority: 'high',
        channelId: 'tickets',
        tag: `test-${req.mobileUser.id}`,
        url: '/absen-app/',
        data: { type: 'test_push' }
      });
      res.json({ success: true, result });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Web session endpoints for Safari PWA Web Push & Admin diagnostics
  router.get('/api/notifications/vapid-public-key', requireAuth, (req, res) => {
    try {
      res.json({ success: true, publicKey: getVapidPublicKey() });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/notifications/register-web-push', requireAuth, (req, res) => {
    try {
      const sub = req.body?.subscription || req.body || {};
      const appScope = String(req.body?.app_scope || 'portal').toLowerCase() === 'mobile' ? 'mobile' : 'portal';
      const saved = registerWebPushSubscription(req.session.user, sub, req.headers['user-agent'] || '', appScope);
      res.json({ success: true, ...saved });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/notifications/test', requireAuth, async (req, res) => {
    try {
      const out = await notifyUsers([{ userId: req.session.user.id }], {
        eventType: 'web_notif_test',
        category: 'sistem',
        title: 'Tes Notifikasi KOV Portal',
        body: `Notifikasi aktif untuk @${req.session.user.username} (${req.session.user.role}).`,
        priority: 'high',
        channelId: 'tickets',
        tag: `test-${req.session.user.id}`,
        mobileUrl: '/absen-app/',
        data: { type: 'test_push' }
      });
      res.json({ success: true, result: { sent: out.count } });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/api/notifications/status', requireAuth, (req, res) => {
    const role = String(req.session.user?.role || '').toLowerCase();
    if (!['superadmin', 'it'].includes(role)) {
      return res.status(403).json({ success: false, error: 'Akses ditolak.' });
    }
    try {
      res.json({
        success: true,
        status: getPushConfigStatus(),
        logs: getRecentPushDeliveryLogs(30)
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/notifications/fcm-config', requireAuth, requireSuperAdmin, (req, res) => {
    try {
      const rawJson = req.body?.service_account_json ?? req.body;
      const saved = saveFirebaseServiceAccount(rawJson);
      res.json({
        success: true,
        message: `Konfigurasi Firebase FCM v1 tersimpan (${saved.project_id}).`,
        status: getPushConfigStatus()
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.delete('/api/notifications/fcm-config', requireAuth, requireSuperAdmin, (req, res) => {
    try {
      clearFirebaseServiceAccount();
      res.json({
        success: true,
        message: 'Konfigurasi Firebase FCM v1 berhasil dihapus.',
        status: getPushConfigStatus()
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/notifications/test-devices', requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const result = await sendPushToAll({
        title: 'Tes Broadcast KOV Absen',
        body: 'Pengujian pengiriman push notification Android/Web dari portal KOV.',
        priority: 'high',
        channelId: 'tickets',
        tag: `admin-test-${Date.now()}`,
        url: '/absen-app/',
        data: { type: 'test_push' }
      });
      res.json({
        success: true,
        result,
        status: getPushConfigStatus(),
        logs: getRecentPushDeliveryLogs(20)
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/tickets/create', requireMobileBearer, (req, res) => {
    try {
      const ticket = createTicket(req.body || {}, req.mobileUser);
      notifyOnTicketCreated(ticket);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/tickets/:id/assign', requireMobileBearer, (req, res) => {
    try {
      const ticket = assignTicket(req.params.id, req.body?.assignee_id || 'auto', req.mobileUser);
      notifyOnTicketAssigned(ticket);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/tickets/:id/start', requireMobileBearer, (req, res) => {
    try {
      const ticket = startTicket(req.params.id, req.mobileUser);
      notifyOnTicketStarted(ticket);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/tickets/:id/close', requireMobileBearer, (req, res) => {
    try {
      const ticket = closeTicket(req.params.id, req.body || {}, req.mobileUser);
      notifyOnTicketClosed(ticket);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  return router;
};
