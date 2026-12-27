const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');
const http = require('http');
const ejs = require('ejs');
const os = require('os');
const { resolveBrowserExecutable } = require('./test_helper');

// Mock Data for Reviewer Dashboard Verification
const mockCandidates = [
  {
    id: 1,
    nama_lengkap: 'Budi Santoso',
    no_hp: '081234567890',
    kota_domisili: 'Pekalongan',
    divisi: 'Barista',
    posisi_dilamar: 'Head Barista',
    created_at: '2026-10-25T08:00:00.000Z',
    foto_kandidat: null,
    review_count: 2,
    latest_rekomendasi: 'Direkomendasikan Lolos',
    latest_catatan: 'Skill latte art sangat baik, pengalaman 3 tahun.',
    latest_reviewer_name: 'Bpk. Hendra (SPV Barista)',
    latest_review_date: '2026-10-25T09:30:00.000Z',
    kesimpulan_status: 'Diterima'
  },
  {
    id: 2,
    nama_lengkap: 'Siti Aminah',
    no_hp: '081987654321',
    kota_domisili: 'Batang',
    divisi: 'Barista',
    posisi_dilamar: 'Junior Barista',
    created_at: '2026-10-25T08:30:00.000Z',
    foto_kandidat: null,
    review_count: 0,
    latest_rekomendasi: null,
    latest_catatan: null,
    latest_reviewer_name: null,
    latest_review_date: null,
    kesimpulan_status: 'Belum Diproses'
  },
  {
    id: 3,
    nama_lengkap: 'Rian Firmansyah',
    no_hp: '085711223344',
    kota_domisili: 'Semarang',
    divisi: 'Operasional',
    posisi_dilamar: 'Staff Outlet',
    created_at: '2026-10-24T14:00:00.000Z',
    foto_kandidat: null,
    review_count: 1,
    latest_rekomendasi: 'Dipertimbangkan',
    latest_catatan: 'Karakter ramah, perlu cek kesiapan shift malam.',
    latest_reviewer_name: 'Ibu Ratna (Ops Lead)',
    latest_review_date: '2026-10-25T07:15:00.000Z',
    kesimpulan_status: 'Dipertimbangkan'
  },
  {
    id: 4,
    nama_lengkap: 'Ahmad Fauzi',
    no_hp: '081399887766',
    kota_domisili: 'Pemalang',
    divisi: 'Kitchen',
    posisi_dilamar: 'Cook & Pastry',
    created_at: '2026-10-23T11:20:00.000Z',
    foto_kandidat: null,
    review_count: 0,
    latest_rekomendasi: null,
    latest_catatan: null,
    latest_reviewer_name: null,
    latest_review_date: null,
    kesimpulan_status: 'Belum Diproses'
  }
];

const mockUser = {
  id: 4,
  username: 'reviewer_lead',
  nama: 'Hendra Reviewer Lead',
  role: 'Reviewer USER',
  reviewer_divisions: 'Barista, Operasional, Kitchen'
};

