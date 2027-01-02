const express = require('express');
const crypto = require('crypto');

// Load .env configuration natively in Node.js
if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile();
  } catch (err) {
    // Ignore if .env is missing or in test environment
    if (err?.code !== 'ENOENT') {
      console.warn('Failed to load .env file:', err);
    }
  }
}

process.on('uncaughtException', (err) => {
  console.error('CRITICAL UNCAUGHT EXCEPTION:', err);
  process.exit(1);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('CRITICAL UNHANDLED REJECTION:', reason);
});
const path = require('path');
const cors = require('cors');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { generatePDF } = require('./utils/pdfGenerator');
const { generateExcel } = require('./utils/excelGenerator');
const { generateOperasionalPDF } = require('./utils/operasionalPdfGenerator');
const { generateOperasionalExcel } = require('./utils/operasionalExcelGenerator');
const { generatePOPDF } = require('./utils/poPdfGenerator');
const { generatePOExcel } = require('./utils/poExcelGenerator');
const { generateSuratTugasPDF } = require('./utils/suratTugasPdfGenerator');
const { generateSuratTugasExcel } = require('./utils/suratTugasExcelGenerator');
const { generateITExcel } = require('./utils/itExcelGenerator');
const { generateITPDF } = require('./utils/itPdfGenerator');
const { formatDate, formatDateTime, normalizeDateToIso } = require('./utils/dateFormatter');
const { safeCompare, safeJsonParse, isSafeImg, safeHttpUrl, encryptSecret, assertSafeDeviceHost, detectFileKind } = require('./utils/securityHelpers');
const { validateCandidateSubmission } = require('./utils/candidateValidation');
const {
  detectCanonicalOutletFromText,
  normalizeOutletName,
  getCanonicalOutletsList,
  isDummyOrTestOutlet,
  getWibDateStr
} = require('./services/outletRegistry');
const SqliteSessionStore = require('./services/sqliteSessionStore');
const fs = require('fs');
const multer = require('multer');
const { scanInvoiceDocument } = require('./services/invoiceScannerService');
const { startAutoSyncLoop, syncAllFromAttendApp } = require('./services/attendAppSyncService');
const { syncAllSavedStreamsToGo2rtc } = require('./services/cctvStreamService');
const {
  ALLOWED_OVERRIDE_REMARKS,
  emitAttendanceChange,
  listAttendancePermissions,
  getUnifiedAutoAttendanceRecap,
  buildRecapExcelBuffer
} = require('./services/attendanceLeaveService');
const { listSelfieLogsForValidation } = require('./services/selfieAttendanceService');
const { canManageAttendanceRemarks } = require('./middleware/auth');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { getGeminiApiKey, saveGeminiApiKey, parseInvoiceWithGemini } = require('./services/geminiInvoiceService');
const { testDeviceConnection, pullDeviceLogs, parseZkAdmsAttLog, parseHikvisionHttpPush } = require('./services/attendanceDeviceService');
const { safeExcelRow } = require('./utils/securityHelpers');
// exceljs is lazy-required in the absensi export route (heavy at boot).

// Invoices private storage setup
const invoiceUploadDir = path.join(__dirname, 'storage', 'invoices');
if (!fs.existsSync(invoiceUploadDir)) {
  fs.mkdirSync(invoiceUploadDir, { recursive: true });
}

// Rate limiters
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).render('login', {
      error: 'Terlalu banyak percobaan login gagal dari IP Anda. Silakan coba kembali dalam 15 menit.'
    });
  }
});

const pdfExportLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Terlalu banyak permintaan unduh dokumen PDF.' }
});

const publicFormLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Terlalu banyak pengiriman formulir dari koneksi Anda.' }
});

const aiScanLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Terlalu banyak pemindaian invoice.' }
});

// Device push channels: generous ceiling, blocks credential-stuffing/spam floods.
const devicePushLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Terlalu banyak push dari perangkat.' }
});

const invoiceStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, invoiceUploadDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname);
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, 'inv-' + unique + ext);
  }
});

// Security: Whitelist file upload type (JPG, PNG, WEBP, PDF) to prevent HTML/SVG XSS
const ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf'
];
const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.pdf'];

const uploadInvoice = multer({
  storage: invoiceStorage,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB
  fileFilter: function (req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext) || !ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Tipe file tidak diizinkan! Hanya file dokumen PDF, JPG, PNG, dan WEBP yang diperbolehkan.'));
    }
    cb(null, true);
  }
});

// Master Company / Outlet Logo Storage Setup
const companyLogoUploadDir = path.join(__dirname, 'public', 'uploads', 'logos');
if (!fs.existsSync(companyLogoUploadDir)) {
  fs.mkdirSync(companyLogoUploadDir, { recursive: true });
}

const logoStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, companyLogoUploadDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, 'logo-' + unique + ext);
  }
});

const uploadLogo = multer({
  storage: logoStorage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: function (req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowed = ['.png', '.jpg', '.jpeg', '.webp'];
    const allowedMime = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(ext) || !allowedMime.includes(file.mimetype)) {
      return cb(new Error('Format logo harus berupa file gambar (PNG, JPG, JPEG, atau WEBP).'));
    }
    cb(null, true);
  }
});

/**
 * Verify uploaded file's real type via magic bytes (extension/mimetype are
 * client claims). Deletes the file and fails when content doesn't match an
 * allowed kind for the expected extension family.
 */
function verifyUploadedMagic(req, allowedKinds) {
  if (!req.file || !req.file.path) return { ok: true };
  try {
    const fd = fs.openSync(req.file.path, 'r');
    const head = Buffer.alloc(12);
    const read = fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    const kind = detectFileKind(head.subarray(0, read));
    if (!kind || !allowedKinds.includes(kind)) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
      return { ok: false, kind };
    }
    return { ok: true, kind };
  } catch (e) {
    return { ok: false, kind: null };
  }
}

function handleLogoUpload(req, res, next) {
  uploadLogo.single('logo')(req, res, function (err) {
    if (err instanceof multer.MulterError) {
      return res.redirect('/admin/companies?error=' + encodeURIComponent('Gagal upload logo: ' + err.message));
    } else if (err) {
      return res.redirect('/admin/companies?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
    }
    if (req.file) {
      const check = verifyUploadedMagic(req, ['jpeg', 'png', 'webp']);
      if (!check.ok) {
        return res.redirect('/admin/companies?error=' + encodeURIComponent('Isi file bukan gambar yang valid (JPG/PNG/WEBP).'));
      }
    }
    next();
  });
}

const app = express();



// Health check endpoint (SQLite ping & uptime)
app.get('/health', (req, res) => {
  db.get('SELECT 1 AS alive', (err, row) => {
    if (err) {
      return res.status(503).json({
        status: 'unhealthy',
        database: 'disconnected',
        error: 'Database tidak dapat diakses.',
        timestamp: new Date().toISOString()
      });
    }
    res.status(200).json({
      status: 'ok',
      database: 'connected',
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    });
  });
});

// Favicon handler to avoid 404
app.get('/favicon.ico', (req, res) => {
  const favPath = path.join(__dirname, 'public', 'logo_kov_2.jpg');
  if (fs.existsSync(favPath)) {
    res.sendFile(favPath);
  } else {
    res.status(204).end();
  }
});

const PORT = process.env.PORT || 3000;

app.locals.formatDate = formatDate;
app.locals.formatDateTime = formatDateTime;

app.set('trust proxy', 1);
app.disable('x-powered-by');

// Security: HTTP Security Headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "fonts.googleapis.com"],
      imgSrc: ["'self'", "data:", "blob:", "https:"],
      connectSrc: ["'self'", "https:", "wss:"],
      workerSrc: ["'self'", "blob:"],
      fontSrc: ["'self'", "fonts.gstatic.com"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'", "blob:", "https:"],
      frameSrc: ["'self'", "https:"],
    },
  },
}));

// Fallback manual headers to ensure they are sent
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Security: Restricted CORS Whitelist
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'https://internal.kovgroups.com,http://localhost:3000,http://127.0.0.1:3000')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    // Request tanpa Origin (navigasi, same-origin static asset) selalu diizinkan.
    if (!origin) return callback(null, true);

    let originHost = '';
    try { originHost = new URL(origin).host; } catch (e) { originHost = ''; }

    // Same-origin request (mis. font/asset dari domain yang sama) tidak boleh
    // terkena whitelist CORS, karena CORS hanya relevan untuk lintas origin.
    const requestHost = this && this.get ? this.get('host') : '';
    if (originHost && requestHost && originHost === requestHost) {
      return callback(null, true);
    }

    const isLocalDevOrigin = process.env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(originHost);
    if (allowedOrigins.indexOf(origin) !== -1 || isLocalDevOrigin) {
      return callback(null, true);
    }

    // Tolak secara halus: tanpa header CORS, bukan error 500.
    return callback(null, false);
  },
  credentials: true
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

const SESSION_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 Jam (7,200,000 ms)
if (!process.env.SESSION_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('[SECURITY] SESSION_SECRET wajib diset di production. Generate: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  }
  console.warn('[SECURITY] SESSION_SECRET belum diset di environment; menggunakan kunci acak sementara.');
}
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const cookieSecure = process.env.COOKIE_SECURE === 'true'
  ? true
  : (process.env.COOKIE_SECURE === 'auto' ? 'auto' : (process.env.NODE_ENV === 'production' ? 'auto' : false));

app.use(session({
  name: 'kov_portal_session_id',
  secret: SESSION_SECRET,
  store: new SqliteSessionStore(),
  resave: false,
  saveUninitialized: false,
  rolling: true, // Reset batas kedaluwarsa cookie pada setiap request baru (aktivitas aktif)
  cookie: { 
    maxAge: SESSION_TIMEOUT_MS,
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure
  }
}));

// CSRF Protection Helpers
function getOrCreateCsrfToken(req) {
  if (!req.session) return null;
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrfToken;
}

// HMAC-signed candidate invite token helpers
function createCandidateInviteToken() {
  const nonce = 'c-' + crypto.randomBytes(4).toString('hex');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(nonce).digest('hex').slice(0, 16);
  return `${nonce}.${sig}`;
}

function isValidCandidateInviteToken(token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return false;
  const [nonce, sig] = parts;
  if (!/^c-[a-f0-9]{8}$/i.test(nonce) || !/^[a-f0-9]{16}$/i.test(sig)) return false;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(nonce).digest('hex').slice(0, 16);
  return safeCompare(sig.toLowerCase(), expected);
}

// Injeksi CSRF token ke res.locals & cookie untuk seluruh view & frontend script
// Lewati aset statis & endpoint mesin/health agar tidak membuat baris sesi kosong di SQLite.
function shouldSkipSessionCsrf(req) {
  const p = req.path || '';
  if (p === '/health' || p === '/favicon.ico') return true;
  if (p.startsWith('/assets/') || p.startsWith('/logo') || p.startsWith('/uploads/')) return true;
  if (p.startsWith('/iclock/') || p === '/api/absensi/push' || p === '/api/absensi/connector/push' || p.startsWith('/api/absensi/hikvision/push')) return true;
  if (/\.(css|js|png|jpg|jpeg|webp|svg|ico|woff|woff2|ttf)$/i.test(p)) return true;
  return false;
}

app.use((req, res, next) => {
  if (shouldSkipSessionCsrf(req)) {
    res.locals.csrfToken = '';
    return next();
  }
  if (req.session) {
    const token = getOrCreateCsrfToken(req);
    res.locals.csrfToken = token;
    res.cookie('XSRF-TOKEN', token, {
      httpOnly: false,
      sameSite: 'lax',
      secure: cookieSecure === true || (cookieSecure === 'auto' && (req.secure || req.headers['x-forwarded-proto'] === 'https'))
    });
  } else {
    res.locals.csrfToken = '';
  }
  next();
});

// CSRF Verification Helper & Guard untuk seluruh request mutasi (POST, PUT, DELETE, PATCH)
function verifyCsrfMiddleware(req, res, next) {
  const sessionToken = req.session ? req.session.csrfToken : null;
  const userToken = (req.body && req.body._csrf) ||
                    req.headers['x-csrf-token'] ||
                    req.headers['x-xsrf-token'];

  if (!sessionToken || !userToken || !safeCompare(sessionToken, userToken)) {
    console.warn(`[CSRF Guard] Akses diblokir untuk ${req.method} ${req.path} dari IP ${req.ip} - Token tidak valid atau tidak disertakan.`);
    if (req.path.startsWith('/api/') || req.path.startsWith('/admin/cctv/api/') || req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
      return res.status(403).json({
        success: false,
        error: 'Sesi kedaluwarsa atau token keamanan (CSRF) tidak valid. Silakan refresh halaman dan coba kembali.'
      });
    }
    if (req.path === '/admin/login') {
      return res.status(403).render('login', {
        error: 'Sesi login telah kedaluwarsa atau token tidak valid. Silakan coba lagi.'
      });
    }
    return res.status(403).send('<h3>403 Forbidden: Validasi keamanan (CSRF) gagal.</h3><p>Sesi form telah kedaluwarsa atau token tidak valid. Silakan kembali dan refresh halaman.</p><a href="javascript:history.back()">Kembali</a>');
  }

  next();
}

app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }

  // Pengecualian rute publik tanpa sesi (Pelamar form kerja & submit berita acara / surat tugas publik & agent absensi)
  const publicExemptions = [
    '/api/submit',
    '/api/operasional/submit',
    '/api/operasional/surat-tugas/submit',
    '/api/absensi/push',
    '/api/absensi/connector/push',
    '/iclock/cdata',
    '/api/absensi/hikvision/push'
  ];
  if (publicExemptions.includes(req.path) || req.path.startsWith('/api/absensi/hikvision/push/') || req.path.startsWith('/api/mobile/')) {
    return next();
  }

  // Multipart form pada /admin/companies/*, /admin/operasional/surat-tugas/*, dan /api/absensi/izin memvalidasi CSRF setelah multer memparsing req.body._csrf
  if (
    req.is('multipart/form-data') && (
      req.path === '/admin/companies/create' ||
      req.path.startsWith('/admin/companies/edit/') ||
      req.path.startsWith('/admin/operasional/surat-tugas/lpj/add/') ||
      req.path.startsWith('/admin/operasional/surat-tugas/update/') ||
      req.path === '/api/absensi/izin'
    )
  ) {
    return next();
  }

  return verifyCsrfMiddleware(req, res, next);
});

// Auto-Logout Inactivity Guard: Logout otomatis jika tidak ada aktivitas selama 2 jam
app.use((req, res, next) => {
  if (req.session && req.session.user) {
    const now = Date.now();
    if (req.session.lastActivity && (now - req.session.lastActivity > SESSION_TIMEOUT_MS)) {
      return req.session.destroy(() => {
        res.clearCookie('kov_portal_session_id');
        res.clearCookie('connect.sid');
        if (req.path.startsWith('/api/') || req.path.startsWith('/admin/cctv/api/')) {
          return res.status(401).json({
            success: false,
            error: 'Sesi Anda telah berakhir karena tidak ada aktivitas selama 2 jam. Silakan login kembali.'
          });
        }
        return res.redirect('/admin/login?expired=1');
      });
    }
    // Perbarui waktu aktivitas terakhir
    req.session.lastActivity = now;
  }
  next();
});

// Endpoint keep-alive untuk sinkronisasi aktivitas dari browser
app.get('/api/keep-alive', (req, res) => {
  if (req.session && req.session.user) {
    req.session.lastActivity = Date.now();
    return res.json({ success: true, timestamp: req.session.lastActivity });
  }
  return res.status(401).json({ success: false, error: 'Unauthorized' });
});


