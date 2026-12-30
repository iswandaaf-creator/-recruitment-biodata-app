import React, { useMemo, useState } from 'react';
import { IconPlus, IconSearch, IconX } from '../components/Icons';

function formatRupiah(num) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0
  }).format(num || 0);
}

export default function ItFinancePage({ expenses, onAddExpense }) {
  const [search, setSearch] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [form, setForm] = useState({
    vendor: '',
    deskripsi: '',
    outlet: 'KOV Head Office',
    nominal: '',
    metode_scan: 'AI Gemini'
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return expenses.filter(
      (e) =>
        !q ||
        e.vendor.toLowerCase().includes(q) ||
        e.deskripsi.toLowerCase().includes(q) ||
        e.outlet.toLowerCase().includes(q)
    );
  }, [expenses, search]);

  const totalExpense = useMemo(
    () => filtered.reduce((sum, e) => sum + (e.nominal || 0), 0),
    [filtered]
  );

  function handleSimulateScan() {
    setScanning(true);
    setTimeout(() => {
      setForm({
        vendor: 'PT Nusantara Cloud & Fiber',
        deskripsi: 'Switch Manageable 16-Port PoE + Kabel Cat6',
        outlet: 'KOV Coffee Kemang',
        nominal: '3450000',
        metode_scan: 'AI Gemini'
      });
      setScanning(false);
    }, 500);
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!form.vendor.trim() || !form.deskripsi.trim()) return;
    onAddExpense({
      id: `INV-IT-${Math.floor(100 + Math.random() * 899)}`,
      vendor: form.vendor.trim(),
      deskripsi: form.deskripsi.trim(),
      outlet: form.outlet,
      nominal: Number(form.nominal) || 0,
      tanggal: new Date().toISOString().slice(0, 10),
      metode_scan: form.metode_scan,
      file_invoice: 'invoice_scan_lokal.pdf'
    });
    setForm({ vendor: '', deskripsi: '', outlet: 'KOV Head Office', nominal: '', metode_scan: 'AI Gemini' });
    setScannerOpen(false);
  }

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#1E293B] tracking-tight">
            Keuangan IT &amp; AI Invoice Scanner
          </h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Rekap pengeluaran IT, sinkronisasi PO otomatis, dan ekstraksi invoice OCR / Gemini
          </p>
        </div>
        <button
          type="button"
          onClick={() => setScannerOpen(true)}
          className="inline-flex items-center justify-center gap-1.5 px-4 h-10 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-xs font-semibold rounded-lg transition-colors shrink-0"
        >
          <IconPlus className="w-4 h-4" />
          Scan / Catat Invoice
        </button>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <IconSearch className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari vendor, item, atau outlet..."
            className="w-full h-10 pl-9 pr-3 bg-white border border-[#DCE6E0] rounded-lg text-sm focus:outline-none focus:border-[#52B788]"
          />
        </div>
        <div className="text-xs text-[#475569] tabular-nums">
          {filtered.length} invoice · Total{' '}
          <span className="font-bold text-[#1E293B]">{formatRupiah(totalExpense)}</span>
        </div>
      </div>

      <div className="bg-white border border-[#DCE6E0] rounded-lg  overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs font-semibold text-[#475569] bg-[#F1F5F9] border-b border-[#DCE6E0]">
              <tr>
                <th className="px-4 py-3">Invoice &amp; Vendor</th>
                <th className="px-4 py-3">Deskripsi Belanja</th>
                <th className="px-4 py-3">Outlet</th>
                <th className="px-4 py-3">Metode</th>
                <th className="px-4 py-3 text-right">Nominal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map((item) => (
                <tr key={item.id} className="hover:bg-[#F1F5F9] transition-colors">
                  <td className="px-4 py-3.5">
                    <p className="font-semibold text-[#1E293B]">{item.vendor}</p>
                    <p className="text-xs font-mono text-[#475569]">
                      {item.id} · {item.tanggal}
                    </p>
                  </td>
                  <td className="px-4 py-3.5">
                    <p className="text-[#1E293B]">{item.deskripsi}</p>
                    <p className="text-xs font-mono text-[#2D6A4F]">{item.file_invoice}</p>
                  </td>
                  <td className="px-4 py-3.5 text-[#475569]">{item.outlet}</td>
                  <td className="px-4 py-3.5">
                    <span className="px-2 py-0.5 text-xs font-medium rounded border border-[#DCE6E0] bg-[#F1F5F9] text-[#475569]">
                      {item.metode_scan}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 text-right font-semibold tabular-nums text-[#1E293B]">
                    {formatRupiah(item.nominal)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {scannerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="fixed inset-0 bg-slate-900/30" onClick={() => setScannerOpen(false)} />
          <form
            onSubmit={handleSubmit}
            className="relative z-10 w-full max-w-md bg-white border-l border-[#DCE6E0] h-full p-6 flex flex-col justify-between overflow-y-auto animate-drawer"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-4 border-b border-[#DCE6E0]">
                <div>
                  <h2 className="text-base font-bold text-[#1E293B]">AI / OCR Invoice Scanner</h2>
                  <p className="text-xs text-[#475569] mt-0.5">
                    Simulasi ekstraksi otomatis sebelum simpan ke rekap IT
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setScannerOpen(false)}
                  aria-label="Tutup"
                  className="p-1.5 rounded-md border border-[#DCE6E0] text-[#475569] hover:text-[#1E293B]"
                >
                  <IconX className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3.5 rounded-lg border border-emerald-200 bg-emerald-50 flex items-center justify-between gap-3">
                <div className="text-xs text-[#14532D]">
                  <p className="font-semibold">Uji Scan Invoice Sampel</p>
                  <p className="text-[#2D6A4F]/80">Isi field otomatis via AI Gemini</p>
                </div>
                <button
                  type="button"
                  onClick={handleSimulateScan}
                  disabled={scanning}
                  className="px-3 py-1.5 rounded-md bg-[#40916C] hover:bg-[#2D6A4F] text-white text-xs font-semibold shrink-0"
                >
                  {scanning ? 'Memindai...' : 'Auto-Scan'}
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#475569] mb-1">Vendor *</label>
                <input
                  type="text"
                  required
                  value={form.vendor}
                  onChange={(e) => setForm({ ...form, vendor: e.target.value })}
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-lg text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#475569] mb-1">Deskripsi *</label>
                <input
                  type="text"
                  required
                  value={form.deskripsi}
                  onChange={(e) => setForm({ ...form, deskripsi: e.target.value })}
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-lg text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#475569] mb-1">Nominal (Rp)</label>
                  <input
                    type="number"
                    required
                    value={form.nominal}
                    onChange={(e) => setForm({ ...form, nominal: e.target.value })}
                    className="w-full px-3 py-2 border border-[#DCE6E0] rounded-lg text-sm tabular-nums focus:outline-none focus:border-[#52B788]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#475569] mb-1">Metode</label>
                  <select
                    value={form.metode_scan}
                    onChange={(e) => setForm({ ...form, metode_scan: e.target.value })}
                    className="w-full px-3 py-2 border border-[#DCE6E0] rounded-lg text-sm bg-white focus:outline-none focus:border-[#52B788]"
                  >
                    <option value="AI Gemini">AI Gemini</option>
                    <option value="OCR Tesseract">OCR Tesseract</option>
                    <option value="Manual">Manual</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-6 border-t border-[#DCE6E0] mt-6">
              <button
                type="button"
                onClick={() => setScannerOpen(false)}
                className="flex-1 py-2.5 border border-[#DCE6E0] rounded-lg text-sm font-medium text-[#475569] hover:bg-[#F1F5F9]"
              >
                Batal
              </button>
              <button
                type="submit"
                className="flex-1 py-2.5 bg-[#40916C] hover:bg-[#2D6A4F] text-white rounded-lg text-sm font-semibold"
              >
                Simpan Invoice
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
