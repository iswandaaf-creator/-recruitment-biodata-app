const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

const outDir = path.join(__dirname, 'screenshots');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

(async () => {
  let browser;
  try {
    browser = await puppeteer.launch({
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    // Login as admin
    await page.goto('http://localhost:3000/admin/login', { waitUntil: 'networkidle2' });
    await page.type('#username', 'admin');
    await page.type('#password', 'admin123');
    await Promise.all([
      page.click('button[type="submit"]'),
      page.waitForNavigation({ waitUntil: 'networkidle2' })
    ]);

    // 8. Reviewer
    await page.goto('http://localhost:3000/reviewer', { waitUntil: 'networkidle2' });
    await page.screenshot({ path: path.join(outDir, '08_reviewer.png') });
    console.log('08_reviewer captured');

    // 9. PO Admin
    await page.goto('http://localhost:3000/admin/operasional/po', { waitUntil: 'networkidle2' });
    await page.screenshot({ path: path.join(outDir, '09_po_admin.png') });
    console.log('09_po_admin captured');

    // 10. Surat Tugas Admin
    await page.goto('http://localhost:3000/admin/operasional/surat-tugas', { waitUntil: 'networkidle2' });
    await page.screenshot({ path: path.join(outDir, '10_surat_tugas.png') });
    console.log('10_surat_tugas captured');

  } catch(e) {
    console.error('Puppeteer error:', e);
  } finally {
    if (browser) await browser.close();
  }
})();