// Global Auth Guard: Rute publik untuk form pelamar ber-token, login, dan asset; rute internal wajib login
app.use((req, res, next) => {
  // 0. Upload selain logo TIDAK publik:
  //    - /uploads/lpj/: wajib sesi Operasional/IT/Admin
  //    - lainnya (arsip invoice legacy): wajib sesi IT/Admin
  if (req.path.startsWith('/uploads/') && !req.path.startsWith('/uploads/logos/')) {
    const role = req.session && req.session.user ? String(req.session.user.role || '').toLowerCase().trim() : '';
    if (req.path.startsWith('/uploads/lpj/')) {
      if (['superadmin', 'admin', 'operasional', 'admin_operasional', 'it'].includes(role)) return next();
      return res.status(403).send('Akses ditolak.');
    }
    if (role === 'it' || role === 'admin' || role === 'superadmin') return next();
    return res.status(403).send('Akses ditolak.');
  }
  // 1. Izinkan file asset statis (logo, uploads, gambar, css, js, fonts, assets figma)
  if (req.path.startsWith('/logo') || req.path.startsWith('/uploads/logos/') || req.path.startsWith('/assets/') || req.path.match(/\.(css|js|png|jpg|jpeg|svg|ico|woff|woff2|ttf|pdf)$/i)) {
    return next();
  }

  // 2. Izinkan rute halaman login, logout, dan auth JSON-nya
  if (
    req.path === '/admin/login' ||
    req.path === '/admin/logout' ||
    req.path === '/api/auth/me' ||
    req.path === '/api/auth/login' ||
    req.path === '/api/auth/logout'
  ) {
    return next();
  }

  // 3. Akses Formulir Pelamar Kerja: HANYA jika diberikan link oleh HRD (ada parameter ?ref= atau ?token= yang valid)
  //    atau jika staf HR/Superadmin yang sudah login membuka /form-kandidat secara langsung.
  if (req.path === '/' || req.path === '/index.html' || req.path === '/form-kandidat' || req.path === '/apply') {
    const token = req.query.ref || req.query.token || req.query.ref_code;
    if (isValidCandidateInviteToken(token)) {
      // Dibuka menggunakan link resmi bertanda tangan HMAC dari HRD
      return res.sendFile(path.join(__dirname, 'public', 'index.html'));
    }

    // Jika staf sudah login dan membuka /form-kandidat langsung, teruskan ke handler requireHRAuth
    if (req.path === '/form-kandidat' && req.session && req.session.user) {
      return next();
    }

    // Jika tanpa link dari HRD dan user sudah login sebagai staf, arahkan ke dashboard rolenya:
    if (req.session && req.session.user) {
      if (ROLE_HOME[getSessionRole(req)]) return redirectByRole(req, res);
      delete req.session.user; // Role tidak dikenali: bersihkan agar tidak loop
    }

    // Jika tanpa link dari HRD dan belum login, tampilkan halaman login langsung (URL address bar tetap bersih di '/')
    return res.render('login', { error: null });
  }

  // 4. Pengiriman form biodata pelamar (/api/submit): izinkan jika membawa token valid dari HRD atau sesi staf HR
  if (req.path === '/api/submit' && req.method === 'POST') {
    const submittedToken = req.body && (req.body.share_token || req.body.ref || req.body.token);
    if (isValidCandidateInviteToken(submittedToken) || (req.session && req.session.user)) {
      return next();
    }
    return res.status(403).json({ success: false, error: 'Akses ditolak: Formulir pendaftaran pelamar wajib melalui tautan resmi yang diberikan oleh HRD.' });
  }

  // 5. Halaman sukses pelamar
  if (req.path === '/success.html') {
    return res.sendFile(path.join(__dirname, 'public', 'success.html'));
  }

  // 6. Formulir Operasional Publik (BA Pengajuan Barang & Surat Tugas) untuk Karyawan/PIC outlet tanpa akun login
  if (
    req.path === '/pengajuan-barang' || 
    req.path === '/pengajuan_barang.html' || 
    req.path === '/surat-tugas' || 
    req.path === '/form-surat-tugas' || 
    req.path === '/surat_tugas.html'
  ) {
    return next();
  }

  // 7. API Submit & Download PDF Tunggal Formulir Publik Operasional & Agent/Device Push Absensi
  if (
    (req.path === '/api/operasional/submit' && req.method === 'POST') ||
    (req.path === '/api/operasional/surat-tugas/submit' && req.method === 'POST') ||
    (req.path === '/api/absensi/push' && req.method === 'POST') ||
    (req.path === '/api/absensi/connector/push' && req.method === 'POST') ||
    req.path === '/iclock/cdata' ||
    req.path === '/iclock/getrequest' ||
    req.path === '/karyawan/daftar' ||
    req.path === '/manifest-absen.json' ||
    req.path === '/manifest-absen-app.json' ||
    req.path === '/sw-absen.js' ||
    req.path === '/absen-app' ||
    req.path.startsWith('/absen-app/') ||
    req.path.startsWith('/ota-bundles/') ||
    req.path.startsWith('/downloads/') ||
    req.path === '/api/absensi/hikvision/push' ||
    req.path.startsWith('/api/absensi/hikvision/push/') ||
    ((req.path === '/api/absensi/stream' || req.path.startsWith('/api/absensi/izin/photo/')) &&
      Boolean(req.headers.authorization && req.headers.authorization.startsWith('Bearer '))) ||
    req.path.startsWith('/api/mobile/') ||
    req.path.startsWith('/api/operasional/export/pdf/') ||
    req.path.startsWith('/api/operasional/surat-tugas/export/pdf/')
  ) {
    return next();
  }

  // 8. Rute internal lainnya (Admin HR, BA Operasional Dashboard, PO, IT, User Management) WAJIB login
  if (!req.session || !req.session.user) {
    if (req.path.startsWith('/api/') || req.path.startsWith('/admin/cctv/api/')) {
      return res.status(401).json({ success: false, error: 'Akses ditolak: Anda wajib login terlebih dahulu untuk mengakses sistem ini.' });
    }
    return res.redirect('/admin/login');
  }

  next();
});

// Alias bersih download iOS IPA untuk mode launch
app.get('/downloads/Internal-KOV-Absen.ipa', (req, res, next) => {
  const signedPath = path.join(__dirname, 'public', 'downloads', 'Internal-KOV-Absen.ipa');
  const fallbackPath = path.join(__dirname, 'public', 'downloads', 'Internal-KOV-Absen-unsigned.ipa');
  const target = fs.existsSync(signedPath) ? signedPath : (fs.existsSync(fallbackPath) ? fallbackPath : null);
  if (!target) return next();
  return res.download(target, 'Internal-KOV-Absen.ipa');
});

// Static files (dilindungi di bawah auth guard)
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: '7d',
  etag: true,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Auth guards + division helpers (extracted to middleware/auth.js & utils/divisi.js)
const { ROLE_HOME, getSessionRole, redirectByRole, requireAuth, requireSuperAdmin, requireHRAuth, requireReviewerAuth, requireOperasionalAuth, requireITAuth } = require('./middleware/auth');
const { inferDivisi, getUserReviewerDivisions } = require('./utils/divisi');
const { parsePagination, limitClause, limitParams } = require('./utils/pagination');

// Root Page
app.get('/', (req, res) => {
  const token = req.query.ref || req.query.token || req.query.ref_code;
  if (isValidCandidateInviteToken(token)) {
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  if (req.session && req.session.user && ROLE_HOME[getSessionRole(req)]) {
    return redirectByRole(req, res);
  }
  if (req.session && req.session.user) delete req.session.user;
  const errorMsg = req.query.expired ? 'Sesi login Anda telah berakhir karena tidak ada aktivitas selama 2 jam. Silakan login kembali.' : null;
  return res.render('login', { error: errorMsg });
});

// HR Candidate Form (Requires HR Login)
app.get('/form-kandidat', requireHRAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// BA Pengajuan Barang Form (Publik untuk PIC Outlet & Karyawan)
app.get('/pengajuan-barang', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'pengajuan_barang.html'));
});
app.get('/admin/operasional/create', requireOperasionalAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'pengajuan_barang.html'));
});

// Surat Tugas & LPJ Form (Publik untuk Karyawan Dinas Luar Kota)
app.get('/surat-tugas', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'surat_tugas.html'));
});
app.get('/form-surat-tugas', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'surat_tugas.html'));
});

// Admin Login Page
app.get('/admin/login', (req, res) => {
  if (req.session && req.session.user) {
    if (ROLE_HOME[getSessionRole(req)]) return redirectByRole(req, res);
    delete req.session.user; // role rusak/tidak valid: bersihkan agar bisa render form login
  }
  const errorMsg = req.query.expired ? 'Sesi login Anda telah berakhir karena tidak ada aktivitas selama 2 jam. Silakan login kembali.' : null;
  res.render('login', { error: errorMsg });
});

// Admin Login Process
app.post('/admin/login', loginLimiter, (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.render('login', { error: 'Username dan kata sandi wajib diisi!' });
  }

  const genericError = 'Username atau kata sandi tidak valid.';

  db.get('SELECT * FROM users WHERE username = ?', [username.trim()], async (err, user) => {
    if (err) {
      console.error(err);
      return res.render('login', { error: 'Terjadi kesalahan sistem.' });
    }
    if (!user) {
      // Dummy compare to equalize response timing (anti user-enumeration).
      try { await bcrypt.compare(password, '$2b$10$WvHh.JKP/.AIGm5Ofp5YguasW/hGYxIvB77eOQHv873IQnUAfjnMG'); } catch (e) {}
      return res.render('login', { error: genericError });
    }

    try {
      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch) {
        return res.render('login', { error: genericError });
      }

      const cleanRole = (user.role || '').toLowerCase().trim();
      const accountStatus = (user.account_status || 'active').toLowerCase().trim();

      if (accountStatus === 'pending') {
        return res.render('login', { error: 'Akun Anda masih menunggu persetujuan (ACC) Super Admin.' });
      }
      if (accountStatus === 'rejected') {
        return res.render('login', { error: 'Pengajuan akun Anda ditolak oleh Super Admin.' });
      }

      req.session.regenerate((regenErr) => {
        if (regenErr) {
          console.error('Session regenerate error:', regenErr);
          return res.render('login', { error: 'Gagal membuat sesi login yang aman.' });
        }

        req.session.user = {
          id: user.id,
          username: user.username,
          nama: user.nama,
          role: cleanRole,
          reviewer_divisions: user.reviewer_divisions || '',
          employee_no: user.employee_no || '',
          nama_outlet: user.nama_outlet || ''
        };
        req.session.lastActivity = Date.now();
        req.session.csrfToken = crypto.randomBytes(32).toString('hex');
        delete req.session.returnTo;

        req.session.save(() => {
          return redirectByRole(req, res);
        });
      });
    } catch (bcryptErr) {
      console.error('Bcrypt error:', bcryptErr);
      return res.render('login', { error: 'Terjadi kesalahan sistem saat verifikasi kata sandi.' });
    }
  });
});

// Admin Logout
app.get('/admin/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('kov_portal_session_id');
    res.clearCookie('connect.sid');
    res.redirect('/admin/login');
  });
});

// ==========================================
// JSON Auth API (React SPA / Hybrid UI)
// ==========================================
app.get('/api/auth/me', (req, res) => {
  if (req.session && req.session.user) {
    return res.json({ success: true, user: req.session.user });
  }
  return res.status(401).json({ success: false, user: null, error: 'Belum login.' });
});

app.post('/api/auth/login', loginLimiter, (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ success: false, error: 'Username dan kata sandi wajib diisi!' });
  }

  const genericError = 'Username atau kata sandi tidak valid.';
  db.get('SELECT * FROM users WHERE username = ?', [String(username).trim()], async (err, user) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ success: false, error: 'Terjadi kesalahan sistem.' });
    }
    if (!user) {
      try { await bcrypt.compare(password, '$2b$10$WvHh.JKP/.AIGm5Ofp5YguasW/hGYxIvB77eOQHv873IQnUAfjnMG'); } catch (e) {}
      return res.status(401).json({ success: false, error: genericError });
    }

    try {
      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch) {
        return res.status(401).json({ success: false, error: genericError });
      }

      const cleanRole = (user.role || '').toLowerCase().trim();
      const accountStatus = (user.account_status || 'active').toLowerCase().trim();

      if (accountStatus === 'pending') {
        return res.status(403).json({ success: false, error: 'Akun Anda masih menunggu persetujuan (ACC) Super Admin.' });
      }
      if (accountStatus === 'rejected') {
        return res.status(403).json({ success: false, error: 'Pengajuan akun Anda ditolak oleh Super Admin.' });
      }

      req.session.regenerate((regenErr) => {
        if (regenErr) {
          console.error('Session regenerate error:', regenErr);
          return res.status(500).json({ success: false, error: 'Gagal membuat sesi login yang aman.' });
        }

        req.session.user = {
          id: user.id,
          username: user.username,
          nama: user.nama,
          role: cleanRole,
          reviewer_divisions: user.reviewer_divisions || '',
          employee_no: user.employee_no || '',
          nama_outlet: user.nama_outlet || ''
        };
        req.session.lastActivity = Date.now();
        req.session.csrfToken = crypto.randomBytes(32).toString('hex');
        delete req.session.returnTo;

        req.session.save(() => {
          res.json({ success: true, user: req.session.user });
        });
      });
    } catch (bcryptErr) {
      console.error('Bcrypt error:', bcryptErr);
      return res.status(500).json({ success: false, error: 'Terjadi kesalahan sistem saat verifikasi kata sandi.' });
    }
  });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('kov_portal_session_id');
    res.clearCookie('connect.sid');
    res.json({ success: true });
  });
});

// User management + master companies + CCTV monitoring (extracted to routes/)
app.use(require('./routes/users'));
app.use(require('./routes/companies')({ handleLogoUpload, verifyCsrfMiddleware }));
app.use(require('./routes/cctv'));
app.use(require('./routes/reactApi'));

