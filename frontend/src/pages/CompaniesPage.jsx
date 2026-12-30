import React, { useEffect, useMemo, useState } from 'react';
import { IconPlus, IconSearch, IconX } from '../components/Icons';

const TABS = ['Semua', 'Holding', 'Outlet'];

export default function CompaniesPage({ companies, onAddCompany }) {
  const [activeTab, setActiveTab] = useState('Semua');
  const [search, setSearch] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState({
    nama_outlet: '',
    nama_perusahaan: '',
    alamat: '',
    telepon: '',
    email: '',
    is_holding: false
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
    return companies.filter((c) => {
      if (activeTab === 'Holding' && !c.is_holding) return false;
      if (activeTab === 'Outlet' && c.is_holding) return false;
      if (!q) return true;
      return (
        c.nama_outlet.toLowerCase().includes(q) ||
        c.nama_perusahaan.toLowerCase().includes(q) ||
        c.alamat.toLowerCase().includes(q)
      );
    });
  }, [companies, activeTab, search]);

  function handleSubmit(e) {
    e.preventDefault();
    if (!form.nama_outlet.trim() || !form.nama_perusahaan.trim() || !form.alamat.trim()) return;
    onAddCompany({
      ...form,
      id: Date.now(),
      status: 'Aktif',
      staff_count: 1
    });
    setForm({
      nama_outlet: '',
      nama_perusahaan: '',
      alamat: '',
      telepon: '',
      email: '',
      is_holding: false
    });
    setDrawerOpen(false);
  }

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Title Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[#1E293B] tracking-tight">
            Perusahaan &amp; Outlet
          </h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Daftar entitas holding dan outlet operasional KOV Groups
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="inline-flex items-center justify-center gap-1.5 px-4 h-9 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-sm font-medium rounded-md transition-colors shrink-0"
        >
          <IconPlus className="w-4 h-4" />
          Tambah Outlet
        </button>
      </div>

      {/* Underline Tabs */}
      <div className="border-b border-[#DCE6E0] flex items-center gap-6">
        {TABS.map((tab) => {
          const isActive = activeTab === tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`pb-2.5 text-sm font-medium border-b-2 transition-colors ${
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

      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <IconSearch className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari outlet, PT, atau alamat..."
            className="w-full h-9 pl-9 pr-3 bg-white border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788] transition-colors"
          />
        </div>
        <span className="text-xs text-[#475569] tabular-nums">{filtered.length} entitas</span>
      </div>

      {/* Table */}
      <div className="bg-white border border-[#DCE6E0] rounded-lg overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#475569]">
            Tidak ada outlet yang cocok dengan pencarian.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs font-semibold text-[#475569] bg-[#F1F5F9] border-b border-[#DCE6E0]">
                <tr>
                  <th className="px-4 py-3 font-medium">Outlet</th>
                  <th className="px-4 py-3 font-medium">Badan hukum</th>
                  <th className="px-4 py-3 font-medium">Kontak</th>
                  <th className="px-4 py-3 font-medium text-right">Karyawan</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((c) => {
                  const initial = c.nama_outlet.charAt(0).toUpperCase();
                  return (
                    <tr key={c.id} className="hover:bg-[#F1F5F9]/60 transition-colors">
                      <td className="px-4 py-3.5">
                        <div className="flex items-start gap-3">
                          <div className="w-8 h-8 rounded-lg bg-[#40916C] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                            {initial}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-[#1E293B]">{c.nama_outlet}</span>
                              {c.is_holding && (
                                <span className="px-1.5 py-0.5 text-[10px] font-mono font-medium bg-emerald-50 text-[#2D6A4F] border border-emerald-200 rounded">
                                  HOLDING
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-400 mt-0.5">{c.alamat}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-[#475569]">{c.nama_perusahaan}</td>
                      <td className="px-4 py-3.5 text-xs text-[#475569]">
                        <div>{c.telepon || '—'}</div>
                        <div className="text-slate-400">{c.email || ''}</div>
                      </td>
                      <td className="px-4 py-3.5 text-right tabular-nums text-[#475569]">
                        {c.staff_count || 0} <span className="text-slate-400">org</span>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="inline-block px-2 py-0.5 text-xs font-medium rounded border border-emerald-200 bg-emerald-50 text-[#2D6A4F]">
                          {c.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add Outlet Slide-over Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div className="fixed inset-0 bg-slate-900/20" onClick={() => setDrawerOpen(false)} />
          <form
            onSubmit={handleSubmit}
            className="relative z-10 w-full max-w-md bg-white border-l border-[#DCE6E0] h-full p-6 flex flex-col justify-between overflow-y-auto animate-drawer"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-4 border-b border-[#DCE6E0]">
                <div>
                  <h2 className="text-base font-semibold text-[#1E293B]">Tambah Outlet Baru</h2>
                  <p className="text-xs text-[#475569] mt-0.5">Simpan sementara di state lokal</p>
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
                <label className="block text-xs font-medium text-[#475569] mb-1">Nama Outlet *</label>
                <input
                  type="text"
                  required
                  value={form.nama_outlet}
                  onChange={(e) => setForm({ ...form, nama_outlet: e.target.value })}
                  placeholder="KOV Coffee Blok M"
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1">Badan Hukum / PT *</label>
                <input
                  type="text"
                  required
                  value={form.nama_perusahaan}
                  onChange={(e) => setForm({ ...form, nama_perusahaan: e.target.value })}
                  placeholder="PT KOV Kreasi Nusantara"
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1">Alamat *</label>
                <input
                  type="text"
                  required
                  value={form.alamat}
                  onChange={(e) => setForm({ ...form, alamat: e.target.value })}
                  placeholder="Jl. Melawai Raya No. 10"
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#475569] mb-1">Telepon</label>
                  <input
                    type="text"
                    value={form.telepon}
                    onChange={(e) => setForm({ ...form, telepon: e.target.value })}
                    placeholder="021-..."
                    className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#475569] mb-1">Email</label>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="outlet@kovgroups.com"
                    className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-sm text-[#475569] pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.is_holding}
                  onChange={(e) => setForm({ ...form, is_holding: e.target.checked })}
                />
                Tandai sebagai Holding
              </label>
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
                Simpan Outlet
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