function formatDate(dateVal, includeTime = false) {
  if (!dateVal) return '-';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return dateVal;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  if (!includeTime) return `${day}/${month}/${year}`;
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} ${hours}:${minutes}`;
}

async function runReviewerAudit() {
  console.log('===============================================================');
  console.log('  KUKI & CILA EMPIRICAL AUDIT: REVIEWER FRAMED-SHEET UI        ');
  console.log('===============================================================\n');

  const viewsDir = path.join(__dirname, '..', 'views');
  const publicDir = path.join(__dirname, '..', 'public');
  const templatePath = path.join(viewsDir, 'reviewer_dashboard.ejs');

  // Verify EJS template compiles
  let renderedHtml = '';
  try {
    const tpl = fs.readFileSync(templatePath, 'utf8');
    renderedHtml = ejs.render(tpl, {
      candidates: mockCandidates,
      user: mockUser,
      allowedDivisions: ['Barista', 'Operasional', 'Kitchen'],
      success: null,
      error: null,
      formatDate,
      filename: templatePath
    });
    console.log(`✅ PASS 1: EJS View compiles and renders without errors (${renderedHtml.length} bytes)`);
  } catch (err) {
    console.error('❌ FAIL 1: EJS template rendering failed:', err);
    process.exit(1);
  }

  // Create local HTTP server on port 3096
  const server = http.createServer((req, res) => {
    try {
      const parsedUrl = new URL(req.url, 'http://localhost:3096');
      const pathname = parsedUrl.pathname;

      if (pathname === '/api/hr/memos') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, memos: [] }));
      }
      if (pathname === '/reviewer' || pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(renderedHtml);
      }

      const filePath = path.join(publicDir, pathname);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        const contentTypes = {
          '.css': 'text/css',
          '.js': 'application/javascript',
          '.jpg': 'image/jpeg',
          '.png': 'image/png',
          '.svg': 'image/svg+xml'
        };
        res.writeHead(200, { 'Content-Type': contentTypes[ext] || 'application/octet-stream' });
        return res.end(fs.readFileSync(filePath));
      }

      res.writeHead(404);
      res.end('Not Found');
    } catch (err) {
      res.writeHead(500);
      res.end(err.stack);
    }
  });

  await new Promise(r => server.listen(3096, r));
  console.log('✅ PASS 2: Local HTTP Mock Server running on http://localhost:3096\n');

  let browser;
  let testCount = 0;
  let passCount = 0;

  function report(name, condition, details = '') {
    testCount++;
    if (condition) {
      passCount++;
      console.log(`  ✅ [PASS] ${name} ${details ? '(' + details + ')' : ''}`);
    } else {
      console.error(`  ❌ [FAIL] ${name} ${details ? ': ' + details : ''}`);
    }
  }

  try {
    const tempUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kov-rev-' + Date.now() + '-'));

    const executablePath = resolveBrowserExecutable();
    browser = await puppeteer.launch({
      headless: 'new',
      userDataDir: tempUserDataDir,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto('http://localhost:3096/reviewer', { waitUntil: 'domcontentloaded' });

    console.log('--- 1. VERIFIKASI STRUKTUR & TATA LETAK 3-KOLOM FRAMED-SHEET ---');
    const shell = await page.$('.dd-layout-root');
    report('App Shell 3-Kolom hadir', !!shell);

    const sidebar = await page.$('.dd-sidebar');
    report('Sidebar Pebble-Sage hadir', !!sidebar);

    const mainCanvas = await page.$('.dd-main-canvas');
    report('Main Center Canvas hadir', !!mainCanvas);

    const rightPanel = await page.$('.dd-right-panel');
    report('Right Utility Panel hadir', !!rightPanel);

    console.log('\n--- 2. VERIFIKASI TOPBAR & EDITORIAL HEADER ---');
    const searchInput = await page.$('.atelier-search-box');
    const searchBox = searchInput ? await searchInput.boundingBox() : null;
    report('Kotak pencarian topbar hadir & terukur rapi', !!searchBox && searchBox.height >= 30 && searchBox.height <= 48, searchBox ? `Tinggi: ${Math.round(searchBox.height)}px` : 'not found');

    const viewToggle = await page.$('.dd-view-toggle');
    report('View toggle switch dummy tidak ada', !viewToggle);

    const topbar = await page.$('.atelier-topbar');
    const topbarBox = topbar ? await topbar.boundingBox() : null;
    report('Topbar hadir dengan tinggi proporsional', !!topbarBox && topbarBox.height >= 44 && topbarBox.height <= 72, topbarBox ? `Tinggi: ${topbarBox.height}px` : 'not found');

    console.log('\n--- 3. VERIFIKASI HEADER EVALUASI & RINGKASAN TONAL ---');
    const headerTitle = await page.$eval('h1', el => el.textContent.trim());
    report('Judul Antrean Evaluasi Divisi tampil', headerTitle.includes('Antrean Evaluasi Divisi'), `Judul: ${headerTitle}`);

    const rolePillText = await page.$eval('.atelier-topbar .status-pill', el => el.textContent.trim());
    report('Divisi penugasan reviewer tampil di Topbar', rolePillText.includes('Barista') && rolePillText.includes('Operasional') && rolePillText.includes('Kitchen'), `Pill: ${rolePillText}`);

    const tonalCards = await page.$$('.tonal-pill-card');
    report('3 Kartu Ringkasan Tonal (Antrean, Sudah Direview, Proteksi Data) hadir', tonalCards.length === 3, `${tonalCards.length} kartu terdeteksi`);

    console.log('\n--- 4. VERIFIKASI FILTER DIVISI REVIEWER ---');
    const divOptions = await page.$$('#divisiSelectReviewer option');
    report('Dropdown Filter Divisi Reviewer terpasang', divOptions.length >= 4, `${divOptions.length} opsi terdeteksi`);

    // Filter Barista
    await page.select('#divisiSelectReviewer', 'barista');
    await new Promise(r => setTimeout(r, 100));
    const baristaVisibleCount = await page.$$eval('#candidateTableBody .candidate-row', items => items.filter(i => i.style.display !== 'none').length);
    report('Filter Divisi Barista menyaring 2 kandidat Barista', baristaVisibleCount === 2, `Tampil: ${baristaVisibleCount}`);

    // Reset ke Semua Divisi
    await page.select('#divisiSelectReviewer', 'all');
    await new Promise(r => setTimeout(r, 100));
    const allVisibleCount = await page.$$eval('#candidateTableBody .candidate-row', items => items.filter(i => i.style.display !== 'none').length);
    report('Reset Filter Divisi mengembalikan seluruh 4 pelamar', allVisibleCount === 4, `Tampil: ${allVisibleCount}`);

    console.log('\n--- 5. VERIFIKASI SEGMENTED FILTER STATUS PILLS ---');
    // Filter Belum Direview
    await page.evaluate(() => document.querySelector('.filter-btn[data-filter="BELUM"]').click());
    await new Promise(r => setTimeout(r, 100));
    const pendingCount = await page.$$eval('#candidateTableBody .candidate-row', items => items.filter(i => i.style.display !== 'none').length);
    report('Filter Pill "Belum Direview" menyaring berkas pending', pendingCount === 2, `Tampil: ${pendingCount}`);

    // Filter Sudah Direview
    await page.evaluate(() => document.querySelector('.filter-btn[data-filter="SUDAH"]').click());
    await new Promise(r => setTimeout(r, 100));
    const reviewedCount = await page.$$eval('#candidateTableBody .candidate-row', items => items.filter(i => i.style.display !== 'none').length);
    report('Filter Pill "Sudah Direview" menyaring berkas yang telah dievaluasi', reviewedCount === 2, `Tampil: ${reviewedCount}`);

    // Reset filter
    await page.evaluate(() => document.querySelector('.filter-btn[data-filter="ALL"]').click());
    await new Promise(r => setTimeout(r, 100));

    console.log('\n--- 6. VERIFIKASI LIVE SEARCH INPUT ---');
    await page.type('#searchInput', 'siti');
    await new Promise(r => setTimeout(r, 100));
    const searchResultCount = await page.$$eval('#candidateTableBody .candidate-row', items => items.filter(i => i.style.display !== 'none').length);
    report('Pencarian "siti" memfilter kandidat Siti Aminah', searchResultCount === 1, `Hasil: ${searchResultCount}`);

    await page.evaluate(() => {
      document.getElementById('searchInput').value = '';
      window.filterTable();
    });
    await new Promise(r => setTimeout(r, 100));

    console.log('\n--- 7. VERIFIKASI PEMBERSIHAN WIDGET STORAGE FAKE ---');
    const fakeChart = await page.$('.dd-storage-chart-card');
    report('Widget Chart Kapasitas fake berhasil dihapus bersih dari Right Panel', !fakeChart);

    console.log('\n--- 8. VERIFIKASI RIGHT UTILITY PANEL WIDGETS ---');
    const calWidget = await page.$('.dd-calendar-widget');
    report('Widget Kalender & Memo hadir di Right Panel', !!calWidget);

    const ID_MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    const now = new Date();
    const expectedCurrMonth = `${ID_MONTHS[now.getMonth()]} ${now.getFullYear()}`;
    const nextD = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const expectedNextMonth = `${ID_MONTHS[nextD.getMonth()]} ${nextD.getFullYear()}`;

    const calDisplay = await page.$eval('#calMonthDisplay', el => el.textContent.trim());
    report('Kalender seleksi hadir di Right Panel', calDisplay.includes(expectedCurrMonth), `Bulan: ${calDisplay} (ekspektasi: ${expectedCurrMonth})`);

    // Click next month
    await page.evaluate(() => window.nextCalPeriod());
    await new Promise(r => setTimeout(r, 100));
    const nextMonth = await page.$eval('#calMonthDisplay', el => el.textContent.trim());
    report('Navigasi bulan kalender interaktif', nextMonth.includes(expectedNextMonth), `Navigasi: ${nextMonth} (ekspektasi: ${expectedNextMonth})`);

    // Switch back to current month
    await page.evaluate(() => window.prevCalPeriod());
    await new Promise(r => setTimeout(r, 100));

    const calDays = await page.$$('.dd-cal-day');
    report('Hari-hari kalender reviewer dirender dinamis (minimal 28 hari)', calDays.length >= 28, `${calDays.length} sel hari terpasang`);

    // Click date 25 Oktober 2026
    await page.evaluate(() => window.selectCalDate('2026-10-25'));
    await new Promise(r => setTimeout(r, 100));
    const filteredReviewerCount = await page.$$eval('#candidateTableBody .candidate-row', items => items.filter(i => i.style.display !== 'none').length);
    report('Klik tanggal di Kalender Seleksi Reviewer menyaring pelamar tanggal tersebut', filteredReviewerCount === 2, `Visible: ${filteredReviewerCount} pelamar (25 Okt)`);

    // Reset date filter
    await page.evaluate(() => window.clearCalDateFilter());
    await new Promise(r => setTimeout(r, 100));
    const restoredReviewerCount = await page.$$eval('#candidateTableBody .candidate-row', items => items.filter(i => i.style.display !== 'none').length);
    report('Hapus filter tanggal mengembalikan seluruh berkas reviewer', restoredReviewerCount === 4, `Visible: ${restoredReviewerCount} pelamar`);

    // Click tonal summary card "Proteksi Data" -> should filter to 'BELUM'
    await page.evaluate(() => document.querySelectorAll('.tonal-pill-card')[2].click());
    await new Promise(r => setTimeout(r, 100));
    const taskFilteredCount = await page.$$eval('#candidateTableBody .candidate-row', items => items.filter(i => i.style.display !== 'none').length);
    report('Klik kartu ringkasan "Proteksi Data" menyaring berkas "Belum Direview"', taskFilteredCount === 2, `Sisa berkas: ${taskFilteredCount}`);

    // Reset filter and scroll to top for screenshot
    await page.evaluate(() => {
      document.querySelector('.filter-btn[data-filter="ALL"]')?.click();
      const canvas = document.querySelector('.dd-main-canvas');
      if (canvas) canvas.scrollTop = 0;
      window.scrollTo(0, 0);
    });
    await new Promise(r => setTimeout(r, 200));

    const screenshotDir = path.join(__dirname, 'screenshots');
    fs.mkdirSync(screenshotDir, { recursive: true });
    const artifactPath = path.join(screenshotDir, 'reviewer_dribbble_proof.png');
    await page.screenshot({ path: artifactPath, fullPage: false });
    console.log(`📸 Visual screenshot captured at: ${artifactPath}`);

  } catch (err) {
    console.error('CRITICAL AUDIT ERROR:', err);
  } finally {
    if (browser) await browser.close();
    server.close();
  }

  console.log('\n===============================================================');
  console.log(`  HASIL AUDIT EMPIRIS REVIEWER: ${passCount} / ${testCount} PENGUJIAN LULUS (${Math.round((passCount/testCount)*100)}%)`);
  console.log('===============================================================');

  if (passCount !== testCount) {
    process.exit(1);
  }
}

runReviewerAudit();
