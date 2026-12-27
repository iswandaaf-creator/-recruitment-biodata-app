const ejs = require('ejs');
const path = require('path');
const fs = require('fs');
const { formatDate, formatDateTime } = require('./dateFormatter');
const { isSafeImg, safeHttpUrl } = require('./securityHelpers');
const { readKovLogoBase64, renderHtmlToPdf } = require('./pdfRenderer');

async function generateSuratTugasPDF(stData) {
  const templatePath = path.join(__dirname, '..', 'views', 'surat_tugas_pdf_template.ejs');
  const logoBase64 = readKovLogoBase64();

  // Parse JSON data safely
  let petugas = [];
  if (typeof stData.petugas_json === 'string' && stData.petugas_json) {
    try { petugas = JSON.parse(stData.petugas_json); } catch (e) { petugas = []; }
  } else if (Array.isArray(stData.petugas)) {
    petugas = stData.petugas;
  }

  let pelaksanaan_tugas = [];
  if (typeof stData.pelaksanaan_tugas_json === 'string' && stData.pelaksanaan_tugas_json) {
    try { pelaksanaan_tugas = JSON.parse(stData.pelaksanaan_tugas_json); } catch (e) { pelaksanaan_tugas = []; }
  } else if (Array.isArray(stData.pelaksanaan_tugas)) {
    pelaksanaan_tugas = stData.pelaksanaan_tugas;
  }

  // Prepare per-person LPJ entries with base64-embedded photo previews for PDF
  const lpjUploadDir = path.join(__dirname, '..', 'public', 'uploads', 'lpj');
  const rawEntries = Array.isArray(stData.lpj_entries) ? stData.lpj_entries : [];
  const lpj_entries = rawEntries.map((entry) => {
    let tugas = [];
    try { tugas = JSON.parse(entry.pelaksanaan_tugas_json || '[]'); } catch (e) { tugas = []; }
    if (!Array.isArray(tugas)) tugas = [];
    let files = [];
    try { files = JSON.parse(entry.bukti_files_json || '[]'); } catch (e) { files = []; }
    if (!Array.isArray(files)) files = [];
    const hydratedFiles = files.map((f) => {
      let dataUri = '';
      if (f && f.filename && ['jpeg', 'png', 'webp'].includes(f.kind)) {
        const fp = path.join(lpjUploadDir, path.basename(String(f.filename)));
        if (fs.existsSync(fp)) {
          const mime = f.kind === 'png' ? 'image/png' : (f.kind === 'webp' ? 'image/webp' : 'image/jpeg');
          dataUri = `data:${mime};base64,` + fs.readFileSync(fp).toString('base64');
        }
      }
      return { ...f, dataUri };
    });
    return { ...entry, pelaksanaan_tugas: tugas, bukti_files: hydratedFiles };
  });

  let signers = [];
  if (typeof stData.signers_json === 'string' && stData.signers_json) {
    try {
      const parsed = JSON.parse(stData.signers_json);
      if (Array.isArray(parsed)) signers = parsed.slice(0, 6);
    } catch (e) { signers = []; }
  } else if (Array.isArray(stData.signers)) {
    signers = stData.signers.slice(0, 6);
  }

  const st = {
    ...stData,
    petugas,
    pelaksanaan_tugas,
    lpj_entries,
    signers
  };

  const html = await ejs.renderFile(templatePath, { st, logoBase64, formatDate, formatDateTime, isSafeImg, safeHttpUrl });
  return renderHtmlToPdf(html, {
    margin: {
      top: '12mm',
      right: '15mm',
      bottom: '12mm',
      left: '15mm'
    }
  });
}

module.exports = { generateSuratTugasPDF };
