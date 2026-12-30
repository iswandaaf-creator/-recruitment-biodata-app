import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { IconPlus, IconSearch, IconX } from '../components/Icons';

const TABS = ['Semua', 'Review', 'Interview', 'Lolos', 'Ditolak'];

const STATUS_BADGE = {
  Lolos: 'bg-[#DCFCE7] text-[#14532D] border-[#166534]/30',
  Interview: 'bg-[#FEF3C7] text-[#78350F] border-[#92400E]/30',
  Review: 'bg-[#F4F7F5] text-[#1E293B] border-[#DCE6E0]',
  Ditolak: 'bg-[#FFDAD6] text-[#93000A] border-[#BA1A1A]/30'
};

export default function CandidatesPage({ candidates, onUpdateStatus }) {
  const [activeTab, setActiveTab] = useState('Semua');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(null);

  const selected = useMemo(
    () => candidates.find((c) => c.id === selectedId) || null,
    [candidates, selectedId]
  );

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape') setSelectedId(null);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return candidates.filter((c) => {
      if (activeTab !== 'Semua' && c.status !== activeTab) return false;
      if (!q) return true;
      return (
        c.nama.toLowerCase().includes(q) ||
        c.posisi.toLowerCase().includes(q) ||
        c.outlet.toLowerCase().includes(q)
      );
    });
  }, [candidates, activeTab, search]);

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Title Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold text-[#1E293B] tracking-tight">Kandidat</h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Klik baris kandidat untuk membuka panel detail dan mengubah tahap seleksi
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <a
            href="/api/export/excel"
            className="inline-flex items-center justify-center px-3.5 h-9 border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] text-[#475569] text-xs font-semibold rounded-lg transition-colors"
          >
            Export Excel (.xlsx)
          </a>
          <Link
            to="/form-kandidat"
            className="inline-flex items-center justify-center gap-1.5 px-3.5 h-9 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-xs font-semibold rounded-lg transition-colors"
          >
            <IconPlus className="w-4 h-4" />
            Form Kandidat
          </Link>
        </div>
      </div>

      {/* Underline Tabs */}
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

      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <IconSearch className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama, posisi, atau outlet..."
            className="w-full h-9 pl-9 pr-3 bg-white border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788] transition-colors"
          />
        </div>
        <span className="text-xs text-[#475569] tabular-nums">{filtered.length} kandidat</span>
      </div>

      {/* Clean Table */}
      <div className="bg-white border border-[#DCE6E0] rounded-lg overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#475569]">
            Tidak ada kandidat pada filter ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs font-semibold text-[#475569] bg-[#F1F5F9] border-b border-[#DCE6E0]">
                <tr>
                  <th className="px-4 py-3 font-medium">Nama kandidat</th>
                  <th className="px-4 py-3 font-medium">Posisi &amp; divisi</th>
                  <th className="px-4 py-3 font-medium">Outlet tujuan</th>
                  <th className="px-4 py-3 font-medium text-right">Pengalaman</th>
                  <th className="px-4 py-3 font-medium">Tahap</th>
                  <th className="px-4 py-3 font-medium text-right">Export</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((c) => {
                  const initial = c.nama.charAt(0).toUpperCase();
                  return (
                    <tr
                      key={c.id}
                      onClick={() => setSelectedId(c.id)}
                      className="cursor-pointer hover:bg-[#F1F5F9]/70 transition-colors"
                    >
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-full bg-[#40916C] text-white text-xs font-bold flex items-center justify-center shrink-0">
                            {initial}
                          </div>
                          <div>
                            <p className="font-medium text-[#1E293B]">{c.nama}</p>
                            <p className="text-xs text-slate-400">{c.domisili}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="text-[#1E293B]">{c.posisi}</p>
                        <p className="text-xs text-slate-400">{c.divisi}</p>
                      </td>
                      <td className="px-4 py-3.5 text-[#475569]">{c.outlet}</td>
                      <td className="px-4 py-3.5 text-right tabular-nums text-[#475569]">
                        {c.pengalaman_tahun} <span className="text-slate-400">thn</span>
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-block px-2 py-0.5 text-xs font-medium rounded border ${
                            STATUS_BADGE[c.status] || STATUS_BADGE.Review
                          }`}
                        >
                          {c.status}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <a
                          href={`/api/export/pdf/${c.id}`}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center px-2.5 py-1 rounded border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#475569]"
                        >
                          PDF
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Slide-over Detail Drawer */}
      {selected && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div
            className="fixed inset-0 bg-slate-900/20"
            onClick={() => setSelectedId(null)}
          />
          <div className="relative z-10 w-full max-w-md bg-white border-l border-[#DCE6E0] h-full p-6 flex flex-col justify-between overflow-y-auto animate-drawer">
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#DCE6E0]">
                <div>
                  <p className="text-xs font-mono text-slate-400">ID #{selected.id}</p>
                  <h2 className="text-lg font-semibold text-[#1E293B] mt-0.5">{selected.nama}</h2>
                  <p className="text-sm text-[#475569]">
                    {selected.posisi} · {selected.divisi}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  aria-label="Tutup detail"
                  className="p-1.5 rounded-md border border-[#DCE6E0] text-[#475569] hover:text-[#1E293B]"
                >
                  <IconX className="w-4 h-4" />
                </button>
              </div>

              <dl className="space-y-3 text-sm">
                <div className="flex justify-between py-2 border-b border-slate-100">
                  <dt className="text-[#475569]">Outlet tujuan</dt>
                  <dd className="font-medium text-[#1E293B]">{selected.outlet}</dd>
                </div>
                <div className="flex justify-between py-2 border-b border-slate-100">
                  <dt className="text-[#475569]">Domisili</dt>
                  <dd className="text-[#1E293B]">{selected.domisili}</dd>
                </div>
                <div className="flex justify-between py-2 border-b border-slate-100">
                  <dt className="text-[#475569]">Nomor telepon</dt>
                  <dd className="font-mono text-[#1E293B]">{selected.telepon}</dd>
                </div>
                <div className="flex justify-between py-2 border-b border-slate-100">
                  <dt className="text-[#475569]">Pengalaman</dt>
                  <dd className="tabular-nums text-[#1E293B]">{selected.pengalaman_tahun} tahun</dd>
                </div>
                <div className="flex justify-between py-2 border-b border-slate-100">
                  <dt className="text-[#475569]">Tanggal melamar</dt>
                  <dd className="tabular-nums text-[#1E293B]">{selected.tanggal_lamar}</dd>
                </div>
              </dl>

              <div className="pt-2">
                <p className="text-xs font-medium text-[#475569] mb-2">Ubah tahap seleksi</p>
                <div className="grid grid-cols-2 gap-2">
                  {['Review', 'Interview', 'Lolos', 'Ditolak'].map((st) => {
                    const current = selected.status === st;
                    return (
                      <button
                        key={st}
                        type="button"
                        onClick={() => onUpdateStatus(selected.id, st)}
                        className={`py-2 px-3 rounded-md text-xs font-medium border transition-colors ${
                          current
                            ? 'bg-emerald-50 border-[#52B788] text-[#2D6A4F]'
                            : 'bg-white border-[#DCE6E0] text-[#475569] hover:bg-[#F1F5F9]'
                        }`}
                      >
                        {st}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 mt-6">
              <a
                href={`/api/export/pdf/${selected.id}`}
                target="_blank"
                rel="noreferrer"
                className="flex-1 py-2 text-center bg-[#40916C] hover:bg-[#2D6A4F] rounded-md text-sm font-semibold text-white"
              >
                Export PDF
              </a>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="flex-1 py-2 border border-[#DCE6E0] rounded-md text-sm font-medium text-[#475569] hover:bg-[#F1F5F9]"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
