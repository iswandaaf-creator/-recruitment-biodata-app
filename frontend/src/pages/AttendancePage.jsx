import React, { useMemo, useState } from 'react';
import { IconSearch } from '../components/Icons';

const TABS = ['Log Absensi', 'Mesin Outlet'];

const ABSEN_BADGE = {
  Hadir: 'bg-[#DCFCE7] text-[#14532D] border-[#166534]/30',
  Terlambat: 'bg-[#FEF3C7] text-[#78350F] border-[#92400E]/30',
  Izin: 'bg-[#F4F7F5] text-[#1E293B] border-[#DCE6E0]'
};

export default function AttendancePage({ employees, devices, onSyncDevices }) {
  const [activeTab, setActiveTab] = useState('Log Absensi');
  const [search, setSearch] = useState('');

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter(
      (e) =>
        !q ||
        e.nama.toLowerCase().includes(q) ||
        e.outlet.toLowerCase().includes(q) ||
        e.sumber.toLowerCase().includes(q)
    );
  }, [employees, search]);

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#1E293B] tracking-tight">
            Absensi Multi-Sumber &amp; Karyawan
          </h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Sinkronisasi ZKTeco ADMS, Hikvision ISAPI, LAN Connector, dan Mobile Selfie
          </p>
        </div>
        <button
          type="button"
          onClick={onSyncDevices}
          className="px-4 h-10 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-xs font-semibold rounded-lg transition-colors shrink-0"
        >
          Sync Semua Mesin
        </button>
      </div>

      <div className="border-b border-[#DCE6E0] flex items-center gap-6">
        {TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setActiveTab(tab)}
            className={`pb-2.5 text-sm font-semibold border-b-2 transition-colors ${
              activeTab === tab
                ? 'border-[#52B788] text-[#1E293B]'
                : 'border-transparent text-[#475569] hover:text-[#1E293B]'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {activeTab === 'Log Absensi' ? (
        <>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:w-72">
              <IconSearch className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari karyawan, outlet, atau sumber..."
                className="w-full h-10 pl-9 pr-3 bg-white border border-[#DCE6E0] rounded-lg text-sm focus:outline-none focus:border-[#52B788]"
              />
            </div>
            <span className="text-xs text-[#475569] tabular-nums">
              {filteredEmployees.length} karyawan
            </span>
          </div>

          <div className="bg-white border border-[#DCE6E0] rounded-lg  overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs font-semibold text-[#475569] bg-[#F1F5F9] border-b border-[#DCE6E0]">
                  <tr>
                    <th className="px-4 py-3">Karyawan</th>
                    <th className="px-4 py-3">Outlet &amp; Jabatan</th>
                    <th className="px-4 py-3">Sumber Log</th>
                    <th className="px-4 py-3 text-right">Jam Masuk</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredEmployees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-[#F1F5F9] transition-colors">
                      <td className="px-4 py-3.5">
                        <p className="font-semibold text-[#1E293B]">{emp.nama}</p>
                        <p className="text-xs font-mono text-[#475569]">{emp.id}</p>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="text-[#1E293B]">{emp.outlet}</p>
                        <p className="text-xs text-[#475569]">{emp.jabatan}</p>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-[#475569]">{emp.sumber}</td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[#1E293B]">
                        {emp.jam_masuk}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-block px-2 py-0.5 text-xs font-semibold rounded border ${
                            ABSEN_BADGE[emp.status_absen] || ABSEN_BADGE.Hadir
                          }`}
                        >
                          {emp.status_absen}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {devices.map((d) => (
            <div
              key={d.id}
              className="bg-white border border-[#DCE6E0] rounded-lg p-5  flex items-start justify-between gap-3"
            >
              <div>
                <p className="text-xs font-mono text-[#475569]">{d.id} · {d.sn}</p>
                <p className="text-base font-bold text-[#1E293B] mt-1">{d.outlet}</p>
                <p className="text-xs text-[#475569] mt-0.5">{d.merk}</p>
                <p className="text-xs text-[#475569] mt-2">Sync terakhir: {d.last_sync}</p>
              </div>
              <span
                className={`px-2.5 py-0.5 text-xs font-semibold rounded-full border ${
                  d.status === 'Online'
                    ? 'bg-[#DCFCE7] text-[#14532D] border-[#166534]/30'
                    : 'bg-[#FFDAD6] text-[#93000A] border-[#BA1A1A]/30'
                }`}
              >
                {d.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