// API: Submit Candidate Biodata (Public)
app.post('/api/submit', publicFormLimiter, (req, res) => {
  const body = req.body || {};
  const validation = validateCandidateSubmission(body);
  if (!validation.valid) {
    return res.status(400).json({
      success: false,
      error: validation.errors[0],
      errors: validation.errors
    });
  }
  const norm = validation.normalized;

  // Process Family Kandung
  const keluarga_kandung = {};
  ['Ayah', 'Ibu', 'Anak 1', 'Anak 2', 'Anak 3', 'Anak 4', 'Anak 5', 'Anak 6'].forEach(role => {
    if (body[`kk_${role}_nama`]) {
      keluarga_kandung[role] = {
        nama: body[`kk_${role}_nama`],
        lp: body[`kk_${role}_lp`],
        ttl: body[`kk_${role}_ttl`],
        pendidikan: body[`kk_${role}_pendidikan`],
        pekerjaan: body[`kk_${role}_pekerjaan`]
      };
    }
  });

  // Process Family Menikah
  const keluarga_menikah = {};
  ['Istri/Suami', 'Anak 1', 'Anak 2', 'Anak 3', 'Anak 4'].forEach(role => {
    if (body[`km_${role}_nama`]) {
      keluarga_menikah[role] = {
        nama: body[`km_${role}_nama`],
        lp: body[`km_${role}_lp`],
        ttl: body[`km_${role}_ttl`],
        pendidikan: body[`km_${role}_pendidikan`],
        pekerjaan: body[`km_${role}_pekerjaan`]
      };
    }
  });

  // Process Pendidikan Formal
  const pendidikan_formal = {};
  ['SD', 'SMP', 'SMU', 'Akademi', 'Sarjana S-1', 'PascaSarjana', 'Doktoral'].forEach(tingkat => {
    if (body[`pf_${tingkat}_sekolah`]) {
      pendidikan_formal[tingkat] = {
        sekolah: body[`pf_${tingkat}_sekolah`],
        kota: body[`pf_${tingkat}_kota`],
        jurusan: body[`pf_${tingkat}_jurusan`],
        tahun: body[`pf_${tingkat}_tahun`]
      };
    }
  });

  // Process Pendidikan Non Formal
  const pendidikan_non_formal = [];
  for (let i = 1; i <= 20; i++) {
    if (body[`pnf_${i}_topik`]) {
      pendidikan_non_formal.push({
        topik: body[`pnf_${i}_topik`],
        tahun: body[`pnf_${i}_tahun`],
        lama: body[`pnf_${i}_lama`],
        ijazah: body[`pnf_${i}_ijazah`],
        dibiayai: body[`pnf_${i}_dibiayai`]
      });
    }
  }

  // Process Referensi
  const referensi = [];
  for (let i = 1; i <= 3; i++) {
    if (body[`ref_${i}_nama`]) {
      referensi.push({
        nama: body[`ref_${i}_nama`],
        perusahaan: body[`ref_${i}_perusahaan`],
        telp: body[`ref_${i}_telp`],
        posisi: body[`ref_${i}_posisi`]
      });
    }
  }

  // Process Riwayat Pekerjaan
  const riwayat_pekerjaan = [];
  for (let i = 1; i <= 5; i++) {
    if (body[`rp_${i}_nama_perusahaan`]) {
      riwayat_pekerjaan.push({
        nama_perusahaan: body[`rp_${i}_nama_perusahaan`],
        alamat_perusahaan: body[`rp_${i}_alamat_perusahaan`],
        jabatan: body[`rp_${i}_jabatan`],
        periode: body[`rp_${i}_periode`],
        gaji: body[`rp_${i}_gaji`],
        atasan_telp: body[`rp_${i}_atasan_telp`],
        tugas: body[`rp_${i}_tugas`],
        prestasi: body[`rp_${i}_prestasi`],
        alasan_resign: body[`rp_${i}_alasan_resign`]
      });
    }
  }

  // Process Social Media
  const social_media = {
    instagram: body.sm_instagram || '',
    linkedin: body.sm_linkedin || '',
    twitter: body.sm_twitter || '',
    facebook: body.sm_facebook || ''
  };

  const sql = `
    INSERT INTO candidates (
      posisi_dilamar, posisi_lain, sumber_info, punya_kerabat, nama_kerabat_posisi,
      nama_lengkap, nama_panggilan, email, jenis_kelamin, kewarganegaraan, suku,
      tempat_lahir, tanggal_lahir, agama, golongan_darah, nomor_ktp, alamat_ktp,
      kota_ktp, kode_pos_ktp, alamat_domisili, kota_domisili, kode_pos_domisili,
      status_alamat_domisili, no_telp_rumah, no_hp, status_perkawinan, hobby,
      keluarga_kandung, keluarga_menikah, pendidikan_formal, pendidikan_non_formal,
      referensi, riwayat_pekerjaan, alasan_rekrutmen, minat_passion, rencana_3_5_tahun,
      prestasi, melamar_perusahaan_lain, social_media, riwayat_kesehatan,
      perkiraan_bergabung, gaji_diharapkan, kota_ttd, tanggal_ttd, signature_data, share_token,
      nomor_kk, gaji_pokok, produktivitas, tgl_join, tgl_resign, no_rekening, foto_kandidat,
      divisi
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const calculatedDivisi = body.divisi || inferDivisi(body.posisi_dilamar) || 'Operasional';

  const params = [
    body.posisi_dilamar || '', body.posisi_lain || '', body.sumber_info || '', body.punya_kerabat || '', body.nama_kerabat_posisi || '',
    norm.nama_lengkap, body.nama_panggilan || '', norm.email, body.jenis_kelamin || '', body.kewarganegaraan || '', body.suku || '',
    body.tempat_lahir || '', body.tanggal_lahir || '', body.agama || '', body.golongan_darah || '', norm.nomor_ktp, body.alamat_ktp || '',
    body.kota_ktp || '', body.kode_pos_ktp || '', body.alamat_domisili || '', body.kota_domisili || '', body.kode_pos_domisili || '',
    body.status_alamat_domisili || '', body.no_telp_rumah || '', norm.no_hp, body.status_perkawinan || '', body.hobby || '',
    JSON.stringify(keluarga_kandung), JSON.stringify(keluarga_menikah), JSON.stringify(pendidikan_formal),
    JSON.stringify(pendidikan_non_formal), JSON.stringify(referensi), JSON.stringify(riwayat_pekerjaan),
    body.alasan_rekrutmen || '', body.minat_passion || '', body.rencana_3_5_tahun || '', body.prestasi || '',
    body.melamar_perusahaan_lain || '', JSON.stringify(social_media), body.riwayat_kesehatan || '',
    body.perkiraan_bergabung || '', body.gaji_diharapkan || '', body.kota_ttd || '', body.tanggal_ttd || '', body.signature_data || '',
    body.share_token || body.ref || body.token || '',
    body.nomor_kk || '', body.gaji_pokok || '', body.produktivitas || '', body.tgl_join || '', body.tgl_resign || '', body.no_rekening || '',
    body.foto_kandidat || '',
    calculatedDivisi
  ];

  db.get(
    'SELECT id FROM candidates WHERE nomor_ktp = ? OR LOWER(email) = LOWER(?) LIMIT 1',
    [norm.nomor_ktp, norm.email],
    (dupErr, existing) => {
      if (dupErr) {
        console.error(dupErr);
        return res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
      }
      if (existing) {
        return res.status(409).json({
          success: false,
          is_duplicate: true,
          error: 'Kandidat dengan NIK atau email ini sudah terdaftar.'
        });
      }

      db.run(sql, params, function (err) {
        if (err) {
          console.error(err);
          return res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
        }
        try {
          require('./services/webNotificationService').dispatchRoleEvent('candidate_applied', {
            id: this.lastID,
            nama_lengkap: norm.nama_lengkap,
            posisi_dilamar: body.posisi_dilamar || '',
            divisi: calculatedDivisi
          }).catch(() => {});
        } catch {}
        return res.json({
          success: true,
          id: this.lastID,
          is_duplicate: false,
          message: 'Formulir berhasil terkirim.'
        });
      });
    }
  );
});

// Admin Dashboard (Protected - HR & Superadmin only)
app.get('/admin', requireHRAuth, (req, res) => {
  db.all(
    `SELECT id, created_at, nama_lengkap, email, no_hp, nomor_ktp, no_rekening,
            divisi, posisi_dilamar, kesimpulan_status, foto_kandidat, share_token
     FROM candidates ORDER BY id DESC`,
    [],
    (err, rows) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');

    db.all('SELECT candidate_id, COUNT(*) as review_count, MAX(catatan) as last_catatan FROM candidate_reviews GROUP BY candidate_id', [], (revErr, reviewCounts) => {
      const revMap = {};
      (reviewCounts || []).forEach(rc => {
        revMap[rc.candidate_id] = rc.review_count;
      });

      const ktpMap = {}, emailMap = {}, hpMap = {}, namaMap = {};
      rows.forEach(r => {
        if (r.nomor_ktp && r.nomor_ktp.trim()) {
          const k = r.nomor_ktp.trim().toLowerCase();
          ktpMap[k] = (ktpMap[k] || 0) + 1;
        }
        if (r.email && r.email.trim()) {
          const e = r.email.trim().toLowerCase();
          emailMap[e] = (emailMap[e] || 0) + 1;
        }
        if (r.no_hp && r.no_hp.trim()) {
          const h = r.no_hp.trim().replace(/\D/g, '');
          if (h.length > 5) hpMap[h] = (hpMap[h] || 0) + 1;
        }
        if (r.nama_lengkap && r.nama_lengkap.trim()) {
          const n = r.nama_lengkap.trim().toLowerCase();
          namaMap[n] = (namaMap[n] || 0) + 1;
        }
      });

      const candidates = rows.map(r => {
        const k = r.nomor_ktp ? r.nomor_ktp.trim().toLowerCase() : '';
        const e = r.email ? r.email.trim().toLowerCase() : '';
        const h = r.no_hp ? r.no_hp.trim().replace(/\D/g, '') : '';
        const n = r.nama_lengkap ? r.nama_lengkap.trim().toLowerCase() : '';

        let dupCount = 1;
        let reasons = [];

        if (k && ktpMap[k] > 1) {
          dupCount = Math.max(dupCount, ktpMap[k]);
          reasons.push('KTP');
        }
        if (e && emailMap[e] > 1) {
          dupCount = Math.max(dupCount, emailMap[e]);
          reasons.push('Email');
        }
        if (h && hpMap[h] > 1) {
          dupCount = Math.max(dupCount, hpMap[h]);
          reasons.push('No HP');
        }
        if (n && namaMap[n] > 1 && reasons.length === 0) {
          dupCount = Math.max(dupCount, namaMap[n]);
          reasons.push('Nama');
        }

        return {
          ...r,
          divisi: r.divisi || inferDivisi(r.posisi_dilamar),
          review_count: revMap[r.id] || 0,
          duplicate_count: dupCount,
          is_duplicate: dupCount > 1,
          match_reason: reasons.join(', ')
        };
      });

      const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
      const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000';
      const baseUrl = `${protocol}://${host}`;
      const initialInviteToken = createCandidateInviteToken();

      res.render('admin', { candidates, user: req.session.user, baseUrl, initialInviteToken });
    });
  });
});

// Candidate Detail & Interview Notes Page (Protected - HR & Superadmin only)
app.get('/admin/candidate/:id', requireHRAuth, (req, res) => {
  db.get('SELECT * FROM candidates WHERE id = ?', [req.params.id], (err, row) => {
    if (err || !row) return res.status(404).send('Candidate not found');

    row.divisi = row.divisi || inferDivisi(row.posisi_dilamar);

    const k = row.nomor_ktp ? row.nomor_ktp.trim() : '';
    const e = row.email ? row.email.trim().toLowerCase() : '';
    const h = row.no_hp ? row.no_hp.trim().replace(/\D/g, '') : '';
    const n = row.nama_lengkap ? row.nama_lengkap.trim().toLowerCase() : '';

    db.all('SELECT id, created_at, nama_lengkap, email, no_hp, nomor_ktp, kesimpulan_status FROM candidates ORDER BY id DESC', [], (err, allRows) => {
      const duplicates = (allRows || []).filter(item => {
        const itemK = item.nomor_ktp ? item.nomor_ktp.trim() : '';
        const itemE = item.email ? item.email.trim().toLowerCase() : '';
        const itemH = item.no_hp ? item.no_hp.trim().replace(/\D/g, '') : '';
        const itemN = item.nama_lengkap ? item.nama_lengkap.trim().toLowerCase() : '';

        const matchK = k && itemK && k === itemK;
        const matchE = e && itemE && e === itemE;
        const matchH = h && itemH && h === itemH;
        const matchN = n && itemN && n === itemN;

        return matchK || matchE || matchH || matchN;
      });

      const cw1 = typeof row.catatan_wawancara_1 === 'string' ? JSON.parse(row.catatan_wawancara_1 || '{}') : (row.catatan_wawancara_1 || {});
      const cw2 = typeof row.catatan_wawancara_2 === 'string' ? JSON.parse(row.catatan_wawancara_2 || '{}') : (row.catatan_wawancara_2 || {});
      const cw3 = typeof row.catatan_wawancara_3 === 'string' ? JSON.parse(row.catatan_wawancara_3 || '{}') : (row.catatan_wawancara_3 || {});

      // Query candidate reviews from department reviewers
      db.all('SELECT * FROM candidate_reviews WHERE candidate_id = ? ORDER BY id DESC', [req.params.id], (revErr, reviews) => {
        res.render('candidate_detail', {
          candidate: row,
          cw1, cw2, cw3,
          reviews: reviews || [],
          user: req.session.user,
          duplicates: duplicates,
          is_duplicate: duplicates.length > 1
        });
      });
    });
  });
});

// Update Candidate Division (HR / Super Admin)
app.post('/admin/candidate/:id/update-division', requireHRAuth, (req, res) => {
  const candidateId = parseInt(req.params.id, 10);
  const { divisi } = req.body;
  if (!divisi) {
    return res.redirect(`/admin/candidate/${candidateId}`);
  }
  db.get('SELECT nama_lengkap, posisi_dilamar FROM candidates WHERE id = ?', [candidateId], (_gErr, candRow) => {
    db.run('UPDATE candidates SET divisi = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [divisi, candidateId], (err) => {
      if (!err) {
        try {
          require('./services/webNotificationService').dispatchRoleEvent('candidate_division_assigned', {
            id: candidateId,
            divisi,
            nama_lengkap: candRow?.nama_lengkap || '',
            posisi_dilamar: candRow?.posisi_dilamar || ''
          }).catch(() => {});
        } catch {}
      }
      res.redirect(`/admin/candidate/${candidateId}`);
    });
  });
});

// Delete Candidate (Super Admin & Admin Only)
app.post('/admin/candidate/delete/:id', requireAuth, requireSuperAdmin, (req, res) => {
  const candidateId = parseInt(req.params.id, 10);
  if (!candidateId) return res.status(400).send('Invalid candidate ID');

  db.run('DELETE FROM candidate_reviews WHERE candidate_id = ?', [candidateId], (revErr) => {
    if (revErr) console.warn('Warning: error deleting candidate reviews:', revErr.message);
    db.run('DELETE FROM candidates WHERE id = ?', [candidateId], (err) => {
      if (err) {
        console.error('Error deleting candidate:', err);
        return res.status(500).send('Gagal menghapus data kandidat. Silakan coba kembali.');
      }
      res.redirect('/admin');
    });
  });
});


// Save Interview Notes (Page 5) (Protected - HR & Superadmin only)
app.post('/admin/candidate/:id/interview', requireHRAuth, (req, res) => {
  const body = req.body;
  const cw1 = JSON.stringify({ catatan: body.cw1_catatan, nama: body.cw1_nama, jabatan: body.cw1_jabatan, tanggal: body.cw1_tanggal });
  const cw2 = JSON.stringify({ catatan: body.cw2_catatan, nama: body.cw2_nama, jabatan: body.cw2_jabatan, tanggal: body.cw2_tanggal });
  const cw3 = JSON.stringify({ catatan: body.cw3_catatan, nama: body.cw3_nama, jabatan: body.cw3_jabatan, tanggal: body.cw3_tanggal });

  const sql = `
    UPDATE candidates SET
      catatan_wawancara_1 = ?,
      catatan_wawancara_2 = ?,
      catatan_wawancara_3 = ?,
      kesimpulan_status = ?,
      kesimpulan_catatan = ?,
      nomor_kk = ?,
      gaji_pokok = ?,
      produktivitas = ?,
      tgl_join = ?,
      tgl_resign = ?,
      no_rekening = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `;

  const params = [
    cw1, cw2, cw3,
    body.kesimpulan_status || '',
    body.kesimpulan_catatan || '',
    body.nomor_kk || '',
    body.gaji_pokok || '',
    body.produktivitas || '',
    body.tgl_join || '',
    body.tgl_resign || '',
    body.no_rekening || '',
    req.params.id
  ];

  db.run(sql, params, (err) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');
    res.redirect(`/admin/candidate/${req.params.id}`);
  });
});

// Reviewer portal (extracted to routes/reviewer.js)
app.use(require('./routes/reviewer')({ pdfExportLimiter }));
// Employee workforce hub & self-service portal (routes/karyawan.js)
app.use('/', require('./routes/karyawan')({ loginLimiter }));

// Selfie & Location Attendance (routes/selfieAttendance.js)
app.use('/', require('./routes/selfieAttendance')());
// Mobile HR Hub & Team Attendance Monitoring (routes/mobileHr.js)
app.use('/', require('./routes/mobileHr')());
// Open Ticket & Job Order (routes/tickets.js)
app.use('/', require('./routes/tickets')());
app.use('/', require('./routes/webNotifications')());
// Mail Server Integration (routes/mail.js)
app.use('/', require('./routes/mail')());
// Attendance Permissions (Izin / Terlambat), Realtime Recap & PDF/Excel Export
app.use('/', require('./routes/attendanceLeave')({ requireAttendanceAuth, verifyCsrfMiddleware, pdfExportLimiter }));
// DIVISI OPERASIONAL: BERITA ACARA PENGAJUAN BARANG ROUTES
// =========================================================================

