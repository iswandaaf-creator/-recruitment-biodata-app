const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { validateCandidateSubmission } = require('./candidateValidation');

describe('candidateValidation', () => {
  it('rejects invalid email, short NIK, and invalid phone from audit findings', () => {
    const res = validateCandidateSubmission({
      nama_lengkap: 'Budi Santoso',
      email: 'bukan-email',
      nomor_ktp: '123',
      no_hp: '123'
    });
    assert.equal(res.valid, false);
    assert.equal(res.errors.length, 3);
  });

  it('accepts valid candidate submission and normalizes phone/email', () => {
    const res = validateCandidateSubmission({
      nama_lengkap: '  Sari Wijaya ',
      email: 'Sari@Example.com ',
      nomor_ktp: '3374012345670001',
      no_hp: '0812-3456-7890'
    });
    assert.equal(res.valid, true);
    assert.equal(res.normalized.nama_lengkap, 'Sari Wijaya');
    assert.equal(res.normalized.email, 'sari@example.com');
    assert.equal(res.normalized.nomor_ktp, '3374012345670001');
    assert.equal(res.normalized.no_hp, '081234567890');
  });
});
