/**
 * Purchase Order routes. Extracted verbatim from server.js.
 * syncPOToITExpenses stays in server.js (shared with IT module) and is injected.
 */
const express = require('express');
const db = require('../db');
const { requireAuth, requireOperasionalAuth, requireSuperAdmin } = require('../middleware/auth');
const { generatePOPDF } = require('../utils/poPdfGenerator');
const { generatePOExcel } = require('../utils/poExcelGenerator');
const { dispatchRoleEvent } = require('../services/webNotificationService');

module.exports = function ({ syncPOToITExpenses, pdfExportLimiter }) {
  const router = express.Router();
  const limitPdf = typeof pdfExportLimiter === 'function' ? pdfExportLimiter : (req, res, next) => next();

  // =========================================================================
  
  // PO Admin Dashboard
  router.get('/admin/operasional/po', requireOperasionalAuth, (req, res) => {
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    const sql = isSuper
      ? 'SELECT * FROM purchase_orders ORDER BY id DESC'
      : 'SELECT * FROM purchase_orders WHERE created_by_id = ? ORDER BY id DESC';
    const params = isSuper ? [] : [user ? user.id : -1];
    db.all(sql, params, (err, rows) => {
      if (err) return res.status(500).send('Terjadi kesalahan pada server.');
      const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
      const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000';
      const baseUrl = `${protocol}://${host}`;
      res.render('po_admin', { records: rows || [], user: req.session.user, baseUrl });
    });
  });
  
  // Create PO Form Page (Supports optional ?copy_from=ID or ?from_po=ID for duplication)
  router.get('/admin/operasional/po/create', requireOperasionalAuth, (req, res) => {
    const copyId = req.query.copy_from || req.query.from_po;
    db.all('SELECT id, nama_outlet, nama_perusahaan, alamat, telepon, email, logo_url, is_holding FROM companies WHERE status = "Aktif" ORDER BY is_holding DESC, nama_outlet ASC', [], (err, companies) => {
      if (copyId) {
        db.get('SELECT * FROM purchase_orders WHERE id = ?', [copyId], (err, poToCopy) => {
          res.render('po_form', { user: req.session.user, companies: companies || [], poToCopy: poToCopy || null });
        });
      } else {
        res.render('po_form', { user: req.session.user, companies: companies || [], poToCopy: null });
      }
    });
  });
  
  
  // Submit PO API
  router.post('/api/operasional/po/submit', requireOperasionalAuth, (req, res) => {
    const body = req.body || {};
    const vendorNama = String(body.vendor_nama || '').trim();
    let parsedItems = [];
    if (Array.isArray(body.items_json)) {
      parsedItems = body.items_json;
    } else if (typeof body.items_json === 'string' && body.items_json.trim()) {
      try { parsedItems = JSON.parse(body.items_json); } catch {
        return res.status(400).json({ success: false, error: 'Format items_json tidak valid.' });
      }
    }
    if (!vendorNama || !Array.isArray(parsedItems) || parsedItems.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Nama vendor dan minimal 1 item PO wajib diisi.'
      });
    }
    const now = new Date();
    const monthRoman = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"][now.getMonth()];
    const year = now.getFullYear();
    const prefix = `PO/WHM/${monthRoman}/${year}/`;

    db.all('SELECT no_po FROM purchase_orders WHERE no_po LIKE ?', [`${prefix}%`], (seqErr, seqRows) => {
      let maxSeq = 0;
      const re = new RegExp(`^PO/WHM/${monthRoman}/${year}/(\\d+)$`);
      for (const r of (seqRows || [])) {
        const m = String(r.no_po || '').match(re);
        if (m) maxSeq = Math.max(maxSeq, parseInt(m[1], 10) || 0);
      }
      const generatedNoPo = (body.no_po && String(body.no_po).trim()) || `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
  
    const subtotal = parseFloat(body.subtotal || 0);
    const ppnPersen = parseFloat(body.ppn_persen || 0);
    const ppnNominal = parseFloat(body.ppn_nominal || 0);
    const diskonNominal = parseFloat(body.diskon_nominal || 0);
    const totalNetto = parseFloat(body.total_netto || (subtotal + ppnNominal - diskonNominal));
  
    const sql = `
      INSERT INTO purchase_orders (
        no_po, tanggal_po, vendor_nama, vendor_nama_dagang, perihal, unit_kerja, status_po,
        lokasi_kirim, tgl_pengiriman, termin_bayar, mata_uang, items_json,
        subtotal, ppn_persen, ppn_nominal, diskon_nominal, total_netto, catatan_syarat,
        dibuat_oleh_nama, dibuat_oleh_jabatan, signature_dibuat,
        disetujui_oleh_nama, disetujui_oleh_jabatan,
        vendor_konfirmasi_nama, vendor_konfirmasi_jabatan, share_token, created_by_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
  
    const itemsJsonStr = JSON.stringify(parsedItems);
    const sessionUser = req.session && req.session.user ? req.session.user : null;
    const creatorId = sessionUser ? sessionUser.id : null;
    const creatorName = String(
      body.dibuat_oleh_nama || (sessionUser && (sessionUser.nama || sessionUser.username)) || 'Procurement / Operasional'
    ).trim();

    const params = [
      generatedNoPo,
      body.tanggal_po || new Date().toISOString().split('T')[0],
      body.vendor_nama || '',
      body.vendor_nama_dagang || '',
      body.perihal || '',
      body.unit_kerja || 'PT SUMBER CITA INDONESIA',
      body.status_po || 'Reguler / Approved',
      body.lokasi_kirim || '',
      body.tgl_pengiriman || '',
      body.termin_bayar || '',
      body.mata_uang || 'IDR (Rupiah)',
      itemsJsonStr,
      subtotal,
      ppnPersen,
      ppnNominal,
      diskonNominal,
      totalNetto,
      body.catatan_syarat || '',
      creatorName,
      body.dibuat_oleh_jabatan || (sessionUser && sessionUser.role ? sessionUser.role.toUpperCase() : 'Operasional / Procurement'),
      body.signature_dibuat || '',
      body.disetujui_oleh_nama || 'KEN',
      body.disetujui_oleh_jabatan || 'Finance Manager',
      body.vendor_konfirmasi_nama || body.vendor_nama || '',
      body.vendor_konfirmasi_jabatan || 'Perwakilan Resmi',
      body.share_token || '',
      creatorId
    ];
  
    db.run(sql, params, function(err) {
      if (err) {
        console.error('Error inserting purchase order:', err);
        return res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
      }
      const newId = this.lastID;
      const newNoPo = generatedNoPo;
  
      // Otomatis sinkronisasi data Purchase Order ke Rekap Pembelanjaan IT (it_expenses)
      const poForSync = {
        id: newId,
        no_po: newNoPo,
        tanggal_po: body.tanggal_po || new Date().toISOString().split('T')[0],
        vendor_nama: body.vendor_nama,
        vendor_nama_dagang: body.vendor_nama_dagang,
        perihal: body.perihal,
        unit_kerja: body.unit_kerja,
        status_po: body.status_po,
        lokasi_kirim: body.lokasi_kirim,
        termin_bayar: body.termin_bayar,
        items_json: itemsJsonStr,
        subtotal: subtotal,
        total_netto: totalNetto,
        catatan_syarat: body.catatan_syarat,
        dibuat_oleh_nama: creatorName,
        created_by_id: creatorId
      };
  
      syncPOToITExpenses(poForSync, newId, (syncErr) => {
        if (syncErr) {
          console.error('Warning: Gagal otomatis mencatat PO ke Rekap IT:', syncErr);
        }
        dispatchRoleEvent('operasional_po', {
          id: newId,
          no_po: newNoPo,
          vendor_nama: body.vendor_nama,
          perihal: body.perihal,
          dibuat_oleh_nama: creatorName
        }).catch(() => {});
        res.json({
          success: true,
          id: newId,
          no_po: newNoPo,
          message: 'Purchase Order berhasil diterbitkan dan otomatis tercatat di Rekap IT.'
        });
      });
    });
    });
  });
  
  // PO Detail View
  router.get('/admin/operasional/po/detail/:id', requireOperasionalAuth, (req, res) => {
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    db.get('SELECT * FROM purchase_orders WHERE id = ?', [req.params.id], (err, row) => {
      if (err || !row) return res.status(404).send('Purchase Order tidak ditemukan.');
      if (!isSuper && row.created_by_id !== (user ? user.id : -1)) {
        return res.status(403).send('Akses ditolak: Purchase Order ini bukan milik akun Anda.');
      }
      res.render('po_detail', { po: row, user: req.session.user });
    });
  });
  
  // Update PO Status (Approve / Reject / Pending / Selesai)
  router.post('/api/operasional/po/status/:id', requireOperasionalAuth, (req, res) => {
    const { status_po } = req.body;
    if (!status_po) {
      return res.status(400).json({ error: 'Status PO diperlukan' });
    }
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    db.get('SELECT created_by_id FROM purchase_orders WHERE id = ?', [req.params.id], (findErr, existing) => {
      if (findErr || !existing) return res.status(404).json({ error: 'Purchase Order tidak ditemukan.' });
      if (!isSuper && existing.created_by_id !== (user ? user.id : -1)) {
        return res.status(403).json({ error: 'Akses ditolak: Purchase Order ini bukan milik akun Anda.' });
      }
      db.run(
        'UPDATE purchase_orders SET status_po = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [status_po, req.params.id],
        function(err) {
          if (err) return res.status(500).json({ error: 'Terjadi kesalahan pada server.' });
    
          // Sinkronkan pembaruan status ke Rekap IT
          db.get('SELECT * FROM purchase_orders WHERE id = ?', [req.params.id], (getErr, row) => {
            if (!getErr && row) {
              syncPOToITExpenses(row, req.params.id);
              dispatchRoleEvent('operasional_po_status', {
                id: row.id,
                no_po: row.no_po,
                status_po
              }).catch(() => {});
            }
          });
    
          if (req.headers.accept && req.headers.accept.includes('application/json')) {
            return res.json({ success: true, message: 'Status PO berhasil diperbarui', status_po });
          }
          res.redirect('/admin/operasional/po/detail/' + req.params.id);
        }
      );
    });
  });
  
  // Delete PO (Super Admin Only)
  router.post('/admin/operasional/po/delete/:id', requireAuth, requireSuperAdmin, (req, res) => {
    db.get('SELECT no_po FROM purchase_orders WHERE id = ?', [req.params.id], (findErr, poRow) => {
      const poNum = poRow ? poRow.no_po : null;
      db.run('DELETE FROM purchase_orders WHERE id = ?', [req.params.id], (err) => {
        if (err) return res.status(500).send('Terjadi kesalahan pada server.');
        if (poNum) {
          db.run('DELETE FROM it_expenses WHERE no_transaksi = ?', [poNum], () => {});
        }
        res.redirect('/admin/operasional/po');
      });
    });
  });
  
  // Export Official PO PDF
  router.get('/api/operasional/po/export/pdf/:id', limitPdf, requireOperasionalAuth, (req, res) => {
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    db.get('SELECT * FROM purchase_orders WHERE id = ?', [req.params.id], async (err, row) => {
      if (err || !row) return res.status(404).send('Purchase Order tidak ditemukan.');
      if (!isSuper && row.created_by_id !== (user ? user.id : -1)) {
        return res.status(403).send('Akses ditolak: Purchase Order ini bukan milik akun Anda.');
      }
  
      try {
        const pdfBuffer = await generatePOPDF(row);
        const filename = `PO_${(row.no_po || 'PO_KOV_' + row.id).replace(/[^a-zA-Z0-9]/g, '_')}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        res.send(pdfBuffer);
      } catch (pdfErr) {
        console.error('PO PDF Error:', pdfErr);
        res.status(500).send('Terjadi kesalahan pada server.');
      }
    });
  });
  
  // Export All POs Excel
  router.get('/api/operasional/po/export/excel', requireOperasionalAuth, (req, res) => {
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    const sql = isSuper
      ? 'SELECT * FROM purchase_orders ORDER BY id DESC'
      : 'SELECT * FROM purchase_orders WHERE created_by_id = ? ORDER BY id DESC';
    const params = isSuper ? [] : [user ? user.id : -1];
    db.all(sql, params, async (err, rows) => {
      if (err) return res.status(500).send('Terjadi kesalahan pada server.');
  
      try {
        const buffer = await generatePOExcel(rows);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="Record_Purchase_Orders_Operasional.xlsx"');
        res.send(buffer);
      } catch (excelErr) {
        console.error('PO Excel Error:', excelErr);
        res.status(500).send('Terjadi kesalahan pada server.');
      }
    });
  });
  
  // =========================================================================
  //

  return router;
};
