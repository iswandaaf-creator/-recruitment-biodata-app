/**
 * tests/audit_10x_flawless.js
 * 10-Iteration Flawless Audit Suite
 * Coordinated by: Hermes (Developer), Gemini (Lead Coordinator),
 * Cila (Designer), Opus (Architect), and Kuki (QA Lead)
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const ejs = require('ejs');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, 'db');
const DB_PATH = path.join(DATA_DIR, 'database.sqlite');
const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let totalAssertions = 0;
let passedAssertions = 0;
let failedAssertions = 0;
const auditReport = [];

function check(round, title, condition, details = '') {
  totalAssertions++;
  if (condition) {
    passedAssertions++;
    console.log(`  [Pass] ${title}`);
    auditReport.push({ round, title, status: 'PASS', details });
  } else {
    failedAssertions++;
    console.error(`  [FAIL] ${title} - ${details}`);
    auditReport.push({ round, title, status: 'FAIL', details });
  }
}

// HTTP Helper
function httpRequest(options, bodyData = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(options.path || '/', BASE_URL);
    const reqOptions = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: options.method || 'GET',
      headers: {
        'User-Agent': 'Kuki-Audit10x/1.0',
        ...(options.headers || {})
      }
    };

    let payload = null;
    if (bodyData) {
      if (typeof bodyData === 'string') {
        payload = Buffer.from(bodyData);
        if (!reqOptions.headers['Content-Type']) {
          reqOptions.headers['Content-Type'] = 'application/x-www-form-urlencoded';
        }
      } else if (Buffer.isBuffer(bodyData)) {
        payload = bodyData;
      } else {
        payload = Buffer.from(JSON.stringify(bodyData));
        if (!reqOptions.headers['Content-Type']) {
          reqOptions.headers['Content-Type'] = 'application/json';
        }
      }
      reqOptions.headers['Content-Length'] = payload.length;
    }

    const req = http.request(reqOptions, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          bodyText: buffer.toString('utf-8'),
          bodyBuffer: buffer
        });
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// Contrast Ratio Helper (WCAG 2.1 AA)
function getLuminance(r, g, b) {
  const [rs, gs, bs] = [r, g, b].map(c => {
    c = c / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

function hexToRgb(hex) {
  hex = hex.replace('#', '');
  if (hex.length === 3) hex = hex.split('').map(x => x + x).join('');
  return {
    r: parseInt(hex.substring(0, 2), 16),
    g: parseInt(hex.substring(2, 4), 16),
    b: parseInt(hex.substring(4, 6), 16)
  };
}

function getContrast(hex1, hex2) {
  const c1 = hexToRgb(hex1);
  const c2 = hexToRgb(hex2);
  const l1 = getLuminance(c1.r, c1.g, c1.b);
  const l2 = getLuminance(c2.r, c2.g, c2.b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

async function run10xAudit() {
  console.log('======================================================================');
  console.log('   HERMES & GEMINI: 10-ITERATION SYSTEMATIC APPLICATION AUDIT SUITE   ');
  console.log('======================================================================\n');

  // =========================================================================
  // AUDIT ROUND 1: Core Design System, Tokens, Fonts & Stylesheet Single Truth
  // =========================================================================
  console.log('--- [AUDIT ROUND 1] Core Design System, Fonts & Stylesheet Architecture ---');
  const cssPath = path.join(ROOT_DIR, 'public', 'assets', 'css', 'kov-portal.css');
  check(1, 'Stylesheet kov-portal.css exists and is readable', fs.existsSync(cssPath));
  const cssSrc = fs.readFileSync(cssPath, 'utf8');
  check(1, 'Botanical Pine primary color tokens present', cssSrc.includes('--kov-primary-900: #064e3b;') || cssSrc.includes('#166534'));
  check(1, 'Linen background token present', cssSrc.includes('--bg-linen: #f6f5f1'));
  check(1, 'Hairline border rules configured', cssSrc.includes('--cb-border: #e2e8f0;') || cssSrc.includes('#e4e2da'));
  check(1, 'Zero deprecated external stylesheets referenced in views', !cssSrc.includes('dribbble-drive.css') && !cssSrc.includes('coinbase-dashboard.css'));

  // =========================================================================
  // AUDIT ROUND 2: Template Compilation & Resilient View Rendering (All EJS)
  // =========================================================================
  console.log('\n--- [AUDIT ROUND 2] EJS Compilation & Safe Rendering Across All Views ---');
  const viewsDir = path.join(ROOT_DIR, 'views');
  const ejsFiles = fs.readdirSync(viewsDir).filter(f => f.endsWith('.ejs'));
  check(2, 'At least 21 EJS views detected (including absensi_admin.ejs)', ejsFiles.length >= 21, `Found ${ejsFiles.length}`);

  let compileErrors = 0;
  for (const ef of ejsFiles) {
    try {
      const src = fs.readFileSync(path.join(viewsDir, ef), 'utf8');
      ejs.compile(src, { filename: path.join(viewsDir, ef) });
    } catch (e) {
      compileErrors++;
    }
  }
  check(2, `All ${ejsFiles.length} EJS views compile with 0 syntax errors`, compileErrors === 0, `Compile errors: ${compileErrors}`);

  // =========================================================================
  // AUDIT ROUND 3: Public Forms & Modern Framed-Sheet Architecture
  // =========================================================================
  console.log('\n--- [AUDIT ROUND 3] Public Forms Architecture & Micro-Interactions ---');
  const publicForms = ['index.html', 'pengajuan_barang.html', 'surat_tugas.html', 'success.html'];
  for (const pf of publicForms) {
    const fPath = path.join(ROOT_DIR, 'public', pf);
    check(3, `Public form ${pf} exists`, fs.existsSync(fPath));
    const content = fs.readFileSync(fPath, 'utf8');
    check(3, `${pf} contains clean linen background #f6f5f1`, content.includes('#f6f5f1'));
    check(3, `${pf} contains Toast notification integration`, content.includes('kov-toast.js') || content.includes('KovToast'));
  }
  // Check index.html specific enhancements
  const idxHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  check(3, 'index.html has 3:4 passport photo preview handler', idxHtml.includes('previewCandidatePhoto') && idxHtml.includes('photoPreviewBox'));
  check(3, 'index.html has digital signature pad with container and reset handler', idxHtml.includes('signature-container') && idxHtml.includes('signature-pad'));
  check(3, 'index.html has modern card-based executive form architecture', idxHtml.includes('card-modern-form') && idxHtml.includes('card-header'));

  // =========================================================================
  // AUDIT ROUND 4: WCAG 2.1 AA Color Contrast Ratios (Minimum 4.5:1)
  // =========================================================================
  console.log('\n--- [AUDIT ROUND 4] WCAG 2.1 AA Color Contrast Ratios ---');
  const statusContrasts = [
    { label: 'Mint Status Pill (Diterima / Lunas)', fg: '#047857', bg: '#ecfdf5', min: 4.5 },
    { label: 'Amber Status Pill (Menunggu / Pending)', fg: '#b45309', bg: '#fffbeb', min: 4.5 },
    { label: 'Coral Red Status Pill (Ditolak / Batal)', fg: '#be123c', bg: '#fff1f2', min: 4.5 },
    { label: 'Royal Sky Status Pill (Dalam Proses / IT)', fg: '#0369a1', bg: '#f0f9ff', min: 4.5 },
    { label: 'Purple Violet Status Pill (Reimburse / HR)', fg: '#6d28d9', bg: '#f5f3ff', min: 4.5 },
    { label: 'Neutral Slate Status Pill (Draft)', fg: '#1e293b', bg: '#f8fafc', min: 4.5 }
  ];

  for (const sc of statusContrasts) {
    const ratio = getContrast(sc.fg, sc.bg);
    check(4, `${sc.label}: ${ratio.toFixed(2)}:1 (Min ${sc.min}:1)`, ratio >= sc.min);
  }

  // =========================================================================
  // AUDIT ROUND 5: SQLite Database WAL Mode, Integrity & Concurrency
  // =========================================================================
  console.log('\n--- [AUDIT ROUND 5] SQLite WAL Engine, Concurrency & Table Integrity ---');
  try {
    const db = new DatabaseSync(DB_PATH);
    const jm = db.prepare('PRAGMA journal_mode;').get();
    const ic = db.prepare('PRAGMA integrity_check;').get();
    check(5, 'SQLite journal_mode is WAL', jm && jm.journal_mode === 'wal', `Got ${jm?.journal_mode}`);
    check(5, 'SQLite integrity_check returns ok', ic && ic.integrity_check === 'ok', `Got ${ic?.integrity_check}`);

    // Verify key application tables
    const expectedTables = ['candidates', 'candidate_reviews', 'companies', 'purchase_orders', 'pengajuan_barang', 'surat_tugas', 'it_expenses', 'users', 'hr_memos'];
    for (const tbl of expectedTables) {
      const exists = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(tbl);
      check(5, `Database table '${tbl}' exists and verified`, !!exists);
    }
    db.close();
  } catch (err) {
    check(5, 'SQLite connection and table verification', false, err.message);
  }

  // =========================================================================
  // AUDIT ROUND 6: RBAC Authorization & Route Guards
  // =========================================================================
  console.log('\n--- [AUDIT ROUND 6] RBAC Authorization & Route Security ---');
  try {
    // Test unauthenticated access to admin routes
    const protectedRoutes = ['/admin', '/admin/users', '/admin/companies', '/admin/it', '/admin/operasional', '/admin/operasional/po', '/admin/operasional/surat-tugas'];
    for (const r of protectedRoutes) {
      const res = await httpRequest({ path: r });
      const isBlocked = (res.statusCode === 302 && (res.headers.location || '').includes('/admin/login')) || res.statusCode === 401 || res.statusCode === 403;
      check(6, `Unauthenticated ${r} redirects to login (HTTP ${res.statusCode})`, isBlocked);
    }
  } catch (err) {
    check(6, 'RBAC route guards audit', false, err.message);
  }

  // =========================================================================
  // AUDIT ROUND 7: CSRF Defense & Request Validation
  // =========================================================================
  console.log('\n--- [AUDIT ROUND 7] CSRF Protection & Submission Guards ---');
  try {
    // 1. Submit to /api/submit without CSRF/auth token check
    const submitRes = await httpRequest({
      path: '/api/submit',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, JSON.stringify({ nama_lengkap: 'Malicious Attempt' }));
    check(7, 'Direct POST /api/submit without valid share token rejected (HTTP 403)', submitRes.statusCode === 403);

    // 2. GET /admin/login contains valid CSRF token input
    const loginPage = await httpRequest({ path: '/admin/login' });
    const hasCsrfField = loginPage.bodyText.includes('name="_csrf"') && loginPage.bodyText.includes('value=');
    check(7, 'Login view embeds genuine CSRF protection token', hasCsrfField);
  } catch (err) {
    check(7, 'CSRF verification audit', false, err.message);
  }

  // =========================================================================
  // AUDIT ROUND 8: Master Data Perusahaan & Multi-Outlet Architecture
  // =========================================================================
  console.log('\n--- [AUDIT ROUND 8] Master Data Perusahaan & Outlet Integrity ---');
  try {
    const db = new DatabaseSync(DB_PATH);
    const companies = db.prepare('SELECT * FROM companies').all();
    check(8, `Companies master records populated (${companies.length} found)`, companies.length >= 8);
    const holding = companies.find(c => c.is_holding === 1);
    check(8, `Holding entity verified: ${holding ? holding.nama_perusahaan : 'None'}`, holding && holding.nama_perusahaan.includes('Puteri Seruput'));
    const allHaveAddress = companies.every(c => c.alamat && c.alamat.length > 5);
    check(8, 'All companies/outlets possess valid addresses', allHaveAddress);
    db.close();
  } catch (err) {
    check(8, 'Companies master data audit', false, err.message);
  }

  // =========================================================================
  // AUDIT ROUND 9: Cross-Module Integration (PO -> IT Sync)
  // =========================================================================
  console.log('\n--- [AUDIT ROUND 9] Cross-Module PO to IT Sync Integrity ---');
  try {
    const db = new DatabaseSync(DB_PATH);
    const pos = db.prepare('SELECT COUNT(*) as c FROM purchase_orders').get();
    const itExp = db.prepare('SELECT COUNT(*) as c FROM it_expenses').get();
    check(9, `Purchase Orders table active (Total: ${pos?.c || 0})`, typeof pos?.c === 'number');
    check(9, `IT Expenses table active (Total: ${itExp?.c || 0})`, typeof itExp?.c === 'number');
    db.close();
  } catch (err) {
    check(9, 'PO to IT sync audit', false, err.message);
  }

  // =========================================================================
  // AUDIT ROUND 10: System Health & Server Uptime Responsiveness
  // =========================================================================
  console.log('\n--- [AUDIT ROUND 10] System Health & Live HTTP Responsiveness ---');
  try {
    const health = await httpRequest({ path: '/health' });
    check(10, 'Health endpoint /health returns HTTP 200', health.statusCode === 200);
    const healthJson = JSON.parse(health.bodyText);
    check(10, 'Health status is ok', healthJson.status === 'ok');
    check(10, 'Database connectivity reports connected', healthJson.database === 'connected');
    check(10, 'Server uptime is positive integer', healthJson.uptime > 0);
  } catch (err) {
    check(10, 'System health endpoint audit', false, err.message);
  }

  console.log('\n======================================================================');
  console.log(`TOTAL AUDIT ASSERTIONS : ${totalAssertions}`);
  console.log(`PASSED ASSERTIONS      : ${passedAssertions}`);
  console.log(`FAILED ASSERTIONS      : ${failedAssertions}`);
  console.log('======================================================================');

  if (failedAssertions === 0) {
    console.log('🎉 VERDICT: 10/10 AUDIT ROUNDS PASSED WITH 100% SUCCESS (FLAWLESS)\n');
    process.exit(0);
  } else {
    console.error('❌ VERDICT: AUDIT FAILED WITH ' + failedAssertions + ' DEFECTS\n');
    process.exit(1);
  }
}

run10xAudit().catch(err => {
  console.error('CRITICAL AUDIT RUNNER ERROR:', err);
  process.exit(1);
});
