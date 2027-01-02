/**
 * Auth guards — single source of truth (extracted from server.js monolith).
 * ROLE_HOME maps every known role to its dashboard; requireRoles(allowed)
 * builds a guard that passes allowed roles and redirects everyone else to
 * their own dashboard (or login for unknown roles).
 */
const ROLE_HOME = {
  user: '/reviewer',
  karyawan: '/karyawan',
  operasional: '/admin/operasional',
  admin_operasional: '/admin/operasional',
  it: '/admin/it',
  hr: '/admin',
  admin: '/admin',
  manager: '/admin/absensi',
  fat: '/admin/tickets',
  head: '/admin/tickets',
  leader: '/admin/tickets',
  engineer: '/admin/tickets',
  manager_me: '/admin/tickets',
  general_manager: '/admin/tickets',
  admin_lv2: '/admin/users',
  superadmin: '/admin'
};

function getSessionRole(req) {
  return req.session && req.session.user ? String(req.session.user.role || '').toLowerCase().trim() : '';
}

function redirectByRole(req, res) {
  const home = ROLE_HOME[getSessionRole(req)];
  if (home) return res.redirect(home);
  if (req.session) delete req.session.user; // unknown role: clear to avoid redirect loop
  return res.redirect('/admin/login');
}

function requireRoles(allowed, extraCheck) {
  return function (req, res, next) {
    if (req.session && req.session.user) {
      if (allowed.includes(getSessionRole(req)) || (extraCheck && extraCheck(req.session.user))) {
        return next();
      }
      if (isApiRequest(req)) {
        return res.status(403).json({ success: false, error: 'Akses ditolak. Anda tidak memiliki izin.' });
      }
      return redirectByRole(req, res);
    }
    if (isApiRequest(req)) {
      return res.status(401).json({ success: false, error: 'Sesi tidak valid atau belum login.' });
    }
    return res.redirect('/admin/login');
  };
}

function isApiRequest(req) {
  const p = (req && req.path) || '';
  return p.startsWith('/api/') || p.startsWith('/admin/cctv/api/') || Boolean(req && req.xhr) || Boolean(req && req.headers && req.headers.accept && req.headers.accept.includes('application/json'));
}

function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  if (isApiRequest(req)) {
    return res.status(401).json({ success: false, error: 'Sesi tidak valid atau belum login.' });
  }
  return res.redirect('/admin/login');
}

function renderForbiddenPage(req, res, { title, message, homeUrl }) {
  const role = getSessionRole(req);
  const resolvedHome = homeUrl || ROLE_HOME[role] || '/admin/login';
  if (typeof res.render === 'function') {
    return res.status(403).render('forbidden', {
      title: title || 'Akses Ditolak (403)',
      message,
      homeUrl: resolvedHome,
      user: (req.session && req.session.user) || null
    });
  }
  return res.status(403).send(`<h3>Forbidden 403: ${message}</h3><a href="${resolvedHome}">Kembali</a>`);
}

function requireSuperAdmin(req, res, next) {
  const role = getSessionRole(req);
  if (req.session && req.session.user && role === 'superadmin') {
    return next();
  }
  const msg = 'Akses ditolak. Hanya Super Admin yang dapat mengakses fitur ini.';
  if (isApiRequest(req)) {
    return res.status(403).json({ success: false, error: msg });
  }
  return renderForbiddenPage(req, res, {
    title: 'Hanya untuk Super Admin',
    message: msg
  });
}

function requireExactSuperAdmin(req, res, next) {
  const role = getSessionRole(req);
  if (req.session && req.session.user && role === 'superadmin') {
    return next();
  }
  const msg = 'Hanya Super Admin utama yang dapat melakukan ACC atau penolakan akun.';
  if (isApiRequest(req)) {
    return res.status(403).json({ success: false, error: msg });
  }
  return renderForbiddenPage(req, res, {
    title: 'Hanya untuk Super Admin Utama',
    message: msg
  });
}

const ATTENDANCE_REMARK_MANAGER_ROLES = [
  'superadmin',
  'hr',
  'admin',
  'manager',
  'manager_me',
  'general_manager',
  'admin_lv2'
];

function canManageAttendanceRemarks(user) {
  if (!user) return false;
  return ATTENDANCE_REMARK_MANAGER_ROLES.includes(String(user.role || '').toLowerCase().trim());
}

function requireAttendanceRemarkManager(req, res, next) {
  if (req.session && req.session.user && canManageAttendanceRemarks(req.session.user)) {
    return next();
  }
  if (!req.session || !req.session.user) {
    return isApiRequest(req)
      ? res.status(401).json({ success: false, error: 'Sesi tidak valid atau belum login.' })
      : res.redirect('/admin/login');
  }
  if (isApiRequest(req)) {
    return res.status(403).json({
      success: false,
      error: 'Akses ditolak: Hanya HRD, Manager, atau Super Admin yang berhak mengubah keterangan absensi atau menyetujui pengajuan ijin.'
    });
  }
  return renderForbiddenPage(req, res, {
    title: 'Akses Keterangan Absensi Ditolak',
    message: 'Hanya HRD, Manager, atau Super Admin yang memiliki hak mengubah keterangan absensi.',
    homeUrl: '/admin/absensi'
  });
}

module.exports = {
  ROLE_HOME,
  ATTENDANCE_REMARK_MANAGER_ROLES,
  getSessionRole,
  redirectByRole,
  requireRoles,
  requireAuth,
  requireSuperAdmin,
  requireExactSuperAdmin,
  canManageAttendanceRemarks,
  requireAttendanceRemarkManager,
  requireHRAuth: requireRoles(['superadmin', 'admin', 'hr']),
  requireKaryawanAuth: requireRoles(['superadmin', 'admin', 'hr', 'karyawan']),
  requireReviewerAuth: requireRoles(['superadmin', 'admin', 'hr', 'user'],
    (user) => !!(user.reviewer_divisions && user.reviewer_divisions.trim().length > 0)),
  requireOperasionalAuth: requireRoles(['superadmin', 'operasional', 'admin_operasional']),
  requireITAuth: requireRoles(['superadmin', 'it']),
  requireAccountApprover: requireRoles(['superadmin', 'admin_lv2']),
  requireTicketAuth: requireRoles([
    'superadmin', 'admin_lv2', 'manager_me', 'general_manager',
    'operasional', 'admin_operasional', 'engineer', 'it',
    'head', 'leader', 'hr', 'admin', 'fat'
  ])
};
