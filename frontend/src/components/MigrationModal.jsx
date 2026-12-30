import React from 'react';
import { DATA_MODE, MIGRATION_ENDPOINTS } from '../services/portalApi';
import { IconX } from './Icons';

export default function MigrationModal({ open, onClose }) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-slate-900/25" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl bg-white border border-[#DCE6E0] rounded-lg shadow-lg overflow-hidden animate-fade-in">
        <div className="px-5 py-4 border-b border-[#DCE6E0] flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#1E293B]">
              Peta Kesiapan Migrasi Backend
            </h2>
            <p className="text-xs text-[#475569] mt-0.5">
              Mode aktif saat ini:{' '}
              <span className="font-mono font-semibold text-[#2D6A4F] uppercase">{DATA_MODE}</span>{' '}
              (ubah <code className="font-mono">VITE_API_MODE=api</code> saat siap produksi)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="p-1.5 rounded-md border border-[#DCE6E0] text-[#475569] hover:text-[#1E293B]"
          >
            <IconX className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto divide-y divide-slate-100">
          {MIGRATION_ENDPOINTS.map((row) => (
            <div key={row.module} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-[#1E293B]">{row.module}</p>
                <p className="text-xs font-mono text-[#475569] mt-0.5">{row.apiEndpoint}</p>
              </div>
              <span className="inline-block self-start sm:self-center px-2 py-0.5 text-[11px] font-medium rounded border border-emerald-200 bg-emerald-50 text-[#2D6A4F]">
                {row.status}
              </span>
            </div>
          ))}
        </div>

        <div className="px-5 py-3 border-t border-[#DCE6E0] bg-[#F1F5F9] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-xs font-medium rounded-md"
          >
            Mengerti
          </button>
        </div>
      </div>
    </div>
  );
}
