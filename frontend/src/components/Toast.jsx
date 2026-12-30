import React from 'react';
import { IconCheck, IconX } from './Icons';

export default function Toast({ message, onClose }) {
  if (!message) return null;
  return (
    <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2.5 bg-slate-900 text-white text-xs font-medium px-3.5 py-2.5 rounded-lg border border-slate-700 animate-fade-in">
      <span className="w-4 h-4 rounded-full bg-[#40916C] flex items-center justify-center shrink-0">
        <IconCheck className="w-3 h-3 text-white" />
      </span>
      <span>{message}</span>
      <button
        type="button"
        onClick={onClose}
        aria-label="Tutup notifikasi"
        className="text-slate-400 hover:text-white ml-1"
      >
        <IconX className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
