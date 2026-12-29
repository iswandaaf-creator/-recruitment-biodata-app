const express = require('express');
const fs = require('fs');
const path = require('path');
const { requireAuth, requireTicketAuth } = require('../middleware/auth');
const {
  KOV_WHIMS_OUTLETS,
  getUserByMobileToken,
  getMobileUserProfile
} = require('../services/selfieAttendanceService');
const {
  TICKET_DIR,
  getTicketPermissions,
  createTicket,
  assignTicket,
  startTicket,
  closeTicket,
  listTicketsForUser,
  listAssignableTechnicians
} = require('../services/ticketService');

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
  const code = err?.statusCode || 500;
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
        outlets: KOV_WHIMS_OUTLETS,
        counts,
        statusFilter: status,
        divisiFilter: target_divisi,
        csrfToken: req.csrfToken ? req.csrfToken() : ''
      });
    } catch (err) {
      res.status(500).send('Gagal memuat halaman tiket.');
    }
  });

  // Web API: Create / Assign / Start / Close
  router.post('/api/tickets/create', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const ticket = createTicket(req.body || {}, req.session.user);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/tickets/:id/assign', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const ticket = assignTicket(req.params.id, req.body?.assignee_id || 'auto', req.session.user);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/tickets/:id/start', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const ticket = startTicket(req.params.id, req.session.user);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/tickets/:id/close', requireAuth, requireTicketAuth, (req, res) => {
    try {
      const ticket = closeTicket(req.params.id, req.body || {}, req.session.user);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Ticket completion photo serving
  router.get('/api/tickets/photo/:filename', (req, res) => {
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
      res.json({
        success: true,
        permissions: perms,
        tickets,
        technicians,
        outlets: KOV_WHIMS_OUTLETS
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/tickets/create', requireMobileBearer, (req, res) => {
    try {
      const ticket = createTicket(req.body || {}, req.mobileUser);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/tickets/:id/assign', requireMobileBearer, (req, res) => {
    try {
      const ticket = assignTicket(req.params.id, req.body?.assignee_id || 'auto', req.mobileUser);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/tickets/:id/start', requireMobileBearer, (req, res) => {
    try {
      const ticket = startTicket(req.params.id, req.mobileUser);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/api/mobile/tickets/:id/close', requireMobileBearer, (req, res) => {
    try {
      const ticket = closeTicket(req.params.id, req.body || {}, req.mobileUser);
      res.json({ success: true, ticket });
    } catch (err) {
      handleError(res, err);
    }
  });

  return router;
};