// Public API: Submit BA Pengajuan Barang
app.post('/api/operasional/submit', publicFormLimiter, (req, res) => {
  const body = req.body || {};
  const outletDivisi = String(body.outlet_divisi || '').trim();
  const picPengajuan = String(body.pic_pengajuan || '').trim();
  const namaBarang = String(body.nama_barang || '').trim();
  const hasItems = Array.isArray(body.items) ? body.items.length > 0 : (typeof body.items_json === 'string' && body.items_json.trim() !== '' && body.items_json.trim() !== '[]');
  if (!outletDivisi || !picPengajuan || (!namaBarang && !hasItems)) {
    return res.status(400).json({
      success: false,
      error: 'Outlet/Divisi, PIC Pengajuan, dan Nama Barang (atau daftar item) wajib diisi.'
    });
  }
  
  // Generate No BA automatically: BA/OPS/YYYYMM/XXXX (sequence-backed to prevent UNIQUE collisions)
  const dateObj = new Date();
  const yyyymm = dateObj.getFullYear().toString() + String(dateObj.getMonth() + 1).padStart(2, '0');
  db.get('SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM pengajuan_barang', [], (seqErr, seqRow) => {
  const nextSeq = String((seqRow && seqRow.next_id) || 1).padStart(4, '0');
  const randomSuffix = Math.floor(10 + Math.random() * 90);
  const generatedNoBa = body.no_ba || `BA/OPS/${yyyymm}/${nextSeq}${randomSuffix}`;

  const jumlah = parseInt(body.jumlah || 1, 10);
  const hargaSatuan = parseFloat(body.harga_satuan_estimasi || 0);
  const totalEstimasi = parseFloat(body.total_estimasi || (jumlah * hargaSatuan));

  let itemsJsonStr = '';
  if (typeof body.items_json === 'string' && body.items_json) {
    itemsJsonStr = body.items_json;
  } else if (body.items_json || body.items) {
    itemsJsonStr = JSON.stringify(body.items_json || body.items);
  }

  let fotoListStr = '';
  if (typeof body.foto_list === 'string' && body.foto_list) {
    fotoListStr = body.foto_list;
  } else if (body.foto_list) {
    fotoListStr = JSON.stringify(body.foto_list);
  }

  const sql = `
    INSERT INTO pengajuan_barang (
      no_ba, tanggal_pengajuan, outlet_divisi, departemen, pic_pengajuan, prioritas, barang_dibutuhkan_paling_lambat,
      nama_barang, status_barang, kategori_barang, merk_tipe_model, spesifikasi, lokasi_penempatan, pic_pengguna,
      jumlah, satuan, harga_satuan_estimasi, total_estimasi, link_quotation,
      tujuan_kebutuhan, alasan_pengajuan, dampak_operasional, alternatif_dipertimbangkan,
      kronologi_kerusakan, tgl_kerusakan, jam_kerusakan, diketahui_oleh, kondisi_barang_saat_ini, dampak_kerusakan, tindakan_awal, analisa_penyebab, keterangan_kerusakan,
      riwayat_repair_status, riwayat_repair_kali, estimasi_biaya_repair, estimasi_biaya_replacement, kondisi_umur_barang, rekomendasi, alasan_rekomendasi,
      vendor_pembelian, pic_vendor, no_quotation, sumber_budget, ketersediaan_budget, estimasi_waktu_pengadaan,
      treatment, vendor_service, estimasi_harga_service, target_penyelesaian, keterangan_tindak_lanjut,
      lampiran_foto, lampiran_quotation, lampiran_spesifikasi, lampiran_dokumen_lain, link_dokumen_pendukung, catatan_dokumentasi,
      foto_list, items_json,
      dibuat_oleh, signature_dibuat,
      mengetahui_1, status_mengetahui_1,
      mengetahui_2, status_mengetahui_2,
      mengetahui_3, status_mengetahui_3,
      menyetujui_owner, status_menyetujui_owner,
      menyetujui_1, menyetujui_2, status_approval, share_token, created_by_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const params = [
    generatedNoBa,
    body.tanggal_pengajuan || new Date().toISOString().split('T')[0],
    body.outlet_divisi || '',
    body.departemen || '',
    body.pic_pengajuan || '',
    body.prioritas || 'Normal',
    body.barang_dibutuhkan_paling_lambat || '',
    body.nama_barang || '',
    body.status_barang || 'Barang Baru',
    body.kategori_barang || '',
    body.merk_tipe_model || '',
    body.spesifikasi || '',
    body.lokasi_penempatan || '',
    body.pic_pengguna || '',
    jumlah,
    body.satuan || 'Pcs',
    hargaSatuan,
    totalEstimasi,
    body.link_quotation || '',
    body.tujuan_kebutuhan || '',
    body.alasan_pengajuan || '',
    body.dampak_operasional || '',
    body.alternatif_dipertimbangkan || '',
    body.kronologi_kerusakan || '',
    body.tgl_kerusakan || '',
    body.jam_kerusakan || '',
    body.diketahui_oleh || '',
    body.kondisi_barang_saat_ini || '',
    body.dampak_kerusakan || '',
    body.tindakan_awal || '',
    body.analisa_penyebab || 'Normal Wear & Tear',
    body.keterangan_kerusakan || '',
    body.riwayat_repair_status || 'Tidak Pernah',
    body.riwayat_repair_kali || '0',
    parseFloat(body.estimasi_biaya_repair || 0),
    parseFloat(body.estimasi_biaya_replacement || 0),
    body.kondisi_umur_barang || '',
    body.rekomendasi || 'Repair',
    body.alasan_rekomendasi || '',
    body.vendor_pembelian || '',
    body.pic_vendor || '',
    body.no_quotation || '',
    body.sumber_budget || '',
    body.ketersediaan_budget || 'Tersedia',
    body.estimasi_waktu_pengadaan || '',
    body.treatment || 'Menunggu Approval',
    body.vendor_service || '',
    parseFloat(body.estimasi_harga_service || 0),
    body.target_penyelesaian || '',
    body.keterangan_tindak_lanjut || '',
    (body.lampiran_foto || fotoListStr) ? 1 : 0,
    body.lampiran_quotation ? 1 : 0,
    body.lampiran_spesifikasi ? 1 : 0,
    body.lampiran_dokumen_lain ? 1 : 0,
    body.link_dokumen_pendukung || '',
    body.catatan_dokumentasi || '',
    fotoListStr,
    itemsJsonStr,
    body.pic_pengajuan || '',
    body.signature_dibuat || '',
    body.mengetahui_1 || 'Andre Antariza',
    'Pending',
    body.mengetahui_2 || 'Chusnaeni M',
    'Pending',
    body.mengetahui_3 || 'Setyo Adhi P',
    'Pending',
    body.menyetujui_owner || 'Owner',
    'Pending',
    'Christian Octo',
    'Aldo Widarta',
    'Menunggu Approval',
    crypto.randomBytes(16).toString('hex'),
    req.session && req.session.user ? req.session.user.id : null
  ];

  const baShareToken = params[params.length - 2];
  db.run(sql, params, function (err) {
    if (err) {
      console.error('Error inserting pengajuan_barang:', err);
      return res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
    }
    try {
      require('./services/webNotificationService').dispatchRoleEvent('operasional_ba', {
        id: this.lastID,
        no_ba: generatedNoBa,
        outlet_divisi: outletDivisi,
        nama_barang: namaBarang,
        prioritas: body.prioritas || 'Normal',
        pic_pengajuan: picPengajuan
      }).catch(() => {});
    } catch {}
    res.json({
      success: true,
      id: this.lastID,
      no_ba: generatedNoBa,
      share_token: baShareToken,
      message: 'Berita Acara Pengajuan Barang berhasil terkirim.'
    });
  });
  });
});

// Admin Operasional Dashboard (Protected)
app.get('/admin/operasional', requireOperasionalAuth, (req, res) => {
  const user = req.session && req.session.user;
  const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
  const sql = isSuper
    ? `SELECT id, no_ba, tanggal_pengajuan, outlet_divisi, departemen, pic_pengajuan,
              prioritas, nama_barang, status_barang, total_estimasi, status_approval
       FROM pengajuan_barang ORDER BY id DESC`
    : `SELECT id, no_ba, tanggal_pengajuan, outlet_divisi, departemen, pic_pengajuan,
              prioritas, nama_barang, status_barang, total_estimasi, status_approval
       FROM pengajuan_barang WHERE (created_by_id = ? OR created_by_id IS NULL) ORDER BY id DESC`;
  const params = isSuper ? [] : [user ? user.id : -1];
  db.all(
    sql,
    params,
    (err, rows) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000';
    const baseUrl = `${protocol}://${host}`;
    res.render('operasional_admin', { records: rows || [], user: req.session.user, baseUrl });
  });
});

// Admin Operasional Detail View (Protected)
app.get('/admin/operasional/detail/:id', requireOperasionalAuth, (req, res) => {
  const user = req.session && req.session.user;
  const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
  db.get('SELECT * FROM pengajuan_barang WHERE id = ?', [req.params.id], (err, row) => {
    if (err || !row) return res.status(404).send('Berita Acara tidak ditemukan.');
    if (!isSuper && row.created_by_id != null && row.created_by_id !== (user ? user.id : -1)) {
      return res.status(403).send('Akses ditolak: Berita Acara ini bukan milik akun Anda.');
    }
    res.render('operasional_detail', { item: row, user: req.session.user });
  });
});

// Admin Operasional Update Status & Treatment (Protected)
app.post('/admin/operasional/update/:id', requireOperasionalAuth, (req, res) => {
  const body = req.body;
  const user = req.session && req.session.user;
  const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
  db.get('SELECT * FROM pengajuan_barang WHERE id = ?', [req.params.id], (findErr, existing) => {
    if (findErr || !existing) return res.status(404).send('Berita Acara tidak ditemukan.');
    if (!isSuper && existing.created_by_id != null && existing.created_by_id !== (user ? user.id : -1)) {
      return res.status(403).send('Akses ditolak: Berita Acara ini bukan milik akun Anda.');
    }

    const sql = `
      UPDATE pengajuan_barang SET
        status_approval = ?,
        treatment = ?,
        vendor_service = ?,
        estimasi_harga_service = ?,
        target_penyelesaian = ?,
        mengetahui_1 = ?,
        status_mengetahui_1 = ?,
        mengetahui_2 = ?,
        status_mengetahui_2 = ?,
        mengetahui_3 = ?,
        status_mengetahui_3 = ?,
        menyetujui_owner = ?,
        status_menyetujui_owner = ?,
        menyetujui_1 = ?,
        menyetujui_2 = ?,
        catatan_approval = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `;

    const params = [
      body.status_approval || existing.status_approval || 'Menunggu Approval',
      body.treatment || existing.treatment || 'Menunggu Approval',
      body.vendor_service !== undefined ? body.vendor_service : (existing.vendor_service || ''),
      body.estimasi_harga_service !== undefined ? parseFloat(body.estimasi_harga_service || 0) : (existing.estimasi_harga_service || 0),
      body.target_penyelesaian !== undefined ? body.target_penyelesaian : (existing.target_penyelesaian || ''),
      body.mengetahui_1 || existing.mengetahui_1 || 'Andre Antariza',
      body.status_mengetahui_1 || existing.status_mengetahui_1 || 'Pending',
      body.mengetahui_2 || existing.mengetahui_2 || 'Chusnaeni M',
      body.status_mengetahui_2 || existing.status_mengetahui_2 || 'Pending',
      body.mengetahui_3 || existing.mengetahui_3 || 'Setyo Adhi P',
      body.status_mengetahui_3 || existing.status_mengetahui_3 || 'Pending',
      body.menyetujui_owner || existing.menyetujui_owner || 'Owner',
      body.status_menyetujui_owner || existing.status_menyetujui_owner || 'Pending',
      body.menyetujui_1 || existing.menyetujui_1 || 'Christian Octo',
      body.menyetujui_2 || existing.menyetujui_2 || 'Aldo Widarta',
      body.catatan_approval !== undefined ? body.catatan_approval : (existing.catatan_approval || ''),
      req.params.id
    ];

    db.run(sql, params, (err) => {
      if (err) return res.status(500).send('Terjadi kesalahan pada server.');
      res.redirect(`/admin/operasional/detail/${req.params.id}`);
    });
  });
});

// Admin Operasional Delete Record (Super Admin Only)
app.post('/admin/operasional/delete/:id', requireAuth, requireSuperAdmin, (req, res) => {
  db.run('DELETE FROM pengajuan_barang WHERE id = ?', [req.params.id], (err) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');
    res.redirect('/admin/operasional');
  });
});

