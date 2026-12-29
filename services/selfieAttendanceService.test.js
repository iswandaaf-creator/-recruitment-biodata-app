const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  getSelfieSettings,
  saveSelfieSettings,
  createSelfieLog,
  updateSelfieLog,
  deleteSelfieLog
} = require('./selfieAttendanceService');

// Minimal valid 1x1 PNG (67 bytes -> padded to >=100 bytes? Use a valid 120-byte PNG or repeat IEND? Wait: saveBase64Selfie checks >= 100 bytes, so let's build a valid 1x1 PNG with a tEXt chunk)
const VALID_PNG_BASE64 = 'data:image/png;base64,' + Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de', 'hex'),
  Buffer.from('0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex'),
  Buffer.alloc(60, 0)
]).toString('base64');

describe('selfieAttendanceService', () => {
  it('saves and reads allow_location_edit & allow_time_edit settings, and respects lock when disabled', async () => {
    const prev = await getSelfieSettings();
    try {
      await saveSelfieSettings({
        allow_location_edit: false,
        allow_time_edit: false,
        default_location: 'KOV Office Locked'
      });

      const created = await createSelfieLog({
        nama_karyawan: 'Test Selfie',
        outlet: 'Office',
        status_absen: 'Check-In',
        tanggal: '2020-01-01',
        waktu: '01:02:03',
        lokasi: 'Fake Edited Location',
        latitude: -7.0051,
        longitude: 110.4381,
        foto_selfie: VALID_PNG_BASE64
      }, { username: 'test_selfie', nama: 'Test Selfie' });

      // Since allow_time_edit=false & allow_location_edit=false, fake date/location must be ignored
      assert.notEqual(created.tanggal, '2020-01-01');
      assert.match(created.lokasi, /KOV Office Locked/);

      // Admin update should work and set is_edited=1
      const updated = await updateSelfieLog(created.id, {
        tanggal: '2026-12-29',
        waktu: '08:15',
        lokasi: 'KOV LAB NGALIYAN',
        status_absen: 'Check-Out',
        catatan: 'Koreksi admin'
      }, 'superadmin');

      assert.equal(updated.tanggal, '2026-12-29');
      assert.equal(updated.waktu, '08:15:00');
      assert.equal(updated.lokasi, 'KOV LAB NGALIYAN');
      assert.equal(updated.is_edited, 1);

      await deleteSelfieLog(created.id);
    } finally {
      await saveSelfieSettings(prev);
    }
  });
});
