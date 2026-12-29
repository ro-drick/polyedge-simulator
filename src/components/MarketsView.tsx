import React, { useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { BotConfig, BotState, SimMarket, SportType } from '../types/trading';

interface MarketsViewProps {
  state: BotState;
  config: BotConfig;
  selectedMarketId: string;
  discovering: boolean;
  onRefreshApi: () => void;
  onSelectAndInspect: (marketId: string) => void;
}

const SPORT_FILTERS: Array<'All' | SportType> = [
  'All',
  'Crypto',
  'NBA',
  'Tennis',
  'Esports',
  'NFL',
  'Football',
  'Macro',
];

export const MarketsView: React.FC<MarketsViewProps> = ({
  state,
  config,
  selectedMarketId,
  discovering,
  onRefreshApi,
  onSelectAndInspect,
}) => {
  const [sportFilter, setSportFilter] = useState<'All' | SportType>('All');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'polymarket-live' | 'sim-live'>('ALL');
  const [search, setSearch] = useState('');

  const activePositionMarketIds = useMemo(
    () =>
      new Set(
        state.positions
          .filter((p) => p.status !== 'STOPPED_OUT' && !p.status.startsWith('SETTLED_'))
          .map((p) => p.marketId)
      ),
    [state.positions]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return state.markets.filter((m) => {
      if (sportFilter !== 'All' && m.sport !== sportFilter) return false;
      if (sourceFilter !== 'ALL' && m.source !== sourceFilter) return false;
      if (q && !`${m.title} ${m.question} ${m.outcomes.join(' ')}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [state.markets, sportFilter, sourceFilter, search]);

  const getQualificationText = (m: SimMarket): { label: string; cls: string } => {
    if (m.phase === 'RESOLVED') return { label: 'Resolved', cls: 'text-slate-500' };
    if (activePositionMarketIds.has(m.id)) return { label: 'Position Active', cls: 'text-blue-400' };
    if (!config.enabledSports[m.sport]) return { label: 'Sport Disabled', cls: 'text-slate-500' };
    if (m.books[0].spread > config.maxSpread) return { label: 'Wide Spread', cls: 'text-amber-400' };
    const ask0 = m.books[0].bestAsk;
    const ask1 = m.books[1].bestAsk;
    if (
      (ask0 >= config.minEntryProb && ask0 <= config.maxEntryProb) ||
      (ask1 >= config.minEntryProb && ask1 <= config.maxEntryProb)
    ) {
      return { label: 'In Swing Window', cls: 'text-emerald-400' };
    }
    return { label: 'Outside Range', cls: 'text-slate-400' };
  };

  return (
    <div className="space-y-5">
      {/* Filter Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-[#111827] border border-slate-800 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
          {SPORT_FILTERS.map((sp) => (
            <button
              key={sp}
              type="button"
              onClick={() => setSportFilter(sp)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                sportFilter === sp
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {sp}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search matches..."
              className="pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 w-48"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
            {(
              [
                { id: 'ALL', label: 'All Feeds' },
                { id: 'polymarket-live', label: 'Polymarket API' },
                { id: 'sim-live', label: 'Sim Engine' },
              ] as const
            ).map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => setSourceFilter(src.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  sourceFilter === src.id
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {src.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onRefreshApi}
            disabled={discovering}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
            <span>Sync Polymarket</span>
          </button>
        </div>
      </div>

      {/* Discovery Table */}
      <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-baseline gap-2">
            <h2 className="text-sm font-semibold text-slate-200">Discovered 2-Outcome Markets</h2>
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              {filtered.length} shown
            </span>
          </div>
          <span className="text-xs text-slate-400">
            {state.liveApiConnected
              ? 'Live Polymarket Gamma API connected'
              : 'Simulation CLOB feed active'}
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            No matching markets found for the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                  <th className="py-2.5 px-4">Event / Match</th>
                  <th className="py-2.5 px-3">Outcomes</th>
                  <th className="py-2.5 px-3 text-right">Ask A</th>
                  <th className="py-2.5 px-3 text-right">Ask B</th>
                  <th className="py-2.5 px-3 text-right">Spread</th>
                  <th className="py-2.5 px-3 text-right">Liquidity</th>
                  <th className="py-2.5 px-3">Bot Signal</th>
                  <th className="py-2.5 px-4 text-right">Book</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-xs">
                {filtered.map((m) => {
                  const qual = getQualificationText(m);
                  return (
                    <tr
                      key={m.id}
                      className={`hover:bg-slate-800/40 transition-colors ${
                        selectedMarketId === m.id ? 'bg-slate-800/30' : ''
                      }`}
                    >
                      <td className="py-2.5 px-4 max-w-[280px]">
                        <div className="font-medium text-slate-200 truncate">{m.title}</div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {m.sport} · {m.clockLabel} · {m.scoreLabel} ·{' '}
                          {m.source === 'polymarket-live' ? 'Polymarket API' : 'Sim Feed'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                        {m.outcomes[0]} / {m.outcomes[1]}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-100">
                        {Math.round(m.books[0].bestAsk * 100)}¢
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-100">
                        {Math.round(m.books[1].bestAsk * 100)}¢
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">
                        {Math.round(m.books[0].spread * 100)}¢
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                        ${m.liquidity.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={`font-medium ${qual.cls}`}>{qual.label}</span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onSelectAndInspect(m.id)}
                          className="text-xs font-medium text-blue-400 hover:text-blue-300 cursor-pointer"
                        >
                          Trade / Inspect
                        </button>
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