// Export Operasional PDF Single BA (Requires Operasional Auth OR matching share_token)
app.get('/api/operasional/export/pdf/:id', pdfExportLimiter, (req, res) => {
  const user = req.session && req.session.user;
  const roleLower = user ? (user.role || '').toLowerCase().trim() : '';
  const isOpsUser = ['superadmin', 'admin', 'operasional', 'admin_operasional'].includes(roleLower);

  db.get('SELECT * FROM pengajuan_barang WHERE id = ?', [req.params.id], async (err, row) => {
    if (err || !row) return res.status(404).send('Berita Acara tidak ditemukan.');

    const tokenParam = typeof req.query.token === 'string' ? req.query.token : '';
    const hasValidToken = Boolean(row.share_token && tokenParam && safeCompare(tokenParam, String(row.share_token)));
    if (!isOpsUser && !hasValidToken) {
      return res.status(403).send('Akses ditolak: Silakan login atau gunakan tautan dokumen resmi.');
    }

    try {
      const pdfBuffer = await generateOperasionalPDF(row);
      const filename = `BA_Pengajuan_${(row.no_ba || 'BA_OPS_' + row.id).replace(/[^a-zA-Z0-9]/g, '_')}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (pdfErr) {
      console.error('Operasional PDF Error:', pdfErr);
      res.status(500).send('Terjadi kesalahan pada server.');
    }
  });
});

// Export Operasional Excel All BA (Protected)
app.get('/api/operasional/export/excel', requireOperasionalAuth, (req, res) => {
  const user = req.session && req.session.user;
  const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
  const sql = isSuper
    ? 'SELECT * FROM pengajuan_barang ORDER BY id DESC'
    : 'SELECT * FROM pengajuan_barang WHERE (created_by_id = ? OR created_by_id IS NULL) ORDER BY id DESC';
  const params = isSuper ? [] : [user ? user.id : -1];
  db.all(sql, params, async (err, rows) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');

    try {
      const buffer = await generateOperasionalExcel(rows);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Record_BA_Pengajuan_Barang_Operasional.xlsx"');
      res.send(buffer);
    } catch (excelErr) {
      console.error('Operasional Excel Error:', excelErr);
      res.status(500).send('Terjadi kesalahan pada server.');
    }
  });
});


// =========================================================================
// OPERASIONAL: PURCHASE ORDER (PO) & REKAP IT INTEGRATION
// =========================================================================

function mapITCategory(name = '', spec = '') {
  const text = (name + ' ' + spec).toLowerCase();
  if (/service|servis|perbaikan|maintenance|reparasi|thermal\s*paste|clean/i.test(text)) return 'Perawatan & Service';
  if (/cctv|dvr|nvr|camera|kamera|surveillance|ip\s*cam/i.test(text)) return 'CCTV & Keamanan';
  if (/kabel|lan|cat\s*6|cat\s*5|mikrotik|router|switch|wifi|access\s*point|rj45|hub|ethernet|modem|patch\s*cord/i.test(text)) return 'Jaringan & Network';
  if (/windows|office|lisensi|license|software|aplikasi|os|antivirus/i.test(text)) return 'Software & Lisensi';
  if (/kertas|thermal\s*paper|roll\s*paper|tinta|toner|cartridge|ribbon|lakban|baterai|batre|alat\s*tulis|atk/i.test(text)) return 'Operasional & Lainnya';
  if (/mouse|keyboard|mousepad|headset|earphone|hdmi|type-c|adapter|usb|flashdisk|otg|converter|docking|hub\s*usb|speaker/i.test(text)) return 'Aksesoris & Peripheral';
  if (/laptop|pc|komputer|computer|desktop|server|motherboard|mainboard|procie|processor|cpu|ram|ddr|ssd|nvme|hdd|harddisk|monitor|vga\s*card|gpu|power\s*supply|psu|printer|scanner/i.test(text)) return 'Hardware & Komputer';
  return 'Hardware & Komputer';
}

function detectOutlet(lokasi = '', unitKerja = '', perihal = '') {
  return detectCanonicalOutletFromText(lokasi, unitKerja, perihal);
}

function syncPOToITExpenses(po, poId, cb = () => {}) {
  try {
    const noPo = po.no_po || ('PO/KOV/' + poId);
    let rawItems = [];
    if (po.items_json) {
      try {
        rawItems = typeof po.items_json === 'string' ? JSON.parse(po.items_json) : po.items_json;
      } catch (e) {
        rawItems = [];
      }
    }

    const itItems = (rawItems || []).map(it => {
      const nama = it.nama_kode || it.nama_barang || it.nama || 'Barang IT';
      const spec = it.spesifikasi || it.spec || '';
      const qty = parseInt(it.qty, 10) || 1;
      const harga = parseFloat(it.harga_satuan != null ? it.harga_satuan : (it.harga || 0)) || 0;
      const subtotal = parseFloat(it.total_harga != null ? it.total_harga : (it.subtotal || (qty * harga))) || (qty * harga);
      const kat = it.kategori || mapITCategory(nama, spec);
      return {
        nama,
        spesifikasi: spec,
        kategori: kat,
        qty,
        satuan: it.satuan || 'PCS',
        harga,
        subtotal
      };
    });

    let totalBiaya = parseFloat(po.total_netto || po.subtotal || 0);
    let totalQty = 0;
    itItems.forEach(it => { totalQty += (it.qty || 1); });
    if (totalQty === 0) totalQty = 1;

    const mainNama = itItems.length > 1
      ? `${itItems[0].nama} (dan ${itItems.length - 1} item lainnya)`
      : (itItems[0] ? itItems[0].nama : (po.perihal || 'Pengadaan Purchase Order'));
    const mainKat = itItems[0] ? itItems[0].kategori : 'Hardware & Komputer';
    const unitOutlet = detectOutlet(po.lokasi_kirim, po.unit_kerja, po.perihal);
    const vendorToko = po.vendor_nama_dagang || po.vendor_nama || 'Vendor PO';
    const tgl = po.tanggal_po || new Date().toISOString().slice(0, 10);
    const buktiLink = `/admin/operasional/po/detail/${poId}`;
    const sLow = (po.status_po || '').toLowerCase();
    let statusBayar = 'Lunas';
    if (sLow.includes('pending') || sLow.includes('review')) statusBayar = 'Pending';
    else if (sLow.includes('tolak') || sLow.includes('batal')) statusBayar = 'Ditolak';

    const keterangan = `[Purchase Order: ${noPo}] Perihal: ${po.perihal || '-'}${po.catatan_syarat ? ' | ' + po.catatan_syarat : ''}`;
    const createdBy = String(po.dibuat_oleh_nama || '').trim() || 'Procurement / Operasional';
    const createdById = (po.created_by_id != null && po.created_by_id !== '') ? po.created_by_id : null;

    db.get('SELECT id FROM it_expenses WHERE no_transaksi = ?', [noPo], (err, existing) => {
      if (err) {
        console.error('Error checking it_expenses for PO sync:', err);
        return cb(err);
      }

      if (existing) {
        const updateSql = `
          UPDATE it_expenses SET
            tanggal = ?, nama_barang = ?, kategori = ?, unit_outlet = ?,
            qty = ?, satuan = ?, harga_satuan = ?, total_biaya = ?,
            vendor_toko = ?, metode_bayar = ?, status_bayar = ?,
            keterangan = ?, bukti_transaksi = ?, items_json = ?,
            created_by = ?, created_by_id = COALESCE(?, created_by_id),
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `;
        db.run(updateSql, [
          tgl, mainNama, mainKat, unitOutlet,
          totalQty, itItems[0]?.satuan || 'PCS', itItems[0]?.harga || totalBiaya, totalBiaya,
          vendorToko, po.termin_bayar || 'Transfer Bank', statusBayar,
          keterangan, buktiLink, JSON.stringify(itItems),
          createdBy, createdById,
          existing.id
        ], cb);
      } else {
        const insertSql = `
          INSERT INTO it_expenses (
            no_transaksi, tanggal, nama_barang, kategori, unit_outlet,
            qty, satuan, harga_satuan, total_biaya,
            vendor_toko, metode_bayar, status_bayar,
            keterangan, bukti_transaksi, items_json, created_by, created_by_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;
        db.run(insertSql, [
          noPo, tgl, mainNama, mainKat, unitOutlet,
          totalQty, itItems[0]?.satuan || 'PCS', itItems[0]?.harga || totalBiaya, totalBiaya,
          vendorToko, po.termin_bayar || 'Transfer Bank', statusBayar,
          keterangan, buktiLink, JSON.stringify(itItems), createdBy, createdById
        ], cb);
      }
    });
  } catch (syncErr) {
    console.error('syncPOToITExpenses exception:', syncErr);
    cb(syncErr);
  }
}

function autoSyncAllPOsToIT(cb = () => {}) {
  db.all('SELECT * FROM purchase_orders', [], (err, rows) => {
    if (err || !rows || rows.length === 0) return cb();
    let pending = rows.length;
    rows.forEach(po => {
      db.get('SELECT id FROM it_expenses WHERE no_transaksi = ?', [po.no_po], (checkErr, exist) => {
        if (!checkErr && !exist) {
          console.log(`[PO->IT SYNC] Auto-syncing existing PO ${po.no_po} to Rekap IT...`);
          syncPOToITExpenses(po, po.id, () => {
            pending--;
            if (pending <= 0) cb();
          });
        } else {
          pending--;
          if (pending <= 0) cb();
        }
      });
    });
  });
}

// =========================================================================
// OPERASIONAL: PURCHASE ORDER (PO) ROUTES
// Purchase Order routes (extracted to routes/po.js; sync helpers stay in server.js)
app.use(require('./routes/po')({ syncPOToITExpenses, pdfExportLimiter }));
// Surat Tugas & LPJ (extracted to routes/suratTugas.js)
app.use(require('./routes/suratTugas')({ publicFormLimiter, pdfExportLimiter, verifyCsrfMiddleware }));
// MODUL REKAP PEMBELANJAAN KHUSUS IT
// (Eksklusif & hanya tersedia 1 akun khusus IT)
// ==========================================

// Dashboard Rekap Pembelanjaan IT (Mendukung Multi-Item per Vendor & Berbasis Outlet)
app.get('/admin/it', requireAuth, requireITAuth, (req, res) => {
  const user = req.session && req.session.user;
  const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
  const sql = isSuper
    ? 'SELECT * FROM it_expenses ORDER BY tanggal DESC, id DESC'
    : 'SELECT * FROM it_expenses WHERE (created_by_id = ? OR (created_by_id IS NULL AND created_by = ?)) ORDER BY tanggal DESC, id DESC';
  const params = isSuper ? [] : [user ? user.id : -1, user ? user.username : ''];
  // PO telah disinkronisasi saat server booting dan setiap mutasi PO
  db.all(sql, params, async (err, rows) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');

    const expenses = (rows || [])
      .filter(row => !String(row.no_transaksi || '').startsWith('PO/TEST/'))
      .map(row => {
      let parsedItems = [];
      if (row.items_json) {
        try {
          parsedItems = JSON.parse(row.items_json);
        } catch (e) {
          parsedItems = [];
        }
      }
      if (!parsedItems || parsedItems.length === 0) {
        parsedItems = [{
          nama: row.nama_barang || '-',
          kategori: row.kategori || 'Operasional & Lainnya',
          qty: Number(row.qty || 1),
          satuan: row.satuan || 'Unit',
          harga: Number(row.harga_satuan || 0),
          subtotal: Number(row.total_biaya || 0)
        }];
      }
      const normOutlet = normalizeOutletName(row.unit_outlet) || 'KOV Koffie Sula / Holding';
      return {
        ...row,
        unit_outlet: normOutlet,
        parsedItems
      };
    });

    let totalPengeluaran = 0;
    let pengeluaranBulanIni = 0;
    let totalPending = 0;
    const currentYearMonth = getWibDateStr(0).slice(0, 7); // 'YYYY-MM' in WIB

    const outletStats = {};
    for (const cName of getCanonicalOutletsList()) {
      outletStats[cName] = { count: 0, total: 0 };
    }
    const kategoriStats = {};

    expenses.forEach(item => {
      const biaya = Number(item.total_biaya || 0);
      totalPengeluaran += biaya;
      if (item.tanggal && item.tanggal.startsWith(currentYearMonth)) {
        pengeluaranBulanIni += biaya;
      }
      if (item.status_bayar !== 'Lunas') {
        totalPending++;
      }

      // Outlet stats
      const outlet = item.unit_outlet || 'KOV Koffie Sula / Holding';
      if (!outletStats[outlet]) {
        outletStats[outlet] = { count: 0, total: 0 };
      }
      outletStats[outlet].count++;
      outletStats[outlet].total += biaya;

      // Kategori stats from item components
      item.parsedItems.forEach(it => {
        const kat = it.kategori || 'Operasional & Lainnya';
        if (!kategoriStats[kat]) {
          kategoriStats[kat] = { count: 0, total: 0 };
        }
        kategoriStats[kat].count++;
        kategoriStats[kat].total += Number(it.subtotal || 0);
      });
    });

    function getBadgeKat(kat) {
      switch (kat) {
        case 'Hardware & Komputer': return 'badge-kat-hardware';
        case 'Jaringan & Network': return 'badge-kat-jaringan';
        case 'CCTV & Keamanan': return 'badge-kat-cctv';
        case 'Software & Lisensi': return 'badge-kat-software';
        case 'Perawatan & Service': return 'badge-kat-service';
        case 'Aksesoris & Peripheral': return 'badge-kat-aksesoris';
        default: return 'badge-kat-lainnya';
      }
    }

    const vendorList = Array.from(new Set(expenses.map(e => (e.vendor_toko || '').trim()).filter(Boolean))).sort();
    let geminiKey = '';
    try {
      geminiKey = await getGeminiApiKey();
    } catch (e) {
      geminiKey = '';
    }

    res.render('it_admin', {
      user: req.session.user,
      expenses,
      totalPengeluaran,
      pengeluaranBulanIni,
      totalPending,
      outletStats,
      kategoriStats,
      outletList: getCanonicalOutletsList(),
      vendorList,
      hasGeminiKey: !!(geminiKey && geminiKey.trim() !== ''),
      geminiKeyPreview: geminiKey ? (geminiKey.slice(0, 6) + '...' + geminiKey.slice(-4)) : '',
      getBadgeKat,
      success: req.query.success || null,
      error: req.query.error || null
    });
  });
});

function parseITExpensePayload(body = {}) {
  const {
    tanggal, no_transaksi, unit_outlet,
    vendor_toko, metode_bayar, status_bayar, bukti_transaksi, keterangan, items_json
  } = body;

  let items = [];
  if (items_json !== undefined && items_json !== null && String(items_json).trim() !== '') {
    try {
      items = typeof items_json === 'string' ? JSON.parse(items_json) : items_json;
      if (!Array.isArray(items)) {
        return { error: 'items_json harus berupa array.' };
      }
    } catch (e) {
      return { error: 'Format items_json tidak valid (bukan JSON).' };
    }
  }

  // Fallback if submitted without items_json
  if (!items || items.length === 0) {
    const namaBrg = String(body.nama_barang || '').trim();
    if (!namaBrg) {
      return { error: 'Nama barang atau daftar item (items_json) wajib diisi.' };
    }
    const q = parseInt(body.qty, 10) || 1;
    const h = parseFloat(body.harga_satuan) || 0;
    items = [{
      nama: namaBrg,
      kategori: body.kategori || 'Jaringan & Network',
      qty: q,
      satuan: body.satuan || 'Unit',
      harga: h,
      subtotal: q * h
    }];
  }

  if (!String(unit_outlet || '').trim() && !String(vendor_toko || '').trim()) {
    return { error: 'Unit/Outlet atau Vendor/Toko wajib diisi.' };
  }

  let totalBiaya = 0;
  let totalQty = 0;
  items.forEach(it => {
    it.qty = parseInt(it.qty, 10) || 1;
    it.harga = parseFloat(it.harga) || 0;
    it.subtotal = it.qty * it.harga;
    totalBiaya += it.subtotal;
    totalQty += it.qty;
  });

  const mainNama = items.length > 1
    ? `${items[0].nama} (dan ${items.length - 1} item lainnya)`
    : (items[0] ? items[0].nama : 'Kebutuhan IT');
  const mainKat = items[0] ? items[0].kategori : 'Jaringan & Network';

  return {
    tanggal,
    no_transaksi,
    unit_outlet,
    vendor_toko,
    metode_bayar,
    status_bayar,
    bukti_transaksi,
    keterangan,
    items,
    totalBiaya,
    totalQty,
    mainNama,
    mainKat
  };
}

// API: Tambah Belanja IT Baru (Multi-Item per Nota)
app.post('/api/it/expenses', requireAuth, requireITAuth, (req, res) => {
  const parsed = parseITExpensePayload(req.body || {});
  if (parsed.error) {
    return res.status(400).json({ success: false, error: parsed.error });
  }
  const {
    tanggal, no_transaksi, unit_outlet, vendor_toko, metode_bayar,
    status_bayar, bukti_transaksi, keterangan, items, totalBiaya, totalQty, mainNama, mainKat
  } = parsed;

  function saveItem(finalNo) {
    db.run(`
      INSERT INTO it_expenses (
        no_transaksi, tanggal, nama_barang, kategori, unit_outlet,
        qty, satuan, harga_satuan, total_biaya,
        vendor_toko, metode_bayar, status_bayar, bukti_transaksi, keterangan, items_json, created_by, created_by_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      finalNo, tanggal || new Date().toISOString().slice(0, 10), mainNama, mainKat, unit_outlet || 'Kantor Pusat Semarang',
      totalQty, 'Item', items[0] ? items[0].harga : totalBiaya, totalBiaya,
      vendor_toko || '', metode_bayar || 'Transfer Bank', status_bayar || 'Lunas',
      bukti_transaksi || '', keterangan || '', JSON.stringify(items), req.session.user.username || 'it',
      req.session && req.session.user ? req.session.user.id : null
    ], (err) => {
      if (err) {
        console.error('Error insert IT expense:', err);
        return res.redirect('/admin/it?error=' + encodeURIComponent('Gagal menyimpan pembelanjaan: ' + 'Terjadi kesalahan pada server.'));
      }
      res.redirect('/admin/it?success=' + encodeURIComponent(`Catatan belanja ${finalNo} (${unit_outlet}) berhasil disimpan!`));
    });
  }

  if (!no_transaksi || no_transaksi.trim() === '') {
    const ym = (tanggal || new Date().toISOString().slice(0, 10)).slice(0, 7).replace('-', '');
    db.all('SELECT no_transaksi FROM it_expenses WHERE no_transaksi LIKE ?', [`IT-${ym}-%`], (err, rows) => {
      let maxNum = 0;
      const re = new RegExp(`^IT-${ym}-(\\d+)$`);
      for (const r of (rows || [])) {
        const m = String(r.no_transaksi || '').match(re);
        if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10) || 0);
      }
      const autoNo = `IT-${ym}-${String(maxNum + 1).padStart(3, '0')}`;
      saveItem(autoNo);
    });
  } else {
    saveItem(no_transaksi.trim());
  }
});

// API: Update Belanja IT (Multi-Item per Nota)
app.post('/api/it/expenses/update/:id', requireAuth, requireITAuth, (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  if (!Number.isFinite(targetId)) {
    return res.status(400).json({ success: false, error: 'ID transaksi tidak valid.' });
  }
  const parsed = parseITExpensePayload(req.body || {});
  if (parsed.error) {
    return res.status(400).json({ success: false, error: parsed.error });
  }
  const {
    tanggal, no_transaksi, unit_outlet, vendor_toko, metode_bayar,
    status_bayar, bukti_transaksi, keterangan, items, totalBiaya, totalQty, mainNama, mainKat
  } = parsed;

  const user = req.session && req.session.user;
  const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
  const whereOwner = isSuper ? '' : ' AND (created_by_id = ? OR (created_by_id IS NULL AND created_by = ?))';
  const ownerParams = isSuper ? [] : [user ? user.id : -1, user ? user.username : ''];

  db.run(`
    UPDATE it_expenses SET
      no_transaksi = ?, tanggal = ?, nama_barang = ?, kategori = ?, unit_outlet = ?,
      qty = ?, satuan = ?, harga_satuan = ?, total_biaya = ?,
      vendor_toko = ?, metode_bayar = ?, status_bayar = ?, bukti_transaksi = ?,
      keterangan = ?, items_json = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?${whereOwner}
  `, [
    no_transaksi, tanggal, mainNama, mainKat, unit_outlet,
    totalQty, 'Item', items[0] ? items[0].harga : totalBiaya, totalBiaya,
    vendor_toko, metode_bayar, status_bayar, bukti_transaksi,
    keterangan, JSON.stringify(items), targetId, ...ownerParams
  ], (err) => {
    if (err) {
      console.error('Error update IT expense:', err);
      return res.redirect('/admin/it?error=' + encodeURIComponent('Gagal memperbarui: ' + 'Terjadi kesalahan pada server.'));
    }
    res.redirect('/admin/it?success=' + encodeURIComponent(`Transaksi #${targetId} (${unit_outlet}) berhasil diperbarui!`));
  });
});

