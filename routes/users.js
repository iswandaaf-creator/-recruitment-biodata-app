/**
 * User management routes (Super Admin only). Extracted verbatim from server.js.
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireAuth, requireSuperAdmin, requireAccountApprover } = require('../middleware/auth');
const { dispatchRoleEvent } = require('../services/webNotificationService');

const router = express.Router();

function validateUserPassword(password) {
  const s = String(password || '');
  return s.length >= 8 && /[A-Za-z]/.test(s) && /\d/.test(s);
}

// User Management: List Users (Super Admin Only)
router.get('/admin/users', requireAuth, requireAccountApprover, (req, res) => {
  db.all("SELECT id, username, nama, role, reviewer_divisions, account_status, employee_no, nama_outlet, approved_by, approved_at, created_at FROM users ORDER BY CASE WHEN account_status = 'pending' THEN 0 ELSE 1 END, id ASC", [], (err, rows) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');
    res.render('users', {
      users: rows,
      user: req.session.user,
      success: req.query.success || null,
      error: req.query.error || null
    });
  });
});

// User Management: Create User (Super Admin Only)
router.post('/admin/users/create', requireAuth, requireAccountApprover, (req, res) => {
  const { username, nama, password, role } = req.body;

  let reviewer_divisions = '';
  if (Array.isArray(req.body.reviewer_divisions)) {
    reviewer_divisions = req.body.reviewer_divisions.join(', ');
  } else if (typeof req.body.reviewer_divisions === 'string') {
    reviewer_divisions = req.body.reviewer_divisions;
  }

  if (!username || !password || !nama || !role) {
    return res.redirect('/admin/users?error=Semua+field+wajib+diisi!');
  }
  if (!validateUserPassword(password)) {
    return res.redirect('/admin/users?error=' + encodeURIComponent('Password minimal 8 karakter dan wajib mengandung huruf serta angka!'));
  }

  // Khusus role 'it': Hanya boleh ada tepat 1 akun di seluruh sistem
  if (role === 'it') {
    db.get("SELECT id, username FROM users WHERE role = 'it'", [], (err, itUser) => {
      if (err) return res.redirect('/admin/users?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
      if (itUser) {
        return res.redirect('/admin/users?error=' + encodeURIComponent(`Gagal: Hanya diperbolehkan tepat 1 akun khusus IT di sistem! (Akun IT saat ini: @${itUser.username})`));
      }
      insertUser();
    });
  } else {
    insertUser();
  }

  function insertUser() {
    // Check if username already exists
    db.get('SELECT id FROM users WHERE username = ?', [username], async (err, existing) => {
      if (err) return res.redirect('/admin/users?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
      if (existing) {
        return res.redirect('/admin/users?error=' + encodeURIComponent(`Username @${username} sudah digunakan!`));
      }

      try {
        const hash = await bcrypt.hash(password, 10);
        db.run(
          'INSERT INTO users (username, password, nama, role, reviewer_divisions) VALUES (?, ?, ?, ?, ?)',
          [username, hash, nama, role, reviewer_divisions],
          (err) => {
            if (err) return res.redirect('/admin/users?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
            res.redirect('/admin/users?success=' + encodeURIComponent(`User @${username} (${role}) berhasil dibuat!`));
          }
        );
      } catch (hashErr) {
        return res.redirect('/admin/users?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
      }
    });
  }
});

// User Management: Edit User & Hak Akses Reviewer (Super Admin / Admin Lv 2)
router.post('/admin/users/edit/:id', requireAuth, requireAccountApprover, (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const { nama, role, password } = req.body;

  let reviewer_divisions = '';
  if (Array.isArray(req.body.reviewer_divisions)) {
    reviewer_divisions = req.body.reviewer_divisions.join(', ');
  } else if (typeof req.body.reviewer_divisions === 'string') {
    reviewer_divisions = req.body.reviewer_divisions;
  }

  if (!nama || !role) {
    return res.redirect('/admin/users?error=Nama+dan+Role+wajib+diisi!');
  }

  // Khusus role 'it': Hanya boleh ada tepat 1 akun di seluruh sistem
  if (role === 'it') {
    db.get("SELECT id, username FROM users WHERE role = 'it' AND id != ?", [targetId], (err, itUser) => {
      if (err) return res.redirect('/admin/users?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
      if (itUser) {
        return res.redirect('/admin/users?error=' + encodeURIComponent(`Gagal: Hanya diperbolehkan tepat 1 akun khusus IT di sistem! (Akun IT saat ini: @${itUser.username})`));
      }
      executeUpdate();
    });
  } else {
    executeUpdate();
  }

  async function executeUpdate() {
    const newPassword = typeof password === 'string' ? password.trim() : '';
    if (newPassword.length > 0) {
      if (!validateUserPassword(newPassword)) {
        return res.redirect('/admin/users?error=' + encodeURIComponent('Password baru minimal 8 karakter dan wajib mengandung huruf serta angka!'));
      }
      try {
        const hash = await bcrypt.hash(newPassword, 10);
        db.run(
          'UPDATE users SET nama = ?, role = ?, reviewer_divisions = ?, password = ? WHERE id = ?',
          [nama, role, reviewer_divisions, hash, targetId],
          (err) => {
            if (err) return res.redirect('/admin/users?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
            if (req.session.user && req.session.user.id === targetId) {
              req.session.user.nama = nama;
              req.session.user.role = role;
              req.session.user.reviewer_divisions = reviewer_divisions;
            }
            res.redirect('/admin/users?success=' + encodeURIComponent(`User ID #${targetId} dan hak akses reviewer berhasil diperbarui!`));
          }
        );
      } catch (hashErr) {
        return res.redirect('/admin/users?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
      }
    } else {
      db.run(
        'UPDATE users SET nama = ?, role = ?, reviewer_divisions = ? WHERE id = ?',
        [nama, role, reviewer_divisions, targetId],
        (err) => {
          if (err) return res.redirect('/admin/users?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
          if (req.session.user && req.session.user.id === targetId) {
            req.session.user.nama = nama;
            req.session.user.role = role;
            req.session.user.reviewer_divisions = reviewer_divisions;
          }
          res.redirect('/admin/users?success=' + encodeURIComponent(`User ID #${targetId} dan hak akses reviewer berhasil diperbarui!`));
        }
      );
    }
  }
});

// User Management: Approve / Reject Pending Account (Super Admin / Admin Lv 2)
router.post('/admin/users/:id/status', requireAuth, requireAccountApprover, (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const nextStatus = String(req.body.status || '').trim().toLowerCase();
  if (!['active', 'rejected'].includes(nextStatus)) {
    return res.redirect('/admin/users?error=' + encodeURIComponent('Status akun tidak valid.'));
  }
  const approver = req.session?.user?.username || 'system';
  db.get('SELECT username FROM users WHERE id = ?', [targetId], (_uErr, uRow) => {
    db.run(
      'UPDATE users SET account_status = ?, approved_by = ?, approved_at = CURRENT_TIMESTAMP WHERE id = ?',
      [nextStatus, approver, targetId],
      (err) => {
        if (err) return res.redirect('/admin/users?error=' + encodeURIComponent('Gagal memperbarui status akun.'));
        const label = nextStatus === 'active' ? 'disetujui (Aktif)' : 'ditolak';
        dispatchRoleEvent('account_request_reviewed', {
          userId: targetId,
          username: uRow?.username || `#${targetId}`,
          statusLabel: label,
          approver
        }).catch(() => {});
        res.redirect('/admin/users?success=' + encodeURIComponent(`Akun #${targetId} berhasil ${label} oleh @${approver}.`));
      }
    );
  });
});

// User Management: Delete User (Super Admin Only)
router.post('/admin/users/delete/:id', requireAuth, requireSuperAdmin, (req, res) => {
  const targetId = parseInt(req.params.id, 10);

  if (targetId === req.session.user.id) {
    return res.redirect('/admin/users?error=Anda+tidak+dapat+menghapus+akun+Anda+sendiri!');
  }

  db.run('DELETE FROM users WHERE id = ?', [targetId], (err) => {
    if (err) return res.redirect('/admin/users?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
    res.redirect('/admin/users?success=User+berhasil+dihapus!');
  });
});

module.exports = router;
