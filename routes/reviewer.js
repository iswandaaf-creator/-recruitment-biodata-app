/**
 * Reviewer portal routes. Extracted verbatim from server.js.
 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { requireAuth, requireHRAuth, requireReviewerAuth } = require('../middleware/auth');
const { inferDivisi, getUserReviewerDivisions } = require('../utils/divisi');
const { safeJsonParse, isSafeImg, safeHttpUrl } = require('../utils/securityHelpers');
const { formatDate, formatDateTime } = require('../utils/dateFormatter');
const { generatePDF } = require('../utils/pdfGenerator');
const { generateExcel } = require('../utils/excelGenerator');

module.exports = function ({ pdfExportLimiter } = {}) {
const router = express.Router();
const limitPdf = typeof pdfExportLimiter === 'function' ? pdfExportLimiter : (req, res, next) => next();

// =========================================================================
// PORTAL REVIEWER PELAMAR (ROLE USER & ACCOUNTS WITH REVIEWER PERMISSIONS)
// =========================================================================

// Reviewer Dashboard: List candidates matching reviewer's assigned divisions
router.get('/reviewer', requireReviewerAuth, (req, res) => {
  const user = req.session.user;
  const allowedDivs = getUserReviewerDivisions(user);
  const roleLower = (user.role || '').toLowerCase().trim();
  const isSuperOrAdmin = (roleLower === 'superadmin' || roleLower === 'admin');

  db.all(
    `SELECT id, created_at, nama_lengkap, nomor_ktp, kota_domisili, kota_ktp,
            divisi, posisi_dilamar, kesimpulan_status, catatan_reviewer
     FROM candidates ORDER BY id DESC`,
    [],
    (err, rows) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');

    db.all('SELECT * FROM candidate_reviews ORDER BY id DESC', [], (revErr, allReviews) => {
      const reviewMap = {};
      (allReviews || []).forEach(r => {
        if (!reviewMap[r.candidate_id]) {
          reviewMap[r.candidate_id] = {
            count: 0,
            latest_rekomendasi: r.rekomendasi,
            latest_catatan: r.catatan,
            latest_reviewer_name: r.reviewer_name,
            latest_review_date: r.created_at
          };
        }
        reviewMap[r.candidate_id].count++;
      });

      // Filter candidates based on user's assigned divisions
      const filtered = rows.filter(c => {
        if (isSuperOrAdmin && allowedDivs.length >= 7) return true;
        const candidateDiv = (c.divisi || inferDivisi(c.posisi_dilamar) || '').toLowerCase();
        return allowedDivs.some(ad => ad.toLowerCase() === candidateDiv);
      }).map(c => {
        const rev = reviewMap[c.id] || { count: 0 };
        return {
          ...c,
          divisi: c.divisi || inferDivisi(c.posisi_dilamar),
          review_count: rev.count,
          latest_rekomendasi: rev.latest_rekomendasi || null,
          latest_catatan: rev.latest_catatan || null,
          latest_reviewer_name: rev.latest_reviewer_name || null,
          latest_review_date: rev.latest_review_date || null
        };
      });

      res.render('reviewer_dashboard', {
        candidates: filtered,
        user,
        allowedDivisions: allowedDivs,
        success: req.query.success || null,
        error: req.query.error || null
      });
    });
  });
});

// Reviewer Candidate Detail: View biodata & submit review note
router.get('/reviewer/candidate/:id', requireReviewerAuth, (req, res) => {
  const candidateId = parseInt(req.params.id, 10);
  const user = req.session.user;
  const allowedDivs = getUserReviewerDivisions(user);
  const roleLower = (user.role || '').toLowerCase().trim();
  const isSuperOrAdmin = (roleLower === 'superadmin' || roleLower === 'admin');

  db.get('SELECT * FROM candidates WHERE id = ?', [candidateId], (err, candidate) => {
    if (err || !candidate) {
      return res.status(404).send('Data pelamar tidak ditemukan.');
    }

    const candidateDiv = candidate.divisi || inferDivisi(candidate.posisi_dilamar);
    candidate.divisi = candidateDiv;

    // Check permission for division
    const hasPermission = isSuperOrAdmin || allowedDivs.some(ad => ad.toLowerCase() === candidateDiv.toLowerCase());
    if (!hasPermission) {
      return res.status(403).send('<h3>403 Forbidden: Anda tidak memiliki wewenang untuk mereview kandidat divisi ini.</h3><a href="/reviewer">Kembali ke Portal Reviewer</a>');
    }

    db.all('SELECT * FROM candidate_reviews WHERE candidate_id = ? ORDER BY id DESC', [candidateId], (revErr, reviews) => {
      res.render('reviewer_candidate_detail', {
        candidate,
        reviews: reviews || [],
        user,
        allowedDivisions: allowedDivs,
        success: req.query.success || null,
        error: req.query.error || null
      });
    });
  });
});

// Submit Reviewer Note (POST)
router.post('/reviewer/candidate/:id/review', requireReviewerAuth, (req, res) => {
  const candidateId = parseInt(req.params.id, 10);
  const user = req.session.user;
  const { divisi, rekomendasi, catatan } = req.body;

  if (!catatan || !catatan.trim()) {
    return res.redirect(`/reviewer/candidate/${candidateId}?error=Catatan+evaluasi+wajib+diisi!`);
  }

  const allowedDivs = getUserReviewerDivisions(user);
  const roleLower = (user.role || '').toLowerCase().trim();
  const isSuperOrAdmin = (roleLower === 'superadmin' || roleLower === 'admin');

  db.get('SELECT id, nama_lengkap, divisi, posisi_dilamar FROM candidates WHERE id = ?', [candidateId], (err, candidate) => {
    if (err || !candidate) {
      return res.status(404).send('Data pelamar tidak ditemukan.');
    }

    const cDiv = candidate.divisi || inferDivisi(candidate.posisi_dilamar);
    const hasPermission = isSuperOrAdmin || allowedDivs.some(ad => ad.toLowerCase() === cDiv.toLowerCase());
    if (!hasPermission) {
      return res.status(403).send('Akses ditolak: Anda tidak memiliki wewenang pada divisi ini.');
    }

    const reviewDiv = divisi || cDiv;
    const reviewerName = user.nama || user.username;
    const reviewerUsername = user.username;
    const reviewerRole = user.role || 'user';

    const insertSql = `
      INSERT INTO candidate_reviews (
        candidate_id, user_id, reviewer_name, reviewer_username, reviewer_role, divisi, rekomendasi, catatan
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `;

    db.run(insertSql, [
      candidateId, user.id, reviewerName, reviewerUsername, reviewerRole, reviewDiv, rekomendasi || 'Catatan Review', catatan.trim()
    ], function(insErr) {
      if (insErr) {
        return res.redirect(`/reviewer/candidate/${candidateId}?error=` + encodeURIComponent('Terjadi kesalahan pada server.'));
      }

      // Update summary in candidates table
      db.run(
        'UPDATE candidates SET catatan_reviewer = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [`[${reviewDiv} - ${rekomendasi}] ${catatan.trim()}`, candidateId],
        () => {
          try {
            require('../services/webNotificationService').dispatchRoleEvent('candidate_reviewed', {
              id: candidateId,
              nama_lengkap: candidate.nama_lengkap || '',
              divisi: reviewDiv,
              rekomendasi: rekomendasi || 'Catatan Review',
              reviewerId: user.id,
              reviewerName
            }).catch(() => {});
          } catch {}
          res.redirect(`/reviewer/candidate/${candidateId}?success=` + encodeURIComponent('Catatan evaluasi review berhasil disimpan!'));
        }
      );
    });
  });
});

// Export PDF (Single Candidate) (Protected: HR/Admin or Reviewer with matching division)
router.get('/api/export/pdf/:id', limitPdf, requireAuth, (req, res) => {
  const user = req.session.user;
  const roleLower = (user.role || '').toLowerCase().trim();
  const isHR = (roleLower === 'superadmin' || roleLower === 'admin' || roleLower === 'hr');
  const allowedDivs = getUserReviewerDivisions(user);

  db.get('SELECT * FROM candidates WHERE id = ?', [req.params.id], async (err, row) => {
    if (err || !row) return res.status(404).send('Candidate not found');

    const candidateDiv = (row.divisi || inferDivisi(row.posisi_dilamar) || '').toLowerCase();
    const canReviewerView = allowedDivs.some(ad => ad.toLowerCase() === candidateDiv);
    if (!isHR && !canReviewerView) {
      return res.status(403).send('Forbidden: Anda tidak memiliki akses untuk mengekspor biodata kandidat ini.');
    }

    try {
      const pdfBuffer = await generatePDF(row);
      const filename = `Biodata_${(row.nama_lengkap || 'Candidate').replace(/[^a-zA-Z0-9]/g, '_')}_#${row.id}.pdf`;
      
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (pdfErr) {
      console.warn('Puppeteer PDF fallback to printable HTML view:', pdfErr.message);
      try {
        const ejs = require('ejs');
        const templatePath = path.join(__dirname, '..', 'views', 'pdf_template.ejs');
        const candidate = {
          ...row,
          keluarga_kandung: safeJsonParse(row.keluarga_kandung, {}),
          keluarga_menikah: safeJsonParse(row.keluarga_menikah, {}),
          pendidikan_formal: safeJsonParse(row.pendidikan_formal, {}),
          pendidikan_non_formal: safeJsonParse(row.pendidikan_non_formal, []),
          referensi: safeJsonParse(row.referensi, []),
          riwayat_pekerjaan: safeJsonParse(row.riwayat_pekerjaan, []),
          social_media: safeJsonParse(row.social_media, {}),
          catatan_wawancara_1: safeJsonParse(row.catatan_wawancara_1, {}),
          catatan_wawancara_2: safeJsonParse(row.catatan_wawancara_2, {}),
          catatan_wawancara_3: safeJsonParse(row.catatan_wawancara_3, {})
        };
        const logoPath = path.join(__dirname, '..', 'public', 'logo_kov_2.jpg');
        const logoBase64 = fs.existsSync(logoPath) ? ('data:image/jpeg;base64,' + fs.readFileSync(logoPath).toString('base64')) : '';
        let html = await ejs.renderFile(templatePath, { candidate, logoBase64, formatDate, formatDateTime, isSafeImg, safeHttpUrl });
        html = html.replace('</body>', '<script>window.onload=function(){setTimeout(function(){window.print();},350);};</script></body>');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.send(html);
      } catch (fallbackErr) {
        return res.status(500).send('Terjadi kesalahan pada server.');
      }
    }
  });
});

// Export Excel (All Candidates) (Protected - HR/Admin only)
router.get('/api/export/excel', requireHRAuth, (req, res) => {
  db.all('SELECT * FROM candidates ORDER BY id DESC', [], async (err, rows) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');

    try {
      const buffer = await generateExcel(rows);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Record_Biodata_Pelamar.xlsx"');
      res.send(buffer);
    } catch (excelErr) {
      console.error('Excel Generation Error:', excelErr);
      res.status(500).send('Terjadi kesalahan pada server.');
    }
  });
});

// =========================================================================
//

return router;
};
