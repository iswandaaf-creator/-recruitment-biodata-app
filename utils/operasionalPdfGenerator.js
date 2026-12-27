const ejs = require('ejs');
const path = require('path');

const { formatDate, formatDateTime } = require('./dateFormatter');
const { isSafeImg, safeHttpUrl } = require('./securityHelpers');
const { readKovLogoBase64, renderHtmlToPdf } = require('./pdfRenderer');

async function generateOperasionalPDF(baData) {
  const templatePath = path.join(__dirname, '..', 'views', 'operasional_ba_pdf.ejs');
  const logoBase64 = readKovLogoBase64();
  const html = await ejs.renderFile(templatePath, { ba: baData, logoBase64, formatDate, formatDateTime, isSafeImg, safeHttpUrl });
  return renderHtmlToPdf(html);
}

module.exports = { generateOperasionalPDF };
