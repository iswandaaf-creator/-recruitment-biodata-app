const puppeteer = require('puppeteer');
const ejs = require('ejs');
const path = require('path');
const fs = require('fs');

const { formatDate, formatDateTime } = require('./dateFormatter');
const { safeJsonParse, isSafeImg, safeHttpUrl } = require('./securityHelpers');

async function generatePDF(candidateData) {
  const templatePath = path.join(__dirname, '..', 'views', 'pdf_template.ejs');
  
  // Parse JSON fields safely
  const candidate = {
    ...candidateData,
    keluarga_kandung: safeJsonParse(candidateData.keluarga_kandung, {}),
    keluarga_menikah: safeJsonParse(candidateData.keluarga_menikah, {}),
    pendidikan_formal: safeJsonParse(candidateData.pendidikan_formal, {}),
    pendidikan_non_formal: safeJsonParse(candidateData.pendidikan_non_formal, []),
    referensi: safeJsonParse(candidateData.referensi, []),
    riwayat_pekerjaan: safeJsonParse(candidateData.riwayat_pekerjaan, []),
    social_media: safeJsonParse(candidateData.social_media, {}),
    catatan_wawancara_1: safeJsonParse(candidateData.catatan_wawancara_1, {}),
    catatan_wawancara_2: safeJsonParse(candidateData.catatan_wawancara_2, {}),
    catatan_wawancara_3: safeJsonParse(candidateData.catatan_wawancara_3, {})
  };

  // Read KOV Logo as Base64
  let logoBase64 = '';
  const logoPath = path.join(__dirname, '..', 'public', 'logo_kov_2.jpg');
  const fallbackLogo = path.join(__dirname, '..', 'public', 'logo_kov_hijau.png');
  const targetLogo = fs.existsSync(logoPath) ? logoPath : fallbackLogo;
  if (fs.existsSync(targetLogo)) {
    const mime = targetLogo.endsWith('.png') ? 'image/png' : 'image/jpeg';
    logoBase64 = `data:${mime};base64,` + fs.readFileSync(targetLogo).toString('base64');
  }

  const html = await ejs.renderFile(templatePath, { candidate, logoBase64, formatDate, formatDateTime, isSafeImg, safeHttpUrl });

  let launchOptions = {
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  };

  // Check for environment variable, Linux Chromium, or Windows Edge/Chrome
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    launchOptions.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  } else if (process.platform === 'win32') {
    const possiblePaths = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Users\\ACER\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Users\\ACER\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
    ];
    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        launchOptions.executablePath = p;
        break;
      }
    }
  } else if (fs.existsSync('/usr/bin/chromium')) {
    launchOptions.executablePath = '/usr/bin/chromium';
  } else if (fs.existsSync('/usr/bin/chromium-browser')) {
    launchOptions.executablePath = '/usr/bin/chromium-browser';
  }

  let browser;
  try {
    browser = await puppeteer.launch(launchOptions);
  } catch (err) {
    delete launchOptions.executablePath;
    browser = await puppeteer.launch(launchOptions);
  }

  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle0' });

    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: {
        top: '10mm',
        bottom: '10mm',
        left: '12mm',
        right: '12mm'
      }
    });

    return pdfBuffer;
  } finally {
    if (browser) await browser.close();
  }
}

module.exports = { generatePDF };
