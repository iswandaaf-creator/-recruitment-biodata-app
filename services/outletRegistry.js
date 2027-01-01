/**
 * Canonical KOV & WHIMS Outlet Registry (Single Source of Truth)
 * Eliminates outlet fragmentation across Companies, Dashboard, Absensi, Karyawan, Portal, IT, and Native Mobile API.
 */

const CANONICAL_OUTLETS = [
  {
    code: 'KSA',
    nama_outlet: 'KOV Koffie Sula / Holding',
    nama_perusahaan: 'PT Puteri Seruput Indonesia',
    brand: 'KOV',
    is_holding: 1,
    alamat: 'Jl. Sultan Agung No.135, Kaliwiru, Kec. Candisari, Kota Semarang, Jawa Tengah 50232',
    email: 'holding@kovgroups.com',
    aliases: [
      'kov koffie sula / holding',
      'kov sultan agung',
      'kov sula',
      'kov koffie sula',
      'office dr. wahidin',
      'office dr wahidin',
      'kantor pusat semarang',
      'outlet semarang',
      'holding',
      'ksa',
      'owd'
    ]
  },
  {
    code: 'KH',
    nama_outlet: 'KOV Heritage Kota Lama',
    nama_perusahaan: 'PT Samasta Kopi Indonesia',
    brand: 'KOV',
    is_holding: 0,
    alamat: 'Jl. Letjen Suprapto No.3, Tj. Mas, Kec. Semarang Utara, Kota Semarang, Jawa Tengah 50137',
    email: 'kotalama@kovgroups.com',
    aliases: ['kov heritage kota lama', 'kov heritage', 'heritage kota lama', 'heritage', 'kh']
  },
  {
    code: 'KMH',
    nama_outlet: 'KOV Motion Soeta',
    nama_perusahaan: 'CV Lintas Aroma Bumi',
    brand: 'KOV',
    is_holding: 0,
    alamat: 'Jl. Soekarno Hatta No.37, Sambirejo, Kec. Gayamsari, Kota Semarang, Jawa Tengah 50166',
    email: 'soeta@kovgroups.com',
    aliases: ['kov motion soeta', 'kov motion soekarno hatta', 'kov motion', 'kmh']
  },
  {
    code: 'KFR',
    nama_outlet: 'KOV Factory Rinjani',
    nama_perusahaan: 'CV Fajar Anugrah Ciptana',
    brand: 'KOV',
    is_holding: 0,
    alamat: 'Jl. Rinjani No.9, Bendungan, Kec. Gajahmungkur, Kota Semarang, Jawa Tengah 50231',
    email: 'rinjani@kovgroups.com',
    aliases: ['kov factory rinjani', 'outlet rinjani', 'factory rinjani', 'kfr']
  },
  {
    code: 'KLN',
    nama_outlet: 'KOV Lab Ngaliyan',
    nama_perusahaan: 'CV Orika Nanda Esensia',
    brand: 'KOV',
    is_holding: 0,
    alamat: 'Jl. Prof. Dr. Hamka No.3 a, Bringin, Kec. Ngaliyan, Kota Semarang, Jawa Tengah 50189',
    email: 'ngaliyan@kovgroups.com',
    aliases: ['kov lab ngaliyan', 'kov lab semarang', 'outlet ngaliyan', 'lab ngaliyan', 'kln']
  },
  {
    code: 'WSA',
    nama_outlet: 'WHIMS Sula',
    nama_perusahaan: 'CV Prana Indo Raya',
    brand: 'WHIMS',
    is_holding: 0,
    alamat: 'Jl. Sultan Agung No.1, Gajahmungkur, Kec. Gajahmungkur, Kota Semarang, Jawa Tengah 50232',
    email: 'whimssula@kovgroups.com',
    aliases: ['whims sula', 'whims sultan agung', 'wsa']
  },
  {
    code: 'WSO',
    nama_outlet: 'WHIMS Solo',
    nama_perusahaan: 'PT Sumber Cita Indonesia',
    brand: 'WHIMS',
    is_holding: 0,
    alamat: 'Slamet Riyadi St No.191, Kemlayan, Serengan, Surakarta City, Central Java 57151',
    email: 'whimssolo@kovgroups.com',
    aliases: ['whims solo', 'outlet solo', 'wso']
  },
  {
    code: 'KMS',
    nama_outlet: 'KOV Montre Salatiga',
    nama_perusahaan: 'CV Seduhan Inti Prima',
    brand: 'KOV',
    is_holding: 0,
    alamat: 'Jl. Diponegoro No.24, Salatiga, Kec. Sidorejo, Kota Salatiga, Jawa Tengah 50711',
    email: 'montresalatiga@kovgroups.com',
    aliases: ['kov montre salatiga', 'montre salatiga', 'salatiga', 'kms']
  },
  {
    code: 'KYD',
    nama_outlet: 'KOV YARD',
    nama_perusahaan: 'KOV Group Solo (KOV Yard)',
    brand: 'KOV',
    is_holding: 0,
    alamat: 'Jl. Dr. Rajiman, Kemlayan, Kec. Serengan, Kota Surakarta, Jawa Tengah 57152',
    email: 'yard@kovgroups.com',
    aliases: ['kov yard', 'kov yard solo', 'kyd']
  }
];

