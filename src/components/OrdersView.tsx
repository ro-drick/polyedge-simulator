import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import type { BotState } from '../types/trading';

interface OrdersViewProps {
  state: BotState;
  onCancelOrder: (orderId: string) => void;
}

type OrdersSubTab = 'OPEN' | 'HISTORY' | 'SETTLED' | 'MARKET_TRADES' | 'BOOK_LOG';

export const OrdersView: React.FC<OrdersViewProps> = ({ state, onCancelOrder }) => {
  const [subTab, setSubTab] = useState<OrdersSubTab>('MARKET_TRADES');

  const openOrders = useMemo(
    () => state.orders.filter((o) => o.status === 'OPEN' || o.status === 'PARTIAL'),
    [state.orders]
  );

  const historyOrders = useMemo(
    () => state.orders.filter((o) => o.status === 'FILLED' || o.status === 'CANCELLED'),
    [state.orders]
  );

  const settledPositions = useMemo(
    () =>
      state.positions.filter(
        (p) =>
          p.status === 'MERGED_INSTANT' ||
          p.status === 'SCALPED_OUT' ||
          p.status === 'TIME_STOPPED' ||
          p.status === 'STOPPED_OUT' ||
          p.status === 'SETTLED_PAIRED' ||
          p.status === 'SETTLED_WIN' ||
          p.status === 'SETTLED_LOSS'
      ),
    [state.positions]
  );

  const analytics = useMemo(() => {
    const total = settledPositions.length;
    if (total === 0) return null;

    const wins = settledPositions.filter((p) => p.realizedPnlUsd > 0);
    const losses = settledPositions.filter((p) => p.realizedPnlUsd < 0);
    const netPnl = settledPositions.reduce((sum, p) => sum + p.realizedPnlUsd, 0);
    const avgWin = wins.length > 0 ? wins.reduce((s, p) => s + p.realizedPnlUsd, 0) / wins.length : 0;
    const avgLoss =
      losses.length > 0 ? losses.reduce((s, p) => s + p.realizedPnlUsd, 0) / losses.length : 0;
    const payoffRatio = avgLoss < 0 ? Math.abs(avgWin / avgLoss) : 0;
    const winRate = Math.round((wins.length / total) * 100);

    const summarize = (items: typeof settledPositions) => {
      const n = items.length;
      const w = items.filter((p) => p.realizedPnlUsd > 0).length;
      const pnl = items.reduce((s, p) => s + p.realizedPnlUsd, 0);
      return { count: n, winRate: n > 0 ? Math.round((w / n) * 100) : 0, pnl };
    };

    const fastHold = summarize(settledPositions.filter((p) => p.ticksHeld <= 5));
    const slowHold = summarize(settledPositions.filter((p) => p.ticksHeld >= 6));
    const bandMid = summarize(settledPositions.filter((p) => p.leg1Price >= 0.38 && p.leg1Price < 0.45));
    const bandHigh = summarize(settledPositions.filter((p) => p.leg1Price >= 0.45));
    const bandLow = summarize(settledPositions.filter((p) => p.leg1Price < 0.38));

    const sportMap = new Map<string, typeof settledPositions>();
    for (const p of settledPositions) {
      const list = sportMap.get(p.sport) ?? [];
      list.push(p);
      sportMap.set(p.sport, list);
    }
    const bySport = Array.from(sportMap.entries())
      .map(([sport, items]) => ({ sport, ...summarize(items) }))
      .sort((a, b) => b.pnl - a.pnl);

    return { total, winRate, netPnl, avgWin, avgLoss, payoffRatio, fastHold, slowHold, bandMid, bandHigh, bandLow, bySport };
  }, [settledPositions]);

  const exportOrdersCsv = () => {
    const headers = ['OrderID', 'Timestamp', 'Market', 'Sport', 'Side', 'Action', 'Type', 'Role', 'LimitPrice', 'AvgFillPrice', 'Shares', 'FeeUSD', 'Status'];
    const rows = state.orders.map((o) => [
      o.id,
      new Date(o.createdAt).toISOString(),
      `"${o.marketTitle.replace(/"/g, '""')}"`,
      o.sport,
      `"${o.outcomeName.replace(/"/g, '""')}"`,
      o.action,
      o.orderType,
      o.role,
      o.limitPrice.toFixed(4),
      o.avgFillPrice !== null ? o.avgFillPrice.toFixed(4) : '',
      o.shares.toFixed(2),
      o.feeUsd.toFixed(4),
      o.status,
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `polyedge_orders_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadServerCsv = (type: 'trades' | 'samples') => {
    const a = document.createElement('a');
    a.href = `/api/polymarket/recordings?type=${type}&format=csv`;
    a.download = `polymarket_${type}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#111827] border border-slate-800 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
          {(
            [
              { id: 'MARKET_TRADES', label: `Live Trade Tape (${state.feedStatus.totalRecordedTrades})` },
              { id: 'BOOK_LOG', label: `Spread & Liq Log (${state.feedStatus.totalRecordedSamples})` },
              { id: 'OPEN', label: `Open GTC (${openOrders.length})` },
              { id: 'HISTORY', label: `Order Fills (${historyOrders.length})` },
              { id: 'SETTLED', label: `Settled (${settledPositions.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === t.id
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => downloadServerCsv('trades')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Trades CSV</span>
          </button>
          <button
            type="button"
            onClick={() => downloadServerCsv('samples')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Books CSV</span>
          </button>
          <button
            type="button"
            onClick={exportOrdersCsv}
            disabled={state.orders.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Orders CSV</span>
          </button>
        </div>
      </div>

      {subTab === 'SETTLED' && analytics && (
        <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-slate-800">
            <div className="p-4 space-y-1.5">
              <div className="text-[11px] font-medium text-slate-400">Win / Loss Profile</div>
              <div className="flex items-baseline justify-between font-mono tabular-nums">
                <span className="text-base font-semibold text-slate-100">{analytics.winRate}% WR</span>
                <span className={`text-xs font-medium ${analytics.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {analytics.netPnl >= 0 ? '+' : ''}${analytics.netPnl.toFixed(2)} net
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 pt-1">
                <span className="text-emerald-400">Avg +${analytics.avgWin.toFixed(2)}</span>
                <span className="text-rose-400">-${Math.abs(analytics.avgLoss).toFixed(2)}</span>
                <span>{analytics.payoffRatio.toFixed(2)}x ratio</span>
              </div>
            </div>

            <div className="p-4 space-y-1.5">
              <div className="text-[11px] font-medium text-slate-400">Hold Duration</div>
              <div className="space-y-1 text-xs font-mono tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Fast (≤5 · {analytics.fastHold.count})</span>
                  <span className={analytics.fastHold.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {analytics.fastHold.winRate}% · {analytics.fastHold.pnl >= 0 ? '+' : ''}${analytics.fastHold.pnl.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Slow (6+ · {analytics.slowHold.count})</span>
                  <span className={analytics.slowHold.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {analytics.slowHold.winRate}% · {analytics.slowHold.pnl >= 0 ? '+' : ''}${analytics.slowHold.pnl.toFixed(2)}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-4 space-y-1.5">
              <div className="text-[11px] font-medium text-slate-400">Entry Price Band</div>
              <div className="space-y-1 text-xs font-mono tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">38–44¢ ({analytics.bandMid.count})</span>
                  <span className={analytics.bandMid.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {analytics.bandMid.winRate}% · {analytics.bandMid.pnl >= 0 ? '+' : ''}${analytics.bandMid.pnl.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">45¢+ ({analytics.bandHigh.count})</span>
                  <span className={analytics.bandHigh.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {analytics.bandHigh.winRate}% · {analytics.bandHigh.pnl >= 0 ? '+' : ''}${analytics.bandHigh.pnl.toFixed(2)}
                  </span>
                </div>
                {analytics.bandLow.count > 0 && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">&lt;38¢ ({analytics.bandLow.count})</span>
                    <span className={analytics.bandLow.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      {analytics.bandLow.winRate}% · {analytics.bandLow.pnl >= 0 ? '+' : ''}${analytics.bandLow.pnl.toFixed(2)}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 space-y-1.5">
              <div className="text-[11px] font-medium text-slate-400">Per-Sport P&amp;L</div>
              <div className="space-y-1 text-xs font-mono tabular-nums">
                {analytics.bySport.slice(0, 4).map((row) => (
                  <div key={row.sport} className="flex items-center justify-between">
                    <span className="text-slate-300">{row.sport} ({row.count})</span>
                    <span className={row.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      {row.winRate}% · {row.pnl >= 0 ? '+' : ''}${row.pnl.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        {subTab === 'MARKET_TRADES' ? (
          state.recordedTrades.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              Listening for genuine Polymarket trade prints from Data API v2 and CLOB WebSocket...
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                    <th className="py-2.5 px-4">Exchange Time</th>
                    <th className="py-2.5 px-3">Market</th>
                    <th className="py-2.5 px-3">Side / Outcome</th>
                    <th className="py-2.5 px-3 text-right">Price</th>
                    <th className="py-2.5 px-3 text-right">Shares</th>
                    <th className="py-2.5 px-3 text-right">Notional</th>
                    <th className="py-2.5 px-4 text-right">Feed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-xs">
                  {state.recordedTrades.slice(0, 100).map((t) => (
                    <tr key={t.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {new Date(t.timestamp).toLocaleTimeString([], { hour12: false })}
                      </td>
                      <td className="py-2.5 px-3 max-w-[260px]">
                        <div className="font-medium text-slate-200 truncate">{t.marketTitle}</div>
                        <div className="text-[11px] text-slate-500">{t.sport}</div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={t.side === 'BUY' ? 'text-emerald-400 font-medium' : 'text-rose-400 font-medium'}>
                          {t.side}
                        </span>
                        <span className="text-slate-300 ml-1.5">{t.outcome}</span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-100">
                        {(t.price * 100).toFixed(1)}¢
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                        {t.size.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                        ${t.notionalUsd.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {t.source}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : subTab === 'BOOK_LOG' ? (
          state.recordedSamples.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              Recording real Polymarket order-book snapshots, spreads, and depth liquidity...
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-3">Market</th>
                    <th className="py-2.5 px-3 text-right">Bid / Ask</th>
                    <th className="py-2.5 px-3 text-right">Spread</th>
                    <th className="py-2.5 px-3 text-right">Ask Sum</th>
                    <th className="py-2.5 px-3 text-right">Bid / Ask Liq</th>
                    <th className="py-2.5 px-3 text-right">Lag</th>
                    <th className="py-2.5 px-4 text-right">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-xs">
                  {state.recordedSamples.slice(0, 100).map((s) => (
                    <tr key={s.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {new Date(s.timestamp).toLocaleTimeString([], { hour12: false })}
                      </td>
                      <td className="py-2.5 px-3 max-w-[240px]">
                        <div className="font-medium text-slate-200 truncate">{s.marketTitle}</div>
                        <div className="text-[11px] text-slate-500">
                          {s.sport} · Side {s.outcomeIndex} · min {s.minOrderSize} sh
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-100 whitespace-nowrap">
                        {(s.bestBid * 100).toFixed(1)}¢ / {(s.bestAsk * 100).toFixed(1)}¢
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-400 whitespace-nowrap">
                        {(s.spread * 100).toFixed(1)}¢
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {s.combinedAsk !== null ? `${(s.combinedAsk * 100).toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        ${Math.round(s.bidLiquidityUsd).toLocaleString()} / ${Math.round(s.askLiquidityUsd).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {s.latencyMs}ms
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {s.source}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : subTab !== 'SETTLED' ? (
          (() => {
            const list = subTab === 'OPEN' ? openOrders : historyOrders;
            if (list.length === 0) {
              return (
                <div className="p-8 text-center text-sm text-slate-400">
                  {subTab === 'OPEN'
                    ? 'No resting paper GTC orders currently active.'
                    : 'No filled or cancelled paper orders recorded yet.'}
                </div>
              );
            }
            return (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                      <th className="py-2.5 px-4">Order ID</th>
                      <th className="py-2.5 px-3">Market &amp; Side</th>
                      <th className="py-2.5 px-3">Type / Role</th>
                      <th className="py-2.5 px-3 text-right">Limit</th>
                      <th className="py-2.5 px-3 text-right">Fill</th>
                      <th className="py-2.5 px-3 text-right">Shares</th>
                      <th className="py-2.5 px-3 text-right">Fee</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-4 text-right">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {list.map((o) => {
                      const stCls =
                        o.status === 'FILLED'
                          ? 'text-emerald-400'
                          : o.status === 'OPEN'
                            ? 'text-amber-400'
                            : 'text-slate-500';
                      return (
                        <tr key={o.id} className="hover:bg-slate-800/40 transition-colors">
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                            {o.id}
                          </td>
                          <td className="py-2.5 px-3 max-w-[240px]">
                            <div className="font-medium text-slate-200 truncate">{o.marketTitle}</div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {o.action} {o.outcomeName} · {o.sport}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap text-slate-300">
                            <div>{o.orderType === 'LIMIT_GTC' ? 'Limit GTC' : 'Market FOK'}</div>
                            <div className="text-[11px] text-slate-500">{o.role.replace(/_/g, ' ')}</div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                            {(o.limitPrice * 100).toFixed(1)}¢
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                            {o.avgFillPrice !== null ? `${(o.avgFillPrice * 100).toFixed(1)}¢` : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                            {o.filledShares.toFixed(1)}/{o.shares.toFixed(1)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">
                            ${o.feeUsd.toFixed(3)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`font-medium ${stCls}`}>{o.status}</span>
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            {o.status === 'OPEN' || o.status === 'PARTIAL' ? (
                              <button
                                type="button"
                                onClick={() => onCancelOrder(o.id)}
                                className="text-xs font-medium text-rose-400 hover:text-rose-300 cursor-pointer"
                              >
                                Cancel
                              </button>
                            ) : (
                              <span className="font-mono tabular-nums text-[11px] text-slate-500">
                                {new Date(o.updatedAt).toLocaleTimeString([], {
                                  hour12: false,
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  second: '2-digit',
                                })}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })()
        ) : settledPositions.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            No closed or settled paper trades yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                  <th className="py-2.5 px-4">Match</th>
                  <th className="py-2.5 px-3 text-right">Shares</th>
                  <th className="py-2.5 px-3 text-right">Total Cost</th>
                  <th className="py-2.5 px-3 text-right">Combined</th>
                  <th className="py-2.5 px-3 text-right">Updates</th>
                  <th className="py-2.5 px-3 text-right">Realized P&amp;L</th>
                  <th className="py-2.5 px-4">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-xs">
                {settledPositions.map((p) => {
                  const totalCost = p.leg1CostUsd + p.leg2CostUsd;
                  return (
                    <tr key={p.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-200">{p.marketTitle}</div>
                        <div className="text-[11px] text-slate-400">
                          {p.sport} · {p.outcomes[p.leg1Side]} @ {(p.leg1Price * 100).toFixed(1)}¢
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                        {p.leg1Shares.toFixed(1)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                        ${totalCost.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                        {p.combinedProb !== null ? `${(p.combinedProb * 100).toFixed(1)}%` : 'Unhedged'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">
                        {p.ticksHeld}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        <span className={p.realizedPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                          {p.realizedPnlUsd >= 0 ? '+' : ''}${p.realizedPnlUsd.toFixed(2)}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span className={p.realizedPnlUsd >= 0 ? 'text-emerald-400 font-medium' : 'text-rose-400 font-medium'}>
                          {p.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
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
