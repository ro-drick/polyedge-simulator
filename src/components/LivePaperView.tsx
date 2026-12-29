import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  OrderType,
  ShadowOrderRecord,
  ShadowPaperConfig,
  ShadowStateSnapshot,
  SimMarket,
} from '../types/trading';

interface LivePaperViewProps {
  markets: SimMarket[];
}

type OrderFilter = 'ALL' | 'ACTIVE' | 'PHANTOM' | 'FILLED' | 'MANUAL';

function fmtTime(ts: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function fmtDelay(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  if (Math.abs(ms) < 1000) return `${ms >= 0 ? '+' : ''}${ms}ms`;
  return `${ms >= 0 ? '+' : ''}${(ms / 1000).toFixed(1)}s`;
}

function fmtCents(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}¢`;
}

export const LivePaperView: React.FC<LivePaperViewProps> = ({ markets }) => {
  const [snapshot, setSnapshot] = useState<ShadowStateSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [filter, setFilter] = useState<OrderFilter>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  // Manual probe order form state
  const liveMarkets = useMemo(
    () => markets.filter((m) => m.dataSource !== 'gamma' && m.books[0].bids.length > 0),
    [markets]
  );
  const [probeMarketId, setProbeMarketId] = useState('');
  const [probeSideIndex, setProbeSideIndex] = useState<0 | 1>(0);
  const [probeAction, setProbeAction] = useState<'BUY' | 'SELL'>('BUY');
  const [probeType, setProbeType] = useState<OrderType>('LIMIT_GTC');
  const [probePrice, setProbePrice] = useState('0.50');
  const [probeShares, setProbeShares] = useState('10');

  const selectedProbeMarket = useMemo(
    () => liveMarkets.find((m) => m.id === probeMarketId) ?? liveMarkets[0] ?? null,
    [liveMarkets, probeMarketId]
  );

  useEffect(() => {
    if (!probeMarketId && liveMarkets.length > 0) {
      const m = liveMarkets[0];
      setProbeMarketId(m.id);
      const book = m.books[0];
      setProbePrice(book.bestBid.toFixed(m.tickSize < 0.01 ? 3 : 2));
    }
  }, [liveMarkets, probeMarketId]);

  const syncPriceToBook = useCallback(
    (market: SimMarket | null, side: 0 | 1, action: 'BUY' | 'SELL', type: OrderType) => {
      if (!market) return;
      const b = market.books[side];
      const target =
        type === 'MARKET_FOK'
          ? action === 'BUY'
            ? b.bestAsk
            : b.bestBid
          : action === 'BUY'
            ? b.bestBid
            : b.bestAsk;
      if (target > 0 && target < 1) {
        setProbePrice(target.toFixed(market.tickSize < 0.01 ? 3 : 2));
      }
    },
    []
  );

  // Connect to server-side shadow trading SSE stream
  useEffect(() => {
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      source = new EventSource('/api/shadow/stream');

      source.onopen = () => {
        if (!closed) setConnected(true);
      };

      source.onmessage = (evt) => {
        if (closed) return;
        try {
          const data = JSON.parse(evt.data) as ShadowStateSnapshot & { type?: string };
          if (data && data.summary && data.config && Array.isArray(data.orders)) {
            setSnapshot({
              config: data.config,
              summary: data.summary,
              orders: data.orders,
              trackedMarketsCount: data.trackedMarketsCount ?? 0,
            });
          }
        } catch {
          // Ignore malformed chunk
        }
      };

      source.onerror = () => {
        if (closed) return;
        setConnected(false);
        source?.close();
        retryTimer = setTimeout(connect, 2500);
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      source?.close();
    };
  }, []);

  const updateConfig = async (patch: Partial<ShadowPaperConfig>) => {
    setErrorMsg(null);
    try {
      const res = await fetch('/api/shadow/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { snapshot?: ShadowStateSnapshot };
      if (data.snapshot) setSnapshot(data.snapshot);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update shadow config');
    }
  };

  const handleSubmitProbe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProbeMarket) return;
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/shadow/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          marketId: selectedProbeMarket.id,
          sideIndex: probeSideIndex,
          action: probeAction,
          orderType: probeType,
          limitPrice: Number(probePrice),
          shares: Number(probeShares),
        }),
      });
      const body = (await res.json()) as {
        error?: string;
        order?: ShadowOrderRecord;
        snapshot?: ShadowStateSnapshot;
      };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (body.snapshot) setSnapshot(body.snapshot);
      if (body.order) setExpandedId(body.order.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit shadow order');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/shadow/order/${encodeURIComponent(orderId)}/cancel`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { snapshot?: ShadowStateSnapshot };
      if (body.snapshot) setSnapshot(body.snapshot);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to cancel shadow order');
    }
  };

  const handleReset = async () => {
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/shadow/reset', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ShadowStateSnapshot;
      setSnapshot(data);
      setExpandedId(null);
      setConfirmReset(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reset shadow audit');
    } finally {
      setBusyAction(false);
    }
  };

  const filteredOrders = useMemo(() => {
    const all = snapshot?.orders ?? [];
    if (filter === 'ACTIVE') {
      return all.filter((o) => o.status !== 'FILLED' && o.status !== 'CANCELLED' && o.status !== 'EXPIRED');
    }
    if (filter === 'PHANTOM') {
      return all.filter((o) => o.predictedStatus === 'FILLED' && o.observedFilledShares <= 0);
    }
    if (filter === 'FILLED') {
      return all.filter((o) => o.observedFilledShares > 0);
    }
    if (filter === 'MANUAL') {
      return all.filter((o) => o.origin === 'MANUAL_PROBE');
    }
    return all;
  }, [snapshot?.orders, filter]);

  const cfg = snapshot?.config;
  const sum = snapshot?.summary;

  return (
    <div className="space-y-5 max-w-7xl">
      {/* Header & Global Controls */}
      <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-sm font-semibold text-slate-100">
              Live-Data Shadow Paper Trading
            </h1>
            <span
              className={`text-[11px] font-mono tabular-nums ${
                connected ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {connected ? 'SERVER STREAM LIVE' : 'CONNECTING'}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Observes real Polymarket WebSocket books and trade prints continuously on the server, comparing naive predicted fills against realistic FIFO queue fills and post-fill markouts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {cfg && (
            <button
              type="button"
              onClick={() => void updateConfig({ autoTradeEnabled: !cfg.autoTradeEnabled })}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                cfg.autoTradeEnabled
                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700'
                  : 'bg-blue-600 hover:bg-blue-500 text-white'
              }`}
            >
              {cfg.autoTradeEnabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{cfg.autoTradeEnabled ? 'Pause Auto' : 'Resume Auto'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap cursor-pointer ${
              showSettings
                ? 'bg-slate-800 text-slate-100 border-slate-600'
                : 'bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-800'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Parameters</span>
          </button>
          <a
            href="/api/shadow/export?format=csv"
            download="polyedge_shadow_audit.csv"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </a>
          {!confirmReset ? (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleReset()}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-600 hover:bg-rose-500 text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              Confirm Clear
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="bg-rose-950/40 border border-rose-800/70 rounded-xl px-4 py-3 text-xs text-rose-300">
          {errorMsg}
        </div>
      )}

      {/* Reconciliation KPI Strip */}
      {sum && (
        <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#111827] border border-slate-800 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
          <div className="p-4">
            <div className="text-xs text-slate-400">Predicted vs Observed Fill Rate</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-xl font-semibold text-slate-100">
                {sum.observedFillRatePct.toFixed(1)}%
              </span>
              <span className="text-xs text-slate-400">
                vs {sum.predictedFillRatePct.toFixed(1)}% naive
              </span>
            </div>
            <div className="mt-1 text-xs font-mono tabular-nums text-amber-400">
              {sum.phantomFillCount} phantom fill{sum.phantomFillCount === 1 ? '' : 's'} · {sum.totalOrders} total
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-400">Avg Queue Depth &amp; Delay</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-xl font-semibold text-slate-100">
                {sum.avgQueueAheadShares.toFixed(0)} sh
              </span>
              <span className="text-xs text-slate-400">
                {fmtDelay(sum.avgFillDelayMs)} lag
              </span>
            </div>
            <div className="mt-1 text-xs font-mono tabular-nums text-slate-500">
              {sum.totalTouchesWithoutFill} touches w/o fill · {sum.snipedDuringCancelCount} sniped
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-400">Post-Fill Markouts (5s / 15s / 30s)</div>
            <div className="mt-1 flex items-baseline gap-2.5 font-mono tabular-nums text-sm font-semibold">
              <span className={(sum.avgMarkout5sCents ?? 0) < 0 ? 'text-rose-400' : 'text-emerald-400'}>
                {fmtCents(sum.avgMarkout5sCents)}
              </span>
              <span className={(sum.avgMarkout15sCents ?? 0) < 0 ? 'text-rose-400' : 'text-emerald-400'}>
                {fmtCents(sum.avgMarkout15sCents)}
              </span>
              <span className={(sum.avgMarkout30sCents ?? 0) < 0 ? 'text-rose-400' : 'text-emerald-400'}>
                {fmtCents(sum.avgMarkout30sCents)}
              </span>
            </div>
            <div className="mt-1 text-xs font-mono tabular-nums text-slate-500">
              Observed mid drift after execution
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs text-slate-400">Reality Gap (Observed − Naive)</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span
                className={`text-xl font-semibold ${
                  sum.realityGapUsd < 0
                    ? 'text-amber-400'
                    : sum.realityGapUsd > 0
                      ? 'text-emerald-400'
                      : 'text-slate-100'
                }`}
              >
                {sum.realityGapUsd >= 0 ? '+' : ''}${sum.realityGapUsd.toFixed(2)}
              </span>
              <span className="text-xs text-slate-400">
                Obs {sum.observedMarkPnlUsd >= 0 ? '+' : ''}${sum.observedMarkPnlUsd.toFixed(2)}
              </span>
            </div>
            <div className="mt-1 text-xs font-mono tabular-nums text-slate-500">
              Fees ${sum.observedFeesUsd.toFixed(2)} obs vs ${sum.predictedFeesUsd.toFixed(2)} naive
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Auto-Strategy & Microstructure Parameters */}
      {showSettings && cfg && (
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="text-sm font-semibold text-slate-100 pb-2 border-b border-slate-800">
            Shadow Strategy &amp; Microstructure Model
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <label className="block">
              <div className="flex justify-between">
                <span className="text-slate-300">Auto Dip Threshold</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {(cfg.minDipThreshold * 100).toFixed(1)}¢
                </span>
              </div>
              <input
                type="range"
                min="0.005"
                max="0.10"
                step="0.005"
                value={cfg.minDipThreshold}
                onChange={(e) => void updateConfig({ minDipThreshold: Number(e.target.value) })}
                className="mt-1.5 w-full accent-blue-500 cursor-pointer"
              />
            </label>
            <label className="block">
              <div className="flex justify-between">
                <span className="text-slate-300">Max Allowed Spread</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {(cfg.maxSpread * 100).toFixed(1)}¢
                </span>
              </div>
              <input
                type="range"
                min="0.01"
                max="0.12"
                step="0.005"
                value={cfg.maxSpread}
                onChange={(e) => void updateConfig({ maxSpread: Number(e.target.value) })}
                className="mt-1.5 w-full accent-blue-500 cursor-pointer"
              />
            </label>
            <label className="block">
              <div className="flex justify-between">
                <span className="text-slate-300">Order Latency</span>
                <span className="font-mono tabular-nums text-slate-200">{cfg.orderLatencyMs}ms</span>
              </div>
              <input
                type="range"
                min="0"
                max="3000"
                step="50"
                value={cfg.orderLatencyMs}
                onChange={(e) => void updateConfig({ orderLatencyMs: Number(e.target.value) })}
                className="mt-1.5 w-full accent-blue-500 cursor-pointer"
              />
            </label>
            <label className="block">
              <div className="flex justify-between">
                <span className="text-slate-300">Cancel Delay</span>
                <span className="font-mono tabular-nums text-amber-400">{cfg.cancelDelayMs}ms</span>
              </div>
              <input
                type="range"
                min="0"
                max="3000"
                step="50"
                value={cfg.cancelDelayMs}
                onChange={(e) => void updateConfig({ cancelDelayMs: Number(e.target.value) })}
                className="mt-1.5 w-full accent-blue-500 cursor-pointer"
              />
            </label>
            <label className="block">
              <div className="flex justify-between">
                <span className="text-slate-300">FIFO Queue Depth</span>
                <span className="font-mono tabular-nums text-slate-200">{cfg.queuePositionPct}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                step="10"
                value={cfg.queuePositionPct}
                onChange={(e) => void updateConfig({ queuePositionPct: Number(e.target.value) })}
                className="mt-1.5 w-full accent-blue-500 cursor-pointer"
              />
            </label>
            <label className="block">
              <div className="flex justify-between">
                <span className="text-slate-300">Queue Cancel Relief</span>
                <span className="font-mono tabular-nums text-slate-200">{cfg.queueCancelReliefPct}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                step="10"
                value={cfg.queueCancelReliefPct}
                onChange={(e) => void updateConfig({ queueCancelReliefPct: Number(e.target.value) })}
                className="mt-1.5 w-full accent-blue-500 cursor-pointer"
              />
            </label>
            <label className="block">
              <div className="flex justify-between">
                <span className="text-slate-300">Sports Extra Delay</span>
                <span className="font-mono tabular-nums text-amber-400">+{cfg.sportsExtraDelayMs}ms</span>
              </div>
              <input
                type="range"
                min="0"
                max="3000"
                step="100"
                value={cfg.sportsExtraDelayMs}
                onChange={(e) => void updateConfig({ sportsExtraDelayMs: Number(e.target.value) })}
                className="mt-1.5 w-full accent-blue-500 cursor-pointer"
              />
            </label>
            <label className="block">
              <div className="flex justify-between">
                <span className="text-slate-300">Order TTL</span>
                <span className="font-mono tabular-nums text-slate-200">{cfg.orderTtlSec}s</span>
              </div>
              <input
                type="range"
                min="30"
                max="600"
                step="30"
                value={cfg.orderTtlSec}
                onChange={(e) => void updateConfig({ orderTtlSec: Number(e.target.value) })}
                className="mt-1.5 w-full accent-blue-500 cursor-pointer"
              />
            </label>
          </div>
          <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center gap-6 text-xs text-slate-300">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={cfg.makerEntryOnly}
                onChange={(e) => void updateConfig({ makerEntryOnly: e.target.checked })}
                className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
              />
              <span>Maker GTC Entries Only</span>
            </label>
            <span className="text-slate-500 font-mono tabular-nums">
              Stake ${cfg.stakeUsdPerOrder.toFixed(2)} · Max Active {cfg.maxActiveOrders} · Cooldown {cfg.cooldownSecPerMarket}s
            </span>
          </div>
        </div>
      )}

      {/* Manual Hypothetical Probe Order Bar */}
      <form
        onSubmit={(e) => void handleSubmitProbe(e)}
        className="bg-[#111827] border border-slate-800 rounded-xl p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
      >
        <div className="md:col-span-4">
          <label className="block text-[11px] font-medium text-slate-400 mb-1">
            Submit Hypothetical Probe Order (Live Book)
          </label>
          <select
            value={selectedProbeMarket?.id ?? ''}
            onChange={(e) => {
              const id = e.target.value;
              setProbeMarketId(id);
              const nextM = liveMarkets.find((m) => m.id === id) ?? null;
              syncPriceToBook(nextM, probeSideIndex, probeAction, probeType);
            }}
            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
          >
            {liveMarkets.length === 0 ? (
              <option value="">Waiting for live CLOB markets...</option>
            ) : (
              liveMarkets.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.sport}: {m.title.slice(0, 44)} ({(m.books[0].bestBid * 100).toFixed(0)}/{(m.books[0].bestAsk * 100).toFixed(0)}¢)
                </option>
              ))
            )}
          </select>
        </div>

        <div className="md:col-span-2">
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Outcome</label>
          <select
            value={probeSideIndex}
            onChange={(e) => {
              const s = Number(e.target.value) === 1 ? 1 : 0;
              setProbeSideIndex(s);
              syncPriceToBook(selectedProbeMarket, s, probeAction, probeType);
            }}
            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
          >
            <option value={0}>{selectedProbeMarket?.outcomes[0] ?? 'Outcome A'}</option>
            <option value={1}>{selectedProbeMarket?.outcomes[1] ?? 'Outcome B'}</option>
          </select>
        </div>

        <div className="md:col-span-1">
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Side</label>
          <select
            value={probeAction}
            onChange={(e) => {
              const act = e.target.value === 'SELL' ? 'SELL' : 'BUY';
              setProbeAction(act);
              syncPriceToBook(selectedProbeMarket, probeSideIndex, act, probeType);
            }}
            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
          >
            <option value="BUY">BUY</option>
            <option value="SELL">SELL</option>
          </select>
        </div>

        <div className="md:col-span-1">
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Type</label>
          <select
            value={probeType}
            onChange={(e) => {
              const t: OrderType = e.target.value === 'MARKET_FOK' ? 'MARKET_FOK' : 'LIMIT_GTC';
              setProbeType(t);
              syncPriceToBook(selectedProbeMarket, probeSideIndex, probeAction, t);
            }}
            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
          >
            <option value="LIMIT_GTC">GTC</option>
            <option value="MARKET_FOK">FOK</option>
          </select>
        </div>

        <div className="md:col-span-1">
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Price</label>
          <input
            type="number"
            min="0.01"
            max="0.99"
            step={selectedProbeMarket?.tickSize ?? 0.01}
            value={probePrice}
            onChange={(e) => setProbePrice(e.target.value)}
            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div className="md:col-span-1">
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Shares</label>
          <input
            type="number"
            min="1"
            max="1000"
            step="1"
            value={probeShares}
            onChange={(e) => setProbeShares(e.target.value)}
            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={busyAction || !selectedProbeMarket}
            className="w-full px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
          >
            Submit Shadow Order
          </button>
        </div>
      </form>

      {/* Predicted vs Observed Audit Table */}
      <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
            {(
              [
                { id: 'ALL', label: `All (${snapshot?.orders.length ?? 0})` },
                { id: 'ACTIVE', label: `Active (${sum?.activeOrders ?? 0})` },
                { id: 'PHANTOM', label: `Phantom (${sum?.phantomFillCount ?? 0})` },
                { id: 'FILLED', label: `Observed Fills (${(sum?.observedFilledCount ?? 0) + (sum?.observedPartialCount ?? 0)})` },
                { id: 'MANUAL', label: `Probes (${sum?.manualOrders ?? 0})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  filter === tab.id ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500">
            Tracking {snapshot?.trackedMarketsCount ?? 0} live markets
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            {filter === 'ALL'
              ? 'Observing real Polymarket markets. Hypothetical orders will appear as live dip signals trigger, or submit a probe order above to inspect Predicted vs. Observed execution immediately.'
              : 'No shadow orders match this filter yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                  <th className="py-2.5 pl-4 pr-2 w-8"></th>
                  <th className="py-2.5 px-3">Time / Origin</th>
                  <th className="py-2.5 px-3">Market &amp; Side</th>
                  <th className="py-2.5 px-3 text-right">Limit / Qty</th>
                  <th className="py-2.5 px-3">Predicted (Naive)</th>
                  <th className="py-2.5 px-3">Observed (Live Tape)</th>
                  <th className="py-2.5 px-3">FIFO Queue</th>
                  <th className="py-2.5 px-3 text-right">Lag</th>
                  <th className="py-2.5 px-3 text-right">5s / 15s / 30s</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-xs">
                {filteredOrders.map((o) => {
                  const isExp = expandedId === o.id;
                  const isActive =
                    o.status !== 'FILLED' && o.status !== 'CANCELLED' && o.status !== 'EXPIRED';
                  const isPhantom = o.predictedStatus === 'FILLED' && o.observedFilledShares <= 0;
                  const qPct =
                    o.queueAheadInitial > 0
                      ? Math.min(
                          100,
                          Math.round(
                            ((o.queueAheadInitial - o.queueAheadRemaining) / o.queueAheadInitial) * 100
                          )
                        )
                      : o.observedStatus === 'FILLED'
                        ? 100
                        : 0;
                  const mk5 = o.markouts.find((m) => m.horizonSec === 5);
                  const mk15 = o.markouts.find((m) => m.horizonSec === 15);
                  const mk30 = o.markouts.find((m) => m.horizonSec === 30);

                  return (
                    <React.Fragment key={o.id}>
                      <tr
                        onClick={() => setExpandedId(isExp ? null : o.id)}
                        className="hover:bg-slate-800/40 transition-colors cursor-pointer"
                      >
                        <td className="py-2.5 pl-4 pr-2 text-slate-500">
                          {isExp ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-mono tabular-nums text-slate-200">
                            {fmtTime(o.submittedAt)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {o.origin === 'MANUAL_PROBE' ? 'PROBE' : 'AUTO'} · {o.orderType === 'LIMIT_GTC' ? 'GTC' : 'FOK'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 max-w-[230px]">
                          <div className="font-medium text-slate-200 truncate">{o.marketTitle}</div>
                          <div className="text-[11px] text-slate-400 truncate">
                            <span className={o.action === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}>
                              {o.action}
                            </span>{' '}
                            {o.outcomeName} · {o.sport}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="text-slate-100">{(o.limitPrice * 100).toFixed(1)}¢</div>
                          <div className="text-[11px] text-slate-500">{o.shares.toFixed(1)} sh</div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div
                            className={`font-medium ${
                              o.predictedStatus === 'FILLED' ? 'text-emerald-400' : 'text-slate-400'
                            }`}
                          >
                            {o.predictedStatus}
                            {o.predictedPrice !== null ? ` @ ${(o.predictedPrice * 100).toFixed(1)}¢` : ''}
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-slate-500">
                            {o.predictedTrigger !== 'NONE' ? o.predictedTrigger.replace(/_/g, ' ') : 'No touch yet'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div
                            className={`font-medium ${
                              o.observedStatus === 'FILLED'
                                ? 'text-emerald-400'
                                : o.observedStatus === 'PARTIAL'
                                  ? 'text-amber-400'
                                  : isPhantom
                                    ? 'text-rose-400'
                                    : 'text-slate-300'
                            }`}
                          >
                            {isPhantom
                              ? 'PHANTOM'
                              : o.observedStatus}
                            {o.observedFilledShares > 0
                              ? ` ${o.observedFilledShares.toFixed(1)}/${o.shares.toFixed(1)}`
                              : ''}
                            {o.snipedDuringCancel ? ' · SNIPED' : ''}
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-slate-500">
                            {o.observedMechanism !== 'NONE'
                              ? `${o.observedMechanism.replace(/_/g, ' ')}${o.observedAvgPrice !== null ? ` @ ${(o.observedAvgPrice * 100).toFixed(1)}¢` : ''}`
                              : o.status === 'PENDING_SUBMIT'
                                ? 'In flight'
                                : o.status === 'PENDING_CANCEL'
                                  ? 'Cancelling...'
                                  : `${o.touchCount} touch${o.touchCount === 1 ? '' : 'es'}`}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 min-w-[125px]">
                          {o.orderType === 'LIMIT_GTC' ? (
                            <div className="space-y-1">
                              <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-400">
                                <span>{o.queueAheadRemaining.toFixed(0)} left</span>
                                <span>{qPct}%</span>
                              </div>
                              <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
                                <div
                                  className={`h-full transition-all ${
                                    o.observedStatus === 'FILLED' ? 'bg-emerald-500' : 'bg-blue-500'
                                  }`}
                                  style={{ width: `${qPct}%` }}
                                />
                              </div>
                            </div>
                          ) : (
                            <span className="text-[11px] font-mono text-slate-500">Walk book</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          {fmtDelay(o.fillDelayMs)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-[11px]">
                          <span className={((mk5?.observedCents ?? mk5?.predictedCents ?? 0) < 0) ? 'text-rose-400' : 'text-emerald-400'}>
                            {fmtCents(mk5?.observedCents ?? mk5?.predictedCents ?? null)}
                          </span>
                          <span className="text-slate-600 mx-1">/</span>
                          <span className={((mk15?.observedCents ?? mk15?.predictedCents ?? 0) < 0) ? 'text-rose-400' : 'text-emerald-400'}>
                            {fmtCents(mk15?.observedCents ?? mk15?.predictedCents ?? null)}
                          </span>
                          <span className="text-slate-600 mx-1">/</span>
                          <span className={((mk30?.observedCents ?? mk30?.predictedCents ?? 0) < 0) ? 'text-rose-400' : 'text-emerald-400'}>
                            {fmtCents(mk30?.observedCents ?? mk30?.predictedCents ?? null)}
                          </span>
                        </td>
                        <td
                          className="py-2.5 px-4 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isActive && o.status !== 'PENDING_CANCEL' ? (
                            <button
                              type="button"
                              onClick={() => void handleCancelOrder(o.id)}
                              className="text-xs font-medium text-rose-400 hover:text-rose-300 cursor-pointer"
                            >
                              Cancel
                            </button>
                          ) : (
                            <span className="text-[11px] font-mono text-slate-500">{o.status}</span>
                          )}
                        </td>
                      </tr>

                      {isExp && (
                        <tr className="bg-[#0B1120]">
                          <td colSpan={10} className="px-6 py-4">
                            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
                              {/* Order Telemetry Breakdown */}
                              <div className="lg:col-span-5 space-y-2">
                                <div className="font-semibold text-slate-200 pb-1.5 border-b border-slate-800">
                                  Execution Audit: {o.id}
                                </div>
                                <div className="text-slate-400">{o.reason}</div>
                                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 pt-1 font-mono tabular-nums text-[11px]">
                                  <span className="text-slate-500">Submit Book</span>
                                  <span className="text-right text-slate-200">
                                    {(o.submitBestBid * 100).toFixed(1)}¢ / {(o.submitBestAsk * 100).toFixed(1)}¢
                                  </span>
                                  <span className="text-slate-500">Latest Book</span>
                                  <span className="text-right text-slate-200">
                                    {(o.latestBid * 100).toFixed(1)}¢ / {(o.latestAsk * 100).toFixed(1)}¢
                                  </span>
                                  <span className="text-slate-500">Queue Initial / Left</span>
                                  <span className="text-right text-slate-200">
                                    {o.queueAheadInitial.toFixed(1)} / {o.queueAheadRemaining.toFixed(1)} sh
                                  </span>
                                  <span className="text-slate-500">Trade Burn / Relief</span>
                                  <span className="text-right text-slate-200">
                                    {o.volumeBurnedShares.toFixed(1)} / {o.cancelReliefShares.toFixed(1)} sh
                                  </span>
                                  <span className="text-slate-500">Trade-Through Vol</span>
                                  <span className="text-right text-amber-400">
                                    {o.tradeThroughShares.toFixed(1)} sh
                                  </span>
                                  <span className="text-slate-500">Touches / Dwell</span>
                                  <span className="text-right text-slate-200">
                                    {o.touchCount} / {(o.timeAtPriceMs / 1000).toFixed(1)}s
                                  </span>
                                  <span className="text-slate-500">Predicted Fill At</span>
                                  <span className="text-right text-slate-200">
                                    {fmtTime(o.predictedFilledAt)} (${o.predictedFeeUsd.toFixed(3)} fee)
                                  </span>
                                  <span className="text-slate-500">Observed Fill At</span>
                                  <span className="text-right text-slate-200">
                                    {fmtTime(o.observedFilledAt)} (${o.observedFeeUsd.toFixed(3)} fee)
                                  </span>
                                  <span className="text-slate-500">WS Feed Lag / Min Sz</span>
                                  <span className="text-right text-slate-400">
                                    {o.submitLatencyMs !== null ? `${o.submitLatencyMs}ms` : '—'} / {o.minOrderSize} sh
                                  </span>
                                </div>
                              </div>

                              {/* Observed Evidence Tape */}
                              <div className="lg:col-span-7 space-y-2">
                                <div className="font-semibold text-slate-200 pb-1.5 border-b border-slate-800">
                                  Observed Market Evidence Tape ({o.evidence.length})
                                </div>
                                <div className="max-h-44 overflow-y-auto divide-y divide-slate-800/60 font-mono text-[11px]">
                                  {o.evidence.map((ev, idx) => (
                                    <div key={`${o.id}_ev_${idx}`} className="py-1.5 flex items-start justify-between gap-3">
                                      <div className="flex items-start gap-2.5 min-w-0">
                                        <span className="text-slate-500 shrink-0 tabular-nums">
                                          {fmtTime(ev.receivedAt)}
                                        </span>
                                        <span
                                          className={`shrink-0 ${
                                            ev.kind === 'OBSERVED_FILL'
                                              ? 'text-emerald-400'
                                              : ev.kind === 'PREDICTED_FILL'
                                                ? 'text-amber-400'
                                                : ev.kind === 'TRADE_THROUGH'
                                                  ? 'text-rose-400'
                                                  : ev.kind === 'TRADE_AT'
                                                    ? 'text-blue-400'
                                                    : 'text-slate-400'
                                          }`}
                                        >
                                          {ev.kind}
                                        </span>
                                        <span className="text-slate-300 truncate">{ev.detail}</span>
                                      </div>
                                      <span className="text-slate-500 shrink-0 tabular-nums">
                                        {(ev.price * 100).toFixed(1)}¢
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