const DUMMY_OUTLET_SET = new Set([
  '',
  '-',
  '—',
  'perusahaan 1',
  'p1',
  'divisi 1',
  'outlet pekalongan',
  'outlet purwokerto',
  'belum terrelasi',
  'kov group',
  'lainnya',
  'semua outlet',
  'all'
]);

const ALIAS_TO_CANONICAL = new Map();
const CANONICAL_TO_META = new Map();

for (const entry of CANONICAL_OUTLETS) {
  CANONICAL_TO_META.set(entry.nama_outlet.toLowerCase(), entry);
  ALIAS_TO_CANONICAL.set(entry.nama_outlet.toLowerCase(), entry.nama_outlet);
  for (const a of entry.aliases) {
    ALIAS_TO_CANONICAL.set(a.toLowerCase(), entry.nama_outlet);
  }
}

function isDummyOrTestOutlet(raw = '') {
  const low = String(raw || '').trim().toLowerCase();
  if (!low) return true;
  if (DUMMY_OUTLET_SET.has(low)) return true;
  if (low.includes('perusahaan 1') || low.includes('pekalongan') || low.includes('purwokerto')) return true;
  return false;
}

function normalizeOutletName(raw = '') {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  const low = clean.toLowerCase().replace(/\s+/g, ' ');
  if (ALIAS_TO_CANONICAL.has(low)) return ALIAS_TO_CANONICAL.get(low);
  if (isDummyOrTestOutlet(low)) return '';

  // Regex heuristic fallback for machine labels / PO descriptions / free-text destinations
  if (/\bwhims\b/i.test(low)) {
    if (/solo|slamet|surakarta|\bwso\b/i.test(low)) return 'WHIMS Solo';
    if (/sula|sultan|agung|\bwsa\b/i.test(low)) return 'WHIMS Sula';
  }
  if (/yard|\bkyd\b/i.test(low)) return 'KOV YARD';
  if (/salatiga|montre|\bkms\b/i.test(low)) return 'KOV Montre Salatiga';
  if (/heritage|kota\s*lama|\bkh\b/i.test(low)) return 'KOV Heritage Kota Lama';
  if (/motion|soeta|soekarno\s*hatta|\bkmh\b/i.test(low)) return 'KOV Motion Soeta';
  if (/rinjani|factory|\bkfr\b/i.test(low)) return 'KOV Factory Rinjani';
  if (/ngaliyan|\blab\b|\bkln\b/i.test(low)) return 'KOV Lab Ngaliyan';
  if (/sula|sultan\s*agung|wahidin|holding|kantor\s*pusat|\bksa\b|\bowd\b/i.test(low)) {
    return 'KOV Koffie Sula / Holding';
  }
  return clean;
}

function getOutletCode(raw = '') {
  const canon = normalizeOutletName(raw);
  const meta = canon ? CANONICAL_TO_META.get(canon.toLowerCase()) : null;
  if (meta) return meta.code;
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return cleaned.slice(0, 3) || 'KOV';
}

function getCanonicalOutletsList() {
  return CANONICAL_OUTLETS.map((c) => c.nama_outlet);
}

function getCanonicalOutletsMeta() {
  return CANONICAL_OUTLETS.map((c) => ({ ...c }));
}

function getWibDateStr(offsetDays = 0, nowMs = Date.now()) {
  const wibMs = Number(nowMs) + 7 * 60 * 60 * 1000 + offsetDays * 86400000;
  return new Date(wibMs).toISOString().slice(0, 10);
}

function getWibWeekdayKey(nowMs = Date.now()) {
  const wibMs = Number(nowMs) + 7 * 60 * 60 * 1000;
  const dayIdx = new Date(wibMs).getUTCDay();
  return ['minggu', 'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu'][dayIdx] || 'senin';
}

function detectCanonicalOutletFromText(lokasi = '', unitKerja = '', perihal = '') {
  const combined = `${lokasi} ${unitKerja} ${perihal}`.trim();
  const norm = normalizeOutletName(combined);
  if (norm && CANONICAL_TO_META.has(norm.toLowerCase())) return norm;
  return 'KOV Koffie Sula / Holding';
}

module.exports = {
  CANONICAL_OUTLETS,
  isDummyOrTestOutlet,
  normalizeOutletName,
  getOutletCode,
  getCanonicalOutletsList,
  getCanonicalOutletsMeta,
  getWibDateStr,
  getWibWeekdayKey,
  detectCanonicalOutletFromText
};
