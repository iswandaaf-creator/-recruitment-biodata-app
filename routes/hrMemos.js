/**
 * HR invite-token + memo calendar API routes. Extracted verbatim from server.js.
 * createCandidateInviteToken is injected (defined in server.js, HMAC-signed).
 */
const express = require('express');
const db = require('../db');
const { requireHRAuth } = require('../middleware/auth');
const { parsePagination, limitClause, limitParams } = require('../utils/pagination');
const { dispatchRoleEvent } = require('../services/webNotificationService');

module.exports = function ({ createCandidateInviteToken }) {
  const router = express.Router();

  // =========================================================================
  // API: HR INVITE TOKEN & KALENDER MEMO (HRD Only)
  // =========================================================================
  router.get('/api/hr/invite-token', requireHRAuth, (req, res) => {
    res.json({ ok: true, token: createCandidateInviteToken() });
  });
  
  router.get('/api/hr/memos', requireHRAuth, (req, res) => {
    const p = parsePagination(req.query);
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    const whereSql = isSuper ? '' : ' WHERE created_by_id = ?';
    const whereParams = isSuper ? [] : [user ? user.id : -1];
    db.all('SELECT * FROM hr_memos' + whereSql + ' ORDER BY tanggal ASC, waktu ASC, id DESC' + limitClause(p), [...whereParams, ...limitParams(p)], (err, rows) => {
      if (err) return res.status(500).json({ ok: false, error: 'Terjadi kesalahan pada server.' });
      const payload = { ok: true, memos: rows || [] };
      if (p.paginated) { payload.page = p.page; payload.limit = p.limit; }
      res.json(payload);
    });
  });
  
  router.post('/api/hr/memos', requireHRAuth, (req, res) => {
    const { tanggal, waktu, kategori, judul, catatan, pic } = req.body || {};
    if (!judul || !String(judul).trim()) {
      return res.status(400).json({ ok: false, error: 'Judul memo atau agenda wajib diisi.' });
    }
    if (!tanggal || !String(tanggal).trim()) {
      return res.status(400).json({ ok: false, error: 'Tanggal agenda wajib dipilih.' });
    }
    const cleanTanggal = String(tanggal).trim();
    const cleanWaktu = String(waktu || '09:00').trim();
    const cleanKategori = String(kategori || 'Interview').trim();
    const cleanJudul = String(judul).trim();
    const cleanCatatan = String(catatan || '').trim();
    const cleanPic = String(pic || (req.session.user && req.session.user.nama) || 'Tim HRD').trim();
    const createdById = req.session && req.session.user ? req.session.user.id : null;
  
    db.run(
      `INSERT INTO hr_memos (tanggal, waktu, kategori, judul, catatan, pic, selesai, created_by_id) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [cleanTanggal, cleanWaktu, cleanKategori, cleanJudul, cleanCatatan, cleanPic, createdById],
      function(err) {
        if (err) return res.status(500).json({ ok: false, error: 'Terjadi kesalahan pada server.' });
        const memo = {
          id: this.lastID,
          tanggal: cleanTanggal,
          waktu: cleanWaktu,
          kategori: cleanKategori,
          judul: cleanJudul,
          catatan: cleanCatatan,
          pic: cleanPic,
          selesai: 0,
          created_by_id: createdById
        };
        dispatchRoleEvent('hr_memo_created', memo).catch(() => {});
        res.json({
          ok: true,
          memo
        });
      }
    );
  });
  
  router.patch('/api/hr/memos/:id/toggle', requireHRAuth, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return res.status(400).json({ ok: false, error: 'ID memo tidak valid.' });
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    db.get('SELECT * FROM hr_memos WHERE id = ?', [id], (err, row) => {
      if (err || !row) return res.status(404).json({ ok: false, error: 'Memo tidak ditemukan.' });
      if (!isSuper && row.created_by_id !== (user ? user.id : -1)) {
        return res.status(403).json({ ok: false, error: 'Akses ditolak: Memo ini bukan milik akun Anda.' });
      }
      const nextVal = row.selesai ? 0 : 1;
      db.run('UPDATE hr_memos SET selesai = ? WHERE id = ?', [nextVal, id], (upErr) => {
        if (upErr) return res.status(500).json({ ok: false, error: 'Terjadi kesalahan pada server.' });
        res.json({ ok: true, id, selesai: nextVal });
      });
    });
  });
  
  router.delete('/api/hr/memos/:id', requireHRAuth, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return res.status(400).json({ ok: false, error: 'ID memo tidak valid.' });
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    db.get('SELECT created_by_id FROM hr_memos WHERE id = ?', [id], (findErr, row) => {
      if (findErr || !row) return res.status(404).json({ ok: false, error: 'Memo tidak ditemukan.' });
      if (!isSuper && row.created_by_id !== (user ? user.id : -1)) {
        return res.status(403).json({ ok: false, error: 'Akses ditolak: Memo ini bukan milik akun Anda.' });
      }
      db.run('DELETE FROM hr_memos WHERE id = ?', [id], (err) => {
        if (err) return res.status(500).json({ ok: false, error: 'Terjadi kesalahan pada server.' });
        res.json({ ok: true, id });
      });
    });
  });
  
  // =========================================================================

  return router;
};
