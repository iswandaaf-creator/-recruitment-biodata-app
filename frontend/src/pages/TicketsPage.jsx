import React, { useEffect, useMemo, useState } from 'react';
import { IconPlus, IconSearch, IconX } from '../components/Icons';

const TABS = ['Semua', 'Terbuka', 'Proses', 'Selesai'];

const STATUS_BADGE = {
  Terbuka: 'bg-[#FFDAD6] text-[#93000A] border-[#BA1A1A]/30',
  Proses: 'bg-[#FEF3C7] text-[#78350F] border-[#92400E]/30',
  Selesai: 'bg-[#DCFCE7] text-[#14532D] border-[#166534]/30'
};

export default function TicketsPage({ tickets, onUpdateTicketStatus, onAddTicket }) {
  const [activeTab, setActiveTab] = useState('Semua');
  const [search, setSearch] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState({
    judul: '',
    outlet: 'KOV Coffee Kemang',
    kategori: 'IT / CCTV',
    prioritas: 'Sedang',
    pelapor: 'Admin Outlet'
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
    return tickets.filter((t) => {
      if (activeTab !== 'Semua' && t.status !== activeTab) return false;
      if (!q) return true;
      return (
        t.id.toLowerCase().includes(q) ||
        t.judul.toLowerCase().includes(q) ||
        t.outlet.toLowerCase().includes(q)
      );
    });
  }, [tickets, activeTab, search]);

  function handleCreate(e) {
    e.preventDefault();
    if (!form.judul.trim()) return;
    onAddTicket({
      id: `TKT-${Math.floor(100 + Math.random() * 899)}`,
      judul: form.judul.trim(),
      outlet: form.outlet,
      kategori: form.kategori,
      prioritas: form.prioritas,
      pelapor: form.pelapor.trim() || 'Outlet',
      tanggal: new Date().toISOString().slice(0, 10),
      status: 'Terbuka'
    });
    setForm({
      judul: '',
      outlet: 'KOV Coffee Kemang',
      kategori: 'IT / CCTV',
      prioritas: 'Sedang',
      pelapor: 'Admin Outlet'
    });
    setDrawerOpen(false);
  }

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[#1E293B] tracking-tight">
            Tiket Maintenance &amp; IT
          </h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Pelacakan kendala fasilitas outlet, mesin absensi, dan CCTV
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="inline-flex items-center justify-center gap-1.5 px-4 h-9 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-sm font-medium rounded-md transition-colors shrink-0"
        >
          <IconPlus className="w-4 h-4" />
          Buat Tiket
        </button>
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
            placeholder="Cari tiket, kendala, atau outlet..."
            className="w-full h-9 pl-9 pr-3 bg-white border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788] transition-colors"
          />
        </div>
        <span className="text-xs text-[#475569] tabular-nums">{filtered.length} tiket</span>
      </div>

      <div className="bg-white border border-[#DCE6E0] rounded-lg overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#475569]">
            Tidak ada tiket pada filter ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs font-semibold text-[#475569] bg-[#F1F5F9] border-b border-[#DCE6E0]">
                <tr>
                  <th className="px-4 py-3 font-medium">Tiket</th>
                  <th className="px-4 py-3 font-medium">Outlet &amp; kategori</th>
                  <th className="px-4 py-3 font-medium">Prioritas</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Ubah status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((t) => (
                  <tr key={t.id} className="hover:bg-[#F1F5F9]/60 transition-colors">
                    <td className="px-4 py-3.5">
                      <p className="font-medium text-[#1E293B]">{t.judul}</p>
                      <p className="text-xs text-slate-400">
                        <span className="font-mono">{t.id}</span> · {t.pelapor} · {t.tanggal}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="text-[#475569]">{t.outlet}</p>
                      <p className="text-xs text-slate-400">{t.kategori}</p>
                    </td>
                    <td className="px-4 py-3.5 text-[#475569]">{t.prioritas}</td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-block px-2 py-0.5 text-xs font-medium rounded border ${
                          STATUS_BADGE[t.status] || STATUS_BADGE.Terbuka
                        }`}
                      >
                        {t.status}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <select
                        value={t.status}
                        onChange={(e) => onUpdateTicketStatus(t.id, e.target.value)}
                        className="px-2 py-1 text-xs bg-white border border-[#DCE6E0] rounded text-[#475569] focus:outline-none focus:border-[#52B788]"
                      >
                        <option value="Terbuka">Terbuka</option>
                        <option value="Proses">Proses</option>
                        <option value="Selesai">Selesai</option>
                      </select>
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
                  <h2 className="text-base font-semibold text-[#1E293B]">Buat Tiket Kendala</h2>
                  <p className="text-xs text-[#475569] mt-0.5">Laporkan masalah IT atau fasilitas</p>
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
                <label className="block text-xs font-medium text-[#475569] mb-1">Judul Kendala *</label>
                <input
                  type="text"
                  required
                  value={form.judul}
                  onChange={(e) => setForm({ ...form, judul: e.target.value })}
                  placeholder="Contoh: Router kasir sering putus"
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1">Outlet</label>
                <select
                  value={form.outlet}
                  onChange={(e) => setForm({ ...form, outlet: e.target.value })}
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm bg-white focus:outline-none focus:border-[#52B788]"
                >
                  <option value="KOV Head Office">KOV Head Office</option>
                  <option value="KOV Coffee Kemang">KOV Coffee Kemang</option>
                  <option value="KOV Roastery Senopati">KOV Roastery Senopati</option>
                  <option value="KOV Kitchen Menteng">KOV Kitchen Menteng</option>
                  <option value="KOV Express BSD">KOV Express BSD</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#475569] mb-1">Kategori</label>
                  <select
                    value={form.kategori}
                    onChange={(e) => setForm({ ...form, kategori: e.target.value })}
                    className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm bg-white focus:outline-none focus:border-[#52B788]"
                  >
                    <option value="IT / CCTV">IT / CCTV</option>
                    <option value="IT / Absensi">IT / Absensi</option>
                    <option value="ME / Pendingin">ME / Pendingin</option>
                    <option value="GA / Plumbing">GA / Plumbing</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#475569] mb-1">Prioritas</label>
                  <select
                    value={form.prioritas}
                    onChange={(e) => setForm({ ...form, prioritas: e.target.value })}
                    className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm bg-white focus:outline-none focus:border-[#52B788]"
                  >
                    <option value="Rendah">Rendah</option>
                    <option value="Sedang">Sedang</option>
                    <option value="Tinggi">Tinggi</option>
                  </select>
                </div>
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
                Kirim Tiket
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
