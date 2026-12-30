import React, { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Fritsch-Carlson monotone cubic spline path generator.
 * Produces smooth curves between points without overshooting below baseline.
 */
function buildMonotonePath(points) {
  if (!points.length) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }

  const n = points.length;
  const dx = new Array(n - 1);
  const dy = new Array(n - 1);
  const slopes = new Array(n - 1);

  for (let i = 0; i < n - 1; i++) {
    dx[i] = points[i + 1].x - points[i].x || 1;
    dy[i] = points[i + 1].y - points[i].y;
    slopes[i] = dy[i] / dx[i];
  }

  const tangents = new Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / slopes[i - 1] + w2 / slopes[i]);
    }
  }

  let path = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    const cp1x = points[i].x + h;
    const cp1y = points[i].y + tangents[i] * h;
    const cp2x = points[i + 1].x - h;
    const cp2y = points[i + 1].y - tangents[i + 1] * h;
    path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${points[i + 1].x.toFixed(2)} ${points[i + 1].y.toFixed(2)}`;
  }
  return path;
}

function formatCompact(val, valueType) {
  if (valueType === 'currency') {
    if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(1)}M`;
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}jt`;
    if (val >= 1_000) return `${Math.round(val / 1_000)}rb`;
    return String(val);
  }
  return String(val);
}

function formatFullValue(val, valueType) {
  if (valueType === 'currency') {
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: 'IDR',
      maximumFractionDigits: 0
    }).format(val || 0);
  }
  return new Intl.NumberFormat('id-ID').format(val || 0);
}

export default function ActivityChart({
  data = [],
  series = [],
  mode = 'area',
  valueType = 'count',
  height = 236
}) {
  const containerRef = useRef(null);
  const [width, setWidth] = useState(640);
  const [hoveredIdx, setHoveredIdx] = useState(null);
  const [hiddenKeys, setHiddenKeys] = useState(() => new Set());

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWidth(Math.round(w));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const visibleSeries = useMemo(() => {
    const active = series.filter((s) => !hiddenKeys.has(s.key));
    return active.length > 0 ? active : series.slice(0, 1);
  }, [series, hiddenKeys]);

  const padLeft = valueType === 'currency' ? 52 : 34;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 28;
  const plotW = Math.max(width - padLeft - padRight, 120);
  const plotH = Math.max(height - padTop - padBottom, 80);

  const maxVal = useMemo(() => {
    let max = 0;
    for (const d of data) {
      for (const s of visibleSeries) {
        const v = Number(d[s.key]) || 0;
        if (v > max) max = v;
      }
    }
    if (max <= 0) return valueType === 'currency' ? 100000 : 4;
    if (valueType === 'currency') {
      const mag = Math.pow(10, Math.floor(Math.log10(max)));
      return Math.ceil(max / mag) * mag;
    }
    return Math.max(Math.ceil(max * 1.15), 4);
  }, [data, visibleSeries, valueType]);

  const ticks = useMemo(() => {
    return [0, Math.round(maxVal * 0.5), maxVal];
  }, [maxVal]);

  const xForIndex = (idx) => {
    if (data.length <= 1) return padLeft + plotW / 2;
    return padLeft + (idx / (data.length - 1)) * plotW;
  };

  const yForValue = (val) => {
    const ratio = Math.min(Math.max((Number(val) || 0) / maxVal, 0), 1);
    return padTop + plotH - ratio * plotH;
  };

  const computedSeries = useMemo(() => {
    return visibleSeries.map((s) => {
      const pts = data.map((d, idx) => ({
        x: xForIndex(idx),
        y: yForValue(d[s.key] || 0),
        val: Number(d[s.key]) || 0
      }));
      const linePath = buildMonotonePath(pts);
      const areaPath =
        pts.length > 0
          ? `${linePath} L ${pts[pts.length - 1].x.toFixed(2)} ${(padTop + plotH).toFixed(2)} L ${pts[0].x.toFixed(2)} ${(padTop + plotH).toFixed(2)} Z`
          : '';
      return { ...s, pts, linePath, areaPath };
    });
  }, [visibleSeries, data, plotW, plotH, maxVal]);

  const xLabelStep = data.length > 18 ? 4 : data.length > 10 ? 2 : 1;

  function handlePointerMove(clientX) {
    if (!containerRef.current || data.length === 0) return;
    const rect = containerRef.current.getBoundingClientRect();
    const relX = clientX - rect.left - padLeft;
    const clamped = Math.max(0, Math.min(relX, plotW));
    const idx =
      data.length <= 1 ? 0 : Math.round((clamped / plotW) * (data.length - 1));
    setHoveredIdx(idx);
  }

  function toggleSeries(key) {
    if (series.length <= 1) return;
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else if (series.length - next.size > 1) {
        next.add(key);
      }
      return next;
    });
  }

  const activeDatum = hoveredIdx !== null ? data[hoveredIdx] : null;
  const activeX = hoveredIdx !== null ? xForIndex(hoveredIdx) : 0;
  const tooltipOnLeft = hoveredIdx !== null && activeX > width * 0.62;

  return (
    <div className="select-none space-y-2.5">
      {series.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          {series.map((s) => {
            const isHidden = hiddenKeys.has(s.key);
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => toggleSeries(s.key)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-all ${
                  isHidden
                    ? 'bg-[#F8FAFC] text-[#94A3B8] border-[#E2E8F0] opacity-60'
                    : 'bg-white text-[#1E293B] border-[#DCE6E0] hover:border-[#74C69D]'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: isHidden ? '#CBD5E1' : s.color }}
                />
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>
      )}

      <div
        ref={containerRef}
        className="relative w-full touch-none"
        style={{ height: `${height}px` }}
        onMouseMove={(e) => handlePointerMove(e.clientX)}
        onTouchMove={(e) => {
          if (e.touches[0]) handlePointerMove(e.touches[0].clientX);
        }}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <svg width={width} height={height} className="overflow-visible block">
          <defs>
            {computedSeries.map((s) => (
              <linearGradient
                key={s.key}
                id={`grad-${s.key}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={s.color} stopOpacity={series.length > 1 ? 0.16 : 0.28} />
                <stop offset="100%" stopColor={s.color} stopOpacity="0.01" />
              </linearGradient>
            ))}
          </defs>

          {/* Horizontal Grid + Y Axis Labels */}
          {ticks.map((t) => {
            const y = yForValue(t);
            return (
              <g key={t}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={padLeft + plotW}
                  y2={y}
                  stroke="#EBF0EC"
                  strokeDasharray={t === 0 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-[#64748B] text-[10px] font-mono"
                >
                  {formatCompact(t, valueType)}
                </text>
              </g>
            );
          })}

          {/* Bar Mode */}
          {mode === 'bar' &&
            data.map((d, idx) => {
              const groupWidth = Math.min(Math.max(plotW / Math.max(data.length, 1) - 6, 8), 38);
              const barW = Math.max(groupWidth / visibleSeries.length - 2, 4);
              const centerX = xForIndex(idx);
              const startX = centerX - (barW * visibleSeries.length + (visibleSeries.length - 1) * 2) / 2;
              const isHovered = hoveredIdx === idx;
              return (
                <g key={d.iso || d.label || idx}>
                  {visibleSeries.map((s, sIdx) => {
                    const val = Number(d[s.key]) || 0;
                    const y = yForValue(val);
                    const h = Math.max(padTop + plotH - y, val > 0 ? 3 : 0);
                    return (
                      <rect
                        key={s.key}
                        x={startX + sIdx * (barW + 2)}
                        y={y}
                        width={barW}
                        height={h}
                        rx={3}
                        fill={s.color}
                        opacity={hoveredIdx !== null && !isHovered ? 0.35 : 0.92}
                        className="transition-all duration-200"
                      />
                    );
                  })}
                </g>
              );
            })}

          {/* Smooth Area + Line Mode */}
          {mode === 'area' &&
            computedSeries.map((s) => (
              <g key={s.key}>
                {s.areaPath && (
                  <path
                    d={s.areaPath}
                    fill={`url(#grad-${s.key})`}
                    className="transition-all duration-300 ease-out"
                  />
                )}
                {s.linePath && (
                  <path
                    d={s.linePath}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="transition-all duration-300 ease-out"
                  />
                )}
              </g>
            ))}

          {/* X Axis Labels */}
          {data.map((d, idx) => {
            const show =
              idx === 0 || idx === data.length - 1 || idx % xLabelStep === 0;
            if (!show) return null;
            return (
              <text
                key={d.iso || idx}
                x={xForIndex(idx)}
                y={padTop + plotH + 18}
                textAnchor="middle"
                className={`text-[10px] font-medium ${
                  hoveredIdx === idx ? 'fill-[#1B4332] font-bold' : 'fill-[#64748B]'
                }`}
              >
                {d.label}
              </text>
            );
          })}

          {/* Interactive Crosshair & Active Points */}
          {hoveredIdx !== null && activeDatum && (
            <g className="pointer-events-none">
              <line
                x1={activeX}
                y1={padTop}
                x2={activeX}
                y2={padTop + plotH}
                stroke="#94A3B8"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              {computedSeries.map((s) => {
                const pt = s.pts[hoveredIdx];
                if (!pt) return null;
                return (
                  <g key={s.key}>
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={7}
                      fill={s.color}
                      fillOpacity={0.18}
                    />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={4}
                      fill={s.color}
                      stroke="#FFFFFF"
                      strokeWidth={2}
                    />
                  </g>
                );
              })}
            </g>
          )}
        </svg>

        {/* Floating Interactive Tooltip */}
        {hoveredIdx !== null && activeDatum && (
          <div
            className="pointer-events-none absolute top-2 z-20 min-w-[168px] max-w-[230px] rounded-lg border border-[#DCE6E0] bg-white/95 backdrop-blur-sm px-3 py-2 shadow-lg transition-all duration-100"
            style={{
              left: tooltipOnLeft ? undefined : `${Math.min(activeX + 12, width - 180)}px`,
              right: tooltipOnLeft ? `${Math.max(width - activeX + 12, 8)}px` : undefined
            }}
          >
            <p className="text-[11px] font-bold text-[#1E293B] border-b border-[#EBF0EC] pb-1 mb-1.5">
              {activeDatum.fullDate || activeDatum.label}
            </p>
            <div className="space-y-1">
              {visibleSeries.map((s) => {
                const val = Number(activeDatum[s.key]) || 0;
                const prevVal = hoveredIdx > 0 ? Number(data[hoveredIdx - 1][s.key]) || 0 : null;
                const delta = prevVal !== null ? val - prevVal : null;
                return (
                  <div key={s.key} className="flex items-center justify-between gap-3 text-[11px]">
                    <span className="inline-flex items-center gap-1.5 text-[#475569] truncate">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: s.color }}
                      />
                      {s.label}
                    </span>
                    <span className="font-mono font-semibold text-[#1E293B] tabular-nums shrink-0">
                      {formatFullValue(val, valueType)}
                      {delta !== null && delta !== 0 && (
                        <span
                          className={`ml-1 text-[10px] ${
                            delta > 0 ? 'text-[#166534]' : 'text-[#B91C1C]'
                          }`}
                        >
                          {delta > 0 ? `+${formatCompact(delta, valueType)}` : formatCompact(delta, valueType)}
                        </span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
