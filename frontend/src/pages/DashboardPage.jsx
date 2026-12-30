import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import ActivityChart from '../components/ActivityChart';
import { IconCheck, IconX } from '../components/Icons';

const STATUS_STYLE = {
  Lolos: 'bg-[#DCFCE7] text-[#14532D] border-[#166534]/30',
  Interview: 'bg-[#FEF3C7] text-[#78350F] border-[#92400E]/30',
  Review: 'bg-[#F4F7F5] text-[#1E293B] border-[#DCE6E0]',
  Pending: 'bg-[#FEF3C7] text-[#78350F] border-[#92400E]/30',
  Disetujui: 'bg-[#DCFCE7] text-[#14532D] border-[#166534]/30',
  Ditolak: 'bg-[#FFDAD6] text-[#93000A] border-[#BA1A1A]/30'
};

const METRIC_CONFIG = {
  all: {
    label: 'Semua Aktivitas',
    title: 'Tren Seluruh Aktivitas Portal',
    unit: 'aktivitas',
    valueType: 'count',
    series: [
      { key: 'candidates', label: 'Pelamar', color: '#2D6A4F' },
      { key: 'approvals', label: 'PO & Pengajuan', color: '#D97706' },
      { key: 'tickets', label: 'Tiket', color: '#7C3AED' },
      { key: 'attendance', label: 'Absensi', color: '#2563EB' }
    ]
  },
  candidates: {
    label: 'Rekrutmen',
    title: 'Tren Pelamar Masuk',
    unit: 'kandidat',
    valueType: 'count',
    series: [{ key: 'candidates', label: 'Pelamar Masuk', color: '#2D6A4F' }]
  },
  approvals: {
    label: 'Operasional',
    title: 'Tren Pengajuan, PO & Surat Tugas',
    unit: 'dokumen',
    valueType: 'count',
    series: [{ key: 'approvals', label: 'PO, BA & ST', color: '#D97706' }]
  },
  tickets: {
    label: 'Tiket',
    title: 'Tren Tiket Kendala Outlet',
    unit: 'tiket',
    valueType: 'count',
    series: [{ key: 'tickets', label: 'Tiket Masuk', color: '#7C3AED' }]
  },
  itExpenses: {
    label: 'Biaya IT',
    title: 'Tren Pengeluaran IT',
    unit: 'transaksi',
    valueType: 'currency',
    series: [{ key: 'itExpenses', label: 'Nominal IT', color: '#0F766E' }]
  },
  attendance: {
    label: 'Absensi',
    title: 'Tren Tap Absensi Outlet',
    unit: 'tap absen',
    valueType: 'count',
    series: [{ key: 'attendance', label: 'Log Absensi', color: '#2563EB' }]
  }
};

function formatRupiah(num) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0
  }).format(num || 0);
}

function normalizeIsoDate(raw) {
  if (!raw) return '';
  const str = String(raw).trim();
  const isoMatch = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const dmyMatch = str.match(/^(\d{2})[/-](\d{2})[/-](\d{4})/);
  if (dmyMatch) return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  return '';
}

function buildDateRange(days) {
  const result = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const shortFmt = new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'short' });
  const fullFmt = new Intl.DateTimeFormat('id-ID', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });

  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const iso = `${yyyy}-${mm}-${dd}`;
    result.push({
      iso,
      label: days <= 7 ? shortFmt.format(d) : `${dd}/${mm}`,
      fullDate: fullFmt.format(d)
    });
  }
  return result;
}

