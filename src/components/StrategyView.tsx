import React from 'react';
import type { BotConfig, EntryMode } from '../types/trading';

interface StrategyViewProps {
  config: BotConfig;
  onUpdateConfig: (updater: (prev: BotConfig) => BotConfig) => void;
  onResetDefaults: () => void;
}

const SPORT_PLAYBOOKS: Array<{
  sport: 'Crypto' | 'NBA' | 'Tennis' | 'Esports' | 'NFL' | 'Football';
  summary: string;
  stopRule: string;
}> = [
  {
    sport: 'Crypto',
    summary: '15m/1h BTC, ETH & SOL candles. Buys 5¢+ micro-wick dips via 0%-fee maker bids and merges/scalps in 2–4 ticks.',
    stopRule: 'Tightens to breakeven at max hold ticks; exits cleanly before candle close.',
  },
  {
    sport: 'NBA',
    summary: 'Live Moneyline & Quarter winners. Enters early Q1/Q2 8¢+ scoring-run dips and exits on counter-runs.',
    stopRule: 'Exits in Q4 if trailing by 16+ points or late combined blowup.',
  },
  {
    sport: 'Tennis',
    summary: 'WTA & Clay ATP. Enters early Set 1 break-of-serve overreactions (8¢+ dip) and exits on break-backs.',
    stopRule: 'Scratches if trailing 0–1 in sets and down 2+ games in Set 2.',
  },
  {
    sport: 'Esports',
    summary: 'CS2 & Valorant Single-Map Winners. Captures pistol/eco round swings before gun-round stabilization.',
    stopRule: 'Exits pre-expiry or on late-map combined cost spike.',
  },
  {
    sport: 'NFL',
    summary: 'High-total matchups. Buys Q1/Q2 turnover or early touchdown dips.',
    stopRule: 'Exits in Q4 if trailing by 14+ points.',
  },
  {
    sport: 'Football',
    summary: 'Enters theta-positive BTTS No / Under 2.5 pre-match so scoreless minutes drift Leg 2 down.',
    stopRule: 'Exits if combined hedge cost exceeds stop-loss threshold.',
  },
];

