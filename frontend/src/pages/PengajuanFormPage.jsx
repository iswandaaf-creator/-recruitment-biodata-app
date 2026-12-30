import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import SignaturePad from '../components/SignaturePad';
import { apiRequest } from '../lib/api';
import { DATA_MODE } from '../services/portalApi';

export default function PengajuanFormPage({ companies, onSubmitted }) {
  const [form, setForm] = useState({
    tanggal_pengajuan: new Date().toISOString().slice(0, 10),
    outlet_divisi: companies?.[0]?.nama_outlet || 'KOV Head Office',
    departemen: 'Operasional',
    pic_pengajuan: '',
    prioritas: 'Normal',
    barang_dibutuhkan_paling_lambat: '',
    nama_barang: '',
    status_barang: 'Pengadaan Baru',
    kategori_barang: 'Peralatan Outlet',
    merk_tipe_model: '',
    spesifikasi: '',
    lokasi_penempatan: '',
    pic_pengguna: '',
    jumlah: 1,
    satuan: 'Unit',
    harga_satuan_estimasi: 0,
    link_quotation: '',
    tujuan_kebutuhan: '',
    alasan_pengajuan: '',
    dampak_operasional: '',
    alternatif_dipertimbangkan: '',
    kronologi_kerusakan: '',
    tgl_kerusakan: '',
    jam_kerusakan: '',
    diketahui_oleh: '',
    kondisi_barang_saat_ini: '',
    dampak_kerusakan: '',
    tindakan_awal: '',
    analisa_penyebab: '',
    riwayat_repair_status: 'Belum Pernah',
    riwayat_repair_kali: 0,
    estimasi_biaya_repair: 0,
    estimasi_biaya_replacement: 0,
    rekomendasi: 'Pengadaan Baru',
    alasan_rekomendasi: '',
    vendor_pembelian: '',
    pic_vendor: '',
    no_quotation: '',
    sumber_budget: 'Operasional Outlet',
    ketersediaan_budget: 'Tersedia',
    estimasi_waktu_pengadaan: '',
    mengetahui_1: '',
    mengetahui_2: '',
    mengetahui_3: '',
    menyetujui_owner: '',
    signature_dibuat: ''
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const setField = (k, v) => setForm((prev) => ({ ...prev, [k]: v }));
  const totalEstimasi = Number(form.jumlah || 1) * Number(form.harga_satuan_estimasi || 0);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSubmitting(true);
    try {
      const payload = { ...form, total_estimasi: totalEstimasi };
      if (DATA_MODE === 'api') {
        await apiRequest('/api/operasional/submit', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      }
      if (onSubmitted) {
        onSubmitted({
          id: `BA-${Math.floor(100 + Math.random() * 899)}`,
          kind: 'Pengajuan Barang',
          title: `${form.nama_barang} (${form.jumlah} ${form.satuan})`,
          outlet: form.outlet_divisi,
          requester: form.pic_pengajuan,
          amount: totalEstimasi,
          date: form.tanggal_pengajuan,
          status: 'Pending'
        });
      }
      setSuccess('Berita Acara Pengajuan Barang berhasil dikirim.');
    } catch (err) {
      setError(err.message || 'Gagal mengirim pengajuan.');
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
          <h1 className="text-2xl font-bold text-[#1E293B]">Berita Acara Pengajuan Barang</h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Format lengkap sesuai `public/pengajuan_barang.html`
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
            1. Identitas Pengajuan &amp; Pemohon
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Outlet / Divisi *</label>
              <select value={form.outlet_divisi} onChange={(e) => setField('outlet_divisi', e.target.value)} className={inputCls}>
                {(companies || []).map((c) => (
                  <option key={c.id} value={c.nama_outlet}>{c.nama_outlet}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Departemen</label>
              <input type="text" value={form.departemen} onChange={(e) => setField('departemen', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">PIC Pengajuan *</label>
              <input type="text" required value={form.pic_pengajuan} onChange={(e) => setField('pic_pengajuan', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Tanggal Pengajuan</label>
              <input type="date" value={form.tanggal_pengajuan} onChange={(e) => setField('tanggal_pengajuan', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Prioritas</label>
              <select value={form.prioritas} onChange={(e) => setField('prioritas', e.target.value)} className={inputCls}>
                <option>Normal</option><option>Urgent</option><option>Darurat</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Dibutuhkan Paling Lambat</label>
              <input type="date" value={form.barang_dibutuhkan_paling_lambat} onChange={(e) => setField('barang_dibutuhkan_paling_lambat', e.target.value)} className={inputCls} />
            </div>
          </div>
        </section>

        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-4">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            2. Spesifikasi Barang &amp; Estimasi Biaya
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Nama Barang *</label>
              <input type="text" required value={form.nama_barang} onChange={(e) => setField('nama_barang', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Status Barang</label>
              <select value={form.status_barang} onChange={(e) => setField('status_barang', e.target.value)} className={inputCls}>
                <option>Pengadaan Baru</option><option>Penggantian (Rusak)</option><option>Perbaikan / Service</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Merk / Tipe / Model</label>
              <input type="text" value={form.merk_tipe_model} onChange={(e) => setField('merk_tipe_model', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Jumlah</label>
              <input type="number" min="1" value={form.jumlah} onChange={(e) => setField('jumlah', e.target.value)} className={`${inputCls} tabular-nums`} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Satuan</label>
              <input type="text" value={form.satuan} onChange={(e) => setField('satuan', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Harga Satuan Estimasi (Rp)</label>
              <input type="number" min="0" value={form.harga_satuan_estimasi} onChange={(e) => setField('harga_satuan_estimasi', e.target.value)} className={`${inputCls} tabular-nums`} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#475569] mb-1">Spesifikasi &amp; Lokasi Penempatan</label>
              <input type="text" value={form.spesifikasi} onChange={(e) => setField('spesifikasi', e.target.value)} className={inputCls} />
            </div>
            <div className="flex items-end">
              <div className="w-full h-10 px-3 rounded-lg bg-[#F1F5F9] border border-[#DCE6E0] flex items-center justify-between text-xs">
                <span className="text-[#475569]">Total Estimasi</span>
                <span className="font-bold text-[#1E293B] tabular-nums">Rp {totalEstimasi.toLocaleString('id-ID')}</span>
              </div>
            </div>
          </div>
        </section>

        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-4">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            3. Justifikasi, Kronologi Kerusakan &amp; Vendor
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Alasan Pengajuan</label>
              <textarea rows={2} value={form.alasan_pengajuan} onChange={(e) => setField('alasan_pengajuan', e.target.value)} className="w-full p-3 border border-[#DCE6E0] rounded-lg text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Dampak Operasional</label>
              <textarea rows={2} value={form.dampak_operasional} onChange={(e) => setField('dampak_operasional', e.target.value)} className="w-full p-3 border border-[#DCE6E0] rounded-lg text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Vendor / Link Quotation</label>
              <input type="text" value={form.vendor_pembelian} onChange={(e) => setField('vendor_pembelian', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Sumber Budget</label>
              <input type="text" value={form.sumber_budget} onChange={(e) => setField('sumber_budget', e.target.value)} className={inputCls} />
            </div>
          </div>

          <SignaturePad
            label="Tanda Tangan Pembuat Pengajuan"
            value={form.signature_dibuat}
            onChange={(sig) => setField('signature_dibuat', sig)}
          />

          <div className="pt-3 border-t border-[#DCE6E0] flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="px-6 h-10 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-sm font-semibold rounded-lg disabled:opacity-60"
            >
              {submitting ? 'Mengirim...' : 'Kirim Pengajuan Barang'}
            </button>
          </div>
        </section>
      </form>
    </div>
  );
}
