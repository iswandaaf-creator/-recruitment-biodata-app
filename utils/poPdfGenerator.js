const ejs = require('ejs');
const path = require('path');
const fs = require('fs');
const db = require('../db');

const { formatDate, formatDateTime } = require('./dateFormatter');
const { safeJsonParse, isSafeImg, safeHttpUrl } = require('./securityHelpers');
const { readKovLogoBase64, renderHtmlToPdf } = require('./pdfRenderer');

async function generatePOPDF(poData) {
  const templatePath = path.join(__dirname, '..', 'views', 'po_pdf_template.ejs');

  // Look up master company info matching unit_kerja if exists
  let companyInfo = null;
  if (poData.unit_kerja) {
    try {
      companyInfo = await new Promise((resolve) => {
        db.get('SELECT * FROM companies WHERE LOWER(nama_perusahaan) = LOWER(?) OR LOWER(nama_outlet) = LOWER(?)', 
          [poData.unit_kerja.trim(), poData.unit_kerja.trim()], 
          (err, row) => resolve(row || null)
        );
      });
    } catch (e) {
      companyInfo = null;
    }
  }

  // Read KOV Logo as Base64 (prefer company custom logo if exists)
  let customLogoPath = null;
  if (companyInfo && companyInfo.logo_url) {
    const publicDir = path.resolve(__dirname, '..', 'public');
    const candidatePath = path.resolve(publicDir, String(companyInfo.logo_url).replace(/^\/+/, ''));
    if (candidatePath.startsWith(publicDir + path.sep) && fs.existsSync(candidatePath)) {
      customLogoPath = candidatePath;
    }
  }

  const logoBase64 = readKovLogoBase64(customLogoPath);

  // Parse items JSON safely if passed as string
  const po = {
    ...poData,
    company_addr: companyInfo ? (companyInfo.alamat + (companyInfo.telepon ? ` | Telp: ${companyInfo.telepon}` : '')) : null,
    items: safeJsonParse(poData.items_json, [])
  };

  const html = await ejs.renderFile(templatePath, { po, logoBase64, formatDate, formatDateTime, isSafeImg, safeHttpUrl });
  return renderHtmlToPdf(html);
}

module.exports = { generatePOPDF };
