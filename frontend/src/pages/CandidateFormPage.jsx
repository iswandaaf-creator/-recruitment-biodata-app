import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import SignaturePad from '../components/SignaturePad';
import { apiRequest } from '../lib/api';
import { DATA_MODE } from '../services/portalApi';

const FORMAL_LEVELS = ['SD', 'SMP', 'SMU', 'Akademi', 'Sarjana S-1', 'PascaSarjana', 'Doktoral'];

export default function CandidateFormPage({ onSubmitted }) {
  const [searchParams] = useSearchParams();
  const shareToken = searchParams.get('ref') || searchParams.get('token') || '';

  const [form, setForm] = useState({
    posisi_dilamar: '',
    posisi_lain: '',
    divisi: 'Operasional',
    sumber_info: 'Instagram / Media Sosial',
    punya_kerabat: 'Tidak',
    nama_kerabat_posisi: '',
    foto_kandidat: '',
    nama_lengkap: '',
    nama_panggilan: '',
    email: '',
    jenis_kelamin: 'Laki-laki',
    kewarganegaraan: 'Indonesia',
    suku: '',
    tempat_lahir: '',
    tanggal_lahir: '',
    agama: 'Islam',
    golongan_darah: '-',
    nomor_ktp: '',
    nomor_kk: '',
    no_rekening: '',
    alamat_ktp: '',
    kota_ktp: '',
    kode_pos_ktp: '',
    alamat_domisili: '',
    kota_domisili: '',
    kode_pos_domisili: '',
    status_alamat_domisili: 'Milik Sendiri',
    no_telp_rumah: '',
    no_hp: '',
    status_perkawinan: 'Belum Menikah',
    sm_instagram: '',
    sm_linkedin: '',
    sm_facebook: '',
    sm_twitter: '',
    gaji_pokok: '',
    gaji_diharapkan: '',
    perkiraan_bergabung: '',
    melamar_perusahaan_lain: 'Tidak',
    alasan_rekrutmen: '',
    minat_passion: '',
    prestasi: '',
    produktivitas: '',
    hobby: '',
    rencana_3_5_tahun: '',
    riwayat_kesehatan: 'Sehat',
    kota_ttd: 'Jakarta',
    tanggal_ttd: new Date().toISOString().slice(0, 10),
    signature_data: ''
  });

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const setField = (k, v) => setForm((prev) => ({ ...prev, [k]: v }));

  function handlePhotoUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setField('foto_kandidat', String(reader.result || ''));
    reader.readAsDataURL(file);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSubmitting(true);
    try {
      const payload = { ...form, share_token: shareToken };
      if (DATA_MODE === 'api') {
        await apiRequest('/api/submit', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      }
      if (onSubmitted) {
        onSubmitted({
          id: Date.now(),
          nama: form.nama_lengkap,
          posisi: form.posisi_dilamar || 'Kandidat',
          divisi: form.divisi || 'Operasional',
          outlet: 'KOV Head Office',
          tanggal_lamar: new Date().toISOString().slice(0, 10),
          pengalaman_tahun: 1,
          telepon: form.no_hp,
          domisili: form.kota_domisili || '-',
          status: 'Review'
        });
      }
      setSuccess('Biodata pelamar berhasil dikirim dan tercatat di sistem.');
    } catch (err) {
      setError(err.message || 'Gagal mengirim biodata.');
    } finally {
      setSubmitting(false);
    }
  }

  const inputCls =
    'w-full h-10 px-3 bg-white border border-[#DCE6E0] rounded-lg text-sm text-[#1E293B] focus:outline-none focus:border-[#52B788]';

  return (
    <div className="max-w-4xl mx-auto space-y-5 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-[#1E293B]">Formulir Biodata Pelamar Kerja</h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Format lengkap sesuai `public/index.html` — KOV Management Portal
          </p>
        </div>
        <Link
          to="/candidates"
          className="px-3.5 h-9 inline-flex items-center border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] rounded-lg text-xs font-semibold text-[#475569]"
        >
          ← Kembali
        </Link>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-[#BA1A1A]/30 bg-red-50 text-sm text-red-800">{error}</div>
      )}
      {success && (
        <div className="p-3.5 rounded-lg border border-[#166534]/30 bg-emerald-50 text-sm text-[#14532D]">
          {success}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5">
        {/* 1. Posisi & Sumber */}
        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-4">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            1. Posisi &amp; Informasi Rekrutmen
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Posisi Dilamar *</label>
              <input type="text" required value={form.posisi_dilamar} onChange={(e) => setField('posisi_dilamar', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Posisi Alternatif</label>
              <input type="text" value={form.posisi_lain} onChange={(e) => setField('posisi_lain', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Sumber Info Lowongan</label>
              <select value={form.sumber_info} onChange={(e) => setField('sumber_info', e.target.value)} className={inputCls}>
                <option>Instagram / Media Sosial</option>
                <option>JobStreet / LinkedIn</option>
                <option>Referensi Karyawan</option>
                <option>Walk-in Outlet</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Punya Kerabat di KOV?</label>
              <select value={form.punya_kerabat} onChange={(e) => setField('punya_kerabat', e.target.value)} className={inputCls}>
                <option>Tidak</option>
                <option>Ya</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#475569] mb-1">Nama &amp; Posisi Kerabat (Jika Ya)</label>
              <input type="text" value={form.nama_kerabat_posisi} onChange={(e) => setField('nama_kerabat_posisi', e.target.value)} className={inputCls} />
            </div>
          </div>
        </section>

        {/* 2. Identitas Diri */}
        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-4">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            2. Identitas Diri &amp; Alamat
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Pas Foto Kandidat</label>
              <input type="file" accept="image/*" onChange={handlePhotoUpload} className="text-xs text-[#475569]" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Nama Lengkap *</label>
              <input type="text" required value={form.nama_lengkap} onChange={(e) => setField('nama_lengkap', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Nama Panggilan</label>
              <input type="text" value={form.nama_panggilan} onChange={(e) => setField('nama_panggilan', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Email *</label>
              <input type="email" required value={form.email} onChange={(e) => setField('email', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Nomor HP / WA *</label>
              <input type="tel" required value={form.no_hp} onChange={(e) => setField('no_hp', e.target.value)} placeholder="081234567890" className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">No. Telp Rumah</label>
              <input type="text" value={form.no_telp_rumah} onChange={(e) => setField('no_telp_rumah', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Nomor KTP (16 Digit) *</label>
              <input type="text" required maxLength={16} value={form.nomor_ktp} onChange={(e) => setField('nomor_ktp', e.target.value)} className={`${inputCls} font-mono`} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Nomor KK</label>
              <input type="text" value={form.nomor_kk} onChange={(e) => setField('nomor_kk', e.target.value)} className={`${inputCls} font-mono`} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">No. Rekening</label>
              <input type="text" value={form.no_rekening} onChange={(e) => setField('no_rekening', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Jenis Kelamin</label>
              <select value={form.jenis_kelamin} onChange={(e) => setField('jenis_kelamin', e.target.value)} className={inputCls}>
                <option>Laki-laki</option>
                <option>Perempuan</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Tempat Lahir</label>
              <input type="text" value={form.tempat_lahir} onChange={(e) => setField('tempat_lahir', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Tanggal Lahir</label>
              <input type="date" value={form.tanggal_lahir} onChange={(e) => setField('tanggal_lahir', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Agama</label>
              <select value={form.agama} onChange={(e) => setField('agama', e.target.value)} className={inputCls}>
                <option>Islam</option><option>Kristen</option><option>Katolik</option><option>Hindu</option><option>Buddha</option><option>Konghucu</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Status Perkawinan</label>
              <select value={form.status_perkawinan} onChange={(e) => setField('status_perkawinan', e.target.value)} className={inputCls}>
                <option>Belum Menikah</option><option>Menikah</option><option>Cerai</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Golongan Darah</label>
              <select value={form.golongan_darah} onChange={(e) => setField('golongan_darah', e.target.value)} className={inputCls}>
                <option>-</option><option>A</option><option>B</option><option>AB</option><option>O</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#475569] mb-1">Alamat KTP</label>
              <input type="text" value={form.alamat_ktp} onChange={(e) => setField('alamat_ktp', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Kota &amp; Kode Pos KTP</label>
              <input type="text" value={form.kota_ktp} onChange={(e) => setField('kota_ktp', e.target.value)} className={inputCls} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#475569] mb-1">Alamat Domisili</label>
              <input type="text" value={form.alamat_domisili} onChange={(e) => setField('alamat_domisili', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Kota Domisili</label>
              <input type="text" value={form.kota_domisili} onChange={(e) => setField('kota_domisili', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Instagram</label>
              <input type="text" value={form.sm_instagram} onChange={(e) => setField('sm_instagram', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">LinkedIn</label>
              <input type="text" value={form.sm_linkedin} onChange={(e) => setField('sm_linkedin', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Facebook / Twitter</label>
              <input type="text" value={form.sm_facebook} onChange={(e) => setField('sm_facebook', e.target.value)} className={inputCls} />
            </div>
          </div>
        </section>

        {/* 3. Pendidikan Formal */}
        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-3">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            3. Riwayat Pendidikan Formal
          </h2>
          <div className="space-y-2">
            {FORMAL_LEVELS.map((lvl) => (
              <div key={lvl} className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                <span className="text-xs font-semibold text-[#475569]">{lvl}</span>
                <input
                  type="text"
                  placeholder="Nama Sekolah / Universitas"
                  value={form[`pf_${lvl}_sekolah`] || ''}
                  onChange={(e) => setField(`pf_${lvl}_sekolah`, e.target.value)}
                  className={inputCls}
                />
                <input
                  type="text"
                  placeholder="Kota / Jurusan"
                  value={form[`pf_${lvl}_jurusan`] || ''}
                  onChange={(e) => setField(`pf_${lvl}_jurusan`, e.target.value)}
                  className={inputCls}
                />
                <input
                  type="text"
                  placeholder="Tahun Lulus"
                  value={form[`pf_${lvl}_tahun`] || ''}
                  onChange={(e) => setField(`pf_${lvl}_tahun`, e.target.value)}
                  className={inputCls}
                />
              </div>
            ))}
          </div>
        </section>

        {/* 4. Susunan Keluarga */}
        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-3">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            4. Susunan Keluarga
          </h2>
          {['kk_Ayah', 'kk_Ibu', 'km_Istri/Suami', 'kk_Anak 1', 'kk_Anak 2'].map((roleKey) => (
            <div key={roleKey} className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
              <span className="text-xs font-semibold text-[#475569]">{roleKey.replace(/^(kk|km)_/, '')}</span>
              <input
                type="text"
                placeholder="Nama Lengkap"
                value={form[`${roleKey}_nama`] || ''}
                onChange={(e) => setField(`${roleKey}_nama`, e.target.value)}
                className={inputCls}
              />
              <input
                type="text"
                placeholder="Pendidikan"
                value={form[`${roleKey}_pendidikan`] || ''}
                onChange={(e) => setField(`${roleKey}_pendidikan`, e.target.value)}
                className={inputCls}
              />
              <input
                type="text"
                placeholder="Pekerjaan"
                value={form[`${roleKey}_pekerjaan`] || ''}
                onChange={(e) => setField(`${roleKey}_pekerjaan`, e.target.value)}
                className={inputCls}
              />
            </div>
          ))}
        </section>

        {/* 5. Riwayat Pekerjaan & Referensi */}
        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-4">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            5. Riwayat Pekerjaan &amp; Referensi
          </h2>
          {[1, 2, 3].map((idx) => (
            <div key={idx} className="p-3.5 rounded-lg bg-[#F1F5F9] border border-[#DCE6E0] grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                placeholder={`Perusahaan ${idx}`}
                value={form[`rp_${idx}_nama_perusahaan`] || ''}
                onChange={(e) => setField(`rp_${idx}_nama_perusahaan`, e.target.value)}
                className={inputCls}
              />
              <input
                type="text"
                placeholder="Jabatan & Periode"
                value={form[`rp_${idx}_jabatan`] || ''}
                onChange={(e) => setField(`rp_${idx}_jabatan`, e.target.value)}
                className={inputCls}
              />
              <input
                type="text"
                placeholder="Gaji Terakhir & Alasan Keluar"
                value={form[`rp_${idx}_alasan_keluar`] || ''}
                onChange={(e) => setField(`rp_${idx}_alasan_keluar`, e.target.value)}
                className={inputCls}
              />
            </div>
          ))}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
            <input
              type="text"
              placeholder="Nama Referensi 1"
              value={form.ref_1_nama || ''}
              onChange={(e) => setField('ref_1_nama', e.target.value)}
              className={inputCls}
            />
            <input
              type="text"
              placeholder="Perusahaan / Jabatan"
              value={form.ref_1_perusahaan || ''}
              onChange={(e) => setField('ref_1_perusahaan', e.target.value)}
              className={inputCls}
            />
            <input
              type="text"
              placeholder="No. Telepon Referensi"
              value={form.ref_1_telp || ''}
              onChange={(e) => setField('ref_1_telp', e.target.value)}
              className={inputCls}
            />
          </div>
        </section>

        {/* 6. Minat, Gaji & Tanda Tangan */}
        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-4">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            6. Ekspektasi Gaji, Minat &amp; Tanda Tangan
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Gaji Diharapkan</label>
              <input type="text" value={form.gaji_diharapkan} onChange={(e) => setField('gaji_diharapkan', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Perkiraan Bisa Bergabung</label>
              <input type="text" value={form.perkiraan_bergabung} onChange={(e) => setField('perkiraan_bergabung', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Riwayat Kesehatan</label>
              <input type="text" value={form.riwayat_kesehatan} onChange={(e) => setField('riwayat_kesehatan', e.target.value)} className={inputCls} />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-xs font-semibold text-[#475569] mb-1">Minat / Passion &amp; Rencana 3–5 Tahun</label>
              <textarea rows={2} value={form.rencana_3_5_tahun} onChange={(e) => setField('rencana_3_5_tahun', e.target.value)} className="w-full p-3 border border-[#DCE6E0] rounded-lg text-sm focus:outline-none focus:border-[#52B788]" />
            </div>
          </div>

          <SignaturePad
            label="Tanda Tangan Pelamar"
            value={form.signature_data}
            onChange={(sig) => setField('signature_data', sig)}
          />

          <div className="pt-3 border-t border-[#DCE6E0] flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="px-6 h-10 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-sm font-semibold rounded-lg disabled:opacity-60"
            >
              {submitting ? 'Mengirim...' : 'Kirim Biodata Pelamar'}
            </button>
          </div>
        </section>
      </form>
    </div>
  );
}
