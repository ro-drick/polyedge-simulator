import React, { useMemo, useState } from 'react';
import type { EquityPoint } from '../types/trading';

interface EquityChartProps {
  history: EquityPoint[];
  initialBankroll: number;
}

export const EquityChart: React.FC<EquityChartProps> = ({ history, initialBankroll }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const chart = useMemo(() => {
    const pts = history.length > 1 ? history : [...history, ...history];
    const width = 680;
    const height = 190;
    const padLeft = 48;
    const padRight = 14;
    const padTop = 16;
    const padBottom = 26;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const values = pts.map((p) => p.equity);
    const minRaw = Math.min(initialBankroll - 0.5, ...values);
    const maxRaw = Math.max(initialBankroll + 0.5, ...values);
    const range = Math.max(1, maxRaw - minRaw);
    const minY = minRaw - range * 0.12;
    const maxY = maxRaw + range * 0.12;
    const ySpan = maxY - minY;

    const mapX = (i: number) =>
      padLeft + (pts.length <= 1 ? 0 : (i / (pts.length - 1)) * plotW);
    const mapY = (v: number) => padTop + (1 - (v - minY) / ySpan) * plotH;

    const linePath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${mapX(i).toFixed(1)} ${mapY(p.equity).toFixed(1)}`)
      .join(' ');

    const areaPath = `${linePath} L ${mapX(pts.length - 1).toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${mapX(0).toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;
    const baselineY = mapY(initialBankroll);
    const lastVal = pts[pts.length - 1]?.equity ?? initialBankroll;

    return {
      pts,
      width,
      height,
      padLeft,
      padRight,
      padTop,
      plotW,
      plotH,
      minY,
      maxY,
      baselineY,
      linePath,
      areaPath,
      mapX,
      mapY,
      isUp: lastVal >= initialBankroll,
    };
  }, [history, initialBankroll]);

  const activePoint =
    hoverIdx !== null && chart.pts[hoverIdx]
      ? chart.pts[hoverIdx]
      : chart.pts[chart.pts.length - 1];

  const strokeColor = chart.isUp ? '#16A34A' : '#DC2626';
  const fillId = chart.isUp ? 'eqGradUp' : 'eqGradDown';

  return (
    <div className="flex flex-col">
      <div className="flex items-baseline justify-between mb-2">
        <div className="flex items-baseline gap-3">
          <h2 className="text-sm font-semibold text-slate-200">Equity Curve</h2>
          <span className="text-xs text-slate-400">
            Baseline ${initialBankroll.toFixed(2)} USDC
          </span>
        </div>
        {activePoint && (
          <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
            <span className="text-slate-400">{activePoint.label}</span>
            <span className={activePoint.equity >= initialBankroll ? 'text-emerald-400 font-medium' : 'text-rose-400 font-medium'}>
              ${activePoint.equity.toFixed(2)}
            </span>
          </div>
        )}
      </div>

      <div className="relative w-full">
        <svg
          viewBox={`0 0 ${chart.width} ${chart.height}`}
          className="w-full h-44 select-none overflow-visible"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id="eqGradUp" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#16A34A" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#16A34A" stopOpacity="0.0" />
            </linearGradient>
            <linearGradient id="eqGradDown" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#DC2626" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#DC2626" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Horizontal grid lines */}
          {[0, 0.5, 1].map((frac) => {
            const y = chart.padTop + frac * chart.plotH;
            const val = chart.maxY - frac * (chart.maxY - chart.minY);
            return (
              <g key={frac}>
                <line
                  x1={chart.padLeft}
                  x2={chart.width - chart.padRight}
                  y1={y}
                  y2={y}
                  stroke="#1E293B"
                  strokeWidth="1"
                />
                <text
                  x={chart.padLeft - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono"
                >
                  ${val.toFixed(2)}
                </text>
              </g>
            );
          })}

          {/* $25.00 baseline */}
          <line
            x1={chart.padLeft}
            x2={chart.width - chart.padRight}
            y1={chart.baselineY}
            y2={chart.baselineY}
            stroke="#475569"
            strokeDasharray="4 4"
            strokeWidth="1"
          />

          {/* Area & Line */}
          <path d={chart.areaPath} fill={`url(#${fillId})`} />
          <path
            d={chart.linePath}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Interactive hover targets */}
          {chart.pts.map((p, idx) => {
            const x = chart.mapX(idx);
            const y = chart.mapY(p.equity);
            const colW = Math.max(6, chart.plotW / Math.max(1, chart.pts.length));
            return (
              <g key={`${p.t}-${idx}`}>
                {hoverIdx === idx && (
                  <>
                    <line
                      x1={x}
                      x2={x}
                      y1={chart.padTop}
                      y2={chart.padTop + chart.plotH}
                      stroke="#334155"
                      strokeWidth="1"
                    />
                    <circle cx={x} cy={y} r="3.5" fill={strokeColor} stroke="#0B1120" strokeWidth="1.5" />
                  </>
                )}
                <rect
                  x={x - colW / 2}
                  y={chart.padTop}
                  width={colW}
                  height={chart.plotH}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(idx)}
                />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