// API: Delete Belanja IT
app.post('/api/it/expenses/delete/:id', requireAuth, requireITAuth, (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const user = req.session && req.session.user;
  const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
  const sql = isSuper
    ? 'DELETE FROM it_expenses WHERE id = ?'
    : 'DELETE FROM it_expenses WHERE id = ? AND (created_by_id = ? OR (created_by_id IS NULL AND created_by = ?))';
  const params = isSuper ? [targetId] : [targetId, user ? user.id : -1, user ? user.username : ''];
  db.run(sql, params, (err) => {
    if (err) {
      return res.redirect('/admin/it?error=' + encodeURIComponent('Gagal menghapus: ' + 'Terjadi kesalahan pada server.'));
    }
    res.redirect('/admin/it?success=' + encodeURIComponent('Data transaksi pembelanjaan berhasil dihapus!'));
  });
});

// ==========================================
// GOOGLE GEMINI AI - INVOICE SCANNER & OCR
// ==========================================

// API: Cek Status API Key Gemini
app.get('/api/it/ai/status', requireAuth, requireITAuth, async (req, res) => {
  try {
    const key = await getGeminiApiKey();
    res.json({
      success: true,
      hasKey: !!(key && key.trim() !== ''),
      keyPreview: key ? (key.slice(0, 6) + '...' + key.slice(-4)) : ''
    });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
  }
});

// API: Simpan / Perbarui Gemini API Key
app.post('/api/it/ai/save-key', requireAuth, requireITAuth, async (req, res) => {
  try {
    const rawKey = String((req.body && req.body.api_key) || '').trim();
    if (!rawKey) {
      return res.status(400).json({ success: false, error: 'Google Gemini API Key tidak boleh kosong!' });
    }
    if (!/^AIza[0-9A-Za-z\-_]{20,}$/.test(rawKey)) {
      return res.status(400).json({ success: false, error: 'Format Google Gemini API Key tidak valid (harus diawali AIza...).' });
    }
    await saveGeminiApiKey(rawKey);
    res.json({
      success: true,
      message: 'Google Gemini API Key berhasil disimpan dan siap digunakan!'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
  }
});

// API: Hapus / Reset Gemini API Key
app.delete('/api/it/ai/key', requireAuth, requireITAuth, async (req, res) => {
  try {
    await saveGeminiApiKey('');
    res.json({ success: true, message: 'Google Gemini API Key berhasil direset.' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Terjadi kesalahan pada server.' });
  }
});

// Multer wrapper so fileFilter errors return 400 JSON instead of 500 HTML
function handleInvoiceUpload(req, res, next) {
  uploadInvoice.single('invoice_file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, error: err.message || 'Format file invoice tidak valid (hanya JPG, PNG, WEBP, atau PDF).' });
    }
    next();
  });
}

// API: Upload & Scan Invoice secara langsung dengan AI OCR Otomatis (Tanpa API Key)
app.post('/api/it/ai/scan-invoice', aiScanLimiter, requireAuth, requireITAuth, handleInvoiceUpload, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Silakan pilih file foto invoice / nota (JPG, PNG, atau PDF) terlebih dahulu.' });
    }
    const magicCheck = verifyUploadedMagic(req, ['jpeg', 'png', 'webp', 'pdf']);
    if (!magicCheck.ok) {
      return res.status(400).json({ success: false, error: 'Isi file bukan gambar/PDF yang valid.' });
    }

    const fileUrl = '/api/it/invoices/download/' + encodeURIComponent(req.file.filename);

    let extractedData;
    let engine = 'ocr_local';
    const geminiKey = await getGeminiApiKey();
    if (geminiKey && geminiKey.trim() !== '') {
      try {
        extractedData = await parseInvoiceWithGemini(req.file.path, req.file.mimetype, geminiKey);
        engine = 'gemini';
      } catch (gemErr) {
        console.warn('[AI Invoice Scan] Gemini gagal, fallback ke OCR lokal:', gemErr.message);
      }
    }
    if (!extractedData) {
      extractedData = await scanInvoiceDocument(req.file.path, req.file.mimetype, req.file.originalname);
    }

    res.json({
      success: true,
      engine,
      data: extractedData,
      fileUrl: fileUrl,
      filename: req.file.originalname
    });
  } catch (err) {
    console.error('[AI Invoice Scan Error]:', err);
    res.status(500).json({
      success: false,
      error: 'Terjadi kesalahan pada server.'
    });
  }
});

// Helper for IT filter query
function buildITFilterQuery(query, user) {
  const selectedOutlet = query.outlet;
  const selectedVendor = query.vendor;
  const startDate = query.start_date;
  const endDate = query.end_date;
  const keyword = query.keyword || query.item || query.search;
  const kategori = query.kategori;

  let sql = 'SELECT * FROM it_expenses WHERE 1=1';
  let params = [];

  const isSuper = user && String(user.role || '').toLowerCase().trim() === 'superadmin';
  if (user && !isSuper) {
    sql += ' AND (created_by_id = ? OR (created_by_id IS NULL AND created_by = ?))';
    params.push(user.id || -1, user.username || '');
  }

  if (selectedOutlet && selectedOutlet !== 'ALL' && selectedOutlet !== 'Semua Outlet') {
    sql += ' AND unit_outlet = ?';
    params.push(selectedOutlet);
  }

  if (selectedVendor && selectedVendor !== 'ALL' && selectedVendor !== 'Semua Vendor' && selectedVendor.trim() !== '') {
    sql += ' AND vendor_toko LIKE ?';
    params.push(`%${selectedVendor.trim()}%`);
  }

  if (startDate) {
    sql += ' AND tanggal >= ?';
    params.push(startDate);
  }

  if (endDate) {
    sql += ' AND tanggal <= ?';
    params.push(endDate);
  }

  if (keyword && keyword.trim() !== '') {
    const kw = `%${keyword.trim()}%`;
    sql += ' AND (nama_barang LIKE ? OR items_json LIKE ? OR vendor_toko LIKE ? OR no_transaksi LIKE ?)';
    params.push(kw, kw, kw, kw);
  }

  if (kategori && kategori !== 'ALL' && kategori !== 'Semua Kategori' && kategori.trim() !== '') {
    sql += ' AND (kategori = ? OR items_json LIKE ?)';
    params.push(kategori, `%${kategori}%`);
  }

  sql += ' ORDER BY tanggal ASC, id ASC';

  const filterOptions = {
    outlet: (selectedOutlet && selectedOutlet !== 'ALL') ? selectedOutlet : 'Semua Outlet',
    vendor: (selectedVendor && selectedVendor !== 'ALL' && selectedVendor !== 'Semua Vendor') ? selectedVendor.trim() : '',
    start_date: startDate || '',
    end_date: endDate || '',
    keyword: keyword ? keyword.trim() : '',
    kategori: (kategori && kategori !== 'ALL' && kategori !== 'Semua Kategori') ? kategori : ''
  };

  return { sql, params, filterOptions };
}

// API: Export Rekap Pembelanjaan IT to Excel (Mendukung Filter per Outlet, Tanggal, Item)
app.get('/api/it/export/excel', requireAuth, requireITAuth, (req, res) => {
  const { sql, params, filterOptions } = buildITFilterQuery(req.query, req.session && req.session.user);

  db.all(sql, params, async (err, rows) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');

    try {
      const buffer = await generateITExcel(rows || [], filterOptions);
      const cleanOutletName = (filterOptions.outlet || 'Semua_Outlet').replace(/[^a-zA-Z0-9]/g, '_');
      const filename = `Rekap_Belanja_IT_${cleanOutletName}_${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(buffer);
    } catch (excelErr) {
      console.error('IT Excel Error:', excelErr);
      res.status(500).send('Terjadi kesalahan pada server.');
    }
  });
});

// API: Export Rekap Pembelanjaan IT to PDF (Mendukung Filter per Outlet, Tanggal, Item)
app.get('/api/it/export/pdf', pdfExportLimiter, requireAuth, requireITAuth, (req, res) => {
  const { sql, params, filterOptions } = buildITFilterQuery(req.query, req.session && req.session.user);

  db.all(sql, params, async (err, rows) => {
    if (err) return res.status(500).send('Terjadi kesalahan pada server.');

    try {
      const pdfBuffer = await generateITPDF(rows || [], filterOptions);
      const cleanOutletName = (filterOptions.outlet || 'Semua_Outlet').replace(/[^a-zA-Z0-9]/g, '_');
      const filename = `Rekap_Belanja_IT_${cleanOutletName}_${new Date().toISOString().slice(0, 10)}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (pdfErr) {
      console.error('IT PDF Error:', pdfErr);
      res.status(500).send('Terjadi kesalahan pada server.');
    }
  });
});

// API: Ganti Password Akun Khusus IT
app.post('/api/it/change-password', requireAuth, requireITAuth, async (req, res) => {
  const { new_password, confirm_password } = req.body;
  if (!new_password || new_password.trim() === '') {
    return res.redirect('/admin/it?error=' + encodeURIComponent('Password baru tidak boleh kosong!'));
  }
  if (new_password !== confirm_password) {
    return res.redirect('/admin/it?error=' + encodeURIComponent('Konfirmasi password tidak cocok!'));
  }

  try {
    const hash = await bcrypt.hash(new_password, 10);
    db.run('UPDATE users SET password = ? WHERE id = ?', [hash, req.session.user.id], (err) => {
      if (err) {
        return res.redirect('/admin/it?error=' + encodeURIComponent('Gagal mengubah password: Terjadi kesalahan pada server.'));
      }
      res.redirect('/admin/it?success=' + encodeURIComponent('Password akun khusus IT berhasil diperbarui!'));
    });
  } catch (hashErr) {
    return res.redirect('/admin/it?error=' + encodeURIComponent('Gagal mengubah password: Terjadi kesalahan pada server.'));
  }
});

// Download invoice terlindungi (Diproteksi Session & IT Auth)
app.get('/api/it/invoices/download/:filename', requireAuth, requireITAuth, (req, res) => {
  const safeFilename = path.basename(req.params.filename);
  const filePath = path.join(invoiceUploadDir, safeFilename);
  if (fs.existsSync(filePath)) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(filePath);
  }
  const fallbackPath = path.join(__dirname, 'public', 'uploads', 'invoices', safeFilename);
  if (fs.existsSync(fallbackPath)) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(fallbackPath);
  }
  res.status(404).send('File invoice tidak ditemukan.');
});



// HR invite-token & memo calendar API (extracted to routes/hrMemos.js)
app.use(require('./routes/hrMemos')({ createCandidateInviteToken }));

// ALAT & DATA ABSENSI OUTLET (HIKVISION ISAPI & ZKTECO TCP)
// =========================================================================
function requireAttendanceAuth(req, res, next) {
  if (req.session && req.session.user) {
    const role = (req.session.user.role || '').toLowerCase().trim();
    if (['superadmin', 'admin', 'hr', 'manager', 'manager_me', 'general_manager', 'admin_lv2', 'operasional', 'admin_operasional', 'it'].includes(role)) {
      return next();
    }
    return res.status(403).send('Forbidden: Anda tidak memiliki akses ke modul Alat & Data Absensi.');
  }
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  return res.redirect('/admin/login');
}

app.get('/admin/absensi', requireAttendanceAuth, (req, res) => {
  db.all(
    `SELECT d.id, d.nama_outlet, d.nama_alat, d.merk, d.tipe, d.connector_code, d.ip_address, d.port, d.username, d.comm_key,
            CASE
              WHEN (SELECT MAX(l.waktu_absen) FROM attendance_logs l WHERE l.device_id = d.id) >= datetime('now', '+7 hours', '-24 hours')
              THEN 'Online'
              ELSE d.status_koneksi
            END AS status_koneksi,
            COALESCE(
              (SELECT MAX(l.waktu_absen) FROM attendance_logs l WHERE l.device_id = d.id),
              CASE WHEN d.last_sync_at IS NOT NULL AND d.last_sync_at != '' THEN datetime(d.last_sync_at, '+7 hours') END
            ) AS last_sync_at,
            d.created_at
     FROM attendance_devices d
     ORDER BY d.nama_outlet ASC, d.id DESC`,
    [],
    (devErr, devices) => {
      if (devErr) return res.status(500).send('Terjadi kesalahan pada server.');
      db.all('SELECT nama_outlet FROM companies ORDER BY is_holding DESC, nama_outlet ASC', [], (compErr, companies) => {
        db.all(
          `SELECT COALESCE(NULLIF(TRIM(l.nama_outlet), ''), d.nama_outlet, '') AS nama_outlet,
                  COALESCE(NULLIF(TRIM(MAX(l.merk)), ''), MAX(d.merk), '') AS merk,
                  COUNT(*) AS total_tap,
                  COUNT(DISTINCT COALESCE('emp:' || l.employee_id, l.nama_outlet || '::' || l.employee_no)) AS total_karyawan,
                  SUM(CASE WHEN LOWER(COALESCE(l.status_absen, '')) NOT LIKE '%out%' THEN 1 ELSE 0 END) AS total_checkin,
                  SUM(CASE WHEN LOWER(COALESCE(l.status_absen, '')) LIKE '%out%' THEN 1 ELSE 0 END) AS total_checkout,
                  MAX(l.waktu_absen) AS tap_terakhir
           FROM attendance_logs l
           LEFT JOIN attendance_devices d ON d.id = l.device_id
           GROUP BY COALESCE(NULLIF(TRIM(l.nama_outlet), ''), d.nama_outlet, '')
           ORDER BY tap_terakhir DESC, total_tap DESC, nama_outlet ASC`,
          [],
          (sumErr, outletSummary) => {
            let recapData = {
              startDate: '',
              endDate: '',
              summary: {},
              rows: [],
              employees: [],
              outlets: [],
              divisions: []
            };
            let permissionsList = [];
            let selfieValidation = { summary: {}, logs: [] };
            try {
              recapData = getUnifiedAutoAttendanceRecap({
                startDate: req.query.start_date || '',
                endDate: req.query.end_date || '',
                month: req.query.month || '',
                preset: req.query.preset || '',
                outlet: req.query.outlet || '',
                divisi: req.query.divisi || '',
                employeeId: req.query.employee_id || '',
                status: req.query.status || '',
                search: req.query.search || '',
                limit: 3000
              });
              permissionsList = listAttendancePermissions({
                actorUser: req.session.user,
                limit: 200
              });
              selfieValidation = listSelfieLogsForValidation({
                startDate: recapData.startDate,
                endDate: recapData.endDate,
                outlet: req.query.outlet || '',
                divisi: req.query.divisi || '',
                employeeId: req.query.employee_id || '',
                search: req.query.search || '',
                limit: 400
              });
            } catch (recErr) {
              console.error('[ABSENSI DAILY RECAP ERROR]', recErr.message);
            }
            const dailyRecap = (recapData.rows || []).map((r) => ({
              ...r,
              nama_resmi: r.has_employee_link ? r.nama_resmi : ''
            }));
            db.all(
              `SELECT l.*,
                      COALESCE(NULLIF(TRIM(l.nama_outlet), ''), d.nama_outlet, '') AS nama_outlet,
                      COALESCE(NULLIF(TRIM(l.merk), ''), d.merk, '') AS merk,
                      ae.nama_resmi, ae.divisi, ae.jabatan,
                      sal.id AS selfie_id,
                      sal.foto_selfie,
                      sal.lokasi AS selfie_lokasi,
                      sal.latitude AS selfie_lat,
                      sal.longitude AS selfie_lng,
                      sal.distance_m AS selfie_distance_m,
                      sal.within_radius AS selfie_within_radius,
                      COALESCE(sal.validation_status, '') AS selfie_validation_status,
                      sal.validation_note AS selfie_validation_note
               FROM attendance_logs l
               LEFT JOIN attendance_devices d ON d.id = l.device_id
               LEFT JOIN attendance_device_pins adp ON adp.device_id = l.device_id AND adp.device_pin = l.employee_no
               LEFT JOIN attendance_employees ae ON ae.id = COALESCE(l.employee_id, adp.employee_id)
               LEFT JOIN selfie_attendance_logs sal ON sal.id = (
                 SELECT s2.id FROM selfie_attendance_logs s2
                 WHERE l.device_id = 0 AND l.merk = 'Selfie GPS'
                   AND s2.tanggal = substr(l.waktu_absen, 1, 10)
                   AND s2.waktu = substr(l.waktu_absen, 12, 8)
                   AND (COALESCE(s2.employee_no, '') = l.employee_no OR l.employee_no = ('USR-' || COALESCE(s2.user_id, s2.id)))
                 ORDER BY s2.id DESC LIMIT 1
               )
               ORDER BY l.waktu_absen DESC, l.id DESC LIMIT 300`,
              [],
              (logErr, logs) => {
                db.all(
                  `SELECT COALESCE(NULLIF(TRIM(l.nama_outlet), ''), d.nama_outlet, '') AS nama_outlet,
                          l.employee_no, MAX(l.nama_karyawan) AS raw_name, COUNT(*) AS total_tap,
                          ae.id AS mapping_id, ae.nama_resmi, ae.divisi, ae.jabatan, ae.candidate_id
                   FROM attendance_logs l
                   LEFT JOIN attendance_devices d ON d.id = l.device_id
                   LEFT JOIN attendance_device_pins adp ON adp.device_id = l.device_id AND adp.device_pin = l.employee_no
                   LEFT JOIN attendance_employees ae ON ae.id = COALESCE(l.employee_id, adp.employee_id)
                   GROUP BY COALESCE(NULLIF(TRIM(l.nama_outlet), ''), d.nama_outlet, ''), l.employee_no
                   ORDER BY (ae.id IS NULL) DESC, MAX(l.waktu_absen) DESC, MAX(l.id) DESC`,
                  [],
                  (mapErr, employeeMappings) => {
                    db.all('SELECT id, nama_lengkap, divisi, posisi_dilamar FROM candidates ORDER BY id DESC LIMIT 200', [], (candErr, candidatesList) => {
                      const canManageRemarks = canManageAttendanceRemarks(req.session.user);
                      const canonicalOutlets = getCanonicalOutletsList();
                      const mergedOutletSumMap = new Map();
                      for (const oName of canonicalOutlets) {
                        mergedOutletSumMap.set(oName, {
                          nama_outlet: oName,
                          merkSet: new Set(),
                          total_tap: 0,
                          total_karyawan: 0,
                          total_checkin: 0,
                          total_checkout: 0,
                          tap_terakhir: ''
                        });
                      }
                      for (const row of (outletSummary || [])) {
                        if (isDummyOrTestOutlet(row.nama_outlet)) continue;
                        const canonName = normalizeOutletName(row.nama_outlet);
                        if (!canonName) continue;
                        if (!mergedOutletSumMap.has(canonName)) {
                          mergedOutletSumMap.set(canonName, {
                            nama_outlet: canonName,
                            merkSet: new Set(),
                            total_tap: 0,
                            total_karyawan: 0,
                            total_checkin: 0,
                            total_checkout: 0,
                            tap_terakhir: ''
                          });
                        }
                        const m = mergedOutletSumMap.get(canonName);
                        if (row.merk) m.merkSet.add(row.merk);
                        m.total_tap += Number(row.total_tap || 0);
                        m.total_karyawan += Number(row.total_karyawan || 0);
                        m.total_checkin += Number(row.total_checkin || 0);
                        m.total_checkout += Number(row.total_checkout || 0);
                        if (row.tap_terakhir && (!m.tap_terakhir || row.tap_terakhir > m.tap_terakhir)) {
                          m.tap_terakhir = row.tap_terakhir;
                        }
                      }
                      const canonicalOutletSummary = Array.from(mergedOutletSumMap.values())
                        .map((m) => ({
                          nama_outlet: m.nama_outlet,
                          merk: Array.from(m.merkSet).join(' / ') || 'Mesin',
                          total_tap: m.total_tap,
                          total_karyawan: m.total_karyawan,
                          total_checkin: m.total_checkin,
                          total_checkout: m.total_checkout,
                          tap_terakhir: m.tap_terakhir
                        }))
                        .sort((a, b) => (b.tap_terakhir || '').localeCompare(a.tap_terakhir || '') || b.total_tap - a.total_tap);

                      const cleanLogs = (logs || []).map((l) => ({
                        ...l,
                        nama_outlet: normalizeOutletName(l.nama_outlet) || l.nama_outlet
                      }));
                      const cleanDevices = (devices || []).map((d) => ({
                        ...d,
                        nama_outlet: normalizeOutletName(d.nama_outlet) || d.nama_outlet
                      }));
                      const cleanMappings = (employeeMappings || [])
                        .filter((m) => !isDummyOrTestOutlet(m.nama_outlet))
                        .map((m) => ({
                          ...m,
                          nama_outlet: normalizeOutletName(m.nama_outlet) || m.nama_outlet
                        }));

                      res.render('absensi_admin', {
                        user: req.session.user,
                        devices: cleanDevices,
                        logs: cleanLogs,
                        outletSummary: canonicalOutletSummary,
                        dailyRecap,
                        recapSummary: recapData.summary || {},
                        recapAggregations: recapData.aggregations || {},
                        recapTotalMatched: recapData.totalMatched || dailyRecap.length,
                        recapStartDate: recapData.startDate || '',
                        recapEndDate: recapData.endDate || '',
                        recapMonth: req.query.month || '',
                        recapPreset: req.query.preset || '',
                        recapEmployees: recapData.employees || [],
                        recapDivisions: recapData.divisions || [],
                        permissionsList,
                        selfieValidationList: selfieValidation.logs || [],
                        selfieValidationSummary: selfieValidation.summary || {},
                        canManageRemarks,
                        remarkOptions: [...ALLOWED_OVERRIDE_REMARKS],
                        employeeMappings: cleanMappings,
                        candidatesList: candidatesList || [],
                        outlets: canonicalOutlets,
                        activeTab: req.query.tab || 'tabDaily',
                        autoSyncMinutes: 1,
                        success: req.query.success || null,
                        error: req.query.error || null
                      });
                    });
                  }
                );
              }
            );
          }
        );
      });
    }
  );
});

