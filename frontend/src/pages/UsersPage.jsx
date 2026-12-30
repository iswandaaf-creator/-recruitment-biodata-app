import React, { useEffect, useMemo, useState } from 'react';
import { IconCheck, IconPlus, IconSearch, IconX } from '../components/Icons';

const TABS = ['Semua', 'Aktif', 'Menunggu ACC'];

export default function UsersPage({ users, onApproveUser, onAddUser }) {
  const [activeTab, setActiveTab] = useState('Semua');
  const [search, setSearch] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState({
    username: '',
    nama: '',
    role: 'reviewer',
    outlet: 'KOV Head Office'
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
    return users.filter((u) => {
      if (activeTab === 'Aktif' && u.account_status !== 'active') return false;
      if (activeTab === 'Menunggu ACC' && u.account_status !== 'pending') return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.nama.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q)
      );
    });
  }, [users, activeTab, search]);

  function handleCreate(e) {
    e.preventDefault();
    if (!form.username.trim() || !form.nama.trim()) return;
    onAddUser({
      id: Date.now(),
      username: form.username.trim().toLowerCase(),
      nama: form.nama.trim(),
      role: form.role,
      outlet: form.outlet,
      account_status: 'active'
    });
    setForm({ username: '', nama: '', role: 'reviewer', outlet: 'KOV Head Office' });
    setDrawerOpen(false);
  }

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[#1E293B] tracking-tight">
            User &amp; Hak Akses
          </h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Kelola akun portal, role akses, dan persetujuan akun baru
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="inline-flex items-center justify-center gap-1.5 px-4 h-9 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-sm font-medium rounded-md transition-colors shrink-0"
        >
          <IconPlus className="w-4 h-4" />
          Tambah User
        </button>
      </div>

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

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <IconSearch className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari username, nama, atau role..."
            className="w-full h-9 pl-9 pr-3 bg-white border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788] transition-colors"
          />
        </div>
        <span className="text-xs text-[#475569] tabular-nums">{filtered.length} akun</span>
      </div>

      <div className="bg-white border border-[#DCE6E0] rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs font-semibold text-[#475569] bg-[#F1F5F9] border-b border-[#DCE6E0]">
              <tr>
                <th className="px-4 py-3 font-medium">Pengguna</th>
                <th className="px-4 py-3 font-medium">Role</th>
                <th className="px-4 py-3 font-medium">Outlet</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((u) => (
                <tr key={u.id} className="hover:bg-[#F1F5F9]/60 transition-colors">
                  <td className="px-4 py-3.5">
                    <p className="font-medium text-[#1E293B]">{u.nama}</p>
                    <p className="text-xs font-mono text-slate-400">@{u.username}</p>
                  </td>
                  <td className="px-4 py-3.5">
                    <span className="px-2 py-0.5 text-xs font-mono rounded bg-[#F1F5F9] border border-[#DCE6E0] text-[#475569]">
                      {u.role}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 text-[#475569]">{u.outlet}</td>
                  <td className="px-4 py-3.5">
                    {u.account_status === 'active' ? (
                      <span className="inline-block px-2 py-0.5 text-xs font-medium rounded border border-emerald-200 bg-emerald-50 text-[#2D6A4F]">
                        Aktif
                      </span>
                    ) : (
                      <span className="inline-block px-2 py-0.5 text-xs font-medium rounded border border-amber-200 bg-amber-50 text-amber-800">
                        Menunggu ACC
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    {u.account_status === 'pending' ? (
                      <button
                        type="button"
                        onClick={() => onApproveUser(u.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#40916C] hover:bg-[#2D6A4F] text-white text-xs font-semibold transition-colors"
                      >
                        <IconCheck className="w-3.5 h-3.5" />
                        ACC Akun
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
                  <h2 className="text-base font-semibold text-[#1E293B]">Tambah Akun Portal</h2>
                  <p className="text-xs text-[#475569] mt-0.5">Tetapkan role dan outlet awal</p>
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
                <label className="block text-xs font-medium text-[#475569] mb-1">Nama Lengkap *</label>
                <input
                  type="text"
                  required
                  value={form.nama}
                  onChange={(e) => setForm({ ...form, nama: e.target.value })}
                  placeholder="Nama pengguna"
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1">Username *</label>
                <input
                  type="text"
                  required
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  placeholder="contoh: ops_kemang"
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm focus:outline-none focus:border-[#52B788]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1">Role</label>
                <select
                  value={form.role}
                  onChange={(e) => setForm({ ...form, role: e.target.value })}
                  className="w-full px-3 py-2 border border-[#DCE6E0] rounded-md text-sm bg-white focus:outline-none focus:border-[#52B788]"
                >
                  <option value="reviewer">reviewer</option>
                  <option value="hr">hr</option>
                  <option value="operasional">operasional</option>
                  <option value="it">it</option>
                  <option value="superadmin">superadmin</option>
                </select>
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
                Simpan User
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