export default function DashboardPage({
  candidates = [],
  companies = [],
  employees = [],
  attendanceTimeline = [],
  approvals = [],
  itExpenses = [],
  tickets = [],
  onUpdateApproval,
  onOpenMigration
}) {
  const [chartMetric, setChartMetric] = useState('all');
  const [timeframe, setTimeframe] = useState(14);
  const [chartMode, setChartMode] = useState('area');
  const [activeBreakdown, setActiveBreakdown] = useState(null);

  const pendingApprovals = approvals.filter((a) => a.status === 'Pending');
  const openTickets = tickets.filter((t) => t.status !== 'Selesai');
  const hadirCount = employees.filter((e) => e.status_absen === 'Hadir').length;
  const totalStaff = companies.reduce((sum, c) => sum + (c.staff_count || 0), 0);
  const maxStaff = Math.max(...companies.map((c) => c.staff_count || 1), 1);

  const { chartData, summaryStats } = useMemo(() => {
    const days = buildDateRange(timeframe);
    const prevDays = buildDateRange(timeframe * 2).slice(0, timeframe);

    const countByDate = (list, dateGetter, valueGetter = () => 1) => {
      const map = new Map();
      for (const item of list) {
        const iso = normalizeIsoDate(dateGetter(item));
        if (!iso) continue;
        map.set(iso, (map.get(iso) || 0) + (Number(valueGetter(item)) || 0));
      }
      return map;
    };

    const candMap = countByDate(candidates, (c) => c.tanggal_lamar);
    const appMap = countByDate(approvals, (a) => a.date);
    const ticketMap = countByDate(tickets, (t) => t.tanggal);
    const itMap = countByDate(itExpenses, (e) => e.tanggal, (e) => e.nominal || 0);
    const attMap = countByDate(attendanceTimeline, (a) => a.day, (a) => a.total || 0);

    const rows = days.map((d) => ({
      ...d,
      candidates: candMap.get(d.iso) || 0,
      approvals: appMap.get(d.iso) || 0,
      tickets: ticketMap.get(d.iso) || 0,
      itExpenses: itMap.get(d.iso) || 0,
      attendance: attMap.get(d.iso) || 0
    }));

    const activeSeries = METRIC_CONFIG[chartMetric].series;
    const sumRow = (r) => activeSeries.reduce((acc, s) => acc + (r[s.key] || 0), 0);

    const currentTotal = rows.reduce((acc, r) => acc + sumRow(r), 0);
    const prevRows = prevDays.map((d) => ({
      candidates: candMap.get(d.iso) || 0,
      approvals: appMap.get(d.iso) || 0,
      tickets: ticketMap.get(d.iso) || 0,
      itExpenses: itMap.get(d.iso) || 0,
      attendance: attMap.get(d.iso) || 0
    }));
    const prevTotal = prevRows.reduce((acc, r) => acc + sumRow(r), 0);

    let peakRow = rows[0] || null;
    let peakVal = 0;
    for (const r of rows) {
      const v = sumRow(r);
      if (v >= peakVal) {
        peakVal = v;
        peakRow = r;
      }
    }

    const avgPerDay = rows.length ? Math.round(currentTotal / rows.length) : 0;
    const deltaPct =
      prevTotal > 0
        ? Math.round(((currentTotal - prevTotal) / prevTotal) * 100)
        : currentTotal > 0
          ? 100
          : 0;

    return {
      chartData: rows,
      summaryStats: {
        currentTotal,
        prevTotal,
        avgPerDay,
        peakVal,
        peakLabel: peakRow ? peakRow.label : '-',
        deltaPct
      }
    };
  }, [candidates, approvals, tickets, itExpenses, attendanceTimeline, timeframe, chartMetric]);

  const breakdowns = useMemo(() => {
    const totalCand = Math.max(candidates.length, 1);
    const totalApp = Math.max(approvals.length, 1);
    const totalTkt = Math.max(tickets.length, 1);
    const totalItNominal = itExpenses.reduce((s, e) => s + (Number(e.nominal) || 0), 0);
    const totalPoNominal = approvals.reduce((s, a) => s + (Number(a.amount) || 0), 0);

    return [
      {
        id: 'candidates',
        title: 'Status Seleksi Pelamar',
        total: `${candidates.length} pelamar`,
        to: '/candidates',
        segments: [
          { label: 'Lolos', count: candidates.filter((c) => c.status === 'Lolos').length, color: '#2D6A4F' },
          { label: 'Interview', count: candidates.filter((c) => c.status === 'Interview').length, color: '#D97706' },
          { label: 'Review', count: candidates.filter((c) => !['Lolos', 'Interview', 'Ditolak'].includes(c.status)).length, color: '#64748B' },
          { label: 'Ditolak', count: candidates.filter((c) => c.status === 'Ditolak').length, color: '#DC2626' }
        ].map((seg) => ({ ...seg, pct: Math.round((seg.count / totalCand) * 100) }))
      },
      {
        id: 'approvals',
        title: 'Persetujuan PO, BA & ST',
        total: formatRupiah(totalPoNominal),
        to: '/operations',
        segments: [
          { label: 'Disetujui', count: approvals.filter((a) => a.status === 'Disetujui').length, color: '#2D6A4F' },
          { label: 'Pending', count: approvals.filter((a) => a.status === 'Pending').length, color: '#D97706' },
          { label: 'Ditolak', count: approvals.filter((a) => a.status === 'Ditolak').length, color: '#DC2626' }
        ].map((seg) => ({ ...seg, pct: Math.round((seg.count / totalApp) * 100) }))
      },
      {
        id: 'tickets',
        title: 'Progres Tiket Outlet',
        total: `${tickets.length} tiket`,
        to: '/tickets',
        segments: [
          { label: 'Selesai', count: tickets.filter((t) => t.status === 'Selesai').length, color: '#2D6A4F' },
          { label: 'Proses', count: tickets.filter((t) => t.status === 'Proses').length, color: '#7C3AED' },
          { label: 'Terbuka', count: tickets.filter((t) => t.status === 'Terbuka').length, color: '#D97706' }
        ].map((seg) => ({ ...seg, pct: Math.round((seg.count / totalTkt) * 100) }))
      },
      {
        id: 'it',
        title: 'Rekap Belanja IT',
        total: formatRupiah(totalItNominal),
        to: '/it-finance',
        segments: [
          { label: 'Transaksi', count: itExpenses.length, color: '#0F766E', pct: itExpenses.length > 0 ? 100 : 0 }
        ]
      }
    ];
  }, [candidates, approvals, tickets, itExpenses]);

  const metricCfg = METRIC_CONFIG[chartMetric];
  const isUp = summaryStats.deltaPct >= 0;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#1E293B] tracking-tight">
            Ringkasan Operasional
          </h1>
          <p className="text-sm text-[#475569] mt-0.5">
            Pantau rekrutmen, kehadiran outlet, pengadaan, dan tiket secara real-time
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenMigration}
            className="px-3.5 h-10 border border-[#DCE6E0] bg-white hover:bg-[#F1F5F9] text-[#475569] text-xs font-semibold rounded-lg transition-colors"
          >
            Peta Migrasi API
          </button>
          <Link
            to="/operations"
            className="inline-flex items-center justify-center px-4 h-10 bg-[#40916C] hover:bg-[#2D6A4F] text-white text-xs font-semibold rounded-lg transition-colors"
          >
            Tinjau Pengajuan ({pendingApprovals.length})
          </Link>
        </div>
      </div>

      {/* 4-Card Pastel KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Link
          to="/candidates"
          className="bg-[#EAF7EF] border border-[#C6E6D3] hover:border-[#74C69D] rounded-xl p-4 transition-colors"
        >
          <p className="text-xs font-semibold text-[#2D6A4F] uppercase tracking-wide">
            Pelamar Aktif
          </p>
          <p className="text-2xl font-bold text-[#1B4332] tabular-nums mt-2">
            {candidates.length}
          </p>
          <p className="text-xs font-medium text-[#2D6A4F] mt-1">
            {candidates.filter((c) => c.status === 'Lolos').length} lolos seleksi
          </p>
        </Link>

        <Link
          to="/attendance"
          className="bg-[#EAF4FC] border border-[#C7E0F4] hover:border-[#7FB3D5] rounded-xl p-4 transition-colors"
        >
          <p className="text-xs font-semibold text-[#1E568A] uppercase tracking-wide">
            Hadir Hari Ini
          </p>
          <p className="text-2xl font-bold text-[#133A5E] tabular-nums mt-2">
            {hadirCount}{' '}
            <span className="text-sm font-medium text-[#5A82A6]">/ {employees.length}</span>
          </p>
          <p className="text-xs text-[#2E5F8A] mt-1">Dari {companies.length} outlet aktif</p>
        </Link>

        <Link
          to="/operations"
          className="bg-[#FFF4E6] border border-[#F8D8B4] hover:border-[#F0B27A] rounded-xl p-4 transition-colors"
        >
          <p className="text-xs font-semibold text-[#9C4221] uppercase tracking-wide">
            Menunggu ACC
          </p>
          <p className="text-2xl font-bold text-[#7B341E] tabular-nums mt-2">
            {pendingApprovals.length}
          </p>
          <p className="text-xs font-medium text-[#9C4221] mt-1">PO &amp; Surat Tugas</p>
        </Link>

        <Link
          to="/tickets"
          className="bg-[#F3EEFA] border border-[#DFD2F2] hover:border-[#B79CED] rounded-xl p-4 transition-colors"
        >
          <p className="text-xs font-semibold text-[#5B3A82] uppercase tracking-wide">
            Tiket Terbuka
          </p>
          <p className="text-2xl font-bold text-[#3B235A] tabular-nums mt-2">
            {openTickets.length}
          </p>
          <p className="text-xs text-[#5B3A82] mt-1">Maintenance &amp; IT outlet</p>
        </Link>
      </div>

      {/* Main Row: Interactive Summary Chart + Approval Inbox */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 bg-white border border-[#DCE6E0] rounded-lg p-5">
          <div className="flex flex-col gap-3 mb-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-[#1E293B]">{metricCfg.title}</h2>
                  <span
                    className={`px-2 py-0.5 text-[11px] font-mono font-semibold rounded-full border ${
                      isUp
                        ? 'bg-[#DCFCE7] text-[#166534] border-[#86EFAC]'
                        : 'bg-[#FEE2E2] text-[#991B1B] border-[#FCA5A5]'
                    }`}
                  >
                    {isUp ? '▲' : '▼'} {summaryStats.deltaPct > 0 ? `+${summaryStats.deltaPct}` : summaryStats.deltaPct}%
                  </span>
                </div>
                <p className="text-xs text-[#475569] mt-0.5 tabular-nums">
                  Total{' '}
                  <span className="font-semibold text-[#1E293B]">
                    {metricCfg.valueType === 'currency'
                      ? formatRupiah(summaryStats.currentTotal)
                      : `${summaryStats.currentTotal} ${metricCfg.unit}`}
                  </span>{' '}
                  dalam {timeframe} hari terakhir · Puncak{' '}
                  <span className="font-semibold text-[#1E293B]">
                    {metricCfg.valueType === 'currency'
                      ? formatRupiah(summaryStats.peakVal)
                      : summaryStats.peakVal}
                  </span>{' '}
                  ({summaryStats.peakLabel})
                </p>
              </div>

              {/* Timeframe & Mode Controls */}
              <div className="flex items-center gap-1.5">
                <div className="inline-flex p-0.5 rounded-lg bg-[#F4F7F5] border border-[#DCE6E0]">
                  {[7, 14, 30].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setTimeframe(d)}
                      className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors ${
                        timeframe === d
                          ? 'bg-white text-[#1B4332] shadow-sm'
                          : 'text-[#64748B] hover:text-[#1E293B]'
                      }`}
                    >
                      {d}H
                    </button>
                  ))}
                </div>
                <div className="inline-flex p-0.5 rounded-lg bg-[#F4F7F5] border border-[#DCE6E0]">
                  {[
                    { id: 'area', label: 'Kurva' },
                    { id: 'bar', label: 'Batang' }
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setChartMode(m.id)}
                      className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors ${
                        chartMode === m.id
                          ? 'bg-white text-[#1B4332] shadow-sm'
                          : 'text-[#64748B] hover:text-[#1E293B]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Metric Tabs */}
            <div className="flex flex-wrap gap-1.5 p-1 rounded-lg bg-[#F4F7F5] border border-[#DCE6E0]">
              {Object.entries(METRIC_CONFIG).map(([key, cfg]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setChartMetric(key)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-all ${
                    chartMetric === key
                      ? 'bg-[#40916C] text-white shadow-sm'
                      : 'text-[#475569] hover:text-[#1E293B] hover:bg-white/60'
                  }`}
                >
                  {cfg.label}
                </button>
              ))}
            </div>
          </div>

          <ActivityChart
            data={chartData}
            series={metricCfg.series}
            mode={chartMode}
            valueType={metricCfg.valueType}
          />
        </section>

        <section className="lg:col-span-5 bg-white border border-[#DCE6E0] rounded-lg flex flex-col">
          <div className="px-5 py-3.5 border-b border-[#DCE6E0] flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#1E293B]">Inbox Persetujuan</h2>
            <Link to="/operations" className="text-xs font-semibold text-[#2D6A4F] hover:underline">
              Lihat semua →
            </Link>
          </div>
          <div className="divide-y divide-slate-200 flex-1">
            {approvals.slice(0, 4).map((item) => (
              <div key={item.id} className="p-4 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-mono font-semibold text-[#475569]">
                      {item.id}
                    </span>
                    <span
                      className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${
                        STATUS_STYLE[item.status] || STATUS_STYLE.Pending
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-[#1E293B] mt-1 truncate">{item.title}</p>
                  <p className="text-xs text-[#475569] tabular-nums mt-0.5">
                    {item.requester} · <span className="font-semibold">{formatRupiah(item.amount)}</span>
                  </p>
                </div>
                {item.status === 'Pending' && (
                  <div className="flex items-center gap-1.5 shrink-0 mt-1">
                    <button
                      type="button"
                      onClick={() => onUpdateApproval(item.id, 'Disetujui')}
                      title="Setujui"
                      aria-label={`Setujui ${item.id}`}
                      className="w-8 h-8 inline-flex items-center justify-center rounded-lg bg-[#40916C] hover:bg-[#2D6A4F] text-white transition-colors"
                    >
                      <IconCheck className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateApproval(item.id, 'Ditolak')}
                      title="Tolak"
                      aria-label={`Tolak ${item.id}`}
                      className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-[#DCE6E0] hover:bg-red-50 hover:text-red-700 hover:border-[#BA1A1A]/30 text-[#475569] transition-colors"
                    >
                      <IconX className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            ))}
            {approvals.length === 0 && (
              <div className="p-6 text-center text-xs text-[#64748B]">
                Belum ada pengajuan masuk pada scope ini.
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Interactive Status Composition Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {breakdowns.map((card) => {
          const isFocused = activeBreakdown === card.id;
          return (
            <div
              key={card.id}
              onMouseEnter={() => setActiveBreakdown(card.id)}
              onMouseLeave={() => setActiveBreakdown(null)}
              className={`bg-white border rounded-lg p-4 transition-all ${
                isFocused ? 'border-[#40916C] shadow-sm' : 'border-[#DCE6E0]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-[#1E293B]">{card.title}</h3>
                <Link to={card.to} className="text-[11px] font-semibold text-[#2D6A4F] hover:underline">
                  Detail →
                </Link>
              </div>
              <p className="text-sm font-bold text-[#1B4332] tabular-nums mt-1">{card.total}</p>

              {/* Stacked smooth progress bar */}
              <div className="h-2.5 w-full rounded-full bg-[#F4F7F5] overflow-hidden flex mt-3">
                {card.segments.map((seg) =>
                  seg.pct > 0 ? (
                    <div
                      key={seg.label}
                      title={`${seg.label}: ${seg.count} (${seg.pct}%)`}
                      className="h-full transition-all duration-300"
                      style={{
                        width: `${seg.pct}%`,
                        backgroundColor: seg.color
                      }}
                    />
                  ) : null
                )}
              </div>

              <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2.5">
                {card.segments.map((seg) => (
                  <span
                    key={seg.label}
                    className="inline-flex items-center gap-1 text-[11px] text-[#475569] tabular-nums"
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: seg.color }}
                    />
                    {seg.label}: <strong className="text-[#1E293B]">{seg.count}</strong>
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* Bottom Row: Candidates + Headcount */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 bg-white border border-[#DCE6E0] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#DCE6E0] flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#1E293B]">Kandidat Terbaru</h2>
            <Link to="/candidates" className="text-xs font-semibold text-[#2D6A4F] hover:underline">
              Lihat semua →
            </Link>
          </div>
          <div className="divide-y divide-slate-200">
            {candidates.slice(0, 4).map((c) => (
              <div
                key={c.id}
                className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#F1F5F9] transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-[#40916C] text-white text-xs font-bold flex items-center justify-center shrink-0">
                    {c.nama.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#1E293B] truncate">{c.nama}</p>
                    <p className="text-xs text-[#475569] truncate">
                      {c.posisi} · {c.outlet}
                    </p>
                  </div>
                </div>
                <span
                  className={`px-2.5 py-0.5 text-xs font-semibold rounded border shrink-0 ${
                    STATUS_STYLE[c.status] || STATUS_STYLE.Review
                  }`}
                >
                  {c.status}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="lg:col-span-5 bg-white border border-[#DCE6E0] rounded-lg p-5">
          <div className="flex items-center justify-between pb-3 border-b border-[#DCE6E0]">
            <h2 className="text-sm font-bold text-[#1E293B]">Distribusi Karyawan Outlet</h2>
            <span className="text-xs font-semibold text-[#475569] tabular-nums">{totalStaff} org</span>
          </div>
          <div className="mt-4 space-y-3.5">
            {companies.map((c) => {
              const pct = Math.round(((c.staff_count || 0) / maxStaff) * 100);
              return (
                <div key={c.id} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#1E293B] truncate">{c.nama_outlet}</span>
                    <span className="tabular-nums font-mono font-medium text-[#475569]">
                      {c.staff_count || 0} org
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[#F4F7F5] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#40916C] transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
