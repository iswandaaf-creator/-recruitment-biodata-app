import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { IconSearch, IconX } from './Icons';

export default function CommandPalette({
  open,
  onClose,
  navItems,
  candidates,
  companies,
  approvals,
  tickets
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  useEffect(() => {
    function onKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (open) onClose();
      } else if (e.key === 'Escape' && open) {
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = [];

    navItems.forEach((n) => {
      if (!q || n.label.toLowerCase().includes(q)) {
        list.push({ id: `nav-${n.to}`, title: n.label, sub: 'Halaman Modul', to: n.to });
      }
    });

    if (q) {
      candidates
        .filter((c) => c.nama.toLowerCase().includes(q) || c.posisi.toLowerCase().includes(q))
        .slice(0, 3)
        .forEach((c) =>
          list.push({
            id: `cand-${c.id}`,
            title: c.nama,
            sub: `Kandidat · ${c.posisi} (${c.status})`,
            to: '/candidates'
          })
        );

      companies
        .filter((c) => c.nama_outlet.toLowerCase().includes(q))
        .slice(0, 3)
        .forEach((c) =>
          list.push({
            id: `comp-${c.id}`,
            title: c.nama_outlet,
            sub: `Outlet · ${c.nama_perusahaan}`,
            to: '/companies'
          })
        );

      approvals
        .filter((a) => a.title.toLowerCase().includes(q) || a.id.toLowerCase().includes(q))
        .slice(0, 3)
        .forEach((a) =>
          list.push({
            id: `po-${a.id}`,
            title: `${a.id} — ${a.title}`,
            sub: `${a.kind} · ${a.status}`,
            to: '/operations'
          })
        );

      tickets
        .filter((t) => t.judul.toLowerCase().includes(q) || t.id.toLowerCase().includes(q))
        .slice(0, 3)
        .forEach((t) =>
          list.push({
            id: `tkt-${t.id}`,
            title: `${t.id} — ${t.judul}`,
            sub: `Tiket · ${t.outlet}`,
            to: '/tickets'
          })
        );
    }

    return list;
  }, [query, navItems, candidates, companies, approvals, tickets]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4">
      <div className="fixed inset-0 bg-slate-900/25" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg bg-white border border-[#DCE6E0] rounded-lg shadow-lg overflow-hidden animate-fade-in">
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[#DCE6E0]">
          <IconSearch className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari modul, kandidat, outlet, PO, atau tiket..."
            className="flex-1 text-sm text-[#1E293B] bg-transparent focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-[#475569]"
          >
            <IconX className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
          {results.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#475569]">
              Tidak ditemukan hasil untuk "{query}"
            </div>
          ) : (
            results.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  navigate(item.to);
                  onClose();
                }}
                className="w-full text-left px-4 py-2.5 hover:bg-[#F1F5F9] flex items-center justify-between gap-3 transition-colors"
              >
                <div>
                  <p className="text-sm font-medium text-[#1E293B]">{item.title}</p>
                  <p className="text-xs text-[#475569]">{item.sub}</p>
                </div>
                <span className="text-xs font-mono text-[#2D6A4F]">Buka →</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
