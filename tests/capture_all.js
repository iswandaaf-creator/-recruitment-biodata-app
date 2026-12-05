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

    // 1. Home
    await page.goto('http://localhost:3000/', { waitUntil: 'networkidle2' });
    await page.screenshot({ path: path.join(outDir, '01_home.png') });
    console.log('01_home captured');

    // 2. Login
    await page.goto('http://localhost:3000/admin/login', { waitUntil: 'networkidle2' });
    await page.screenshot({ path: path.join(outDir, '02_login.png') });
    console.log('02_login captured');

    // Do login
    await page.type('#username', 'admin');
    await page.type('#password', 'admin123');
    await Promise.all([
      page.click('button[type="submit"]'),
      page.waitForNavigation({ waitUntil: 'networkidle2' })
    ]);

    // 3. Admin Dashboard
    await page.screenshot({ path: path.join(outDir, '03_admin.png') });
    console.log('03_admin captured');

    // 4. Companies
    await page.goto('http://localhost:3000/admin/companies', { waitUntil: 'networkidle2' });
    await page.screenshot({ path: path.join(outDir, '04_companies.png') });
    console.log('04_companies captured');

    // 5. IT Admin
    await page.goto('http://localhost:3000/admin/it', { waitUntil: 'networkidle2' });
    await page.screenshot({ path: path.join(outDir, '05_it_admin.png') });
    console.log('05_it_admin captured');

    // 6. Operasional
    await page.goto('http://localhost:3000/admin/operasional', { waitUntil: 'networkidle2' });
    await page.screenshot({ path: path.join(outDir, '06_operasional.png') });
    console.log('06_operasional captured');

    // 7. Users
    await page.goto('http://localhost:3000/admin/users', { waitUntil: 'networkidle2' });
    await page.screenshot({ path: path.join(outDir, '07_users.png') });
    console.log('07_users captured');

  } catch(e) {
    console.error('Puppeteer error:', e);
  } finally {
    if (browser) await browser.close();
  }
})();
