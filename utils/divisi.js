/**
 * Division helpers extracted from server.js.
 * inferDivisi: guess a candidate's division from the applied position title.
 * getUserReviewerDivisions: divisions a user may review (explicit setting
 * wins; superadmin/admin review everything).
 */
function inferDivisi(posisi) {
  if (!posisi) return 'Operasional';
  const p = posisi.toLowerCase();
  // Short codes (me/it/fat/hr/ga) must match as whole words, not substrings:
  // legacy substring checks misclassified e.g. "Programmer"->Teknisi ('me'),
  // "Waiters"->IT ('it'), "Magang"->HR ('ga').
  const word = (w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(p);
  if (p.includes('kitchen') || p.includes('cook') || p.includes('koki') || p.includes('chef') || p.includes('pastry') || p.includes('baker') || p.includes('steward')) return 'Kitchen';
  if (p.includes('barista') || p.includes('bartender') || p.includes('beverage') || p.includes('kopi')) return 'Barista';
  if (p.includes('teknisi') || p.includes('technician') || p.includes('maintenance') || p.includes('listrik') || p.includes('mekanik') || word('me')) return 'Teknisi';
  if (p.includes('finance') || p.includes('akunting') || p.includes('accounting') || p.includes('tax') || p.includes('pajak') || word('fat') || p.includes('keuangan')) return 'FAT';
  if (word('it') || p.includes('programmer') || p.includes('developer') || p.includes('software') || p.includes('edp') || p.includes('network') || p.includes('komputer')) return 'IT';
  if (word('hr') || p.includes('recruitment') || p.includes('personalia') || p.includes('hrd') || word('ga') || p.includes('general affair')) return 'HR';
  return 'Operasional';
}

function getUserReviewerDivisions(user) {
  if (!user) return [];
  const role = (user.role || '').toLowerCase().trim();
  const raw = user.reviewer_divisions || '';
  if (raw && raw.trim().length > 0) {
    return raw.split(',').map(s => s.trim()).filter(Boolean);
  }
  if (role === 'superadmin' || role === 'admin') {
    return ['Kitchen', 'Barista', 'Operasional', 'HR', 'Teknisi', 'FAT', 'IT'];
  }
  return [];
}

module.exports = { inferDivisi, getUserReviewerDivisions };
