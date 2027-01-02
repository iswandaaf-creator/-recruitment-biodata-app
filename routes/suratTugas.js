/**
 * Surat Tugas & LPJ routes. Extracted verbatim from server.js.
 * Rate limiters are injected (defined in server.js).
 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const { requireAuth, requireOperasionalAuth, requireSuperAdmin } = require('../middleware/auth');
const { normalizeDateToIso } = require('../utils/dateFormatter');
const { generateSuratTugasPDF } = require('../utils/suratTugasPdfGenerator');
const { generateSuratTugasExcel } = require('../utils/suratTugasExcelGenerator');
const { detectFileKind, safeCompare } = require('../utils/securityHelpers');

const LPJ_UPLOAD_DIR = path.join(__dirname, '..', 'public', 'uploads', 'lpj');
if (!fs.existsSync(LPJ_UPLOAD_DIR)) {
  fs.mkdirSync(LPJ_UPLOAD_DIR, { recursive: true });
}

const ALLOWED_LPJ_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.pdf'];
const ALLOWED_LPJ_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const ALLOWED_LPJ_KINDS = ['jpeg', 'png', 'webp', 'pdf'];

const lpjStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, LPJ_UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_LPJ_EXT.includes(ext) ? ext : '.bin';
    cb(null, 'lpj-' + Date.now() + '-' + crypto.randomBytes(6).toString('hex') + safeExt);
  }
});

const uploadLpjFiles = multer({
  storage: lpjStorage,
  limits: { fileSize: 10 * 1024 * 1024, files: 30 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_LPJ_EXT.includes(ext) || !ALLOWED_LPJ_MIME.includes(file.mimetype)) {
      return cb(new Error('Tipe file bukti tidak diizinkan. Gunakan JPG, PNG, WEBP, atau PDF.'));
    }
    cb(null, true);
  }
});

function validateUploadedLpjFile(file) {
  if (!file || !file.path) return null;
  try {
    const fd = fs.openSync(file.path, 'r');
    const head = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    const kind = detectFileKind(head.subarray(0, bytesRead));
    if (!kind || !ALLOWED_LPJ_KINDS.includes(kind)) {
      try { fs.unlinkSync(file.path); } catch (e) {}
      return null;
    }
    return {
      filename: file.filename,
      originalname: String(file.originalname || file.filename).slice(0, 180),
      mimetype: file.mimetype,
      size: file.size || 0,
      kind,
      url: '/uploads/lpj/' + file.filename
    };
  } catch (e) {
    try { fs.unlinkSync(file.path); } catch (err) {}
    return null;
  }
}

function handleOptionalMultipart(req, res, next) {
  if (req.is && req.is('multipart/form-data')) {
    return uploadLpjFiles.any()(req, res, (err) => {
      if (err) {
        return res.status(400).json({ success: false, error: err.message || 'Gagal mengunggah file bukti LPJ.' });
      }
      next();
    });
  }
  next();
}

function parseJsonArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }
  return [];
}

function syncSuratTugasLpjSummary(suratTugasId, cb) {
  db.all('SELECT * FROM surat_tugas_lpj WHERE surat_tugas_id = ? ORDER BY id ASC', [suratTugasId], (err, entries) => {
    if (err || !entries) return cb && cb(err);
    if (entries.length === 0) {
      return db.run(
        'UPDATE surat_tugas SET lpj_diisi = 0, total_biaya = 0, bukti_files_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        ['[]', suratTugasId],
        () => cb && cb(null, [])
      );
    }
    const first = entries[0];
    const sumTotal = entries.reduce((acc, e) => acc + (parseFloat(e.total_biaya) || 0), 0);
    const sumUangDinas = entries.reduce((acc, e) => acc + (parseFloat(e.uang_dinas_total) || 0), 0);
    const sumUangDinasHari = entries.reduce((acc, e) => acc + (parseInt(e.uang_dinas_hari || 0, 10) || 0), 0);
    const sumUangInapMalam = entries.reduce((acc, e) => acc + (parseInt(e.uang_menginap_malam || 0, 10) || 0), 0);
    const sumUangInap = entries.reduce((acc, e) => acc + (parseFloat(e.uang_menginap_total) || 0), 0);
    const sumTransport = entries.reduce((acc, e) => acc + (parseFloat(e.biaya_transportasi) || 0), 0);
    const sumPenginapan = entries.reduce((acc, e) => acc + (parseFloat(e.biaya_penginapan) || 0), 0);
    const sumLain = entries.reduce((acc, e) => acc + (parseFloat(e.biaya_lainnya) || 0), 0);
    const allFiles = [];
    for (const e of entries) {
      for (const f of parseJsonArray(e.bukti_files_json)) allFiles.push(f);
    }
    db.run(
      `UPDATE surat_tugas SET
        lpj_diisi = 1,
        lpj_nama = ?,
        lpj_jabatan_divisi = ?,
        realisasi_tgl_berangkat = ?,
        realisasi_jam_berangkat = ?,
        realisasi_tgl_kembali = ?,
        realisasi_jam_kembali = ?,
        realisasi_jumlah_hari = ?,
        pelaksanaan_tugas_json = ?,
        bukti_dokumen_keterangan = ?,
        bukti_dokumen_link = ?,
        bukti_files_json = ?,
        uang_dinas_hari = ?,
        uang_dinas_total = ?,
        uang_menginap_malam = ?,
        uang_menginap_total = ?,
        biaya_transportasi = ?,
        biaya_penginapan = ?,
        biaya_lainnya = ?,
        total_biaya = ?,
        status_lpj = COALESCE(NULLIF(status_lpj, 'Draft'), ?),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
      [
        first.nama_pelapor || '',
        first.jabatan_divisi || '',
        first.realisasi_tgl_berangkat || '',
        first.realisasi_jam_berangkat || '',
        first.realisasi_tgl_kembali || '',
        first.realisasi_jam_kembali || '',
        first.realisasi_jumlah_hari || 1,
        first.pelaksanaan_tugas_json || '[]',
        first.bukti_dokumen_keterangan || '',
        first.bukti_dokumen_link || '',
        JSON.stringify(allFiles),
        sumUangDinasHari,
        sumUangDinas,
        sumUangInapMalam,
        sumUangInap,
        sumTransport,
        sumPenginapan,
        sumLain,
        sumTotal,
        first.status_lpj || 'Menunggu Approval LPJ',
        suratTugasId
      ],
      () => cb && cb(null, entries)
    );
  });
}

function insertLpjEntries(suratTugasId, entries, filesByField, cb) {
  if (!entries || entries.length === 0) return cb(null);
  let remaining = entries.length;
  let hasErr = null;
  entries.forEach((entry, idx) => {
    const hari = parseInt(entry.uang_dinas_hari || 0, 10) || 0;
    const dinasTotal = hari * 50000;
    const malam = parseInt(entry.uang_menginap_malam || 0, 10) || 0;
    const inapMalamTotal = malam * 25000;
    const transport = parseFloat(entry.biaya_transportasi || 0) || 0;
    const penginapan = parseFloat(entry.biaya_penginapan || 0) || 0;
    const lain = parseFloat(entry.biaya_lainnya || 0) || 0;
    const total = dinasTotal + inapMalamTotal + transport + penginapan + lain;
    const tugasArr = parseJsonArray(entry.pelaksanaan_tugas || entry.pelaksanaan_tugas_json);

    const fieldFiles = [
      ...(filesByField[`lpj_bukti_files_${idx}`] || []),
      ...(idx === 0 ? (filesByField['lpj_bukti_files'] || []) : [])
    ];
    const validatedFiles = fieldFiles.map(validateUploadedLpjFile).filter(Boolean);

    // Per-row Hasil Pelaksanaan photo uploads (lpj_hasil_foto_${idx}_${rowIdx} or lpj_hasil_foto)
    const hasilFotoPrefix = `lpj_hasil_foto_${idx}_`;
    Object.keys(filesByField).forEach((fieldName) => {
      if (fieldName.startsWith(hasilFotoPrefix)) {
        const rowIdx = parseInt(fieldName.slice(hasilFotoPrefix.length), 10);
        const uploaded = (filesByField[fieldName] || []).map(validateUploadedLpjFile).filter(Boolean);
        if (uploaded.length > 0) {
          if (!Number.isNaN(rowIdx) && tugasArr[rowIdx]) {
            const existingFotos = Array.isArray(tugasArr[rowIdx].fotos) ? tugasArr[rowIdx].fotos : [];
            tugasArr[rowIdx].fotos = [...existingFotos, ...uploaded];
          } else if (tugasArr.length > 0) {
            const existingFotos = Array.isArray(tugasArr[0].fotos) ? tugasArr[0].fotos : [];
            tugasArr[0].fotos = [...existingFotos, ...uploaded];
          }
          validatedFiles.push(...uploaded);
        }
      }
    });
    if (idx === 0 && Array.isArray(filesByField['lpj_hasil_foto'])) {
      const uploaded = filesByField['lpj_hasil_foto'].map(validateUploadedLpjFile).filter(Boolean);
      if (uploaded.length > 0) {
        if (tugasArr.length > 0) {
          const existingFotos = Array.isArray(tugasArr[0].fotos) ? tugasArr[0].fotos : [];
          tugasArr[0].fotos = [...existingFotos, ...uploaded];
        } else {
          tugasArr.push({ tugas: '', hasil: '', status: 'Selesai', fotos: uploaded });
        }
        validatedFiles.push(...uploaded);
      }
    }

    db.run(
      `INSERT INTO surat_tugas_lpj (
        surat_tugas_id, nama_pelapor, jabatan_divisi,
        realisasi_tgl_berangkat, realisasi_jam_berangkat,
        realisasi_tgl_kembali, realisasi_jam_kembali,
        realisasi_jumlah_hari, pelaksanaan_tugas_json,
        bukti_dokumen_keterangan, bukti_dokumen_link, bukti_files_json,
        uang_dinas_hari, uang_dinas_total,
        uang_menginap_malam, uang_menginap_total,
        biaya_transportasi, biaya_penginapan, biaya_lainnya,
        keterangan_biaya_lain, total_biaya, status_lpj
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        suratTugasId,
        String(entry.nama_pelapor || entry.lpj_nama || '').trim(),
        String(entry.jabatan_divisi || entry.lpj_jabatan_divisi || '').trim(),
        normalizeDateToIso(entry.realisasi_tgl_berangkat) || '',
        entry.realisasi_jam_berangkat || '',
        normalizeDateToIso(entry.realisasi_tgl_kembali) || '',
        entry.realisasi_jam_kembali || '',
        parseInt(entry.realisasi_jumlah_hari || 1, 10) || 1,
        JSON.stringify(tugasArr),
        String(entry.bukti_dokumen_keterangan || '').trim(),
        String(entry.bukti_dokumen_link || '').trim(),
        JSON.stringify(validatedFiles),
        hari,
        dinasTotal,
        malam,
        inapMalamTotal,
        transport,
        penginapan,
        lain,
        String(entry.keterangan_biaya_lain || '').trim(),
        total,
        entry.status_lpj || 'Menunggu Approval LPJ'
      ],
      (err) => {
        if (err && !hasErr) hasErr = err;
        remaining -= 1;
        if (remaining === 0) cb(hasErr);
      }
    );
  });
}

module.exports = function ({ publicFormLimiter, pdfExportLimiter, verifyCsrfMiddleware }) {
  const router = express.Router();
  const postMulterCsrf = typeof verifyCsrfMiddleware === 'function' ? verifyCsrfMiddleware : (req, res, next) => next();

  // OPERASIONAL: SURAT TUGAS & FORM PERTANGGUNGJAWABAN (LPJ) ROUTES
  // =========================================================================
  
  // Public API: Submit Surat Tugas & LPJ (supports JSON & multipart/form-data with per-person LPJ + photo/PDF uploads)
  router.post('/api/operasional/surat-tugas/submit', publicFormLimiter, handleOptionalMultipart, (req, res) => {
    const body = req.body || {};
    const pemberiNama = String(body.pemberi_tugas_nama || '').trim();
    const keperluan = String(body.keperluan || '').trim();
    const lokasi = String(body.lokasi_tujuan || body.kota_tujuan || '').trim();

    let parsedPetugas = [];
    if (Array.isArray(body.petugas)) {
      parsedPetugas = body.petugas;
    } else if (typeof body.petugas === 'string' && body.petugas.trim()) {
      try { parsedPetugas = JSON.parse(body.petugas); } catch { parsedPetugas = []; }
    }
    if (!pemberiNama || (!keperluan && !lokasi) || !Array.isArray(parsedPetugas) || parsedPetugas.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Pemberi tugas, keperluan/lokasi tujuan, dan minimal 1 petugas wajib diisi.'
      });
    }

    const now = new Date();
    const yyyymm = now.getFullYear().toString() + String(now.getMonth() + 1).padStart(2, '0');
    const stPrefix = `ST/KOV/${yyyymm}/`;
    db.all('SELECT no_surat FROM surat_tugas WHERE no_surat LIKE ?', [`${stPrefix}%`], (seqErr, seqRows) => {
      let maxSeq = 0;
      const re = new RegExp(`^ST/KOV/${yyyymm}/(\\d+)$`);
      for (const r of (seqRows || [])) {
        const m = String(r.no_surat || '').match(re);
        if (m) maxSeq = Math.max(maxSeq, parseInt(m[1], 10) || 0);
      }
      const isStaff = Boolean(req.session && req.session.user);
      const generatedNoSurat = (isStaff && body.no_surat && String(body.no_surat).trim())
        ? String(body.no_surat).trim()
        : `${stPrefix}${String(maxSeq + 1).padStart(4, '0')}`;
  
    let petugasJsonStr = '[]';
    if (typeof body.petugas === 'string') {
      petugasJsonStr = body.petugas;
    } else if (Array.isArray(body.petugas)) {
      petugasJsonStr = JSON.stringify(body.petugas);
    }
  
    let pelaksanaanJsonStr = '[]';
    if (typeof body.pelaksanaan_tugas === 'string') {
      pelaksanaanJsonStr = body.pelaksanaan_tugas;
    } else if (Array.isArray(body.pelaksanaan_tugas)) {
      pelaksanaanJsonStr = JSON.stringify(body.pelaksanaan_tugas);
    }
  
    const uangDinasHari = parseInt(body.uang_dinas_hari || 0, 10);
    const uangDinasTotal = parseFloat(body.uang_dinas_total || (uangDinasHari * 50000));
    const uangMenginapMalam = parseInt(body.uang_menginap_malam || 0, 10);
    const uangMenginapTotal = parseFloat(body.uang_menginap_total || (uangMenginapMalam * 25000));
    const biayaTransport = parseFloat(body.biaya_transportasi || 0);
    const biayaInap = parseFloat(body.biaya_penginapan || 0);
    const biayaLain = parseFloat(body.biaya_lainnya || 0);
    const totalBiaya = parseFloat(body.total_biaya || (uangDinasTotal + uangMenginapTotal + biayaTransport + biayaInap + biayaLain));
  
    const sql = `
      INSERT INTO surat_tugas (
        no_surat, tanggal_surat, kota_surat,
        pemberi_tugas_nama, pemberi_tugas_jabatan,
        petugas_json, divisi_terkait,
        lokasi_tujuan, kota_tujuan,
        tanggal_berangkat, tanggal_kembali, keperluan,
        user_pembuat_nama, user_pembuat_jabatan, signature_pembuat,
        ka_divisi_nama, ka_divisi_jabatan, status_ka_divisi,
        gm_nama, gm_jabatan, status_gm, status_surat,
        lpj_diisi, lpj_nama, lpj_jabatan_divisi,
        realisasi_tgl_berangkat, realisasi_jam_berangkat,
        realisasi_tgl_kembali, realisasi_jam_kembali,
        realisasi_jumlah_hari, pelaksanaan_tugas_json,
        bukti_dokumen_keterangan, bukti_dokumen_link,
        uang_dinas_hari, uang_dinas_total,
        uang_menginap_malam, uang_menginap_total,
        biaya_transportasi, biaya_penginapan, biaya_lainnya,
        keterangan_biaya_lain, total_biaya,
        status_lpj, share_token, signers_json, created_by_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
  
    const gmNama = body.gm_nama !== undefined ? String(body.gm_nama).trim() : 'Aldo Widarta';
    const gmJabatan = body.gm_jabatan !== undefined ? String(body.gm_jabatan).trim() : 'GENERAL MANAGER';
    const pembuatNama = body.user_pembuat_nama !== undefined
      ? String(body.user_pembuat_nama).trim()
      : (body.pemberi_tugas_nama || '');
    const pembuatJabatan = body.user_pembuat_jabatan !== undefined
      ? String(body.user_pembuat_jabatan).trim()
      : (body.pemberi_tugas_jabatan || '');
  
    // Parse & clamp dynamic signers array (max 6 columns)
    const rawSigners = parseJsonArray(body.signers || body.signers_json).slice(0, 6).map((s) => ({
      label: String((s && s.label) || '').trim() || 'Mengetahui',
      nama: String((s && s.nama) || '').trim(),
      jabatan: String((s && s.jabatan) || '').trim(),
      signature: String((s && s.signature) || '').trim(),
      role_key: String((s && s.role_key) || '').trim()
    }));

    const params = [
      generatedNoSurat,
      normalizeDateToIso(body.tanggal_surat) || now.toISOString().split('T')[0],
      body.kota_surat || 'Semarang',
      body.pemberi_tugas_nama || pembuatNama || '',
      body.pemberi_tugas_jabatan || pembuatJabatan || 'KA Outlet',
      petugasJsonStr,
      body.divisi_terkait || '',
      body.lokasi_tujuan || '',
      body.kota_tujuan || '',
      normalizeDateToIso(body.tanggal_berangkat) || '',
      normalizeDateToIso(body.tanggal_kembali) || '',
      body.keperluan || '',
      pembuatNama,
      pembuatJabatan,
      body.signature_pembuat || '',
      String(body.ka_divisi_nama || '').trim(),
      String(body.ka_divisi_jabatan || '').trim(),
      'Pending',
      gmNama,
      gmJabatan,
      'Pending',
      'Menunggu Approval',
      body.lpj_diisi ? 1 : 0,
      body.lpj_nama || pembuatNama || '',
      body.lpj_jabatan_divisi || pembuatJabatan || '',
      normalizeDateToIso(body.realisasi_tgl_berangkat) || '',
      body.realisasi_jam_berangkat || '',
      normalizeDateToIso(body.realisasi_tgl_kembali) || '',
      body.realisasi_jam_kembali || '',
      parseInt(body.realisasi_jumlah_hari || 0, 10),
      pelaksanaanJsonStr,
      body.bukti_dokumen_keterangan || '',
      body.bukti_dokumen_link || '',
      uangDinasHari,
      uangDinasTotal,
      uangMenginapMalam,
      uangMenginapTotal,
      biayaTransport,
      biayaInap,
      biayaLain,
      body.keterangan_biaya_lain || '',
      totalBiaya,
      'Draft',
      crypto.randomBytes(16).toString('hex'),
      JSON.stringify(rawSigners),
      req.session && req.session.user ? req.session.user.id : null
    ];
  
    const stShareToken = params[params.length - 3];
    db.run(sql, params, function(err) {
      if (err) {
        console.error('Error inserting surat_tugas:', err);
        return res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
      }
      const newStId = this.lastID;

      // Group uploaded files by fieldname
      const filesByField = {};
      if (Array.isArray(req.files)) {
        for (const f of req.files) {
          if (!filesByField[f.fieldname]) filesByField[f.fieldname] = [];
          filesByField[f.fieldname].push(f);
        }
      }

      // Build per-person LPJ entries array (supports multi-person lpj_entries JSON or legacy single fields)
      let lpjEntries = parseJsonArray(body.lpj_entries);
      if (lpjEntries.length === 0 && (body.lpj_diisi == 1 || body.lpj_diisi === '1' || body.lpj_diisi === true || body.lpj_diisi === 'true')) {
        lpjEntries = [{
          nama_pelapor: body.lpj_nama || pembuatNama || '',
          jabatan_divisi: body.lpj_jabatan_divisi || pembuatJabatan || '',
          realisasi_tgl_berangkat: body.realisasi_tgl_berangkat || '',
          realisasi_jam_berangkat: body.realisasi_jam_berangkat || '',
          realisasi_tgl_kembali: body.realisasi_tgl_kembali || '',
          realisasi_jam_kembali: body.realisasi_jam_kembali || '',
          realisasi_jumlah_hari: parseInt(body.realisasi_jumlah_hari || 1, 10) || 1,
          pelaksanaan_tugas: parseJsonArray(body.pelaksanaan_tugas),
          bukti_dokumen_keterangan: body.bukti_dokumen_keterangan || '',
          bukti_dokumen_link: body.bukti_dokumen_link || '',
          uang_dinas_hari: uangDinasHari,
          uang_menginap_malam: uangMenginapMalam,
          biaya_transportasi: biayaTransport,
          biaya_penginapan: biayaInap,
          biaya_lainnya: biayaLain,
          keterangan_biaya_lain: body.keterangan_biaya_lain || '',
          status_lpj: 'Menunggu Approval LPJ'
        }];
      }

      const sendOk = () => {
        try {
          require('../services/webNotificationService').dispatchRoleEvent(
            lpjEntries.length > 0 ? 'operasional_lpj' : 'operasional_st',
            {
              id: newStId,
              no_surat: generatedNoSurat,
              lokasi_tujuan: lokasi,
              keperluan,
              pemberi_tugas_nama: pemberiNama,
              nama_pelapor: lpjEntries[0]?.nama_pelapor || pembuatNama || ''
            }
          ).catch(() => {});
        } catch {}
        return res.json({
          success: true,
          id: newStId,
          no_surat: generatedNoSurat,
          share_token: stShareToken,
          lpj_count: lpjEntries.length,
          message: 'Surat Tugas & Form Pertanggungjawaban berhasil tersimpan.'
        });
      };

      if (lpjEntries.length > 0) {
        return insertLpjEntries(newStId, lpjEntries, filesByField, () => {
          syncSuratTugasLpjSummary(newStId, () => sendOk());
        });
      }
      sendOk();
    });
    });
  });
  
  // Admin Dashboard: Surat Tugas & LPJ List
  router.get('/admin/operasional/surat-tugas', requireOperasionalAuth, (req, res) => {
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    const sql = isSuper
      ? 'SELECT * FROM surat_tugas ORDER BY id DESC'
      : 'SELECT * FROM surat_tugas WHERE (created_by_id = ? OR created_by_id IS NULL) ORDER BY id DESC';
    const params = isSuper ? [] : [user ? user.id : -1];
    db.all(sql, params, (err, rows) => {
      if (err) return res.status(500).send('Terjadi kesalahan pada server.');
      const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
      const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000';
      const baseUrl = `${protocol}://${host}`;
      res.render('surat_tugas_admin', { records: rows || [], user: req.session.user, baseUrl });
    });
  });

  // Admin Dashboard: LPJ Only List
  router.get('/admin/operasional/lpj', requireOperasionalAuth, (req, res) => {
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    const whereClause = isSuper ? '' : 'WHERE (s.created_by_id = ? OR s.created_by_id IS NULL)';
    const params = isSuper ? [] : [user ? user.id : -1];
    const sql = `
      SELECT
        l.*,
        s.no_surat,
        s.tanggal_surat,
        s.divisi_terkait,
        s.lokasi_tujuan,
        s.kota_tujuan,
        s.status_surat
      FROM surat_tugas_lpj l
      LEFT JOIN surat_tugas s ON s.id = l.surat_tugas_id
      ${whereClause}
      ORDER BY l.id DESC
    `;
    db.all(sql, params, (err, rows) => {
      if (err) return res.status(500).send('Terjadi kesalahan pada server.');
      const records = (rows || []).map((row) => ({
        ...row,
        bukti_files: parseJsonArray(row.bukti_files_json)
      }));
      res.render('lpj_admin', { records, user: req.session.user });
    });
  });
  
  // Admin Create Surat Tugas Form Page
  router.get('/admin/operasional/surat-tugas/create', requireOperasionalAuth, (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'surat_tugas.html'));
  });
  
  // Admin Detail & Approval Page (auto-syncs legacy LPJ into surat_tugas_lpj if missing)
  router.get('/admin/operasional/surat-tugas/detail/:id', requireOperasionalAuth, (req, res) => {
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    db.get('SELECT * FROM surat_tugas WHERE id = ?', [req.params.id], (err, row) => {
      if (err || !row) return res.status(404).send('Surat Tugas tidak ditemukan.');
      if (!isSuper && row.created_by_id != null && row.created_by_id !== (user ? user.id : -1)) {
        return res.status(403).send('Akses ditolak: Surat Tugas ini bukan milik akun Anda.');
      }
      db.all('SELECT * FROM surat_tugas_lpj WHERE surat_tugas_id = ? ORDER BY id ASC', [row.id], (lpjErr, lpjRows) => {
        const list = (!lpjErr && Array.isArray(lpjRows)) ? lpjRows : [];
        if (list.length === 0 && row.lpj_diisi === 1) {
          // Migrate legacy single LPJ into surat_tugas_lpj so both sections stay 100% synced
          const seedEntry = {
            nama_pelapor: row.lpj_nama || row.user_pembuat_nama || '-',
            jabatan_divisi: row.lpj_jabatan_divisi || row.user_pembuat_jabatan || '-',
            realisasi_tgl_berangkat: row.realisasi_tgl_berangkat || '',
            realisasi_jam_berangkat: row.realisasi_jam_berangkat || '',
            realisasi_tgl_kembali: row.realisasi_tgl_kembali || '',
            realisasi_jam_kembali: row.realisasi_jam_kembali || '',
            realisasi_jumlah_hari: row.realisasi_jumlah_hari || 1,
            pelaksanaan_tugas: parseJsonArray(row.pelaksanaan_tugas_json),
            bukti_dokumen_keterangan: row.bukti_dokumen_keterangan || '',
            bukti_dokumen_link: row.bukti_dokumen_link || '',
            uang_dinas_hari: row.uang_dinas_hari || 0,
            uang_menginap_malam: row.uang_menginap_malam || 0,
            biaya_transportasi: row.biaya_transportasi || 0,
            biaya_penginapan: row.biaya_penginapan || 0,
            biaya_lainnya: row.biaya_lainnya || 0,
            keterangan_biaya_lain: row.keterangan_biaya_lain || '',
            status_lpj: row.status_lpj || 'Menunggu Approval LPJ'
          };
          return insertLpjEntries(row.id, [seedEntry], {}, () => {
            db.all('SELECT * FROM surat_tugas_lpj WHERE surat_tugas_id = ? ORDER BY id ASC', [row.id], (e2, seededRows) => {
              res.render('surat_tugas_detail', {
                item: row,
                lpjEntries: (!e2 && Array.isArray(seededRows)) ? seededRows : [],
                user: req.session.user
              });
            });
          });
        }
        res.render('surat_tugas_detail', {
          item: row,
          lpjEntries: list,
          user: req.session.user
        });
      });
    });
  });

  // Admin: Add a new per-person LPJ entry (with photo/PDF upload; CSRF verified AFTER multer parses body)
  router.post('/admin/operasional/surat-tugas/lpj/add/:id', requireOperasionalAuth, handleOptionalMultipart, postMulterCsrf, (req, res) => {
    const stId = req.params.id;
    const body = req.body || {};
    db.get('SELECT id FROM surat_tugas WHERE id = ?', [stId], (err, row) => {
      if (err || !row) return res.status(404).send('Surat Tugas tidak ditemukan.');

      const filesByField = {};
      if (Array.isArray(req.files)) {
        for (const f of req.files) {
          if (!filesByField[f.fieldname]) filesByField[f.fieldname] = [];
          filesByField[f.fieldname].push(f);
        }
      }

      const tugas = [];
      const tItems = Array.isArray(body.tugas_item) ? body.tugas_item : (body.tugas_item ? [body.tugas_item] : []);
      const tHasils = Array.isArray(body.tugas_hasil) ? body.tugas_hasil : (body.tugas_hasil ? [body.tugas_hasil] : []);
      const hasHasilFoto = Array.isArray(filesByField['lpj_hasil_foto']) && filesByField['lpj_hasil_foto'].length > 0;
      for (let i = 0; i < Math.max(tItems.length, tHasils.length); i++) {
        const tugasTxt = String(tItems[i] || '').trim();
        const hasilTxt = String(tHasils[i] || '').trim();
        if (tugasTxt || hasilTxt) tugas.push({ tugas: tugasTxt, hasil: hasilTxt, status: 'Selesai' });
      }
      if (tugas.length === 0 && hasHasilFoto) {
        tugas.push({ tugas: '', hasil: '', status: 'Selesai' });
      }

      insertLpjEntries(stId, [{
        nama_pelapor: body.nama_pelapor || '',
        jabatan_divisi: body.jabatan_divisi || '',
        realisasi_tgl_berangkat: body.realisasi_tgl_berangkat || '',
        realisasi_jam_berangkat: body.realisasi_jam_berangkat || '',
        realisasi_tgl_kembali: body.realisasi_tgl_kembali || '',
        realisasi_jam_kembali: body.realisasi_jam_kembali || '',
        realisasi_jumlah_hari: parseInt(body.realisasi_jumlah_hari || 1, 10) || 1,
        pelaksanaan_tugas: tugas,
        bukti_dokumen_keterangan: body.bukti_dokumen_keterangan || '',
        bukti_dokumen_link: body.bukti_dokumen_link || '',
        uang_dinas_hari: parseInt(body.uang_dinas_hari || 0, 10) || 0,
        uang_menginap_malam: parseInt(body.uang_menginap_malam || 0, 10) || 0,
        biaya_transportasi: parseFloat(body.biaya_transportasi || 0) || 0,
        biaya_penginapan: parseFloat(body.biaya_penginapan || 0) || 0,
        biaya_lainnya: parseFloat(body.biaya_lainnya || 0) || 0,
        keterangan_biaya_lain: body.keterangan_biaya_lain || '',
        status_lpj: body.status_lpj || 'Menunggu Approval LPJ'
      }], filesByField, (insErr) => {
        if (insErr) console.error('Error inserting LPJ entry:', insErr);
        syncSuratTugasLpjSummary(stId, () => {
          try {
            require('../services/webNotificationService').dispatchRoleEvent('operasional_lpj', {
              id: stId,
              nama_pelapor: body.nama_pelapor || ''
            }).catch(() => {});
          } catch {}
          res.redirect(`/admin/operasional/surat-tugas/detail/${stId}`);
        });
      });
    });
  });

  // Admin: Update flexible signers list (max 6 columns)
  router.post('/admin/operasional/surat-tugas/signers/:id', requireOperasionalAuth, (req, res) => {
    const stId = req.params.id;
    const body = req.body || {};
    const labels = Array.isArray(body.signer_label) ? body.signer_label : (body.signer_label ? [body.signer_label] : []);
    const namas = Array.isArray(body.signer_nama) ? body.signer_nama : (body.signer_nama ? [body.signer_nama] : []);
    const jabatans = Array.isArray(body.signer_jabatan) ? body.signer_jabatan : (body.signer_jabatan ? [body.signer_jabatan] : []);
    const keys = Array.isArray(body.signer_role_key) ? body.signer_role_key : (body.signer_role_key ? [body.signer_role_key] : []);
    const sigs = Array.isArray(body.signer_signature) ? body.signer_signature : (body.signer_signature ? [body.signer_signature] : []);
    const signers = [];
    for (let i = 0; i < Math.min(6, Math.max(labels.length, namas.length, jabatans.length)); i++) {
      const label = String(labels[i] || '').trim() || 'Mengetahui';
      const nama = String(namas[i] || '').trim();
      const jabatan = String(jabatans[i] || '').trim();
      if (label || nama || jabatan) {
        signers.push({ label, nama, jabatan, role_key: String(keys[i] || '').trim(), signature: String(sigs[i] || '').trim() });
      }
    }
    db.run(
      'UPDATE surat_tugas SET signers_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [JSON.stringify(signers), stId],
      (err) => {
        if (err) console.error('Error updating signers:', err);
        res.redirect(`/admin/operasional/surat-tugas/detail/${stId}`);
      }
    );
  });

  // Admin: Delete a single per-person LPJ entry
  router.post('/admin/operasional/surat-tugas/lpj/delete/:lpjId', requireOperasionalAuth, (req, res) => {
    db.get('SELECT id, surat_tugas_id, bukti_files_json FROM surat_tugas_lpj WHERE id = ?', [req.params.lpjId], (err, lpj) => {
      if (err || !lpj) return res.status(404).send('Data LPJ tidak ditemukan.');
      for (const f of parseJsonArray(lpj.bukti_files_json)) {
        if (f && f.filename) {
          const fp = path.join(LPJ_UPLOAD_DIR, path.basename(String(f.filename)));
          try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (e) {}
        }
      }
      db.run('DELETE FROM surat_tugas_lpj WHERE id = ?', [lpj.id], () => {
        syncSuratTugasLpjSummary(lpj.surat_tugas_id, () => {
          res.redirect(`/admin/operasional/surat-tugas/detail/${lpj.surat_tugas_id}`);
        });
      });
    });
  });
  
  // Admin Update Approval & LPJ (supports uploading bukti photo/PDF files; CSRF verified AFTER multer)
  router.post('/admin/operasional/surat-tugas/update/:id', requireOperasionalAuth, handleOptionalMultipart, postMulterCsrf, (req, res) => {
    const body = req.body;
    const now = new Date().toISOString().split('T')[0];

    const newFiles = Array.isArray(req.files) ? req.files.map(validateUploadedLpjFile).filter(Boolean) : [];
    db.get('SELECT bukti_files_json FROM surat_tugas WHERE id = ?', [req.params.id], (fErr, existingRow) => {
      const mergedFiles = [...parseJsonArray(existingRow && existingRow.bukti_files_json), ...newFiles];

      const uangDinasHari = parseInt(body.uang_dinas_hari || 0, 10);
      const uangDinasTotal = uangDinasHari * 50000;
      const uangMenginapMalam = parseInt(body.uang_menginap_malam || 0, 10);
      const uangMenginapTotal = uangMenginapMalam * 25000;
      const biayaTransport = parseFloat(body.biaya_transportasi || 0);
      const biayaInap = parseFloat(body.biaya_penginapan || 0);
      const biayaLain = parseFloat(body.biaya_lainnya || 0);
      const totalBiaya = uangDinasTotal + uangMenginapTotal + biayaTransport + biayaInap + biayaLain;

      const sql = `
        UPDATE surat_tugas SET
          status_ka_divisi = ?,
          tgl_ka_divisi = CASE WHEN ? = 'Disetujui' THEN ? ELSE tgl_ka_divisi END,
          catatan_ka_divisi = ?,
          status_gm = ?,
          tgl_gm = CASE WHEN ? = 'Disetujui' THEN ? ELSE tgl_gm END,
          catatan_gm = ?,
          status_surat = ?,
          realisasi_tgl_berangkat = ?,
          realisasi_jam_berangkat = ?,
          realisasi_tgl_kembali = ?,
          realisasi_jam_kembali = ?,
          realisasi_jumlah_hari = ?,
          uang_dinas_hari = ?,
          uang_dinas_total = ?,
          uang_menginap_malam = ?,
          uang_menginap_total = ?,
          biaya_transportasi = ?,
          biaya_penginapan = ?,
          biaya_lainnya = ?,
          keterangan_biaya_lain = ?,
          total_biaya = ?,
          bukti_dokumen_keterangan = ?,
          bukti_files_json = ?,
          status_lpj = ?,
          lpj_diisi = CASE WHEN ? > 0 OR ? != 'Draft' OR ? > 0 THEN 1 ELSE lpj_diisi END,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `;

      const params = [
        body.status_ka_divisi || 'Pending',
        body.status_ka_divisi, now,
        body.catatan_ka_divisi || '',
        body.status_gm || 'Pending',
        body.status_gm, now,
        body.catatan_gm || '',
        body.status_surat || 'Menunggu Approval',
        normalizeDateToIso(body.realisasi_tgl_berangkat) || '',
        body.realisasi_jam_berangkat || '',
        normalizeDateToIso(body.realisasi_tgl_kembali) || '',
        body.realisasi_jam_kembali || '',
        uangDinasHari,
        uangDinasHari,
        uangDinasTotal,
        uangMenginapMalam,
        uangMenginapTotal,
        biayaTransport,
        biayaInap,
        biayaLain,
        body.keterangan_biaya_lain || '',
        totalBiaya,
        body.bukti_dokumen_keterangan || '',
        JSON.stringify(mergedFiles),
        body.status_lpj || 'Draft',
        totalBiaya, body.status_lpj || 'Draft', newFiles.length,
        req.params.id
      ];

      db.run(sql, params, (err) => {
        if (err) return res.status(500).send('Terjadi kesalahan pada server.');
        // Keep first surat_tugas_lpj row's bukti_files_json synced if new files were uploaded
        if (newFiles.length > 0) {
          db.get('SELECT id, bukti_files_json FROM surat_tugas_lpj WHERE surat_tugas_id = ? ORDER BY id ASC LIMIT 1', [req.params.id], (e1, firstLpj) => {
            if (firstLpj) {
              const updatedLpjFiles = [...parseJsonArray(firstLpj.bukti_files_json), ...newFiles];
              db.run('UPDATE surat_tugas_lpj SET bukti_files_json = ?, bukti_dokumen_keterangan = ? WHERE id = ?', [JSON.stringify(updatedLpjFiles), body.bukti_dokumen_keterangan || '', firstLpj.id], () => {
                res.redirect(`/admin/operasional/surat-tugas/detail/${req.params.id}`);
              });
            } else {
              res.redirect(`/admin/operasional/surat-tugas/detail/${req.params.id}`);
            }
          });
          return;
        }
        res.redirect(`/admin/operasional/surat-tugas/detail/${req.params.id}`);
      });
    });
  });
  
  // Admin Delete Surat Tugas (Super Admin Only)
  router.post('/admin/operasional/surat-tugas/delete/:id', requireAuth, requireSuperAdmin, (req, res) => {
    db.run('DELETE FROM surat_tugas WHERE id = ?', [req.params.id], (err) => {
      if (err) return res.status(500).send('Terjadi kesalahan pada server.');
      res.redirect('/admin/operasional/surat-tugas');
    });
  });
  
  // Export PDF Single Surat Tugas & LPJ (Requires Operasional Auth OR matching share_token)
  router.get('/api/operasional/surat-tugas/export/pdf/:id', pdfExportLimiter, (req, res) => {
    const user = req.session && req.session.user;
    const roleLower = user ? (user.role || '').toLowerCase().trim() : '';
    const isOpsUser = ['superadmin', 'admin', 'operasional', 'admin_operasional'].includes(roleLower);
  
    db.get('SELECT * FROM surat_tugas WHERE id = ?', [req.params.id], async (err, row) => {
      if (err || !row) return res.status(404).send('Surat Tugas tidak ditemukan.');
  
      const tokenParam = typeof req.query.token === 'string' ? req.query.token : '';
      const hasValidToken = Boolean(row.share_token && tokenParam && safeCompare(tokenParam, String(row.share_token)));
      if (!isOpsUser && !hasValidToken) {
        return res.status(403).send('Akses ditolak: Silakan login atau gunakan tautan dokumen resmi.');
      }
  
      try {
        db.all('SELECT * FROM surat_tugas_lpj WHERE surat_tugas_id = ? ORDER BY id ASC', [row.id], async (lpjErr, lpjRows) => {
          try {
            row.lpj_entries = (!lpjErr && Array.isArray(lpjRows)) ? lpjRows : [];
            const pdfBuffer = await generateSuratTugasPDF(row);
            const filename = `Surat_Tugas_${(row.no_surat || 'ST_KOV_' + row.id).replace(/[^a-zA-Z0-9]/g, '_')}.pdf`;
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
            res.send(pdfBuffer);
          } catch (pdfErr) {
            console.error('Surat Tugas PDF Error:', pdfErr);
            res.status(500).send('Terjadi kesalahan pada server.');
          }
        });
      } catch (pdfErr) {
        console.error('Surat Tugas PDF Error:', pdfErr);
        res.status(500).send('Terjadi kesalahan pada server.');
      }
    });
  });
  
  // Export All Surat Tugas Excel (Protected)
  router.get('/api/operasional/surat-tugas/export/excel', requireOperasionalAuth, (req, res) => {
    const user = req.session && req.session.user;
    const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
    const sql = isSuper
      ? 'SELECT * FROM surat_tugas ORDER BY id DESC'
      : 'SELECT * FROM surat_tugas WHERE (created_by_id = ? OR created_by_id IS NULL) ORDER BY id DESC';
    const params = isSuper ? [] : [user ? user.id : -1];
    db.all(sql, params, async (err, rows) => {
      if (err) return res.status(500).send('Terjadi kesalahan pada server.');
  
      try {
        const buffer = await generateSuratTugasExcel(rows);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="Record_Surat_Tugas_dan_LPJ_Operasional.xlsx"');
        res.send(buffer);
      } catch (excelErr) {
        console.error('Surat Tugas Excel Error:', excelErr);
        res.status(500).send('Terjadi kesalahan pada server.');
      }
    });
  });
  
  // ==========================================
  //

  return router;
};
