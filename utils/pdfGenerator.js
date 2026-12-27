const ejs = require('ejs');
const path = require('path');

const { formatDate, formatDateTime } = require('./dateFormatter');
const { safeJsonParse, isSafeImg, safeHttpUrl } = require('./securityHelpers');
const { readKovLogoBase64, renderHtmlToPdf } = require('./pdfRenderer');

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

  const logoBase64 = readKovLogoBase64();
  const html = await ejs.renderFile(templatePath, { candidate, logoBase64, formatDate, formatDateTime, isSafeImg, safeHttpUrl });
  return renderHtmlToPdf(html);
}

module.exports = { generatePDF };