app.post('/admin/absensi/employee/link', requireAttendanceAuth, (req, res) => {
  const { nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan, candidate_id } = req.body || {};
  if (!employee_no || !nama_resmi) {
    return res.redirect('/admin/absensi?tab=tabDaily&error=' + encodeURIComponent('PIN Karyawan dan Nama Resmi wajib diisi.'));
  }
  const cleanOutlet = String(nama_outlet || '').trim();
  const cleanEmpNo = String(employee_no).trim();
  const cleanRaw = String(raw_name || '').trim();
  const cleanNama = String(nama_resmi).trim();
  const cleanDivisi = String(divisi || 'Operasional').trim();
  const cleanJabatan = String(jabatan || '').trim();
  const cleanCandId = candidate_id ? parseInt(candidate_id, 10) : null;
  const safeCandId = isNaN(cleanCandId) ? null : cleanCandId;

  try {
    let empRow = (safeCandId ? db.sqlite.prepare('SELECT id FROM attendance_employees WHERE candidate_id = ? LIMIT 1').get(safeCandId) : null)
      || db.sqlite.prepare('SELECT id FROM attendance_employees WHERE LOWER(nama_resmi) = LOWER(?) AND LOWER(nama_outlet) = LOWER(?) LIMIT 1').get(cleanNama, cleanOutlet)
      || db.sqlite.prepare('SELECT id FROM attendance_employees WHERE LOWER(nama_resmi) = LOWER(?) LIMIT 1').get(cleanNama);

    let empId;
    if (empRow) {
      empId = Number(empRow.id);
      db.sqlite.prepare(
        `UPDATE attendance_employees
         SET raw_name = COALESCE(NULLIF(?, ''), raw_name),
             divisi = COALESCE(NULLIF(?, ''), divisi),
             jabatan = COALESCE(NULLIF(?, ''), jabatan),
             candidate_id = COALESCE(?, candidate_id),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(cleanRaw, cleanDivisi, cleanJabatan, safeCandId, empId);
    } else {
      const ins = db.sqlite.prepare(
        `INSERT INTO attendance_employees (nama_outlet, employee_no, raw_name, nama_resmi, divisi, jabatan, candidate_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
      ).run(cleanOutlet, cleanEmpNo, cleanRaw, cleanNama, cleanDivisi, cleanJabatan, safeCandId);
      empId = Number(ins.lastInsertRowid);
    }

    const devIds = db.sqlite.prepare('SELECT id FROM attendance_devices WHERE LOWER(nama_outlet) = LOWER(?)').all(cleanOutlet);
    const upPin = db.sqlite.prepare(
      `INSERT INTO attendance_device_pins (device_id, device_pin, employee_id, source, updated_at)
       VALUES (?, ?, ?, 'manual', CURRENT_TIMESTAMP)
       ON CONFLICT(device_id, device_pin) DO UPDATE SET
         employee_id = excluded.employee_id,
         source = 'manual',
         updated_at = CURRENT_TIMESTAMP`
    );
    for (const d of devIds) {
      upPin.run(d.id, cleanEmpNo, empId);
      db.sqlite.prepare('UPDATE attendance_logs SET employee_id = ?, nama_karyawan = ? WHERE device_id = ? AND employee_no = ?')
        .run(empId, cleanNama, d.id, cleanEmpNo);
    }
    if (!devIds.length) {
      db.sqlite.prepare('UPDATE attendance_logs SET employee_id = ?, nama_karyawan = ? WHERE LOWER(nama_outlet) = LOWER(?) AND employee_no = ?')
        .run(empId, cleanNama, cleanOutlet, cleanEmpNo);
    }

    res.redirect('/admin/absensi?tab=tabDaily&success=' + encodeURIComponent(`Relasi karyawan "${cleanNama}" (${cleanDivisi}) untuk PIN ${cleanEmpNo} berhasil disimpan!`));
  } catch (err) {
    return res.redirect('/admin/absensi?tab=tabDaily&error=' + encodeURIComponent('Gagal menyimpan relasi: Terjadi kesalahan pada server.'));
  }
});

app.post('/admin/absensi/device/create', requireAttendanceAuth, (req, res) => {
  const { nama_outlet, nama_alat, merk, ip_address, port, username, password_enc, comm_key } = req.body || {};
  if (!nama_outlet || !nama_alat || !merk || !ip_address) {
    return res.redirect('/admin/absensi?error=' + encodeURIComponent('Outlet, Nama Alat, Merk, dan IP Address wajib diisi.'));
  }
  const cleanMerk = String(merk).trim() === 'Hikvision' ? 'Hikvision' : 'ZKTeco';
  const cleanPort = parseInt(port, 10) || (cleanMerk === 'Hikvision' ? 80 : 4370);
  if (cleanPort < 1 || cleanPort > 65535) {
    return res.redirect('/admin/absensi?error=' + encodeURIComponent('Port tidak valid (1 - 65535).'));
  }
  const cleanIp = String(ip_address).trim();
  if (cleanIp !== 'connector') {
    try {
      const host = /^https?:\/\//i.test(cleanIp) ? new URL(cleanIp).hostname : cleanIp.split('/')[0].split(':')[0];
      assertSafeDeviceHost(host);
    } catch (e) {
      return res.redirect('/admin/absensi?error=' + encodeURIComponent('Host/IP mesin ditolak: ' + e.message));
    }
  }
  const connectorCode = crypto.randomBytes(16).toString('hex');

  db.run(
    `INSERT INTO attendance_devices (nama_outlet, nama_alat, merk, ip_address, port, username, password_enc, comm_key, connector_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      String(nama_outlet).trim(),
      String(nama_alat).trim(),
      cleanMerk,
      cleanIp,
      cleanPort,
      String(username || 'admin').trim(),
      encryptSecret(String(password_enc || '')),
      parseInt(comm_key, 10) || 0,
      connectorCode
    ],
    (err) => {
      if (err) return res.redirect('/admin/absensi?error=' + encodeURIComponent('Gagal menambah alat: ' + 'Terjadi kesalahan pada server.'));
      res.redirect('/admin/absensi?success=' + encodeURIComponent(`Mesin ${cleanMerk} "${nama_alat}" berhasil ditambahkan.`));
    }
  );
});

app.post('/admin/absensi/device/update/:id', requireAttendanceAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.redirect('/admin/absensi?tab=tabDevices&error=ID+tidak+valid');
  const { ip_address, port, username, password_enc, comm_key } = req.body || {};
  const cleanIp = String(ip_address || '').trim() || 'connector';
  const cleanPort = parseInt(port, 10) || 80;
  if (cleanPort < 1 || cleanPort > 65535) {
    return res.redirect('/admin/absensi?tab=tabDevices&error=' + encodeURIComponent('Port tidak valid (1 - 65535).'));
  }
  const cleanUser = String(username || 'admin').trim();
  const cleanComm = parseInt(comm_key, 10) || 0;
  const newPass = String(password_enc || '');
  if (cleanIp !== 'connector') {
    try {
      const host = /^https?:\/\//i.test(cleanIp) ? new URL(cleanIp).hostname : cleanIp.split('/')[0].split(':')[0];
      assertSafeDeviceHost(host);
    } catch (e) {
      return res.redirect('/admin/absensi?tab=tabDevices&error=' + encodeURIComponent('Host/IP mesin ditolak: ' + e.message));
    }
  }

  const sql = newPass
    ? 'UPDATE attendance_devices SET ip_address = ?, port = ?, username = ?, password_enc = ?, comm_key = ? WHERE id = ?'
    : 'UPDATE attendance_devices SET ip_address = ?, port = ?, username = ?, comm_key = ? WHERE id = ?';
  const args = newPass
    ? [cleanIp, cleanPort, cleanUser, encryptSecret(newPass), cleanComm, id]
    : [cleanIp, cleanPort, cleanUser, cleanComm, id];

  db.run(sql, args, (err) => {
    if (err) return res.redirect('/admin/absensi?tab=tabDevices&error=' + encodeURIComponent('Gagal update mesin: ' + 'Terjadi kesalahan pada server.'));
    res.redirect('/admin/absensi?tab=tabDevices&success=' + encodeURIComponent('Konfigurasi IP mesin berhasil diperbarui.'));
  });
});

app.post('/admin/absensi/device/delete/:id', requireAuth, requireSuperAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.redirect('/admin/absensi?error=ID+tidak+valid');
  db.run('DELETE FROM attendance_devices WHERE id = ?', [id], (err) => {
    if (err) return res.redirect('/admin/absensi?error=' + encodeURIComponent('Terjadi kesalahan pada server.'));
    res.redirect('/admin/absensi?success=' + encodeURIComponent('Mesin absen berhasil dihapus.'));
  });
});

app.post('/api/absensi/device/:id/test', requireAttendanceAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ ok: false, error: 'ID mesin tidak valid.' });
  db.get('SELECT * FROM attendance_devices WHERE id = ?', [id], async (err, device) => {
    if (err || !device) return res.status(404).json({ ok: false, error: 'Mesin tidak ditemukan.' });
    if (!device.ip_address || device.ip_address === 'connector') {
      return res.json({
        ok: true,
        status: device.status_koneksi || 'Online',
        latencyMs: 0,
        detail: `Mode Direct Push (Kode: ${device.connector_code || '-'}). Klik "Atur IP" jika ingin menghubungkan langsung ke IP lokal mesin.`
      });
    }
    try {
      const result = await testDeviceConnection(device);
      db.run("UPDATE attendance_devices SET status_koneksi = 'Online' WHERE id = ?", [id], () => {});
      return res.json({ ok: true, status: 'Online', latencyMs: result.latencyMs, detail: result.detail });
    } catch (connErr) {
      db.run("UPDATE attendance_devices SET status_koneksi = 'Offline' WHERE id = ?", [id], () => {});
      return res.status(502).json({ ok: false, status: 'Offline', error: connErr.message });
    }
  });
});

app.post('/api/absensi/device/:id/sync', requireAttendanceAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ ok: false, error: 'ID mesin tidak valid.' });
  db.get('SELECT * FROM attendance_devices WHERE id = ?', [id], async (err, device) => {
    if (err || !device) return res.status(404).json({ ok: false, error: 'Mesin tidak ditemukan.' });
    if (!device.ip_address || device.ip_address === 'connector') {
      return res.status(400).json({
        ok: false,
        isPushMode: true,
        error: `Mesin "${device.nama_alat}" memakai mode Direct Push (IP belum diatur). Klik "Atur IP" untuk mengisi IP lokal mesin, atau jalankan scripts/outlet-connector.js / ADMS di outlet.`
      });
    }
    try {
      const logs = await pullDeviceLogs(device);
      let inserted = 0;
      for (const log of logs) {
        await new Promise((resolve) => {
          db.run(
            `INSERT OR IGNORE INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [device.id, device.nama_outlet, device.merk, log.employee_no, log.nama_karyawan || '', log.waktu_absen, log.status_absen || 'Check-In', log.verify_mode || 'Fingerprint'],
            function (insErr) {
              if (!insErr && this && this.changes > 0) inserted++;
              resolve();
            }
          );
        });
      }
      db.run("UPDATE attendance_devices SET status_koneksi = 'Online', last_sync_at = CURRENT_TIMESTAMP WHERE id = ?", [id], () => {});
      return res.json({ ok: true, pulled: logs.length, inserted });
    } catch (syncErr) {
      db.run("UPDATE attendance_devices SET status_koneksi = 'Offline' WHERE id = ?", [id], () => {});
      return res.status(502).json({ ok: false, error: syncErr.message });
    }
  });
});

