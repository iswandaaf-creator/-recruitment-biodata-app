import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { IconEye, IconEyeOff } from '../components/Icons';
import { DATA_MODE, portalApi } from '../services/portalApi';

export default function LoginPage({ onLoginSuccess }) {
  const navigate = useNavigate();
  const [username, setUsername] = useState(DATA_MODE === 'local' ? 'superadmin' : '');
  const [password, setPassword] = useState(DATA_MODE === 'local' ? 'kovportal2026' : '');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setError('Username dan kata sandi wajib diisi.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const res = await portalApi.login(username, password);
      onLoginSuccess(res.user);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err.message || 'Login gagal.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F4F7F5] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-[#DCE6E0] rounded-lg  p-8 animate-fade-in">
        <div className="flex items-center gap-3 mb-6 pb-5 border-b border-[#DCE6E0]">
          <div className="w-10 h-10 rounded-lg bg-[#40916C] text-white font-bold text-lg flex items-center justify-center">
            N
          </div>
          <div>
            <h1 className="text-lg font-bold text-[#1E293B] leading-tight">NusaOps Enterprise</h1>
            <p className="text-xs text-[#475569]">
              Mode: {DATA_MODE === 'api' ? 'Backend SQLite Lokal' : 'Simulasi Lokal'}
            </p>
          </div>
        </div>

        <h2 className="text-xl font-bold text-[#1E293B]">Masuk ke Akun</h2>
        <p className="text-sm text-[#475569] mt-1 mb-5">
          {DATA_MODE === 'api'
            ? 'Masukkan akun portal KOV Anda. Sesi terhubung langsung ke SQLite.'
            : 'Gunakan akun demo lokal untuk mencoba seluruh modul.'}
        </p>

        {error && (
          <div className="mb-4 px-3.5 py-2.5 rounded-lg border border-[#BA1A1A]/30 bg-red-50 text-xs font-medium text-red-800">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-[#475569] mb-1.5" htmlFor="username">
              Username
            </label>
            <input
              id="username"
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full h-11 px-3.5 bg-white border border-[#DCE6E0] rounded-lg text-sm text-[#1E293B] focus:outline-none focus:border-[#52B788] focus:ring-2 focus:ring-emerald-700/20"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#475569] mb-1.5" htmlFor="password">
              Kata Sandi
            </label>
            <div className="relative">
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full h-11 px-3.5 pr-11 bg-white border border-[#DCE6E0] rounded-lg text-sm text-[#1E293B] focus:outline-none focus:border-[#52B788] focus:ring-2 focus:ring-emerald-700/20"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label="Lihat kata sandi"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-[#475569] hover:text-[#1E293B]"
              >
                {showPassword ? <IconEyeOff className="w-4 h-4" /> : <IconEye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full h-11 px-4 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-60"
          >
            {loading ? 'Memverifikasi...' : 'Masuk ke Portal'}
          </button>
        </form>

        <div className="mt-5 pt-4 border-t border-[#DCE6E0] flex justify-between text-xs text-[#475569]">
          <a href="/admin/login" className="text-[#2D6A4F] font-medium hover:underline">
            Login EJS Lama
          </a>
          <a href="/" className="hover:underline">
            Form Biodata Publik
          </a>
        </div>
      </div>
    </div>
  );
}