export const StrategyView: React.FC<StrategyViewProps> = ({
  config,
  onUpdateConfig,
  onResetDefaults,
}) => {
  return (
    <div className="space-y-6 max-w-5xl">
      <div className="bg-[#111827] border border-slate-800 rounded-xl p-6">
        <div className="flex items-center justify-between pb-4 border-b border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              High-Velocity In-and-Out Strategy Controls
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Tune rapid combined probability targets, maker-only entries, instant CTF merging, and OCO scalp exits.
            </p>
          </div>
          <button
            type="button"
            onClick={onResetDefaults}
            className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Restore Defaults
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 mt-5">
          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300 font-medium">Target Combined Cost</span>
              <span className="font-mono tabular-nums text-emerald-400">
                {(config.targetCombinedCost * 100).toFixed(1)}%
              </span>
            </div>
            <input
              type="range"
              min="0.88"
              max="0.975"
              step="0.005"
              value={config.targetCombinedCost}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  targetCombinedCost: Number(e.target.value),
                }))
              }
              className="mt-2 w-full accent-blue-500 cursor-pointer"
            />
            <div className="mt-1 text-[11px] text-slate-500">
              Locks +{((1 / config.targetCombinedCost - 1) * 100).toFixed(1)}% ROI per rapid flip
            </div>
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300 font-medium">Min Live Dip (Crypto)</span>
              <span className="font-mono tabular-nums text-slate-200">
                {Math.round(config.minDipThreshold * 100)}¢
              </span>
            </div>
            <input
              type="range"
              min="0.03"
              max="0.12"
              step="0.01"
              value={config.minDipThreshold}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  minDipThreshold: Number(e.target.value),
                }))
              }
              className="mt-2 w-full accent-blue-500 cursor-pointer"
            />
            <div className="mt-1 text-[11px] text-slate-500">
              Sports enforce ≥8¢ overreaction dips automatically
            </div>
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300 font-medium">Breakeven Tighten (Ticks)</span>
              <span className="font-mono tabular-nums text-amber-400">
                {config.maxHoldTicks} ticks
              </span>
            </div>
            <input
              type="range"
              min="4"
              max="16"
              step="1"
              value={config.maxHoldTicks}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  maxHoldTicks: Number(e.target.value),
                }))
              }
              className="mt-2 w-full accent-blue-500 cursor-pointer"
            />
            <div className="mt-1 text-[11px] text-slate-500">
              Clears stale trades at breakeven to recycle cash
            </div>
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300 font-medium">Leg 1 Stake (% Bankroll)</span>
              <span className="font-mono tabular-nums text-slate-200">
                {Math.round(config.stakePctPerLeg * 100)}%
              </span>
            </div>
            <input
              type="range"
              min="0.06"
              max="0.25"
              step="0.02"
              value={config.stakePctPerLeg}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  stakePctPerLeg: Number(e.target.value),
                }))
              }
              className="mt-2 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300 font-medium">Stop-Loss Ceiling</span>
              <span className="font-mono tabular-nums text-rose-400">
                {Math.round(config.stopLossCombined * 100)}%
              </span>
            </div>
            <input
              type="range"
              min="1.08"
              max="1.28"
              step="0.02"
              value={config.stopLossCombined}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  stopLossCombined: Number(e.target.value),
                }))
              }
              className="mt-2 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300 font-medium">Max Unhedged Positions</span>
              <span className="font-mono tabular-nums text-slate-200">
                {config.maxOpenUnhedged}
              </span>
            </div>
            <input
              type="range"
              min="1"
              max="5"
              step="1"
              value={config.maxOpenUnhedged}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  maxOpenUnhedged: Number(e.target.value),
                }))
              }
              className="mt-2 w-full accent-blue-500 cursor-pointer"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300 font-medium">Min Entry Price</span>
              <span className="font-mono tabular-nums text-slate-200">
                {Math.round(config.minEntryProb * 100)}¢
              </span>
            </div>
            <input
              type="range"
              min="0.30"
              max="0.44"
              step="0.01"
              value={config.minEntryProb}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  minEntryProb: Number(e.target.value),
                }))
              }
              className="mt-2 w-full accent-blue-500 cursor-pointer"
            />
            <div className="mt-1 text-[11px] text-slate-500">
              Filters low-win-rate deep underdog entries
            </div>
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300 font-medium">Max Entry Price</span>
              <span className="font-mono tabular-nums text-slate-200">
                {Math.round(config.maxEntryProb * 100)}¢
              </span>
            </div>
            <input
              type="range"
              min="0.46"
              max="0.65"
              step="0.01"
              value={config.maxEntryProb}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  maxEntryProb: Number(e.target.value),
                }))
              }
              className="mt-2 w-full accent-blue-500 cursor-pointer"
            />
            <div className="mt-1 text-[11px] text-slate-500">
              Caps Leg 1 entry price for hedge room
            </div>
          </label>

          <label className="block">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300 font-medium">Max Allowed Spread</span>
              <span className="font-mono tabular-nums text-amber-400">
                {(config.maxSpread * 100).toFixed(1)}¢
              </span>
            </div>
            <input
              type="range"
              min="0.01"
              max="0.10"
              step="0.005"
              value={config.maxSpread}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  maxSpread: Number(e.target.value),
                }))
              }
              className="mt-2 w-full accent-blue-500 cursor-pointer"
            />
            <div className="mt-1 text-[11px] text-slate-500">
              Filters wide, illiquid live CLOB books
            </div>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mt-5 pt-5 border-t border-slate-800">
          <label className="flex items-center justify-between text-xs text-slate-200 cursor-pointer">
            <span>Auto CTF Share Merge</span>
            <input
              type="checkbox"
              checked={config.autoMergePairs}
              onChange={(e) =>
                onUpdateConfig((prev) => ({ ...prev, autoMergePairs: e.target.checked }))
              }
              className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
            />
          </label>

          <label className="flex items-center justify-between text-xs text-slate-200 cursor-pointer">
            <span>Dual OCO Scalp + Hedge</span>
            <input
              type="checkbox"
              checked={config.ocoExitEnabled}
              onChange={(e) =>
                onUpdateConfig((prev) => ({ ...prev, ocoExitEnabled: e.target.checked }))
              }
              className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
            />
          </label>

          <label className="flex items-center justify-between text-xs text-slate-200 cursor-pointer">
            <span>Maker-Only Leg 1 (0% Fee)</span>
            <input
              type="checkbox"
              checked={config.makerEntryOnly}
              onChange={(e) =>
                onUpdateConfig((prev) => ({ ...prev, makerEntryOnly: e.target.checked }))
              }
              className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
            />
          </label>

          <label className="flex items-center justify-between text-xs text-slate-200 cursor-pointer">
            <span>Tiered Exits (2 Lots)</span>
            <input
              type="checkbox"
              checked={config.tieredHedging}
              onChange={(e) =>
                onUpdateConfig((prev) => ({ ...prev, tieredHedging: e.target.checked }))
              }
              className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
            />
          </label>
        </div>
      </div>

      <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800">
          <h2 className="text-base font-semibold text-slate-100">Fast-Turnover Event Engines</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Enable high-frequency markets (Crypto 15m/1h, NBA, Tennis, Single-Map Esports) and configure entry timing.
          </p>
        </div>

        <div className="divide-y divide-slate-800/80">
          {SPORT_PLAYBOOKS.map((item) => {
            const enabled = config.enabledSports[item.sport];
            const mode = config.sportEntryMode[item.sport];
            return (
              <div
                key={item.sport}
                className="px-6 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                <div className="max-w-xl">
                  <div className="flex items-center gap-3">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) =>
                          onUpdateConfig((prev) => ({
                            ...prev,
                            enabledSports: {
                              ...prev.enabledSports,
                              [item.sport]: e.target.checked,
                            },
                          }))
                        }
                        className="w-4 h-4 accent-blue-500 rounded cursor-pointer"
                      />
                      <span className="text-sm font-semibold text-slate-100">{item.sport}</span>
                    </label>
                    <span className="text-xs text-slate-500">
                      {enabled ? 'Active' : 'Paused'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-300">{item.summary}</p>
                  <p className="mt-0.5 text-[11px] text-slate-400">{item.stopRule}</p>
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg shrink-0 self-start md:self-center">
                  {(
                    [
                      { id: 'PRE_MATCH', label: 'Pre-Match' },
                      { id: 'LIVE_DIP', label: 'Live Dip' },
                      { id: 'HYBRID', label: 'Hybrid' },
                    ] as Array<{ id: EntryMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        onUpdateConfig((prev) => ({
                          ...prev,
                          sportEntryMode: {
                            ...prev.sportEntryMode,
                            [item.sport]: opt.id,
                          },
                        }))
                      }
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        mode === opt.id
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