app.post('/api/absensi/push', devicePushLimiter, (req, res) => {
  const expectedKey = process.env.ATTENDANCE_PUSH_KEY || '';
  const providedKey = String(req.headers['x-attendance-key'] || '');
  if (!expectedKey || !providedKey || !safeCompare(providedKey, expectedKey)) {
    return res.status(403).json({ ok: false, error: 'Kunci agen absensi (X-Attendance-Key) tidak valid atau belum dikonfigurasi.' });
  }
  const { device_id, nama_outlet, merk, logs } = req.body || {};
  if (!Array.isArray(logs)) {
    return res.status(400).json({ ok: false, error: 'Payload logs harus berupa array.' });
  }

  let inserted = 0;
  for (const log of logs) {
    if (!log || !log.employee_no || !log.waktu_absen) continue;
    db.run(
      `INSERT OR IGNORE INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        parseInt(device_id, 10) || 0,
        String(nama_outlet || 'Outlet'),
        String(merk || 'ZKTeco'),
        String(log.employee_no),
        String(log.nama_karyawan || ''),
        String(log.waktu_absen),
        String(log.status_absen || 'Check-In'),
        String(log.verify_mode || 'Fingerprint')
      ],
      function (insErr) {
        if (!insErr && this && this.changes > 0) inserted++;
      }
    );
  }
  if (device_id) {
    db.run("UPDATE attendance_devices SET status_koneksi = 'Online', last_sync_at = CURRENT_TIMESTAMP WHERE id = ?", [parseInt(device_id, 10)], () => {});
  }
  return res.json({ ok: true, received: logs.length, inserted });
});

async function insertDeviceLogsBatch(device, logs) {
  let inserted = 0;
  for (const log of (logs || [])) {
    if (!log || !log.employee_no || !log.waktu_absen) continue;
    await new Promise((resolve) => {
      db.run(
        `INSERT OR IGNORE INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          device.id || 0,
          String(device.nama_outlet || 'Outlet'),
          String(device.merk || 'ZKTeco'),
          String(log.employee_no).trim(),
          String(log.nama_karyawan || '').trim(),
          String(log.waktu_absen).trim(),
          String(log.status_absen || 'Check-In'),
          String(log.verify_mode || 'Connector')
        ],
        function (insErr) {
          if (!insErr && this && this.changes > 0) inserted++;
          resolve();
        }
      );
    });
  }
  if (device && device.id) {
    db.run("UPDATE attendance_devices SET status_koneksi = 'Online', last_sync_at = CURRENT_TIMESTAMP WHERE id = ?", [device.id], () => {});
  }
  if (inserted > 0) {
    emitAttendanceChange({ type: 'device_push', outlet: device?.nama_outlet || '', inserted });
  }
  return inserted;
}

// Direct Self-Hosted Connector Push (Outlet Connector Script -> Portal)
app.post('/api/absensi/connector/push', devicePushLimiter, (req, res) => {
  const code = String(req.headers['x-connector-code'] || (req.body && req.body.connector_code) || '').trim();
  const logs = req.body && req.body.logs;
  if (!code) {
    return res.status(401).json({ ok: false, error: 'connector_code wajib dikirim (body atau header X-Connector-Code).' });
  }
  if (!Array.isArray(logs)) {
    return res.status(400).json({ ok: false, error: 'Payload logs harus berupa array.' });
  }
  db.get('SELECT * FROM attendance_devices WHERE connector_code = ?', [code], async (err, device) => {
    if (err) return res.status(500).json({ ok: false, error: 'Terjadi kesalahan pada server.' });
    if (!device) return res.status(403).json({ ok: false, error: 'connector_code tidak terdaftar di Daftar Mesin.' });
    const inserted = await insertDeviceLogsBatch(device, logs);
    return res.json({ ok: true, device: device.nama_alat, outlet: device.nama_outlet, received: logs.length, inserted });
  });
});

// ZKTeco ADMS / iClock Direct Push Listener (Mesin ZKTeco -> Portal)
app.get('/iclock/cdata', (req, res) => {
  const sn = String(req.query.SN || '').trim();
  if (sn) {
    db.run("UPDATE attendance_devices SET status_koneksi = 'Online', last_sync_at = CURRENT_TIMESTAMP WHERE connector_code = ?", [sn], () => {});
  }
  const wantsOptions = String(req.query.options || '').toLowerCase() === 'all' || Boolean(req.query.pushver);
  if (sn && wantsOptions) {
    // ADMS configuration tells ZKTeco terminal to push every tap immediately (Realtime=1) in WIB (TimeZone=7)
    const cfg = [
      `GET OPTION FROM: ${sn}`,
      'ATTLOGStamp=None',
      'OPERLOGStamp=9999',
      'ATTPHOTOStamp=None',
      'ErrorDelay=30',
      'Delay=10',
      'TransTimes=00:00;14:00',
      'TransInterval=1',
      'TransFlag=TransData AttLog\tOpLog\tAttPhoto\tEnrollUser\tChgUser\tEnrollFP\tChgFP\tFACE',
      'TimeZone=7',
      'Realtime=1',
      'Encrypt=0'
    ].join('\n') + '\n';
    return res.type('text/plain').send(cfg);
  }
  res.type('text/plain').send('OK');
});

app.get('/iclock/getrequest', (req, res) => {
  res.type('text/plain').send('OK');
});

app.post('/iclock/cdata', devicePushLimiter, express.text({ type: '*/*', limit: '5mb' }), (req, res) => {
  const sn = String(req.query.SN || '').trim();
  const table = String(req.query.table || 'ATTLOG').toUpperCase();
  if (!sn) return res.status(400).type('text/plain').send('ERROR: Missing SN');

  db.get('SELECT * FROM attendance_devices WHERE connector_code = ?', [sn], async (err, device) => {
    if (err || !device) return res.status(403).type('text/plain').send('ERROR: Unknown SN');
    if (table !== 'ATTLOG') {
      db.run("UPDATE attendance_devices SET status_koneksi = 'Online', last_sync_at = CURRENT_TIMESTAMP WHERE id = ?", [device.id], () => {});
      return res.type('text/plain').send('OK');
    }
    const logs = parseZkAdmsAttLog(typeof req.body === 'string' ? req.body : '');
    const inserted = await insertDeviceLogsBatch(device, logs);
    return res.type('text/plain').send(`OK: ${inserted}`);
  });
});

// Hikvision HTTP Listening / ISAPI Event Direct Push Listener (Mesin Hikvision -> Portal)
function handleHikvisionDirectPush(req, res) {
  const code = String(req.headers['x-connector-code'] || req.params.connectorCode || req.query.connector_code || '').trim();
  if (!code) return res.status(401).json({ ok: false, error: 'connector_code wajib dikirim (header X-Connector-Code).' });

  db.get('SELECT * FROM attendance_devices WHERE connector_code = ?', [code], async (err, device) => {
    if (err) return res.status(500).json({ ok: false, error: 'Terjadi kesalahan pada server.' });
    if (!device) return res.status(403).json({ ok: false, error: 'Mesin Hikvision tidak dikenali (sertakan connector_code).' });
    const logs = parseHikvisionHttpPush(req.body);
    const inserted = await insertDeviceLogsBatch(device, logs);
    return res.json({ ok: true, device: device.nama_alat, received: logs.length, inserted });
  });
}
app.post('/api/absensi/hikvision/push', devicePushLimiter, express.text({ type: '*/*', limit: '5mb' }), handleHikvisionDirectPush);
app.post('/api/absensi/hikvision/push/:connectorCode', devicePushLimiter, express.text({ type: '*/*', limit: '5mb' }), handleHikvisionDirectPush);

let isAttendanceSyncRunning = false;

async function syncAllAttendanceDevices() {
  if (isAttendanceSyncRunning) return { skipped: true, reason: 'already_running' };
  isAttendanceSyncRunning = true;
  let totalPulled = 0;
  let totalInserted = 0;
  let syncedCount = 0;

  try {
    const devices = await new Promise((resolve) => {
      db.all('SELECT * FROM attendance_devices ORDER BY id ASC', [], (err, rows) => resolve(rows || []));
    });

    for (const device of devices) {
      if (!device.ip_address || device.ip_address === 'connector') {
        // Mesin mode Direct Push / Connector menerima data langsung dari outlet (/api/absensi/connector/push, /iclock/cdata, /api/absensi/hikvision/push)
        continue;
      }
      try {
        const logs = await pullDeviceLogs(device);
        totalPulled += logs.length;
        let inserted = 0;
        for (const log of logs) {
          await new Promise((resolve) => {
            db.run(
              `INSERT OR IGNORE INTO attendance_logs (device_id, nama_outlet, merk, employee_no, nama_karyawan, waktu_absen, status_absen, verify_mode)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [device.id, device.nama_outlet, device.merk, log.employee_no, log.nama_karyawan || '', log.waktu_absen, log.status_absen || 'Check-In', log.verify_mode || 'Fingerprint'],
              function (insErr) {
                if (!insErr && this && this.changes > 0) inserted++;
                resolve();
              }
            );
          });
        }
        totalInserted += inserted;
        syncedCount++;
        db.run("UPDATE attendance_devices SET status_koneksi = 'Online', last_sync_at = CURRENT_TIMESTAMP WHERE id = ?", [device.id], () => {});
      } catch (devErr) {
        db.run("UPDATE attendance_devices SET status_koneksi = 'Offline' WHERE id = ?", [device.id], () => {});
      }
    }
    if (devices.length > 0) {
      console.log(`[ATTENDANCE AUTO-SYNC] ${syncedCount}/${devices.length} mesin disinkronkan | ditarik=${totalPulled}, baru=${totalInserted}`);
    }
    return { ok: true, devices: devices.length, syncedCount, totalPulled, totalInserted };
  } finally {
    isAttendanceSyncRunning = false;
  }
}

app.post('/api/absensi/sync-all', requireAttendanceAuth, async (req, res) => {
  try {
    const [directRes, attRes] = await Promise.all([
      syncAllAttendanceDevices(),
      syncAllFromAttendApp({ trigger: 'manual' }).catch((e) => ({ ok: false, error: e?.message }))
    ]);
    const attNew = Number(attRes?.devResult?.logsInserted || 0);
    const attFixed = Number(attRes?.devResult?.logsUpdated || 0);
    const syncedCount = Number(directRes?.syncedCount || 0) + (attRes?.ok ? Number(attRes?.devResult?.devices || 0) : 0);
    const totalInserted = Number(directRes?.totalInserted || 0) + attNew + attFixed;
    return res.json({ ok: true, ...directRes, syncedCount, totalInserted, attendApp: attRes });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'Terjadi kesalahan pada server.' });
  }
});

app.get('/api/absensi/export/excel', requireAttendanceAuth, async (req, res) => {
  try {
    const filters = {
      startDate: req.query.start_date || req.query.startDate || '',
      endDate: req.query.end_date || req.query.endDate || '',
      month: req.query.month || '',
      preset: req.query.preset || '',
      outlet: req.query.outlet || '',
      divisi: req.query.divisi || '',
      employeeId: req.query.employee_id || req.query.employeeId || '',
      merk: req.query.merk || '',
      status: req.query.status || '',
      search: req.query.search || '',
      limit: 15000
    };
    const recapData = getUnifiedAutoAttendanceRecap(filters);
    const permissions = listAttendancePermissions({
      actorUser: req.session.user,
      outlet: filters.outlet,
      divisi: filters.divisi,
      employeeId: filters.employeeId,
      startDate: recapData.startDate,
      endDate: recapData.endDate,
      limit: 500
    });
    const outletSummary = db.sqlite.prepare(
      `SELECT COALESCE(NULLIF(TRIM(l.nama_outlet), ''), d.nama_outlet, '') AS nama_outlet,
              COALESCE(NULLIF(TRIM(MAX(l.merk)), ''), MAX(d.merk), '') AS merk,
              COUNT(*) AS total_tap,
              COUNT(DISTINCT COALESCE('emp:' || l.employee_id, l.nama_outlet || '::' || l.employee_no)) AS total_karyawan,
              SUM(CASE WHEN LOWER(COALESCE(l.status_absen, '')) NOT LIKE '%out%' THEN 1 ELSE 0 END) AS total_checkin,
              SUM(CASE WHEN LOWER(COALESCE(l.status_absen, '')) LIKE '%out%' THEN 1 ELSE 0 END) AS total_checkout,
              MAX(l.waktu_absen) AS tap_terakhir
       FROM attendance_logs l
       LEFT JOIN attendance_devices d ON d.id = l.device_id
       GROUP BY COALESCE(NULLIF(TRIM(l.nama_outlet), ''), d.nama_outlet, '')
       ORDER BY tap_terakhir DESC, nama_outlet ASC`
    ).all();
    const rawLogs = db.sqlite.prepare(
      `SELECT l.*,
              COALESCE(NULLIF(TRIM(l.nama_outlet), ''), d.nama_outlet, '') AS nama_outlet,
              COALESCE(NULLIF(TRIM(l.merk), ''), d.merk, '') AS merk,
              ae.nama_resmi, ae.divisi
       FROM attendance_logs l
       LEFT JOIN attendance_devices d ON d.id = l.device_id
       LEFT JOIN attendance_device_pins adp ON adp.device_id = l.device_id AND adp.device_pin = l.employee_no
       LEFT JOIN attendance_employees ae ON ae.id = COALESCE(l.employee_id, adp.employee_id)
       ORDER BY l.waktu_absen DESC, l.id DESC LIMIT 2000`
    ).all();
    const buf = await buildRecapExcelBuffer({
      recapData,
      permissions,
      outletSummary,
      rawLogs,
      filters
    });
    const dateTag = `${recapData.startDate}_${recapData.endDate}`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Rekap_Absensi_KOV_${dateTag}.xlsx"`);
    res.send(buf);
  } catch (exErr) {
    console.error('[ABSENSI EXCEL EXPORT ERROR]', exErr);
    res.status(500).send('Terjadi kesalahan pada server.');
  }
});

app.listen(PORT, '0.0.0.0', () => {
  // Sinkronisasi otomatis PO ke Rekap IT saat server booting
  autoSyncAllPOsToIT();
  // Auto-sync absensi outlet setiap 1 menit (kecuali mode test)
  if (process.env.NODE_ENV !== 'test') {
    setTimeout(() => { syncAllAttendanceDevices().catch(() => {}); }, 15000);
    setTimeout(() => { syncAllSavedStreamsToGo2rtc().catch(() => {}); }, 5000);
    setInterval(() => { syncAllAttendanceDevices().catch(() => {}); }, 2 * 60 * 1000);
    setInterval(() => { syncAllSavedStreamsToGo2rtc().catch(() => {}); }, 5 * 60 * 1000);
    startAutoSyncLoop(60 * 1000);
    console.log('[ATTENDANCE AUTO-SYNC] Scheduler aktif: menarik data absensi outlet setiap 1 menit.');
  }
  console.log(`==================================================`);
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`HR Candidate Form: http://localhost:${PORT}/`);
  console.log(`HR Admin Dashboard: http://localhost:${PORT}/admin`);
  console.log(`Operasional BA Form: http://localhost:${PORT}/pengajuan-barang`);
  console.log(`Operasional Surat Tugas Form: http://localhost:${PORT}/surat-tugas`);
  console.log(`Operasional Dashboard: http://localhost:${PORT}/admin/operasional`);
  console.log(`Surat Tugas Dashboard: http://localhost:${PORT}/admin/operasional/surat-tugas`);
  console.log(`Rekap Pembelanjaan IT (Khusus 1 Akun IT): http://localhost:${PORT}/admin/it`);
  console.log(`Admin Login: http://localhost:${PORT}/admin/login`);
  console.log(`User Management (Super Admin): http://localhost:${PORT}/admin/users`);
  console.log(`==================================================`);
});
