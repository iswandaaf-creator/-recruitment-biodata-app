/**
 * Master company/outlet routes (Super Admin only). Extracted verbatim from server.js.
 * handleLogoUpload + verifyCsrfMiddleware are injected (defined in server.js).
 */
const express = require('express');
const db = require('../db');
const { requireAuth, requireSuperAdmin } = require('../middleware/auth');
const { parsePagination, limitClause, limitParams } = require('../utils/pagination');

module.exports = function ({ handleLogoUpload, verifyCsrfMiddleware }) {
  const router = express.Router();

  // ==========================================
  // JSON API: MASTER DATA PERUSAHAAN & OUTLET (React UI)
  // ==========================================

  router.get('/api/companies', requireAuth, requireSuperAdmin, (req, res) => {
    db.all('SELECT * FROM companies ORDER BY is_holding DESC, id ASC', [], (err, rows) => {
      if (err) return res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
      res.json({ success: true, companies: rows || [] });
    });
  });

  router.post('/api/companies', requireAuth, requireSuperAdmin, (req, res) => {
    const body = req.body || {};
    const nama_outlet = String(body.nama_outlet || '').trim();
    const nama_perusahaan = String(body.nama_perusahaan || '').trim();
    const alamat = String(body.alamat || '').trim();
    const telepon = String(body.telepon || '').trim();
    const email = String(body.email || '').trim();
    const is_holding = body.is_holding ? 1 : 0;
    const status = String(body.status || 'Aktif').trim() || 'Aktif';

    if (!nama_outlet || !nama_perusahaan || !alamat) {
      return res.status(400).json({
        success: false,
        error: 'Nama Outlet, Nama Badan Hukum/Perusahaan, dan Alamat wajib diisi!'
      });
    }

    db.run(
      `INSERT INTO companies (nama_outlet, nama_perusahaan, alamat, telepon, email, logo_url, is_holding, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [nama_outlet, nama_perusahaan, alamat, telepon, email, '', is_holding, status],
      function (err) {
        if (err) {
          return res.status(500).json({ success: false, error: 'Gagal menyimpan perusahaan.' });
        }
        res.status(201).json({
          success: true,
          id: this.lastID,
          message: `Outlet "${nama_outlet}" (${nama_perusahaan}) berhasil ditambahkan.`
        });
      }
    );
  });

  // ==========================================
  // MASTER DATA PERUSAHAAN & OUTLET KOV GROUPS
  // ==========================================
  
  // 1. List All Companies / Outlets (Super Admin Only)
  router.get('/admin/companies', requireAuth, requireSuperAdmin, (req, res) => {
    db.all('SELECT * FROM companies ORDER BY is_holding DESC, id ASC', [], (err, rows) => {
      if (err) return res.status(500).send('Terjadi kesalahan pada server.');
      res.render('companies', {
        companies: rows || [],
        user: req.session.user,
        active: 'companies',
        success: req.query.success || null,
        error: req.query.error || null
      });
    });
  });
  
  // 2. Create Company / Outlet (Super Admin Only)
  router.post('/admin/companies/create', requireAuth, requireSuperAdmin, handleLogoUpload, verifyCsrfMiddleware, (req, res) => {
    const { nama_outlet, nama_perusahaan, alamat, telepon, email } = req.body;
    const is_holding = (req.body.is_holding === '1' || req.body.is_holding === 'on') ? 1 : 0;
    const status = req.body.status || 'Aktif';
  
    if (!nama_outlet || !nama_perusahaan || !alamat) {
      return res.redirect('/admin/companies?error=' + encodeURIComponent('Nama Outlet, Nama Badan Hukum/Perusahaan, dan Alamat wajib diisi!'));
    }
  
    let logo_url = '';
    if (req.file) {
      logo_url = '/uploads/logos/' + req.file.filename;
    }
  
    db.run(
      `INSERT INTO companies (nama_outlet, nama_perusahaan, alamat, telepon, email, logo_url, is_holding, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [nama_outlet.trim(), nama_perusahaan.trim(), alamat.trim(), (telepon || '').trim(), (email || '').trim(), logo_url, is_holding, status],
      function (err) {
        if (err) {
          return res.redirect('/admin/companies?error=' + encodeURIComponent('Gagal menyimpan perusahaan: ' + 'Terjadi kesalahan pada server.'));
        }
        res.redirect('/admin/companies?success=' + encodeURIComponent(`Outlet "${nama_outlet}" (${nama_perusahaan}) berhasil ditambahkan ke Master Database!`));
      }
    );
  });
  
  // 3. Edit Company / Outlet (Super Admin Only)
  router.post('/admin/companies/edit/:id', requireAuth, requireSuperAdmin, handleLogoUpload, verifyCsrfMiddleware, (req, res) => {
    const companyId = parseInt(req.params.id, 10);
    if (isNaN(companyId)) {
      return res.redirect('/admin/companies?error=' + encodeURIComponent('ID perusahaan tidak valid!'));
    }
  
    db.get('SELECT * FROM companies WHERE id = ?', [companyId], (err, existing) => {
      if (err || !existing) {
        return res.redirect('/admin/companies?error=' + encodeURIComponent('Data perusahaan tidak ditemukan!'));
      }
  
      const nama_outlet = (req.body.nama_outlet || existing.nama_outlet).trim();
      const nama_perusahaan = (req.body.nama_perusahaan || existing.nama_perusahaan).trim();
      const alamat = (req.body.alamat || existing.alamat).trim();
      const telepon = typeof req.body.telepon !== 'undefined' ? req.body.telepon.trim() : existing.telepon;
      const email = typeof req.body.email !== 'undefined' ? req.body.email.trim() : existing.email;
      const is_holding = typeof req.body.is_holding !== 'undefined' 
        ? ((req.body.is_holding === '1' || req.body.is_holding === 'on') ? 1 : 0)
        : existing.is_holding;
      const status = req.body.status || existing.status;
  
      let logo_url = existing.logo_url || '';
      if (req.file) {
        logo_url = '/uploads/logos/' + req.file.filename;
      } else if (req.body.remove_logo === '1') {
        logo_url = '';
      }
  
      db.run(
        `UPDATE companies 
         SET nama_outlet = ?, nama_perusahaan = ?, alamat = ?, telepon = ?, email = ?, logo_url = ?, is_holding = ?, status = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [nama_outlet, nama_perusahaan, alamat, telepon, email, logo_url, is_holding, status, companyId],
        function (updateErr) {
          if (updateErr) {
            return res.redirect('/admin/companies?error=' + encodeURIComponent('Gagal memperbarui data: ' + 'Terjadi kesalahan pada server.'));
          }
          res.redirect('/admin/companies?success=' + encodeURIComponent(`Perubahan data "${nama_outlet}" berhasil disimpan!`));
        }
      );
    });
  });
  
  // 4. Delete Company / Outlet (Super Admin Only)
  router.post('/admin/companies/delete/:id', requireAuth, requireSuperAdmin, (req, res) => {
    const companyId = parseInt(req.params.id, 10);
    if (isNaN(companyId)) {
      return res.redirect('/admin/companies?error=' + encodeURIComponent('ID perusahaan tidak valid!'));
    }
  
    db.get('SELECT nama_outlet FROM companies WHERE id = ?', [companyId], (err, row) => {
      const nama = row ? row.nama_outlet : 'Perusahaan';
      db.run('DELETE FROM companies WHERE id = ?', [companyId], (deleteErr) => {
        if (deleteErr) {
          return res.redirect('/admin/companies?error=' + encodeURIComponent('Gagal menghapus data: ' + 'Terjadi kesalahan pada server.'));
        }
        res.redirect('/admin/companies?success=' + encodeURIComponent(`Data "${nama}" berhasil dihapus dari Master Database.`));
      });
    });
  });
  
  // 5. API: Master Companies List (for dynamic dropdowns in PO, Surat Tugas, BA, etc.)
  // Optional ?page=&limit= pagination (default: all rows, backward compatible).
  router.get('/api/companies', requireAuth, (req, res) => {
    const p = parsePagination(req.query);
    db.all(
      'SELECT id, nama_outlet, nama_perusahaan, alamat, telepon, email, logo_url, is_holding, status FROM companies WHERE status = "Aktif" ORDER BY is_holding DESC, nama_outlet ASC' + limitClause(p),
      limitParams(p),
      (err, rows) => {
        if (err) return res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
        const payload = { success: true, data: rows || [] };
        if (p.paginated) { payload.page = p.page; payload.limit = p.limit; }
        res.json(payload);
      }
    );
  });

  return router;
};
