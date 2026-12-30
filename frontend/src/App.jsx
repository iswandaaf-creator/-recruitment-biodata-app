import React, { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import CandidatesPage from './pages/CandidatesPage';
import OperationsPage from './pages/OperationsPage';
import ItFinancePage from './pages/ItFinancePage';
import TicketsPage from './pages/TicketsPage';
import AttendancePage from './pages/AttendancePage';
import InfraPage from './pages/InfraPage';
import CompaniesPage from './pages/CompaniesPage';
import UsersPage from './pages/UsersPage';
import CandidateFormPage from './pages/CandidateFormPage';
import PengajuanFormPage from './pages/PengajuanFormPage';
import SuratTugasFormPage from './pages/SuratTugasFormPage';
import PoFormPage from './pages/PoFormPage';
import Toast from './components/Toast';
import CommandPalette from './components/CommandPalette';
import MigrationModal from './components/MigrationModal';
import {
  IconBadge,
  IconBuilding,
  IconCamera,
  IconDashboard,
  IconExternal,
  IconFileText,
  IconLogout,
  IconMenu,
  IconPanelLeft,
  IconReceipt,
  IconSearch,
  IconShield,
  IconUsers,
  IconWrench
} from './components/Icons';
import {
  ALL_ROLES,
  INITIAL_APPROVALS,
  INITIAL_ATTENDANCE_DEVICES,
  INITIAL_CANDIDATES,
  INITIAL_CCTV_STREAMS,
  INITIAL_COMPANIES,
  INITIAL_EMPLOYEES,
  INITIAL_IT_EXPENSES,
  INITIAL_MAIL_LOGS,
  INITIAL_TICKETS,
  INITIAL_USERS
} from './data/portalData';
import { DATA_MODE, portalApi } from './services/portalApi';

const NAV_ITEMS = [
  { to: '/', label: 'Ringkasan' },
  { to: '/candidates', label: 'Kandidat & HR Memo' },
  { to: '/operations', label: 'PO, Pengajuan & ST' },
  { to: '/it-finance', label: 'Keuangan IT & AI' },
  { to: '/tickets', label: 'Tiket Maintenance' },
  { to: '/attendance', label: 'Absensi & Karyawan' },
  { to: '/infra', label: 'CCTV & Mail Portal' },
  { to: '/companies', label: 'Perusahaan & Outlet' },
  { to: '/users', label: 'User & RBAC' },
  { to: '/form-kandidat', label: 'Form Biodata Pelamar' },
  { to: '/form-pengajuan', label: 'Form Pengajuan Barang' },
  { to: '/form-surat-tugas', label: 'Form Surat Tugas' },
  { to: '/form-po', label: 'Form Purchase Order' }
];

function isRouteAllowedForRole(path, role) {
  const r = String(role || '').toLowerCase();
  if (!r || ['superadmin', 'admin', 'admin_lv2'].includes(r)) return true;
  if (path === '/') return true;
  if (r === 'hr') return ['/candidates', '/attendance', '/tickets'].includes(path);
  if (r === 'operasional' || r === 'admin_operasional') {
    return ['/operations', '/tickets', '/attendance'].includes(path);
  }
  if (r === 'it') return ['/it-finance', '/tickets', '/attendance', '/infra'].includes(path);
  if (['fat', 'head', 'leader', 'engineer', 'manager_me', 'general_manager'].includes(r)) {
    return ['/tickets', '/operations'].includes(path);
  }
  if (r === 'user') return ['/candidates'].includes(path);
  if (r === 'karyawan') return ['/attendance'].includes(path);
  return true;
}

function SidebarShell({
  user,
  companies,
  companyScope,
  onChangeCompanyScope,
  onChangeRole,
  onLogout,
  pendingApprovals,
  openTickets,
  onOpenSearch,
  onOpenMigration,
  onRefreshOrReset,
  refreshing,
  children
}) {
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const rawGroups = [
    {
      label: 'Utama',
      items: [{ to: '/', label: 'Ringkasan', icon: IconDashboard }]
    },
    {
      label: 'HR & Rekrutmen',
      items: [
        { to: '/candidates', label: 'Kandidat & HR Memo', icon: IconUsers },
        { to: '/attendance', label: 'Absensi & Karyawan', icon: IconBadge }
      ]
    },
    {
      label: 'Operasional & IT',
      items: [
        {
          to: '/operations',
          label: 'PO, Pengajuan & ST',
          icon: IconFileText,
          badge: pendingApprovals > 0 ? pendingApprovals : null
        },
        { to: '/it-finance', label: 'Keuangan IT & AI', icon: IconReceipt },
        {
          to: '/tickets',
          label: 'Tiket Maintenance',
          icon: IconWrench,
          badge: openTickets > 0 ? openTickets : null
        },
        { to: '/infra', label: 'CCTV & Mail Portal', icon: IconCamera }
      ]
    },
    {
      label: 'Master & RBAC',
      items: [
        { to: '/companies', label: 'Perusahaan & Outlet', icon: IconBuilding },
        { to: '/users', label: 'User & RBAC', icon: IconShield }
      ]
    },
    {
      label: 'Formulir React',
      items: [
        { to: '/form-kandidat', label: 'Form Biodata', icon: IconUsers },
        { to: '/form-pengajuan', label: 'Form Pengajuan BA', icon: IconFileText },
        { to: '/form-surat-tugas', label: 'Form Surat Tugas', icon: IconFileText },
        { to: '/form-po', label: 'Form Purchase Order', icon: IconReceipt }
      ]
    }
  ];

  const groups = rawGroups
    .map((g) => ({
      ...g,
      items: g.items.filter((item) => isRouteAllowedForRole(item.to, user?.role))
    }))
    .filter((g) => g.items.length > 0);

  const currentNav = NAV_ITEMS.find((n) => n.to === location.pathname) || NAV_ITEMS[0];
  const userInitial = (user?.nama || user?.username || 'N').trim().charAt(0).toUpperCase();

  return (
    <div className="min-h-screen bg-[#F4F7F5] text-[#1E293B] flex">
      {/* Crisp White Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 bg-white border-r border-[#DCE6E0] flex flex-col justify-between transition-all duration-100 md:static md:translate-x-0 ${
          collapsed ? 'w-[72px]' : 'w-60'
        } ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          <div className="h-14 px-4 border-b border-[#DCE6E0] flex items-center justify-between gap-2 shrink-0">
            <Link
              to="/"
              onClick={() => setMobileOpen(false)}
              className="flex items-center gap-2.5 min-w-0"
            >
              <div className="w-8 h-8 rounded-lg bg-[#40916C] text-white font-bold text-sm flex items-center justify-center shrink-0">
                K
              </div>
              {!collapsed && (
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[#1E293B] leading-none truncate">
                    NusaOps Portal
                  </p>
                  <p className="text-[11px] font-medium text-[#475569] mt-1 truncate">
                    Sharp Ledger
                  </p>
                </div>
              )}
            </Link>
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              title={collapsed ? 'Lebarkan sidebar' : 'Perkecil sidebar'}
              aria-label={collapsed ? 'Lebarkan sidebar' : 'Perkecil sidebar'}
              className="hidden md:inline-flex p-1.5 rounded-md text-[#475569] hover:text-[#1E293B] hover:bg-[#F4F7F5] transition-colors"
            >
              <IconPanelLeft className="w-4 h-4" />
            </button>
          </div>

          <div className="px-3 pt-3 pb-1">
            <button
              type="button"
              onClick={onOpenSearch}
              title="Cari cepat (Ctrl+K)"
              className={`w-full flex items-center ${
                collapsed ? 'justify-center px-0' : 'justify-between px-3'
              } h-10 rounded-lg border border-[#DCE6E0] bg-[#F1F5F9] hover:bg-[#F4F7F5] text-xs text-[#475569] transition-colors`}
            >
              <span className="flex items-center gap-2">
                <IconSearch className="w-3.5 h-3.5 text-[#475569] shrink-0" aria-hidden="true" />
                {!collapsed && <span>Cari cepat...</span>}
              </span>
              {!collapsed && (
                <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white border border-[#DCE6E0] text-[#475569]">
                  Ctrl K
                </kbd>
              )}
            </button>
          </div>

          <div className="px-3 py-3 space-y-4 overflow-y-auto flex-1">
            {groups.map((group) => (
              <div key={group.label}>
                {!collapsed && (
                  <p className="px-2.5 mb-1 text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                    {group.label}
                  </p>
                )}
                <nav className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = location.pathname === item.to;
                    return (
                      <Link
                        key={item.to}
                        to={item.to}
                        title={collapsed ? item.label : undefined}
                        onClick={() => setMobileOpen(false)}
                        className={`flex items-center ${
                          collapsed ? 'justify-center px-0' : 'justify-between px-3'
                        } h-9 rounded-lg text-sm transition-colors ${
                          active
                            ? 'bg-[#D8F3DC] text-[#1B4332] font-semibold'
                            : 'text-[#475569] hover:text-[#1E293B] hover:bg-[#EFF5F1] font-medium'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            aria-hidden="true"
                            className={`w-4 h-4 shrink-0 ${
                              active ? 'text-[#2D6A4F]' : 'text-[#64748B]'
                            }`}
                          />
                          {!collapsed && <span className="truncate">{item.label}</span>}
                        </span>
                        {!collapsed && item.badge && (
                          <span
                            className={`text-[11px] font-mono font-semibold tabular-nums px-1.5 py-0.5 rounded-full ${
                              active
                                ? 'bg-white text-[#1B4332]'
                                : 'bg-[#FFE8CC] text-[#9C4221]'
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </nav>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="p-3 border-t border-[#DCE6E0] bg-[#F1F5F9] space-y-2">
          {!collapsed && (
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onOpenMigration}
                className="px-2.5 h-8 rounded-lg border border-[#DCE6E0] bg-white hover:border-[#52B788] text-[11px] font-semibold text-[#475569] truncate transition-colors"
              >
                Status API ({DATA_MODE.toUpperCase()})
              </button>
              <a
                href="/admin"
                className="px-2.5 h-8 rounded-lg border border-[#DCE6E0] bg-white hover:border-slate-400 text-[11px] font-semibold text-[#475569] inline-flex items-center justify-center gap-1 transition-colors"
              >
                <span>EJS</span>
                <IconExternal className="w-3 h-3" />
              </a>
            </div>
          )}
          <div
            className={`flex items-center ${
              collapsed ? 'justify-center' : 'justify-between'
            } gap-2 px-1 py-0.5`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-full bg-[#40916C] text-white font-bold text-xs flex items-center justify-center shrink-0">
                {userInitial}
              </div>
              {!collapsed && (
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#1E293B] truncate">
                    {user?.nama || user?.username}
                  </p>
                  <p className="text-[11px] font-mono text-[#475569] truncate">{user?.role}</p>
                </div>
              )}
            </div>
            {!collapsed && (
              <button
                type="button"
                onClick={onLogout}
                title="Keluar"
                aria-label="Keluar"
                className="p-2 rounded-lg text-[#475569] hover:text-red-700 hover:bg-red-50 transition-colors"
              >
                <IconLogout className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </aside>

      {mobileOpen && (
        <div
          className="fixed inset-0 bg-slate-900/30 z-30 md:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 h-14 bg-white border-b border-[#DCE6E0] px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Buka menu"
              className="md:hidden p-2 rounded-lg border border-[#DCE6E0] text-[#475569]"
            >
              <IconMenu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden lg:inline text-[#475569]">NusaOps Enterprise</span>
              <span className="hidden lg:inline text-[#DCE6E0]">/</span>
              <span className="font-bold text-[#1E293B] truncate">{currentNav.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Filter Outlet / Perusahaan"
              value={companyScope}
              onChange={(e) => onChangeCompanyScope(e.target.value)}
              className="hidden sm:block h-9 px-2.5 rounded-lg border border-[#DCE6E0] bg-white text-xs font-medium text-[#475569] focus:outline-none focus:border-[#52B788]"
            >
              <option value="ALL">Semua Outlet</option>
              {companies.map((c) => (
                <option key={c.id} value={c.nama_outlet}>
                  {c.nama_outlet}
                </option>
              ))}
            </select>

            {DATA_MODE === 'local' ? (
              <select
                aria-label="Simulasi Role RBAC"
                value={user?.role || 'superadmin'}
                onChange={(e) => onChangeRole(e.target.value)}
                className="hidden md:block h-9 px-2.5 rounded-lg border border-[#DCE6E0] bg-[#F1F5F9] text-xs font-mono font-semibold text-[#1E293B] focus:outline-none focus:border-[#52B788]"
              >
                {ALL_ROLES.map((r) => (
                  <option key={r} value={r}>
                    role: {r}
                  </option>
                ))}
              </select>
            ) : (
              <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-mono font-semibold text-[#2D6A4F]">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                SQLite Live · {user?.role}
              </span>
            )}

            <button
              type="button"
              onClick={onRefreshOrReset}
              disabled={refreshing}
              className="px-3 h-9 rounded-lg border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] text-xs font-semibold text-[#475569] transition-colors disabled:opacity-60"
            >
              {DATA_MODE === 'api' ? (refreshing ? 'Memuat...' : 'Refresh') : 'Reset'}
            </button>
          </div>
        </header>

        <main className="flex-1 max-w-[1200px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-7">
          {children}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [companyScope, setCompanyScope] = useState('ALL');
  const [candidates, setCandidates] = useState(INITIAL_CANDIDATES);
  const [employees, setEmployees] = useState(INITIAL_EMPLOYEES);
  const [attendanceTimeline, setAttendanceTimeline] = useState([]);
  const [devices, setDevices] = useState(INITIAL_ATTENDANCE_DEVICES);
  const [companies, setCompanies] = useState(INITIAL_COMPANIES);
  const [approvals, setApprovals] = useState(INITIAL_APPROVALS);
  const [itExpenses, setItExpenses] = useState(INITIAL_IT_EXPENSES);
  const [tickets, setTickets] = useState(INITIAL_TICKETS);
  const [cctvStreams] = useState(INITIAL_CCTV_STREAMS);
  const [mailLogs, setMailLogs] = useState(INITIAL_MAIL_LOGS);
  const [users, setUsers] = useState(INITIAL_USERS);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [migrationOpen, setMigrationOpen] = useState(false);

  const loadWorkspace = useCallback(async () => {
    const ws = await portalApi.loadInitialWorkspace();
    setUser(ws.user);
    setCompanies(ws.companies);
    setCandidates(ws.candidates);
    setEmployees(ws.employees);
    setAttendanceTimeline(ws.attendanceTimeline || []);
    setDevices(ws.devices);
    setApprovals(ws.approvals);
    setItExpenses(ws.itExpenses);
    setTickets(ws.tickets);
    setMailLogs(ws.mailLogs);
    setUsers(ws.users);
  }, []);

  useEffect(() => {
    loadWorkspace()
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, [loadWorkspace]);

  useEffect(() => {
    function onKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function showToast(msg) {
    setToast(msg);
    setTimeout(() => setToast((curr) => (curr === msg ? '' : curr)), 2600);
  }

  async function handleRefreshOrReset() {
    if (DATA_MODE === 'api') {
      setRefreshing(true);
      try {
        await loadWorkspace();
        showToast('Data SQLite diperbarui');
      } catch (err) {
        showToast(err.message || 'Gagal memuat ulang data');
      } finally {
        setRefreshing(false);
      }
      return;
    }
    setCompanyScope('ALL');
    setCandidates(INITIAL_CANDIDATES);
    setEmployees(INITIAL_EMPLOYEES);
    setDevices(INITIAL_ATTENDANCE_DEVICES);
    setCompanies(INITIAL_COMPANIES);
    setApprovals(INITIAL_APPROVALS);
    setItExpenses(INITIAL_IT_EXPENSES);
    setTickets(INITIAL_TICKETS);
    setMailLogs(INITIAL_MAIL_LOGS);
    setUsers(INITIAL_USERS);
    showToast('Seluruh data simulasi lokal direset ke awal');
  }

  const filterByScope = (list) =>
    companyScope === 'ALL' ? list : list.filter((item) => item.outlet === companyScope);

  const scopedCandidates = filterByScope(candidates);
  const scopedEmployees = filterByScope(employees);
  const scopedAttendanceTimeline = filterByScope(attendanceTimeline);
  const scopedApprovals = filterByScope(approvals);
  const scopedTickets = filterByScope(tickets);
  const scopedExpenses = filterByScope(itExpenses);
  const scopedDevices = filterByScope(devices);
  const scopedStreams = filterByScope(cctvStreams);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F4F7F5] flex items-center justify-center text-sm font-medium text-[#475569]">
        Memuat workspace KOV Portal...
      </div>
    );
  }

  const pendingApprovals = scopedApprovals.filter((a) => a.status === 'Pending').length;
  const openTickets = scopedTickets.filter((t) => t.status !== 'Selesai').length;

  const shellProps = {
    user,
    companies,
    companyScope,
    onChangeCompanyScope: (val) => {
      setCompanyScope(val);
      showToast(val === 'ALL' ? 'Menampilkan semua outlet' : `Scope outlet: ${val}`);
    },
    onChangeRole: (role) => {
      setUser((prev) => ({ ...prev, role }));
      showToast(`Simulasi role aktif: ${role}`);
    },
    onLogout: async () => {
      try {
        await portalApi.logout();
      } finally {
        setUser(null);
      }
    },
    pendingApprovals,
    openTickets,
    onOpenSearch: () => setSearchOpen(true),
    onOpenMigration: () => setMigrationOpen(true),
    onRefreshOrReset: handleRefreshOrReset,
    refreshing
  };

  return (
    <BrowserRouter basename="/app">
      <Routes>
        <Route
          path="/login"
          element={
            user ? (
              <Navigate to="/" replace />
            ) : (
              <LoginPage
                onLoginSuccess={async (u) => {
                  setUser(u);
                  if (DATA_MODE === 'api') {
                    await loadWorkspace().catch(() => {});
                  }
                }}
              />
            )
          }
        />
        <Route
          path="/"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <DashboardPage
                  candidates={scopedCandidates}
                  companies={companies}
                  employees={scopedEmployees}
                  attendanceTimeline={scopedAttendanceTimeline}
                  approvals={scopedApprovals}
                  itExpenses={scopedExpenses}
                  tickets={scopedTickets}
                  onUpdateApproval={async (id, st) => {
                    const target = approvals.find((a) => a.id === id);
                    try {
                      await portalApi.updateApprovalStatus(target, st);
                      setApprovals((prev) => prev.map((a) => (a.id === id ? { ...a, status: st } : a)));
                      showToast(`${id} ${st.toLowerCase()}`);
                    } catch (err) {
                      showToast(err.message || 'Gagal memperbarui status');
                    }
                  }}
                  onOpenMigration={() => setMigrationOpen(true)}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/candidates"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <CandidatesPage
                  candidates={scopedCandidates}
                  onUpdateStatus={async (id, st) => {
                    try {
                      await portalApi.updateCandidateStatus(id, st);
                      setCandidates((prev) => prev.map((c) => (c.id === id ? { ...c, status: st } : c)));
                      showToast(`Status kandidat diubah ke ${st}`);
                    } catch (err) {
                      showToast(err.message || 'Gagal mengubah status kandidat');
                    }
                  }}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/operations"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <OperationsPage
                  approvals={scopedApprovals}
                  onUpdateApproval={async (id, st) => {
                    const target = approvals.find((a) => a.id === id);
                    try {
                      await portalApi.updateApprovalStatus(target, st);
                      setApprovals((prev) => prev.map((a) => (a.id === id ? { ...a, status: st } : a)));
                      showToast(`${id} ${st.toLowerCase()}`);
                    } catch (err) {
                      showToast(err.message || 'Gagal memperbarui status');
                    }
                  }}
                  onAddApproval={(item) => {
                    setApprovals((prev) => [item, ...prev]);
                    showToast(`Pengajuan ${item.id} dibuat`);
                  }}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/it-finance"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <ItFinancePage
                  expenses={scopedExpenses}
                  onAddExpense={(exp) => {
                    setItExpenses((prev) => [exp, ...prev]);
                    showToast(`Invoice ${exp.id} disimpan`);
                  }}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/tickets"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <TicketsPage
                  tickets={scopedTickets}
                  onUpdateTicketStatus={async (id, st) => {
                    const target = tickets.find((t) => t.id === id);
                    try {
                      await portalApi.updateTicketStatus(target, st);
                      setTickets((prev) => prev.map((t) => (t.id === id ? { ...t, status: st } : t)));
                      showToast(`Tiket ${id} diperbarui ke ${st}`);
                    } catch (err) {
                      showToast(err.message || 'Gagal memperbarui tiket');
                    }
                  }}
                  onAddTicket={(tkt) => {
                    setTickets((prev) => [tkt, ...prev]);
                    showToast(`Tiket ${tkt.id} dikirim`);
                  }}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/attendance"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <AttendancePage
                  employees={scopedEmployees}
                  devices={scopedDevices}
                  onSyncDevices={async () => {
                    try {
                      await portalApi.syncDevices();
                      setDevices((prev) => prev.map((d) => ({ ...d, status: 'Online', last_sync: 'Baru saja' })));
                      showToast('Seluruh mesin absensi outlet berhasil disinkronkan');
                    } catch (err) {
                      showToast(err.message || 'Gagal sinkronisasi mesin');
                    }
                  }}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/infra"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <InfraPage
                  streams={scopedStreams}
                  mailLogs={mailLogs}
                  onSendTestNotif={() => {
                    setMailLogs((prev) => [
                      {
                        id: `MAIL-${Math.floor(50 + Math.random() * 40)}`,
                        tujuan: 'kov-alerts',
                        subjek: 'Tes Notifikasi Portal React (ntfy.sh)',
                        kanal: 'ntfy.sh',
                        status: 'Terkirim',
                        waktu: 'Baru saja'
                      },
                      ...prev
                    ]);
                    showToast('Tes notifikasi ntfy.sh terkirim');
                  }}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/companies"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <CompaniesPage
                  companies={companies}
                  onAddCompany={async (c) => {
                    const res = await portalApi.createCompany(c);
                    setCompanies((prev) => [res.company || c, ...prev]);
                    showToast(`Outlet ${c.nama_outlet} ditambahkan`);
                  }}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/users"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <UsersPage
                  users={users}
                  onApproveUser={async (id) => {
                    try {
                      await portalApi.approveUser(id);
                      setUsers((prev) =>
                        prev.map((u) => (u.id === id ? { ...u, account_status: 'active' } : u))
                      );
                      showToast('Akun pengguna disetujui');
                    } catch (err) {
                      showToast(err.message || 'Gagal menyetujui akun');
                    }
                  }}
                  onAddUser={(u) => {
                    setUsers((prev) => [...prev, u]);
                    showToast(`Akun @${u.username} ditambahkan`);
                  }}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/form-kandidat"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <CandidateFormPage
                  onSubmitted={(cand) => {
                    setCandidates((prev) => [cand, ...prev]);
                    showToast('Biodata pelamar tersimpan');
                  }}
                />
              </SidebarShell>
            ) : (
              <div className="min-h-screen bg-[#F4F7F5] p-4 sm:p-8">
                <CandidateFormPage />
              </div>
            )
          }
        />
        <Route
          path="/form-pengajuan"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <PengajuanFormPage
                  companies={companies}
                  onSubmitted={(item) => {
                    setApprovals((prev) => [item, ...prev]);
                    showToast('Pengajuan barang dikirim');
                  }}
                />
              </SidebarShell>
            ) : (
              <div className="min-h-screen bg-[#F4F7F5] p-4 sm:p-8">
                <PengajuanFormPage companies={companies} />
              </div>
            )
          }
        />
        <Route
          path="/form-surat-tugas"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <SuratTugasFormPage
                  companies={companies}
                  onSubmitted={(item) => {
                    setApprovals((prev) => [item, ...prev]);
                    showToast('Surat tugas dikirim');
                  }}
                />
              </SidebarShell>
            ) : (
              <div className="min-h-screen bg-[#F4F7F5] p-4 sm:p-8">
                <SuratTugasFormPage companies={companies} />
              </div>
            )
          }
        />
        <Route
          path="/form-po"
          element={
            user ? (
              <SidebarShell {...shellProps}>
                <PoFormPage
                  companies={companies}
                  onSubmitted={(item) => {
                    setApprovals((prev) => [item, ...prev]);
                    showToast('Purchase Order dibuat');
                  }}
                />
              </SidebarShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route path="*" element={<Navigate to={user ? '/' : '/login'} replace />} />
      </Routes>

      <CommandPalette
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        navItems={NAV_ITEMS}
        candidates={candidates}
        companies={companies}
        approvals={approvals}
        tickets={tickets}
      />
      <MigrationModal open={migrationOpen} onClose={() => setMigrationOpen(false)} />
      <Toast message={toast} onClose={() => setToast('')} />
    </BrowserRouter>
  );
}
