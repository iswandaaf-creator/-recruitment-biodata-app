import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { IconCheck, IconPlus, IconSearch, IconX } from '../components/Icons';

const TABS = ['Semua', 'Pending', 'Disetujui', 'Ditolak'];

const STATUS_BADGE = {
  Pending: 'bg-[#FEF3C7] text-[#78350F] border-[#92400E]/30',
  Disetujui: 'bg-[#DCFCE7] text-[#14532D] border-[#166534]/30',
  Ditolak: 'bg-[#FFDAD6] text-[#93000A] border-[#BA1A1A]/30'
};

function formatRupiah(num) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0
  }).format(num || 0);
}

export default function OperationsPage({ approvals, onUpdateApproval, onAddApproval }) {
  const [activeTab, setActiveTab] = useState('Semua');
  const [search, setSearch] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState({
    kind: 'Purchase Order',
    title: '',
    outlet: 'KOV Coffee Kemang',
    requester: 'Hendra (Operasional)',
    amount: ''
  });

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape') setDrawerOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return approvals.filter((item) => {
      if (activeTab !== 'Semua' && item.status !== activeTab) return false;
      if (!q) return true;
      return (
        item.id.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.requester.toLowerCase().includes(q)
      );
    });
  }, [approvals, activeTab, search]);

  const totalNominal = useMemo(
    () => filtered.reduce((sum, item) => sum + (item.amount || 0), 0),
    [filtered]
  );

  function handleCreate(e) {
    e.preventDefault();
    if (!form.title.trim()) return;
    const prefix = form.kind === 'Surat Tugas' ? 'ST' : 'PO';
    onAddApproval({
      id: `${prefix}-2026-${Math.floor(200 + Math.random() * 700)}`,
      kind: form.kind,
      title: form.title.trim(),
      outlet: form.outlet,
      requester: form.requester.trim() || 'Admin',
      amount: Number(form.amount) || 0,
      date: new Date().toISOString().slice(0, 10),
      status: 'Pending'
    });
    setForm({
      kind: 'Purchase Order',
      title: '',
      outlet: 'KOV Coffee Kemang',
      requester: 'Hendra (Operasional)',
      amount: ''
    });
    setDrawerOpen(false);
  }

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[#1E293B] tracking-tight">
            Purchase Order &amp; Surat Tugas
          </h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Pengajuan belanja operasional, surat tugas lapangan, dan persetujuan
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Link
            to="/form-pengajuan"
            className="inline-flex items-center justify-center px-3 h-9 border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] text-[#475569] text-xs font-semibold rounded-lg transition-colors"
          >
            Form BA
          </Link>
          <Link
            to="/form-surat-tugas"
            className="inline-flex items-center justify-center px-3 h-9 border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] text-[#475569] text-xs font-semibold rounded-lg transition-colors"
          >
            Form Surat Tugas
          </Link>
          <Link
            to="/form-po"
            className="inline-flex items-center justify-center px-3 h-9 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-xs font-semibold rounded-lg transition-colors"
          >
            + Form PO
          </Link>
          <a
            href="/api/operasional/po/export/excel"
            className="inline-flex items-center justify-center px-3.5 h-9 border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] text-[#475569] text-xs font-semibold rounded-lg transition-colors"
          >
            Export PO Excel
          </a>
        </div>
      </div>

      <div className="border-b border-[#DCE6E0] flex items-center gap-6 overflow-x-auto">
        {TABS.map((tab) => {
          const isActive = activeTab === tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`pb-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
                isActive
                  ? 'border-[#52B788] text-[#1E293B]'
                  : 'border-transparent text-[#475569] hover:text-[#1E293B]'
              }`}
            >
              {tab}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <IconSearch className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nomor PO, judul, atau pemohon..."
            className="w-full h-9 pl-9 pr-3 bg-white border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788] transition-colors"
          />
        </div>
        <div className="text-xs text-[#475569] tabular-nums">
          {filtered.length} pengajuan · Total{' '}
          <span className="font-medium text-[#1E293B]">{formatRupiah(totalNominal)}</span>
        </div>
      </div>

      <div className="bg-white border border-[#DCE6E0] rounded-lg overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#475569]">
            Tidak ada pengajuan pada filter ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs font-semibold text-[#475569] bg-[#F1F5F9] border-b border-[#DCE6E0]">
                <tr>
                  <th className="px-4 py-3 font-medium">Nomor &amp; jenis</th>
                  <th className="px-4 py-3 font-medium">Keperluan</th>
                  <th className="px-4 py-3 font-medium">Pemohon</th>
                  <th className="px-4 py-3 font-medium text-right">Estimasi biaya</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((item) => (
                  <tr key={item.id} className="hover:bg-[#F1F5F9]/60 transition-colors">
                    <td className="px-4 py-3.5">
                      <p className="font-mono text-xs font-medium text-[#1E293B]">{item.id}</p>
                      <p className="text-xs text-slate-400">{item.kind}</p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="font-medium text-[#1E293B]">{item.title}</p>
                      <p className="text-xs text-slate-400">{item.date}</p>
                    </td>
                    <td className="px-4 py-3.5 text-[#475569]">{item.requester}</td>
                    <td className="px-4 py-3.5 text-right tabular-nums font-medium text-[#1E293B]">
                      {formatRupiah(item.amount)}
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-block px-2 py-0.5 text-xs font-medium rounded border ${
                          STATUS_BADGE[item.status] || STATUS_BADGE.Pending
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {item.rawId && (
                          <a
                            href={
                              item.kind === 'Surat Tugas'
                                ? `/api/operasional/surat-tugas/export/pdf/${item.rawId}`
                                : item.kind === 'Pengajuan Barang'
                                ? `/api/operasional/export/pdf/${item.rawId}`
                                : `/api/operasional/po/export/pdf/${item.rawId}`
                            }
                            target="_blank"
                            rel="noreferrer"
                            className="px-2 py-1 rounded border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#475569]"
                          >
                            PDF
                          </a>
                        )}
                        {item.status === 'Pending' && (
                          <>
                            <button
                              type="button"
                              onClick={() => onUpdateApproval(item.id, 'Disetujui')}
                              title="Setujui"
                              className="p-1.5 rounded-md bg-[#40916C] hover:bg-[#2D6A4F] text-white transition-colors"
                            >
                              <IconCheck className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onUpdateApproval(item.id, 'Ditolak')}
                              title="Tolak"
                              className="p-1.5 rounded border border-[#DCE6E0] hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-[#475569] transition-colors"
                            >
                              <IconX className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {drawerOpen && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div className="fixed inset-0 bg-slate-900/20" onClick={() => setDrawerOpen(false)} />
          <form
            onSubmit={handleCreate}
            className="relative z-10 w-full max-w-md bg-white border-l border-[#DCE6E0] h-full p-6 flex flex-col justify-between overflow-y-auto animate-drawer"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-4 border-b border-[#DCE6E0]">
                <div>
                  <h2 className="text-base font-semibold text-[#1E293B]">Buat Pengajuan Baru</h2>
                  <p className="text-xs text-[#475569] mt-0.5">Purchase Order atau Surat Tugas</p>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Tutup"
                  className="p-1.5 rounded-md border border-[#DCE6E0] text-[#475569] hover:text-[#1E293B]"
                >
                  <IconX className="w-4 h-4" />
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1">Jenis Dokumen</label>
                <select
                  value={form.kind}
                  onChange={(e) => setForm({ ...form, kind: e.target.value })}
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm bg-white focus:outline-none focus:border-[#52B788]"
                >
                  <option value="Purchase Order">Purchase Order</option>
                  <option value="Surat Tugas">Surat Tugas</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1">Judul / Keperluan *</label>
                <input
                  type="text"
                  required
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="Contoh: Pengadaan Grinder Kopi — Senopati"
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1">Estimasi Biaya (Rp)</label>
                <input
                  type="number"
                  min="0"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  placeholder="5000000"
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm tabular-nums focus:outline-none focus:border-[#52B788]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1">Pemohon</label>
                <input
                  type="text"
                  value={form.requester}
                  onChange={(e) => setForm({ ...form, requester: e.target.value })}
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>
            </div>

            <div className="flex items-center gap-2 pt-6 border-t border-[#DCE6E0] mt-6">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="flex-1 py-2 border border-[#DCE6E0] rounded-md text-sm font-medium text-[#475569] hover:bg-[#F1F5F9]"
              >
                Batal
              </button>
              <button
                type="submit"
                className="flex-1 py-2 bg-[#40916C] hover:bg-[#2D6A4F] text-white rounded-md text-sm font-medium transition-colors"
              >
                Ajukan
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
