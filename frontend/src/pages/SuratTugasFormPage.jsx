import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { IconPlus, IconX } from '../components/Icons';
import { apiRequest } from '../lib/api';
import { DATA_MODE } from '../services/portalApi';

export default function SuratTugasFormPage({ companies, onSubmitted }) {
  const [form, setForm] = useState({
    kota_surat: 'Jakarta',
    tanggal_surat: new Date().toISOString().slice(0, 10),
    pemberi_tugas_nama: '',
    pemberi_tugas_jabatan: 'Area Manager',
    divisi_terkait: 'Operasional',
    lokasi_tujuan: companies?.[0]?.nama_outlet || 'KOV Express BSD',
    kota_tujuan: 'Tangerang',
    tanggal_berangkat: new Date().toISOString().slice(0, 10),
    tanggal_kembali: new Date().toISOString().slice(0, 10),
    keperluan: '',
    uang_dinas_hari: 1,
    uang_menginap_malam: 0,
    biaya_transportasi: 0,
    biaya_penginapan: 0,
    biaya_lainnya: 0,
    keterangan_biaya_lain: '',
    user_pembuat_nama: '',
    ka_divisi_nama: '',
    gm_nama: ''
  });
  const [petugas, setPetugas] = useState([{ nama: '', jabatan: 'Staff', divisi: 'Operasional' }]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const setField = (k, v) => setForm((prev) => ({ ...prev, [k]: v }));

  const totalBiaya =
    Number(form.uang_dinas_hari || 0) * 50000 +
    Number(form.uang_menginap_malam || 0) * 25000 +
    Number(form.biaya_transportasi || 0) +
    Number(form.biaya_penginapan || 0) +
    Number(form.biaya_lainnya || 0);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSubmitting(true);
    try {
      const payload = { ...form, petugas, total_biaya: totalBiaya };
      if (DATA_MODE === 'api') {
        await apiRequest('/api/operasional/surat-tugas/submit', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      }
      if (onSubmitted) {
        onSubmitted({
          id: `ST-${Math.floor(100 + Math.random() * 899)}`,
          kind: 'Surat Tugas',
          title: form.keperluan || `Surat Tugas — ${form.lokasi_tujuan}`,
          outlet: form.lokasi_tujuan,
          requester: petugas[0]?.nama || form.pemberi_tugas_nama,
          amount: totalBiaya,
          date: form.tanggal_berangkat,
          status: 'Pending'
        });
      }
      setSuccess('Surat Tugas berhasil diajukan.');
    } catch (err) {
      setError(err.message || 'Gagal mengajukan Surat Tugas.');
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
          <h1 className="text-2xl font-bold text-[#1E293B]">Form Pengajuan Surat Tugas</h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Format lengkap sesuai `public/surat_tugas.html`
          </p>
        </div>
        <Link
          to="/operations"
          className="px-3.5 h-9 inline-flex items-center border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] rounded-lg text-xs font-semibold text-[#475569]"
        >
          ← Kembali
        </Link>
      </div>

      {error && <div className="p-3.5 rounded-lg border border-[#BA1A1A]/30 bg-red-50 text-sm text-red-800">{error}</div>}
      {success && <div className="p-3.5 rounded-lg border border-[#166534]/30 bg-emerald-50 text-sm text-[#14532D]">{success}</div>}

      <form onSubmit={handleSubmit} className="space-y-5">
        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-4">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            1. Pemberi Tugas &amp; Tujuan
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Pemberi Tugas *</label>
              <input type="text" required value={form.pemberi_tugas_nama} onChange={(e) => setField('pemberi_tugas_nama', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Jabatan Pemberi Tugas</label>
              <input type="text" value={form.pemberi_tugas_jabatan} onChange={(e) => setField('pemberi_tugas_jabatan', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Divisi Terkait</label>
              <input type="text" value={form.divisi_terkait} onChange={(e) => setField('divisi_terkait', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Outlet / Lokasi Tujuan *</label>
              <select value={form.lokasi_tujuan} onChange={(e) => setField('lokasi_tujuan', e.target.value)} className={inputCls}>
                {(companies || []).map((c) => (
                  <option key={c.id} value={c.nama_outlet}>{c.nama_outlet}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Tanggal Berangkat</label>
              <input type="date" value={form.tanggal_berangkat} onChange={(e) => setField('tanggal_berangkat', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Tanggal Kembali</label>
              <input type="date" value={form.tanggal_kembali} onChange={(e) => setField('tanggal_kembali', e.target.value)} className={inputCls} />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-xs font-semibold text-[#475569] mb-1">Keperluan Tugas *</label>
              <textarea rows={2} required value={form.keperluan} onChange={(e) => setField('keperluan', e.target.value)} className="w-full p-3 border border-[#DCE6E0] rounded-lg text-sm" />
            </div>
          </div>
        </section>

        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-3">
          <div className="flex items-center justify-between pb-2 border-b border-[#DCE6E0]">
            <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide">
              2. Daftar Petugas ({petugas.length})
            </h2>
            <button
              type="button"
              onClick={() => setPetugas((prev) => [...prev, { nama: '', jabatan: '', divisi: '' }])}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#40916C] text-white text-xs font-semibold"
            >
              <IconPlus className="w-3.5 h-3.5" /> Tambah Petugas
            </button>
          </div>
          {petugas.map((p, idx) => (
            <div key={idx} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_1fr_36px] gap-2 items-center">
              <input
                type="text"
                required
                placeholder="Nama Petugas *"
                value={p.nama}
                onChange={(e) =>
                  setPetugas((prev) => prev.map((r, i) => (i === idx ? { ...r, nama: e.target.value } : r)))
                }
                className={inputCls}
              />
              <input
                type="text"
                placeholder="Jabatan"
                value={p.jabatan}
                onChange={(e) =>
                  setPetugas((prev) => prev.map((r, i) => (i === idx ? { ...r, jabatan: e.target.value } : r)))
                }
                className={inputCls}
              />
              <input
                type="text"
                placeholder="Divisi"
                value={p.divisi}
                onChange={(e) =>
                  setPetugas((prev) => prev.map((r, i) => (i === idx ? { ...r, divisi: e.target.value } : r)))
                }
                className={inputCls}
              />
              {petugas.length > 1 && (
                <button
                  type="button"
                  onClick={() => setPetugas((prev) => prev.filter((_, i) => i !== idx))}
                  className="h-10 w-9 inline-flex items-center justify-center rounded-lg border border-[#DCE6E0] text-[#475569] hover:text-red-700"
                >
                  <IconX className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}
        </section>

        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-4">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            3. Estimasi Biaya Dinas &amp; Otorisasi
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Uang Dinas (Hari)</label>
              <input type="number" min="0" value={form.uang_dinas_hari} onChange={(e) => setField('uang_dinas_hari', e.target.value)} className={`${inputCls} tabular-nums`} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Transportasi (Rp)</label>
              <input type="number" min="0" value={form.biaya_transportasi} onChange={(e) => setField('biaya_transportasi', e.target.value)} className={`${inputCls} tabular-nums`} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Penginapan (Rp)</label>
              <input type="number" min="0" value={form.biaya_penginapan} onChange={(e) => setField('biaya_penginapan', e.target.value)} className={`${inputCls} tabular-nums`} />
            </div>
            <div className="flex items-end">
              <div className="w-full h-10 px-3 rounded-lg bg-[#F1F5F9] border border-[#DCE6E0] flex items-center justify-between text-xs">
                <span className="text-[#475569]">Total</span>
                <span className="font-bold text-[#1E293B] tabular-nums">Rp {totalBiaya.toLocaleString('id-ID')}</span>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-[#DCE6E0] flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="px-6 h-10 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-sm font-semibold rounded-lg disabled:opacity-60"
            >
              {submitting ? 'Mengirim...' : 'Kirim Surat Tugas'}
            </button>
          </div>
        </section>
      </form>
    </div>
  );
}
