import React, { useState } from 'react';

const TABS = ['Monitoring CCTV', 'Mail & Notif ntfy.sh'];

export default function InfraPage({ streams, mailLogs, onSendTestNotif }) {
  const [activeTab, setActiveTab] = useState('Monitoring CCTV');

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#1E293B] tracking-tight">
            CCTV Outlet &amp; Mail Portal
          </h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Status stream Hik-Connect / RTSP outlet serta log SMTP &amp; notifikasi instan ntfy.sh
          </p>
        </div>
        <button
          type="button"
          onClick={onSendTestNotif}
          className="px-4 h-10 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-xs font-semibold rounded-lg transition-colors shrink-0"
        >
          Kirim Tes Notifikasi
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

      {activeTab === 'Monitoring CCTV' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {streams.map((cam) => (
            <div
              key={cam.id}
              className="bg-white border border-[#DCE6E0] rounded-lg overflow-hidden "
            >
              <div className="h-36 bg-slate-900 text-slate-300 flex flex-col items-center justify-center p-4">
                <span className="text-xs font-mono text-emerald-400">{cam.provider}</span>
                <p className="text-sm font-semibold text-white mt-1">{cam.channel}</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  {cam.status === 'Online' ? 'Stream siap (RTSP / HLS)' : 'Koneksi NVR terputus'}
                </p>
              </div>
              <div className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-sm font-bold text-[#1E293B]">{cam.outlet}</p>
                  <p className="text-xs font-mono text-[#475569]">{cam.id}</p>
                </div>
                <span
                  className={`px-2.5 py-0.5 text-xs font-semibold rounded-full border ${
                    cam.status === 'Online'
                      ? 'bg-[#DCFCE7] text-[#14532D] border-[#166534]/30'
                      : 'bg-[#FFDAD6] text-[#93000A] border-[#BA1A1A]/30'
                  }`}
                >
                  {cam.status}
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-white border border-[#DCE6E0] rounded-lg  overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="text-xs font-semibold text-[#475569] bg-[#F1F5F9] border-b border-[#DCE6E0]">
              <tr>
                <th className="px-4 py-3">ID &amp; Kanal</th>
                <th className="px-4 py-3">Tujuan</th>
                <th className="px-4 py-3">Subjek</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Waktu</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {mailLogs.map((m) => (
                <tr key={m.id} className="hover:bg-[#F1F5F9]">
                  <td className="px-4 py-3.5 font-mono text-xs text-[#475569]">
                    {m.id} · {m.kanal}
                  </td>
                  <td className="px-4 py-3.5 text-[#475569]">{m.tujuan}</td>
                  <td className="px-4 py-3.5 font-medium text-[#1E293B]">{m.subjek}</td>
                  <td className="px-4 py-3.5">
                    <span className="px-2 py-0.5 text-xs font-semibold rounded border border-[#166534]/30 bg-[#DCFCE7] text-[#14532D]">
                      {m.status}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 text-right font-mono text-xs text-[#475569]">
                    {m.waktu}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
