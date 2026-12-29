import React, { useState } from 'react';
import type { BotConfig, BotState } from '../types/trading';
import { computePositionMarkValue, computeTotalEquity } from '../engine/botEngine';
import { EquityChart } from './EquityChart';
import { OrderBookPanel } from './OrderBookPanel';

interface TerminalViewProps {
  state: BotState;
  config: BotConfig;
  selectedMarketId: string;
  onSelectMarket: (id: string) => void;
  onPlaceManualOrder: (
    marketId: string,
    sideIndex: 0 | 1,
    orderType: 'LIMIT_GTC' | 'MARKET_FOK',
    limitPrice: number,
    shares: number
  ) => void;
  onPositionAction: (positionId: string, action: 'FORCE_HEDGE' | 'SCRATCH_EXIT') => void;
}

export const TerminalView: React.FC<TerminalViewProps> = ({
  state,
  config,
  selectedMarketId,
  onSelectMarket,
  onPlaceManualOrder,
  onPositionAction,
}) => {
  const [posFilter, setPosFilter] = useState<'ACTIVE' | 'ALL'>('ACTIVE');

  const totalEquity = computeTotalEquity(state);
  const netReturnPct = ((totalEquity - config.initialBankroll) / config.initialBankroll) * 100;

  const closedPositions = state.positions.filter(
    (p) =>
      p.status === 'MERGED_INSTANT' ||
      p.status === 'SCALPED_OUT' ||
      p.status === 'PAIRED_LOCKED' ||
      p.status === 'SETTLED_PAIRED' ||
      p.status === 'STOPPED_OUT' ||
      p.status === 'TIME_STOPPED' ||
      p.status === 'SETTLED_WIN' ||
      p.status === 'SETTLED_LOSS'
  );
  const fastExitSuccessCount = state.positions.filter(
    (p) =>
      p.status === 'MERGED_INSTANT' ||
      p.status === 'SCALPED_OUT' ||
      p.status === 'PAIRED_LOCKED' ||
      p.status === 'SETTLED_PAIRED' ||
      p.status === 'SETTLED_WIN'
  ).length;
  const exitRate =
    closedPositions.length > 0
      ? Math.round((fastExitSuccessCount / closedPositions.length) * 100)
      : 0;
  const avgHoldTicks =
    state.closedTradeCount > 0
      ? (state.totalHoldTicks / state.closedTradeCount).toFixed(1)
      : '0.0';

  const visiblePositions =
    posFilter === 'ACTIVE'
      ? state.positions.filter(
          (p) =>
            p.status === 'LEG1_PENDING' ||
            p.status === 'LEG1_OPEN' ||
            p.status === 'PARTIAL_HEDGE' ||
            p.status === 'PAIRED_LOCKED'
        )
      : state.positions;

  const marketMap = new Map(state.markets.map((m) => [m.id, m]));
  const selectedMarket = marketMap.get(selectedMarketId) ?? state.markets[0];

  const statusLabel = (status: string) => {
    switch (status) {
      case 'LEG1_PENDING':
        return { text: 'Maker Bid Open', cls: 'text-blue-400' };
      case 'LEG1_OPEN':
        return { text: 'OCO Active', cls: 'text-amber-400' };
      case 'PARTIAL_HEDGE':
        return { text: 'Partial Hedge', cls: 'text-amber-300' };
      case 'PAIRED_LOCKED':
        return { text: 'Paired Locked', cls: 'text-emerald-400' };
      case 'MERGED_INSTANT':
        return { text: 'CTF Merged', cls: 'text-emerald-400' };
      case 'SCALPED_OUT':
        return { text: 'OCO Scalped', cls: 'text-emerald-400' };
      case 'SETTLED_PAIRED':
        return { text: 'Settled Arb', cls: 'text-emerald-400' };
      case 'SETTLED_WIN':
        return { text: 'Settled Win', cls: 'text-emerald-400' };
      case 'TIME_STOPPED':
        return { text: 'Time Exit', cls: 'text-amber-400' };
      case 'STOPPED_OUT':
        return { text: 'Stopped Out', cls: 'text-rose-400' };
      case 'SETTLED_LOSS':
        return { text: 'Settled Loss', cls: 'text-rose-400' };
      default:
        return { text: status, cls: 'text-slate-400' };
    }
  };

  return (
    <div className="space-y-6">
      {/* 4-column flat KPI strip separated by vertical hairlines */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#111827] border border-slate-800 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="p-4">
          <div className="text-xs text-slate-400">Total Equity</div>
          <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="text-xl font-semibold text-slate-100">
              ${totalEquity.toFixed(2)}
            </span>
            <span className={`text-xs ${netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {netReturnPct >= 0 ? '+' : ''}
              {netReturnPct.toFixed(2)}%
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500">From ${config.initialBankroll.toFixed(2)} initial</div>
        </div>

        <div className="p-4">
          <div className="text-xs text-slate-400">Available USDC</div>
          <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="text-xl font-semibold text-slate-100">
              ${state.availableCash.toFixed(2)}
            </span>
            <span className="text-xs text-slate-400">
              ${state.reservedInOrders.toFixed(2)} GTC
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500">Free cash vs. resting orders</div>
        </div>

        <div className="p-4">
          <div className="text-xs text-slate-400">Fast Exit Rate</div>
          <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="text-xl font-semibold text-slate-100">{exitRate}%</span>
            <span className="text-xs text-slate-400">
              {avgHoldTicks} ticks avg
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {state.mergedCount} CTF merged · {state.scalpedCount} scalped
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-slate-400">Realized P&amp;L</div>
          <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
            <span
              className={`text-xl font-semibold ${
                state.realizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {state.realizedPnl >= 0 ? '+' : ''}${state.realizedPnl.toFixed(2)}
            </span>
            <span className="text-xs text-slate-400">
              {state.closedTradeCount} closed
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Target combined ≤ {(config.targetCombinedCost * 100).toFixed(1)}%
          </div>
        </div>
      </div>

      {/* Main Split: Left (Equity Curve + Positions Table) / Right (Selected Order Book + Bot Log) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-8 space-y-6">
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-5">
            <EquityChart history={state.equityHistory} initialBankroll={config.initialBankroll} />
          </div>

          <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800">
              <div className="flex items-baseline gap-2">
                <h2 className="text-sm font-semibold text-slate-200">Trades &amp; OCO Exits</h2>
                <span className="text-xs text-slate-400 font-mono tabular-nums">
                  ({visiblePositions.length})
                </span>
              </div>
              <div className="flex items-center gap-1 p-0.5 bg-slate-900 border border-slate-800 rounded-lg">
                {(['ACTIVE', 'ALL'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setPosFilter(tab)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      posFilter === tab
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tab === 'ACTIVE' ? 'Active' : 'All Trades'}
                  </button>
                ))}
              </div>
            </div>

            {visiblePositions.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                {state.running
                  ? 'Bot is watching live Polymarket CLOB WebSocket feeds for qualified dips...'
                  : 'No active paper positions. Start the bot or submit a manual order from the CLOB ticket.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                      <th className="py-2.5 px-4">Match</th>
                      <th className="py-2.5 px-3 text-right">Shares</th>
                      <th className="py-2.5 px-3 text-right">Leg 1</th>
                      <th className="py-2.5 px-3 text-right">OCO / Hedge</th>
                      <th className="py-2.5 px-3 text-right">Updates</th>
                      <th className="py-2.5 px-3 text-right">P&amp;L</th>
                      <th className="py-2.5 px-3">State</th>
                      <th className="py-2.5 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {visiblePositions.map((pos) => {
                      const mkt = marketMap.get(pos.marketId);
                      const st = statusLabel(pos.status);
                      const leg2ShownPrice =
                        pos.leg2AvgPrice !== null ? pos.leg2AvgPrice : pos.leg2TargetPrice;

                      let displayPnl = pos.realizedPnlUsd;
                      if (pos.status === 'PAIRED_LOCKED') {
                        displayPnl = pos.lockedProfitUsd ?? 0;
                      } else if (pos.status === 'LEG1_OPEN' || pos.status === 'PARTIAL_HEDGE') {
                        const mark = computePositionMarkValue(pos, mkt);
                        displayPnl = Math.round((mark - (pos.leg1CostUsd + pos.leg2CostUsd)) * 100) / 100;
                      }

                      return (
                        <tr
                          key={pos.id}
                          onClick={() => onSelectMarket(pos.marketId)}
                          className={`hover:bg-slate-800/40 transition-colors cursor-pointer ${
                            selectedMarket?.id === pos.marketId ? 'bg-slate-800/30' : ''
                          }`}
                        >
                          <td className="py-2.5 px-4 max-w-[230px]">
                            <div className="font-medium text-slate-200 truncate">
                              {pos.marketTitle}
                            </div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {pos.sport} · {pos.outcomes[pos.leg1Side]}
                              {mkt ? ` · ${mkt.clockLabel}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                            {pos.leg1Shares.toFixed(1)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                            {(pos.leg1Price * 100).toFixed(1)}¢
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                            {pos.status === 'SCALPED_OUT' && pos.ocoSellTargetPrice
                              ? `Sell ${(pos.ocoSellTargetPrice * 100).toFixed(1)}¢`
                              : pos.leg2AvgPrice !== null
                                ? `${(leg2ShownPrice * 100).toFixed(1)}¢`
                                : `${pos.ocoSellTargetPrice ? `${(pos.ocoSellTargetPrice * 100).toFixed(1)}¢ / ` : ''}≤${(leg2ShownPrice * 100).toFixed(1)}¢`}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">
                            {pos.ticksHeld}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            <span className={displayPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                              {displayPnl >= 0 ? '+' : ''}${displayPnl.toFixed(2)}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`font-medium ${st.cls}`}>{st.text}</span>
                          </td>
                          <td
                            className="py-2.5 px-4 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {pos.status === 'LEG1_OPEN' || pos.status === 'PARTIAL_HEDGE' ? (
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => onPositionAction(pos.id, 'FORCE_HEDGE')}
                                  className="text-[11px] font-medium text-blue-400 hover:text-blue-300 cursor-pointer"
                                >
                                  Merge
                                </button>
                                <span className="text-slate-700">/</span>
                                <button
                                  type="button"
                                  onClick={() => onPositionAction(pos.id, 'SCRATCH_EXIT')}
                                  className="text-[11px] font-medium text-rose-400 hover:text-rose-300 cursor-pointer"
                                >
                                  Exit
                                </button>
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-500">—</span>
                            )}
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

        {/* Right Column: Live CLOB Book + Execution Feed */}
        <div className="xl:col-span-4 space-y-6">
          <div className="bg-[#111827] border border-slate-800 rounded-xl p-5">
            <OrderBookPanel
              market={selectedMarket}
              availableCash={state.availableCash}
              recentTrades={state.recordedTrades}
              onPlaceManualOrder={onPlaceManualOrder}
            />
          </div>

          <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-200">Execution Feed</h2>
              <span className="text-xs text-slate-400 font-mono tabular-nums">
                {state.tickStep} WS updates
              </span>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/60">
              {state.logs.slice(0, 25).map((log) => {
                const typeColor =
                  log.type === 'MERGE' || log.type === 'SCALP_EXIT' || log.type === 'HEDGE_FILL' || log.type === 'SETTLE'
                    ? 'text-emerald-400'
                    : log.type === 'STOP_LOSS'
                      ? 'text-rose-400'
                      : log.type === 'TIME_STOP'
                        ? 'text-amber-400'
                        : log.type === 'ENTRY'
                          ? 'text-blue-400'
                          : 'text-slate-400';

                return (
                  <div key={log.id} className="px-4 py-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`font-medium ${typeColor}`}>{log.marketTitle}</span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                        {new Date(log.timestamp).toLocaleTimeString([], {
                          hour12: false,
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="mt-0.5 text-slate-300 leading-relaxed">{log.message}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
