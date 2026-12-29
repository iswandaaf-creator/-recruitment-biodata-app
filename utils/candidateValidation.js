/**
 * Candidate submission validator for /api/submit
 */
function normalizePhone(raw) {
  return String(raw || '').trim().replace(/[\s\-().]/g, '');
}

function validateCandidateSubmission(body = {}) {
  const errors = [];
  const nama = String(body.nama_lengkap || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const nik = String(body.nomor_ktp || '').trim().replace(/\s+/g, '');
  const hp = normalizePhone(body.no_hp);

  if (nama.length < 2) {
    errors.push('Nama lengkap wajib diisi (minimal 2 karakter).');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    errors.push('Format email tidak valid.');
  }
  if (!/^\d{16}$/.test(nik)) {
    errors.push('Nomor KTP (NIK) wajib 16 digit angka.');
  }
  if (!/^(\+?62|0)8\d{7,12}$/.test(hp)) {
    errors.push('Nomor HP wajib berupa nomor Indonesia yang valid (contoh: 081234567890).');
  }

  return {
    valid: errors.length === 0,
    errors,
    normalized: {
      nama_lengkap: nama,
      email,
      nomor_ktp: nik,
      no_hp: hp
    }
  };
}

module.exports = {
  normalizePhone,
  validateCandidateSubmission
};
