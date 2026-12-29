import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Play, RefreshCw, Upload } from 'lucide-react';
import type {
  BacktestConfig,
  BacktestMarketSummary,
  BacktestResult,
  BacktestTimelineEvent,
  BotConfig,
} from '../types/trading';
import {
  DEFAULT_BACKTEST_CONFIG,
  parseUploadedReplayFile,
  runHistoricalBacktest,
} from '../engine/backtestEngine';

interface BacktestViewProps {
  botConfig: BotConfig;
}

export const BacktestView: React.FC<BacktestViewProps> = ({ botConfig }) => {
  const [btConfig, setBtConfig] = useState<BacktestConfig>(DEFAULT_BACKTEST_CONFIG);
  const [marketSummaries, setMarketSummaries] = useState<BacktestMarketSummary[]>([]);
  const [selectedMarketId, setSelectedMarketId] = useState<string>('ALL');
  const [serverEvents, setServerEvents] = useState<BacktestTimelineEvent[]>([]);
  const [uploadedEvents, setUploadedEvents] = useState<BacktestTimelineEvent[]>([]);
  const [uploadedLabel, setUploadedLabel] = useState<string>('');
  const [sourceMode, setSourceMode] = useState<'SERVER' | 'UPLOAD'>('SERVER');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [ledgerTab, setLedgerTab] = useState<'TRADES' | 'FILLS'>('FILLS');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadServerHistory = useCallback(async (marketId = selectedMarketId) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const qs = marketId !== 'ALL' ? `?marketId=${encodeURIComponent(marketId)}` : '';
      const res = await fetch(`/api/polymarket/history${qs}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        markets?: BacktestMarketSummary[];
        events?: BacktestTimelineEvent[];
      };
      setMarketSummaries(Array.isArray(data.markets) ? data.markets : []);
      const evs = Array.isArray(data.events) ? data.events : [];
      setServerEvents(evs);
      if (evs.length > 0 && sourceMode === 'SERVER') {
        setResult(runHistoricalBacktest(evs, botConfig, btConfig));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load recorded history');
    } finally {
      setLoading(false);
    }
  }, [selectedMarketId, sourceMode, botConfig, btConfig]);

  useEffect(() => {
    void loadServerHistory('ALL');
    // Only fetch initial snapshot on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeEvents = sourceMode === 'UPLOAD' ? uploadedEvents : serverEvents;

  const handleRunBacktest = () => {
    setErrorMsg(null);
    if (activeEvents.length === 0) {
      setErrorMsg('No recorded events available yet. Wait for live WebSocket samples or upload a CSV/JSON file.');
      return;
    }
    const next = runHistoricalBacktest(activeEvents, botConfig, btConfig);
    setResult(next);
  };

  const handleMarketSelect = (id: string) => {
    setSelectedMarketId(id);
    setSourceMode('SERVER');
    void loadServerHistory(id);
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);
    try {
      const merged: BacktestTimelineEvent[] = [];
      const names: string[] = [];
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        const text = await file.text();
        const parsed = parseUploadedReplayFile(file.name, text);
        merged.push(...parsed);
        names.push(file.name);
      }
      if (merged.length === 0) {
        setErrorMsg('Uploaded file contained no recognizable Books CSV, Trades CSV, or JSON replay events.');
        return;
      }
      merged.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.kind === 'book' ? -1 : 1));
      setUploadedEvents(merged);
      setUploadedLabel(names.join(', '));
      setSourceMode('UPLOAD');
      setResult(runHistoricalBacktest(merged, botConfig, btConfig));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse uploaded file');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const exportResultCsv = () => {
    if (!result) return;
    const isFills = ledgerTab === 'FILLS';
    const headers = isFills
      ? ['Timestamp', 'Market', 'Sport', 'Role', 'Action', 'Type', 'Mechanism', 'Price', 'Shares', 'FeeUSD', 'QueueAhead', 'QueueDepleted', 'Partial', 'SnipedCancel', 'SlippageCents', 'MarkoutCents']
      : ['OpenedAt', 'ClosedAt', 'HoldSec', 'Market', 'Sport', 'EntryPrice', 'ExitPrice', 'SharesIn', 'SharesHedged', 'Partial', 'SubMinDust', 'SnipedCancel', 'CombinedCost', 'GrossPnl', 'Fees', 'NetPnl', 'MarkoutCents', 'Outcome'];

    const rows = isFills
      ? result.fills.map((f) => [
          new Date(f.ts).toISOString(),
          `"${f.marketTitle.replace(/"/g, '""')}"`,
          f.sport,
          f.role,
          f.action,
          f.orderType,
          f.fillMechanism,
          f.price.toFixed(4),
          f.shares.toFixed(2),
          f.feeUsd.toFixed(4),
          f.queueAheadAtPost.toFixed(1),
          f.queueDepletedShares.toFixed(1),
          f.isPartial,
          f.snipedDuringCancel,
          f.slippageCents.toFixed(2),
          f.markoutCentsPerShare !== null ? f.markoutCentsPerShare.toFixed(2) : '',
        ])
      : result.trades.map((t) => [
          new Date(t.openedAt).toISOString(),
          new Date(t.closedAt).toISOString(),
          t.holdSeconds.toFixed(1),
          `"${t.marketTitle.replace(/"/g, '""')}"`,
          t.sport,
          t.entryPrice.toFixed(4),
          t.exitPrice !== null ? t.exitPrice.toFixed(4) : '',
          t.sharesEntered.toFixed(2),
          t.sharesHedged.toFixed(2),
          t.partialEntry,
          t.subMinDust,
          t.snipedDuringCancel,
          t.combinedCost !== null ? t.combinedCost.toFixed(4) : '',
          t.grossPnlUsd.toFixed(2),
          t.feesUsd.toFixed(2),
          t.netPnlUsd.toFixed(2),
          t.markoutCentsPerShare !== null ? t.markoutCentsPerShare.toFixed(2) : '',
          t.outcome,
        ]);

    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `polyedge_backtest_${isFills ? 'fills' : 'trades'}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const chartSvg = useMemo(() => {
    if (!result || result.equityCurve.length === 0) return null;
    const pts = result.equityCurve.length > 1 ? result.equityCurve : [...result.equityCurve, ...result.equityCurve];
    const width = 760;
    const height = 180;
    const padL = 50;
    const padR = 14;
    const padT = 14;
    const padB = 22;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const allVals = pts.flatMap((p) =>
      p.naiveEquity !== undefined ? [p.equity, p.naiveEquity] : [p.equity]
    );
    const minRaw = Math.min(botConfig.initialBankroll - 0.5, ...allVals);
    const maxRaw = Math.max(botConfig.initialBankroll + 0.5, ...allVals);
    const span = Math.max(1, maxRaw - minRaw);
    const minY = minRaw - span * 0.1;
    const maxY = maxRaw + span * 0.1;

    const mapX = (i: number) => padL + (pts.length <= 1 ? 0 : (i / (pts.length - 1)) * plotW);
    const mapY = (v: number) => padT + (1 - (v - minY) / (maxY - minY)) * plotH;

    const realPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${mapX(i).toFixed(1)} ${mapY(p.equity).toFixed(1)}`)
      .join(' ');
    const naivePath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${mapX(i).toFixed(1)} ${mapY(p.naiveEquity ?? botConfig.initialBankroll).toFixed(1)}`)
      .join(' ');

    return { width, height, padL, padR, padT, plotH, minY, maxY, baseY: mapY(botConfig.initialBankroll), realPath, naivePath, isUp: result.metrics.netPnlUsd >= 0 };
  }, [result, botConfig.initialBankroll]);

  return (
    <div className="space-y-5 max-w-7xl">
      {/* Data Source & Replay Controls */}
      <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setSourceMode('SERVER')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                sourceMode === 'SERVER' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Recorded History ({serverEvents.length})
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                sourceMode === 'UPLOAD' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{uploadedEvents.length > 0 ? `Upload (${uploadedEvents.length})` : 'Import CSV/JSON'}</span>
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".csv,.json"
            onChange={(e) => void handleUploadFiles(e.target.files)}
            className="hidden"
          />

          {sourceMode === 'SERVER' && (
            <select
              value={selectedMarketId}
              onChange={(e) => handleMarketSelect(e.target.value)}
              className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500 max-w-xs"
            >
              <option value="ALL">All Recorded Markets ({marketSummaries.length})</option>
              {marketSummaries.map((m) => (
                <option key={m.marketId} value={m.marketId}>
                  {m.sport}: {m.marketTitle.slice(0, 38)} ({m.sampleCount}b / {m.tradeCount}t)
                </option>
              ))}
            </select>
          )}
          {sourceMode === 'UPLOAD' && uploadedLabel && (
            <span className="text-xs text-slate-400 truncate max-w-xs" title={uploadedLabel}>
              {uploadedLabel}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadServerHistory(selectedMarketId)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload History</span>
          </button>
          <button
            type="button"
            onClick={handleRunBacktest}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Run Backtest</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="bg-rose-950/40 border border-rose-800/70 rounded-xl px-4 py-3 text-xs text-rose-300">
          {errorMsg}
        </div>
      )}

      {/* Microstructure Modeling Parameters */}
      <div className="bg-[#111827] border border-slate-800 rounded-xl p-5">
        <div className="flex items-center justify-between pb-3 border-b border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Microstructure Replay Parameters</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Models FIFO queue priority, partial fills, submission/cancel delays, adverse-selection markouts, tick rounding, min sizes, and category fee curves.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setBtConfig(DEFAULT_BACKTEST_CONFIG)}
            className="text-xs font-medium text-slate-400 hover:text-slate-200 whitespace-nowrap cursor-pointer"
          >
            Reset Defaults
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-4">
          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Order Latency</span>
              <span className="font-mono tabular-nums text-slate-200">{btConfig.orderLatencyMs}ms</span>
            </div>
            <input
              type="range"
              min="0"
              max="3000"
              step="50"
              value={btConfig.orderLatencyMs}
              onChange={(e) => setBtConfig((p) => ({ ...p, orderLatencyMs: Number(e.target.value) }))}
              className="mt-1.5 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Cancel Delay</span>
              <span className="font-mono tabular-nums text-amber-400">{btConfig.cancelDelayMs}ms</span>
            </div>
            <input
              type="range"
              min="0"
              max="3000"
              step="50"
              value={btConfig.cancelDelayMs}
              onChange={(e) => setBtConfig((p) => ({ ...p, cancelDelayMs: Number(e.target.value) }))}
              className="mt-1.5 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Sports Matching Delay</span>
              <span className="font-mono tabular-nums text-amber-400">+{btConfig.sportsExtraDelayMs}ms</span>
            </div>
            <input
              type="range"
              min="0"
              max="3000"
              step="100"
              value={btConfig.sportsExtraDelayMs}
              onChange={(e) => setBtConfig((p) => ({ ...p, sportsExtraDelayMs: Number(e.target.value) }))}
              className="mt-1.5 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">FIFO Queue Depth</span>
              <span className="font-mono tabular-nums text-slate-200">{btConfig.queuePositionPct}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="100"
              step="10"
              value={btConfig.queuePositionPct}
              onChange={(e) => setBtConfig((p) => ({ ...p, queuePositionPct: Number(e.target.value) }))}
              className="mt-1.5 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Crypto Peak Taker Fee</span>
              <span className="font-mono tabular-nums text-rose-400">{btConfig.cryptoPeakTakerFeePct.toFixed(2)}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="3.0"
              step="0.05"
              value={btConfig.cryptoPeakTakerFeePct}
              onChange={(e) => setBtConfig((p) => ({ ...p, cryptoPeakTakerFeePct: Number(e.target.value) }))}
              className="mt-1.5 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Sports Taker Fee</span>
              <span className="font-mono tabular-nums text-rose-400">{btConfig.sportsTakerFeePct.toFixed(2)}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="2.0"
              step="0.05"
              value={btConfig.sportsTakerFeePct}
              onChange={(e) => setBtConfig((p) => ({ ...p, sportsTakerFeePct: Number(e.target.value) }))}
              className="mt-1.5 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Queue Cancel Relief</span>
              <span className="font-mono tabular-nums text-slate-200">{btConfig.queueCancelReliefPct}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="100"
              step="10"
              value={btConfig.queueCancelReliefPct}
              onChange={(e) => setBtConfig((p) => ({ ...p, queueCancelReliefPct: Number(e.target.value) }))}
              className="mt-1.5 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Markout Horizon</span>
              <span className="font-mono tabular-nums text-slate-200">{Math.round(btConfig.markoutHorizonMs / 1000)}s</span>
            </div>
            <input
              type="range"
              min="5000"
              max="60000"
              step="5000"
              value={btConfig.markoutHorizonMs}
              onChange={(e) => setBtConfig((p) => ({ ...p, markoutHorizonMs: Number(e.target.value) }))}
              className="mt-1.5 w-full accent-blue-500 cursor-pointer"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-800 text-xs text-slate-300">
          <label className="flex items-center justify-between cursor-pointer">
            <span>Enforce Min Order Size</span>
            <input
              type="checkbox"
              checked={btConfig.enforceMinOrderSize}
              onChange={(e) => setBtConfig((p) => ({ ...p, enforceMinOrderSize: e.target.checked }))}
              className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between cursor-pointer">
            <span>Enforce Market Tick Size</span>
            <input
              type="checkbox"
              checked={btConfig.enforceTickSize}
              onChange={(e) => setBtConfig((p) => ({ ...p, enforceTickSize: e.target.checked }))}
              className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between cursor-pointer">
            <span>Strict Trade-Through Maker</span>
            <input
              type="checkbox"
              checked={btConfig.requireTradeThroughForMaker}
              onChange={(e) => setBtConfig((p) => ({ ...p, requireTradeThroughForMaker: e.target.checked }))}
              className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between cursor-pointer">
            <span>Emergency Exit Slippage (+1t)</span>
            <input
              type="checkbox"
              checked={btConfig.slippageLevelsExtra > 0}
              onChange={(e) => setBtConfig((p) => ({ ...p, slippageLevelsExtra: e.target.checked ? 1 : 0 }))}
              className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
            />
          </label>
        </div>
      </div>

      {/* Results */}
      {result && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#111827] border border-slate-800 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
            <div className="p-4">
              <div className="text-xs text-slate-400">Realistic Equity</div>
              <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-xl font-semibold text-slate-100">
                  ${result.metrics.endingEquity.toFixed(2)}
                </span>
                <span className={`text-xs ${result.metrics.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {result.metrics.netPnlUsd >= 0 ? '+' : ''}${result.metrics.netPnlUsd.toFixed(2)}
                </span>
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums text-slate-500">
                Max DD ${result.metrics.maxDrawdownUsd.toFixed(2)} ({result.metrics.maxDrawdownPct.toFixed(1)}%)
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs text-slate-400">Win Rate &amp; Profit Factor</div>
              <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-xl font-semibold text-slate-100">{result.metrics.winRatePct.toFixed(1)}%</span>
                <span className="text-xs text-slate-400">PF {result.metrics.profitFactor.toFixed(2)}</span>
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums text-slate-500">
                {result.metrics.totalTrades} trades ({result.metrics.wins}W / {result.metrics.losses}L)
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs text-slate-400">Fees &amp; Adverse Markout</div>
              <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-xl font-semibold text-rose-400">
                  ${(result.diagnostics.totalTakerFeesUsd + result.diagnostics.totalMakerFeesUsd).toFixed(2)}
                </span>
                <span
                  className={`text-xs ${
                    result.diagnostics.avgMarkoutCentsPerShare >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {result.diagnostics.avgMarkoutCentsPerShare >= 0 ? '+' : ''}
                  {result.diagnostics.avgMarkoutCentsPerShare.toFixed(2)}¢ mkout
                </span>
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums text-slate-500">
                Fee drag {result.diagnostics.feeDragPctOfGrossWins.toFixed(1)}% of wins
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs text-slate-400">Reality Gap vs Naive</div>
              <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                <span
                  className={`text-xl font-semibold ${
                    (result.naiveComparison?.realityGapUsd ?? 0) < 0 ? 'text-amber-400' : 'text-slate-100'
                  }`}
                >
                  {(result.naiveComparison?.realityGapUsd ?? 0) >= 0 ? '+' : ''}$
                  {(result.naiveComparison?.realityGapUsd ?? 0).toFixed(2)}
                </span>
                <span className="text-xs text-slate-400">
                  Naive ${result.naiveComparison?.endingEquity.toFixed(2)}
                </span>
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums text-slate-500">
                {result.diagnostics.totalEvents} events · {result.diagnostics.durationSec.toFixed(0)}s span
              </div>
            </div>
          </div>

          {/* Equity Curve + Diagnostics */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <div className="xl:col-span-8 bg-[#111827] border border-slate-800 rounded-xl p-5">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-semibold text-slate-200">Realistic vs Naive Replay Equity</h3>
                <div className="flex items-center gap-4 text-[11px] font-mono text-slate-400">
                  <span className={chartSvg?.isUp ? 'text-emerald-400' : 'text-rose-400'}>— Realistic</span>
                  <span className="text-slate-400">- - Naive (0ms / no queue)</span>
                </div>
              </div>
              {chartSvg && (
                <svg viewBox={`0 0 ${chartSvg.width} ${chartSvg.height}`} className="w-full h-44">
                  {[0, 0.5, 1].map((frac) => {
                    const y = chartSvg.padT + frac * chartSvg.plotH;
                    const val = chartSvg.maxY - frac * (chartSvg.maxY - chartSvg.minY);
                    return (
                      <g key={frac}>
                        <line
                          x1={chartSvg.padL}
                          x2={chartSvg.width - chartSvg.padR}
                          y1={y}
                          y2={y}
                          stroke="#1E293B"
                          strokeWidth="1"
                        />
                        <text x={chartSvg.padL - 8} y={y + 3} textAnchor="end" className="fill-slate-500 text-[10px] font-mono">
                          ${val.toFixed(2)}
                        </text>
                      </g>
                    );
                  })}
                  <line
                    x1={chartSvg.padL}
                    x2={chartSvg.width - chartSvg.padR}
                    y1={chartSvg.baseY}
                    y2={chartSvg.baseY}
                    stroke="#475569"
                    strokeDasharray="4 4"
                    strokeWidth="1"
                  />
                  <path
                    d={chartSvg.naivePath}
                    fill="none"
                    stroke="#64748B"
                    strokeWidth="1.5"
                    strokeDasharray="4 3"
                  />
                  <path
                    d={chartSvg.realPath}
                    fill="none"
                    stroke={chartSvg.isUp ? '#16A34A' : '#DC2626'}
                    strokeWidth="2"
                  />
                </svg>
              )}
            </div>

            <div className="xl:col-span-4 bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-2 text-xs">
              <div className="text-sm font-semibold text-slate-200 pb-2 border-b border-slate-800">
                Execution Diagnostics
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">FIFO Queue Fills</span>
                <span className="font-mono tabular-nums text-emerald-400">{result.diagnostics.makerQueueFills}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Trade-Through Fills</span>
                <span className="font-mono tabular-nums text-amber-400">{result.diagnostics.tradeThroughFills}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Book-Cross / Taker</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {result.diagnostics.bookCrossFills} / {result.diagnostics.takerFills}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Partial Fills</span>
                <span className="font-mono tabular-nums text-slate-200">{result.diagnostics.partialFills}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Sniped During Cancel</span>
                <span className="font-mono tabular-nums text-rose-400">{result.diagnostics.snipedDuringCancel}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Rejected (Min Size)</span>
                <span className="font-mono tabular-nums text-slate-300">{result.diagnostics.rejectedMinOrderSize}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Rejected (Spread / Cash)</span>
                <span className="font-mono tabular-nums text-slate-300">
                  {result.diagnostics.rejectedTickOrSpread} / {result.diagnostics.rejectedInsufficientCash}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Avg Queue Ahead</span>
                <span className="font-mono tabular-nums text-slate-300">{result.diagnostics.avgQueueAheadShares.toFixed(1)} sh</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Sub-Min Dust Positions</span>
                <span className="font-mono tabular-nums text-amber-400">{result.diagnostics.subMinDustPositions}</span>
              </div>
            </div>
          </div>

          {/* Replay Ledger */}
          <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setLedgerTab('FILLS')}
                  className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    ledgerTab === 'FILLS' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Fills &amp; Markouts ({result.fills.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLedgerTab('TRADES')}
                  className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    ledgerTab === 'TRADES' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Replay Trades ({result.trades.length})
                </button>
              </div>
              <button
                type="button"
                onClick={exportResultCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>

            {ledgerTab === 'FILLS' ? (
              result.fills.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-400">
                  No orders filled across this historical window. Try recording longer live history, importing a Books+Trades CSV, or widening spread/dip thresholds in Strategy.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                        <th className="py-2.5 px-4">Time</th>
                        <th className="py-2.5 px-3">Market</th>
                        <th className="py-2.5 px-3">Mechanism</th>
                        <th className="py-2.5 px-3 text-right">Price</th>
                        <th className="py-2.5 px-3 text-right">Shares</th>
                        <th className="py-2.5 px-3 text-right">Fee</th>
                        <th className="py-2.5 px-3 text-right">Queue Wait</th>
                        <th className="py-2.5 px-4 text-right">Markout</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 text-xs">
                      {result.fills.slice(0, 80).map((f) => (
                        <tr key={f.id} className="hover:bg-slate-800/40">
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                            {new Date(f.ts).toLocaleTimeString([], { hour12: false })}
                          </td>
                          <td className="py-2.5 px-3 max-w-[220px]">
                            <div className="text-slate-200 truncate">{f.marketTitle}</div>
                            <div className="text-[11px] text-slate-500">
                              {f.action} · {f.role.replace(/_/g, ' ')}
                              {f.snipedDuringCancel ? ' · SNIPED' : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                            {f.fillMechanism}
                            {f.isPartial ? ' (PART)' : ''}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-100">
                            {(f.price * 100).toFixed(1)}¢
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                            {f.shares.toFixed(1)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-rose-400">
                            ${f.feeUsd.toFixed(3)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">
                            {f.queueAheadAtPost.toFixed(0)} sh
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            {f.markoutCentsPerShare !== null ? (
                              <span className={f.markoutCentsPerShare >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                {f.markoutCentsPerShare >= 0 ? '+' : ''}
                                {f.markoutCentsPerShare.toFixed(2)}¢
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : result.trades.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                No completed replay positions recorded in this window.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                      <th className="py-2.5 px-4">Market</th>
                      <th className="py-2.5 px-3 text-right">Entry</th>
                      <th className="py-2.5 px-3 text-right">Shares</th>
                      <th className="py-2.5 px-3 text-right">Hold</th>
                      <th className="py-2.5 px-3 text-right">Fees</th>
                      <th className="py-2.5 px-3 text-right">Net P&amp;L</th>
                      <th className="py-2.5 px-4">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {result.trades.slice(0, 80).map((t) => (
                      <tr key={t.id} className="hover:bg-slate-800/40">
                        <td className="py-2.5 px-4 max-w-[260px]">
                          <div className="text-slate-200 truncate">{t.marketTitle}</div>
                          <div className="text-[11px] text-slate-500">
                            {t.sport}
                            {t.partialEntry ? ' · Partial' : ''}
                            {t.subMinDust ? ' · Sub-Min Dust' : ''}
                            {t.snipedDuringCancel ? ' · Cancel Sniped' : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-100">
                          {(t.entryPrice * 100).toFixed(1)}¢
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                          {t.sharesEntered.toFixed(1)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">
                          {t.holdSeconds.toFixed(0)}s
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-rose-400">
                          ${t.feesUsd.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          <span className={t.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                            {t.netPnlUsd >= 0 ? '+' : ''}${t.netPnlUsd.toFixed(2)}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap text-slate-300">
                          {t.outcome.replace(/_/g, ' ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
