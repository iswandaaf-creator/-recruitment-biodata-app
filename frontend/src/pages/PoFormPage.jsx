import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { IconPlus, IconX } from '../components/Icons';
import SignaturePad from '../components/SignaturePad';
import { apiRequest } from '../lib/api';
import { DATA_MODE } from '../services/portalApi';

export default function PoFormPage({ companies, onSubmitted }) {
  const [form, setForm] = useState({
    tanggal_po: new Date().toISOString().slice(0, 10),
    vendor_nama: '',
    vendor_nama_dagang: '',
    perihal: '',
    unit_kerja: companies?.[0]?.nama_outlet || 'KOV Head Office',
    status_po: 'Reguler / Approved',
    lokasi_kirim: '',
    tgl_pengiriman: '',
    termin_bayar: 'Transfer 14 Hari',
    mata_uang: 'IDR (Rupiah)',
    ppn_persen: 11,
    diskon_nominal: 0,
    catatan_syarat: '',
    dibuat_oleh_nama: 'ISWANDA ADITYA F.',
    dibuat_oleh_jabatan: 'Procurement / Staff IT',
    disetujui_oleh_nama: '',
    disetujui_oleh_jabatan: 'General Manager',
    signature_dibuat: ''
  });
  const [items, setItems] = useState([{ nama: '', spec: '', qty: 1, satuan: 'Unit', harga: 0 }]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const setField = (k, v) => setForm((prev) => ({ ...prev, [k]: v }));

  const subtotal = items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.harga || 0), 0);
  const ppnNominal = Math.round((subtotal * Number(form.ppn_persen || 0)) / 100);
  const totalNetto = subtotal + ppnNominal - Number(form.diskon_nominal || 0);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSubmitting(true);
    try {
      const payload = {
        ...form,
        items_json: JSON.stringify(
          items.map((it) => ({
            nama_barang: it.nama,
            spesifikasi: it.spec,
            qty: Number(it.qty || 1),
            satuan: it.satuan,
            harga_satuan: Number(it.harga || 0),
            subtotal: Number(it.qty || 1) * Number(it.harga || 0)
          }))
        ),
        subtotal,
        ppn_nominal: ppnNominal,
        total_netto: totalNetto
      };
      if (DATA_MODE === 'api') {
        await apiRequest('/api/operasional/po/submit', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      }
      if (onSubmitted) {
        onSubmitted({
          id: `PO-2026-${Math.floor(200 + Math.random() * 700)}`,
          kind: 'Purchase Order',
          title: form.perihal || items[0]?.nama || 'Purchase Order',
          outlet: form.unit_kerja,
          requester: form.vendor_nama,
          amount: totalNetto,
          date: form.tanggal_po,
          status: 'Pending'
        });
      }
      setSuccess('Purchase Order berhasil dibuat.');
    } catch (err) {
      setError(err.message || 'Gagal membuat PO.');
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
          <h1 className="text-2xl font-bold text-[#1E293B]">Form Purchase Order (PO)</h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Format lengkap sesuai `views/po_form.ejs`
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
            1. Header Vendor &amp; Pengiriman
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Nama Vendor *</label>
              <input type="text" required value={form.vendor_nama} onChange={(e) => setField('vendor_nama', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Nama Dagang Vendor</label>
              <input type="text" value={form.vendor_nama_dagang} onChange={(e) => setField('vendor_nama_dagang', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Unit Kerja / Outlet</label>
              <select value={form.unit_kerja} onChange={(e) => setField('unit_kerja', e.target.value)} className={inputCls}>
                {(companies || []).map((c) => (
                  <option key={c.id} value={c.nama_outlet}>{c.nama_outlet}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#475569] mb-1">Perihal PO *</label>
              <input type="text" required value={form.perihal} onChange={(e) => setField('perihal', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Termin Bayar</label>
              <input type="text" value={form.termin_bayar} onChange={(e) => setField('termin_bayar', e.target.value)} className={inputCls} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#475569] mb-1">Lokasi Kirim</label>
              <input type="text" value={form.lokasi_kirim} onChange={(e) => setField('lokasi_kirim', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Tgl Pengiriman</label>
              <input type="date" value={form.tgl_pengiriman} onChange={(e) => setField('tgl_pengiriman', e.target.value)} className={inputCls} />
            </div>
          </div>
        </section>

        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-3">
          <div className="flex items-center justify-between pb-2 border-b border-[#DCE6E0]">
            <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide">
              2. Item Purchase Order ({items.length})
            </h2>
            <button
              type="button"
              onClick={() => setItems((prev) => [...prev, { nama: '', spec: '', qty: 1, satuan: 'Unit', harga: 0 }])}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#40916C] text-white text-xs font-semibold"
            >
              <IconPlus className="w-3.5 h-3.5" /> Tambah Item
            </button>
          </div>
          {items.map((it, idx) => (
            <div key={idx} className="grid grid-cols-1 sm:grid-cols-[2fr_1.5fr_70px_80px_130px_36px] gap-2 items-center">
              <input
                type="text"
                required
                placeholder="Nama Barang *"
                value={it.nama}
                onChange={(e) => setItems((p) => p.map((r, i) => (i === idx ? { ...r, nama: e.target.value } : r)))}
                className={inputCls}
              />
              <input
                type="text"
                placeholder="Spesifikasi"
                value={it.spec}
                onChange={(e) => setItems((p) => p.map((r, i) => (i === idx ? { ...r, spec: e.target.value } : r)))}
                className={inputCls}
              />
              <input
                type="number"
                min="1"
                value={it.qty}
                onChange={(e) => setItems((p) => p.map((r, i) => (i === idx ? { ...r, qty: e.target.value } : r)))}
                className={`${inputCls} tabular-nums`}
              />
              <input
                type="text"
                value={it.satuan}
                onChange={(e) => setItems((p) => p.map((r, i) => (i === idx ? { ...r, satuan: e.target.value } : r)))}
                className={inputCls}
              />
              <input
                type="number"
                min="0"
                placeholder="Harga"
                value={it.harga}
                onChange={(e) => setItems((p) => p.map((r, i) => (i === idx ? { ...r, harga: e.target.value } : r)))}
                className={`${inputCls} tabular-nums`}
              />
              {items.length > 1 && (
                <button
                  type="button"
                  onClick={() => setItems((p) => p.filter((_, i) => i !== idx))}
                  className="h-10 w-9 inline-flex items-center justify-center rounded-lg border border-[#DCE6E0] text-[#475569] hover:text-red-700"
                >
                  <IconX className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-[#DCE6E0]">
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">PPN (%)</label>
              <input type="number" min="0" value={form.ppn_persen} onChange={(e) => setField('ppn_persen', e.target.value)} className={`${inputCls} tabular-nums`} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1">Diskon (Rp)</label>
              <input type="number" min="0" value={form.diskon_nominal} onChange={(e) => setField('diskon_nominal', e.target.value)} className={`${inputCls} tabular-nums`} />
            </div>
            <div className="flex items-end">
              <div className="w-full h-10 px-3 rounded-lg bg-[#F1F5F9] border border-[#DCE6E0] flex items-center justify-between text-xs">
                <span className="text-[#475569]">Total Netto</span>
                <span className="font-bold text-[#1E293B] tabular-nums">Rp {totalNetto.toLocaleString('id-ID')}</span>
              </div>
            </div>
          </div>
        </section>

        <section className="bg-white border border-[#DCE6E0] rounded-lg p-6  space-y-4">
          <h2 className="text-sm font-bold text-[#1E293B] uppercase tracking-wide pb-2 border-b border-[#DCE6E0]">
            3. Otorisasi &amp; Tanda Tangan
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <input type="text" placeholder="Dibuat Oleh" value={form.dibuat_oleh_nama} onChange={(e) => setField('dibuat_oleh_nama', e.target.value)} className={inputCls} />
            <input type="text" placeholder="Disetujui Oleh" value={form.disetujui_oleh_nama} onChange={(e) => setField('disetujui_oleh_nama', e.target.value)} className={inputCls} />
          </div>
          <SignaturePad label="Tanda Tangan Pembuat PO" value={form.signature_dibuat} onChange={(sig) => setField('signature_dibuat', sig)} />
          <div className="pt-3 border-t border-[#DCE6E0] flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="px-6 h-10 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-sm font-semibold rounded-lg disabled:opacity-60"
            >
              {submitting ? 'Menyimpan...' : 'Buat Purchase Order'}
            </button>
          </div>
        </section>
      </form>
    </div>
  );
}
