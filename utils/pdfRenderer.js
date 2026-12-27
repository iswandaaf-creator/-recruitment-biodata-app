/**
 * Shared Puppeteer PDF renderer & KOV logo encoder.
 * Lazy-requires puppeteer and limits concurrent Chromium instances to avoid OOM.
 */
const fs = require('fs');
const path = require('path');

const MAX_CONCURRENT_PDF = 2;
let activeRenders = 0;
const waitQueue = [];

function acquireSlot() {
  if (activeRenders < MAX_CONCURRENT_PDF) {
    activeRenders++;
    return Promise.resolve();
  }
  return new Promise((resolve) => waitQueue.push(resolve));
}

function releaseSlot() {
  activeRenders = Math.max(0, activeRenders - 1);
  if (waitQueue.length > 0) {
    activeRenders++;
    const next = waitQueue.shift();
    next();
  }
}

function readKovLogoBase64(customLogoPath = null) {
  const logoPath = customLogoPath || path.join(__dirname, '..', 'public', 'logo_kov_2.jpg');
  const fallbackLogo = path.join(__dirname, '..', 'public', 'logo_kov_hijau.png');
  const targetLogo = fs.existsSync(logoPath) ? logoPath : fallbackLogo;
  if (!fs.existsSync(targetLogo)) return '';
  const ext = path.extname(targetLogo).toLowerCase();
  const mime = ext === '.png'
    ? 'image/png'
    : (ext === '.webp' ? 'image/webp' : (ext === '.svg' ? 'image/svg+xml' : 'image/jpeg'));
  return `data:${mime};base64,` + fs.readFileSync(targetLogo).toString('base64');
}

function resolveExecutablePath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  if (process.platform === 'win32') {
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
      if (p && fs.existsSync(p)) return p;
    }
  } else if (fs.existsSync('/usr/bin/chromium')) {
    return '/usr/bin/chromium';
  } else if (fs.existsSync('/usr/bin/chromium-browser')) {
    return '/usr/bin/chromium-browser';
  }
  return null;
}

async function renderHtmlToPdf(html, pdfOptions = {}) {
  const puppeteer = require('puppeteer');
  await acquireSlot();

  let browser;
  try {
    const launchOptions = {
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    };
    const execPath = resolveExecutablePath();
    if (execPath) launchOptions.executablePath = execPath;

    try {
      browser = await puppeteer.launch(launchOptions);
    } catch (err) {
      delete launchOptions.executablePath;
      browser = await puppeteer.launch(launchOptions);
    }

    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle0' });

    return await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: {
        top: '10mm',
        bottom: '10mm',
        left: '12mm',
        right: '12mm'
      },
      ...pdfOptions
    });
  } finally {
    if (browser) {
      try { await browser.close(); } catch (e) {}
    }
    releaseSlot();
  }
}

module.exports = {
  readKovLogoBase64,
  resolveExecutablePath,
  renderHtmlToPdf
};
