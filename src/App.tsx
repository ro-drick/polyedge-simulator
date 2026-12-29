import { useCallback, useEffect, useRef, useState } from 'react';
import { Menu, RefreshCw, RotateCcw, X } from 'lucide-react';
import {
  applyLiveBookUpdate,
  applyLiveSnapshot,
  applyLiveTradePrint,
  cancelClobOrder,
  computeTotalEquity,
  createInitialBotState,
  DEFAULT_BOT_CONFIG,
  EMPTY_FEED_STATUS,
  evaluateOrdersAndSignals,
  forcePositionAction,
  placeManualOrder,
} from './engine/botEngine';
import type { BotConfig, BotState, LiveStreamPayload, SportType } from './types/trading';
import { TerminalView } from './components/TerminalView';
import { MarketsView } from './components/MarketsView';
import { OrdersView } from './components/OrdersView';
import { StrategyView } from './components/StrategyView';
import { BacktestView } from './components/BacktestView';
import { LivePaperView } from './components/LivePaperView';

type NavTab = 'terminal' | 'markets' | 'orders' | 'livepaper' | 'backtest' | 'strategy';

const STORAGE_STATE_KEY = 'polyedge_live_state_v4';
const STORAGE_CONFIG_KEY = 'polyedge_live_config_v4';

function loadSavedConfig(): BotConfig {
  try {
    const raw = localStorage.getItem(STORAGE_CONFIG_KEY);
    if (!raw) return DEFAULT_BOT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<BotConfig>;
    return {
      ...DEFAULT_BOT_CONFIG,
      ...parsed,
      enabledSports: { ...DEFAULT_BOT_CONFIG.enabledSports, ...(parsed.enabledSports || {}) },
      sportEntryMode: { ...DEFAULT_BOT_CONFIG.sportEntryMode, ...(parsed.sportEntryMode || {}) },
    };
  } catch {
    return DEFAULT_BOT_CONFIG;
  }
}

function loadSavedState(config: BotConfig): BotState {
  try {
    const raw = localStorage.getItem(STORAGE_STATE_KEY);
    if (!raw) return createInitialBotState(config);
    const parsed = JSON.parse(raw) as Partial<BotState>;
    if (!parsed || typeof parsed.availableCash !== 'number') {
      return createInitialBotState(config);
    }
    return {
      ...createInitialBotState(config),
      ...parsed,
      recordedTrades: Array.isArray(parsed.recordedTrades) ? parsed.recordedTrades : [],
      recordedSamples: Array.isArray(parsed.recordedSamples) ? parsed.recordedSamples : [],
      feedStatus: parsed.feedStatus ?? { ...EMPTY_FEED_STATUS },
    };
  } catch {
    return createInitialBotState(config);
  }
}

export default function App() {
  const [config, setConfig] = useState<BotConfig>(loadSavedConfig);
  const [botState, setBotState] = useState<BotState>(() => loadSavedState(loadSavedConfig()));
  const [activeTab, setActiveTab] = useState<NavTab>('terminal');
  const [selectedMarketId, setSelectedMarketId] = useState<string>(() => botState.markets[0]?.id || '');
  const [discovering, setDiscovering] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);

  const configRef = useRef(config);
  configRef.current = config;

  // Persist config and state cleanly
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage quota errors
    }
  }, [config]);

  useEffect(() => {
    try {
      // Save compact state without bloating localStorage with large recorded buffers
      const toSave: BotState = {
        ...botState,
        recordedTrades: botState.recordedTrades.slice(0, 60),
        recordedSamples: botState.recordedSamples.slice(0, 60),
      };
      localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(toSave));
    } catch {
      // Ignore storage quota errors
    }
  }, [botState]);

  // Ensure a valid market is selected once live markets arrive
  useEffect(() => {
    if (botState.markets.length > 0 && !botState.markets.some((m) => m.id === selectedMarketId)) {
      setSelectedMarketId(botState.markets[0].id);
    }
  }, [botState.markets, selectedMarketId]);

  // Trigger fresh Polymarket Gamma discovery & REST CLOB snapshots on the server
  const syncPolymarketMarkets = useCallback(async () => {
    setDiscovering(true);
    try {
      const res = await fetch('/api/polymarket/discover');
      if (res.ok) {
        const data = (await res.json()) as {
          markets?: BotState['markets'];
          feedStatus?: BotState['feedStatus'];
          recordedTrades?: BotState['recordedTrades'];
          recordedSamples?: BotState['recordedSamples'];
        };
        if (Array.isArray(data.markets) && data.feedStatus) {
          setBotState((prev) =>
            applyLiveSnapshot(
              prev,
              data.markets || [],
              data.feedStatus!,
              data.recordedTrades || [],
              data.recordedSamples || []
            )
          );
        }
      }
    } catch {
      // Server stream auto-reconnects
    } finally {
      setDiscovering(false);
    }
  }, []);

  // Connect to authoritative live Polymarket CLOB WebSocket relay stream (SSE)
  useEffect(() => {
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      source = new EventSource('/api/polymarket/stream');

      source.onopen = () => {
        if (!closed) setSseConnected(true);
      };

      source.onmessage = (event) => {
        if (closed) return;
        try {
          const payload = JSON.parse(event.data) as LiveStreamPayload;
          if (payload.type === 'init' || payload.type === 'markets:refresh') {
            if (payload.markets && payload.feedStatus) {
              setBotState((prev) =>
                applyLiveSnapshot(
                  prev,
                  payload.markets!,
                  payload.feedStatus!,
                  payload.recordedTrades || [],
                  payload.recordedSamples || []
                )
              );
            }
          } else if (payload.type === 'book:update' && payload.market) {
            setBotState((prev) =>
              applyLiveBookUpdate(prev, payload.market!, payload.sample, payload.feedStatus, configRef.current)
            );
          } else if (payload.type === 'trade:print' && payload.trade) {
            setBotState((prev) =>
              applyLiveTradePrint(prev, payload.trade!, payload.market, payload.feedStatus, configRef.current)
            );
          } else if (payload.type === 'feed:status' && payload.feedStatus) {
            setBotState((prev) => ({
              ...prev,
              feedStatus: payload.feedStatus!,
              liveApiConnected: payload.feedStatus!.subscribedMarkets > 0,
            }));
          }
        } catch {
          // Ignore malformed event chunks
        }
      };

      source.onerror = () => {
        if (closed) return;
        setSseConnected(false);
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

  const handleToggleRunning = () => {
    setBotState((prev) => ({ ...prev, running: !prev.running }));
  };

  const handleManualScan = () => {
    setBotState((prev) => evaluateOrdersAndSignals(prev, config));
  };

  const handleResetSimulation = () => {
    const fresh = createInitialBotState(config);
    setBotState((prev) => ({
      ...fresh,
      markets: prev.markets,
      recordedTrades: prev.recordedTrades,
      recordedSamples: prev.recordedSamples,
      feedStatus: prev.feedStatus,
      liveApiConnected: prev.liveApiConnected,
      lastDiscoveryAt: prev.lastDiscoveryAt,
    }));
    setConfirmReset(false);
    void syncPolymarketMarkets();
  };

  const totalEquity = computeTotalEquity(botState);
  const roiPct = ((totalEquity - config.initialBankroll) / config.initialBankroll) * 100;
  const openOrdersCount = botState.orders.filter(
    (o) => o.status === 'OPEN' || o.status === 'PARTIAL'
  ).length;

  const sidebarSports: SportType[] = ['Crypto', 'NBA', 'Tennis', 'Esports', 'NFL', 'Football', 'Macro'];
  const feed = botState.feedStatus;

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex flex-col">
      {/* Top Bar: Strict 3-Zone Contract */}
      <header className="h-14 border-b border-slate-800 bg-[#0B1120] px-4 lg:px-6 flex items-center justify-between gap-8 sticky top-0 z-30">
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="lg:hidden p-1.5 text-slate-400 hover:text-slate-100 rounded-md cursor-pointer"
            aria-label="Toggle sidebar"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <a
            href="#terminal"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('terminal');
            }}
            className="text-base font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
          >
            PolyEdge
          </a>
        </div>

        <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
          {(
            [
              { id: 'terminal', label: 'Terminal' },
              { id: 'markets', label: 'Markets' },
              { id: 'orders', label: 'Order Book & Tape' },
              { id: 'livepaper', label: 'Live Paper' },
              { id: 'backtest', label: 'Backtest' },
              { id: 'strategy', label: 'Strategy' },
            ] as const
          ).map((nav) => (
            <button
              key={nav.id}
              type="button"
              onClick={() => setActiveTab(nav.id)}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 cursor-pointer ${
                activeTab === nav.id
                  ? 'text-slate-100 border-blue-500'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              {nav.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleToggleRunning}
            className={`px-4 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              botState.running
                ? 'bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700'
                : 'bg-blue-600 hover:bg-blue-500 text-white'
            }`}
          >
            {botState.running ? 'Pause Bot' : 'Start Bot'}
          </button>
        </div>
      </header>

      {/* Mobile Navigation Strip */}
      <div className="md:hidden flex items-center justify-around border-b border-slate-800 bg-[#0F172A] px-2 py-1.5 text-xs font-medium">
        {(
          [
            { id: 'terminal', label: 'Terminal' },
            { id: 'markets', label: 'Markets' },
            { id: 'orders', label: 'Tape' },
            { id: 'livepaper', label: 'Paper' },
            { id: 'backtest', label: 'Backtest' },
            { id: 'strategy', label: 'Strategy' },
          ] as const
        ).map((nav) => (
          <button
            key={nav.id}
            type="button"
            onClick={() => setActiveTab(nav.id)}
            className={`px-3 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === nav.id ? 'bg-slate-800 text-slate-100' : 'text-slate-400'
            }`}
          >
            {nav.label}
          </button>
        ))}
      </div>

      {/* Main Workspace: Sidebar + Content Viewport */}
      <div className="flex-1 flex relative">
        <aside
          className={`${
            mobileMenuOpen ? 'fixed inset-y-14 left-0 z-20 block' : 'hidden'
          } lg:block w-64 shrink-0 border-r border-slate-800 bg-[#0F172A] p-5 space-y-6 overflow-y-auto`}
        >
          {/* Bankroll Summary */}
          <div>
            <div className="text-xs font-medium text-slate-400">Paper Ledger (Live CLOB)</div>
            <div className="mt-3 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-400">Initial Capital</span>
                <span className="font-mono tabular-nums text-slate-200">
                  ${config.initialBankroll.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Total Equity</span>
                <span className="font-mono tabular-nums font-semibold text-slate-100">
                  ${totalEquity.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Available USDC</span>
                <span className="font-mono tabular-nums text-slate-200">
                  ${botState.availableCash.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Resting GTC</span>
                <span className="font-mono tabular-nums text-amber-400">
                  ${botState.reservedInOrders.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-800">
                <span className="text-slate-400">Total Return</span>
                <span
                  className={`font-mono tabular-nums font-medium ${
                    roiPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {roiPct >= 0 ? '+' : ''}
                  {roiPct.toFixed(2)}%
                </span>
              </div>
            </div>
          </div>

          {/* Live WebSocket Feed Telemetry */}
          <div className="pt-5 border-t border-slate-800 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-400">CLOB WebSocket</span>
              <span
                className={`font-mono tabular-nums ${
                  feed.wsConnected && sseConnected
                    ? 'text-emerald-400'
                    : feed.wsState === 'connecting' || feed.wsState === 'reconnecting'
                      ? 'text-amber-400'
                      : 'text-rose-400'
                }`}
              >
                {feed.wsConnected && sseConnected ? 'LIVE' : feed.wsState.toUpperCase()}
              </span>
            </div>
            <div className="flex justify-between text-slate-300">
              <span>Tracked Markets</span>
              <span className="font-mono tabular-nums">{feed.subscribedMarkets}</span>
            </div>
            <div className="flex justify-between text-slate-300">
              <span>WS Messages</span>
              <span className="font-mono tabular-nums">{feed.totalWsMessages.toLocaleString()}</span>
            </div>
            <div className="flex justify-between text-slate-300">
              <span>Book Samples</span>
              <span className="font-mono tabular-nums">{feed.totalRecordedSamples.toLocaleString()}</span>
            </div>
            <div className="flex justify-between text-slate-300">
              <span>Trade Prints</span>
              <span className="font-mono tabular-nums">{feed.totalRecordedTrades.toLocaleString()}</span>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={syncPolymarketMarkets}
                disabled={discovering}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
                <span>Resync</span>
              </button>
              {!confirmReset ? (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleResetSimulation}
                  className="inline-flex items-center justify-center py-1.5 px-2.5 rounded-lg text-xs font-medium bg-rose-600 hover:bg-rose-500 text-white transition-colors whitespace-nowrap cursor-pointer"
                >
                  Confirm $25
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={handleManualScan}
              className="w-full py-1.5 px-2.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition-colors cursor-pointer"
            >
              Evaluate Signals Now
            </button>
          </div>

          {/* Active Sport Scanners */}
          <div className="pt-5 border-t border-slate-800 space-y-2.5">
            <div className="text-xs font-medium text-slate-400">Active Categories</div>
            <div className="space-y-2">
              {sidebarSports.map((sport) => {
                const count = botState.markets.filter(
                  (m) => m.sport === sport && m.phase !== 'RESOLVED'
                ).length;
                return (
                  <label
                    key={sport}
                    className="flex items-center justify-between text-xs text-slate-300 cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={config.enabledSports[sport]}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            enabledSports: {
                              ...prev.enabledSports,
                              [sport]: e.target.checked,
                            },
                          }))
                        }
                        className="w-3.5 h-3.5 accent-blue-500 rounded cursor-pointer"
                      />
                      <span>{sport}</span>
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500">
                      {count}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Quick Strategy Summary */}
          <div className="pt-5 border-t border-slate-800 space-y-1.5 text-xs">
            <div className="text-slate-400 font-medium">Execution Mode</div>
            <div className="flex justify-between text-slate-300">
              <span>Target Combined</span>
              <span className="font-mono tabular-nums text-emerald-400">
                ≤ {(config.targetCombinedCost * 100).toFixed(1)}%
              </span>
            </div>
            <div className="flex justify-between text-slate-300">
              <span>Max Spread</span>
              <span className="font-mono tabular-nums">{(config.maxSpread * 100).toFixed(1)}¢</span>
            </div>
            <div className="flex justify-between text-slate-300">
              <span>Open GTC Orders</span>
              <span className="font-mono tabular-nums">{openOrdersCount}</span>
            </div>
          </div>
        </aside>

        {/* Main Content Viewport */}
        <main className="flex-1 min-w-0 p-4 lg:p-6 overflow-x-hidden">
          {activeTab === 'terminal' && (
            <TerminalView
              state={botState}
              config={config}
              selectedMarketId={selectedMarketId}
              onSelectMarket={(id) => setSelectedMarketId(id)}
              onPlaceManualOrder={(mId, side, type, price, shares) =>
                setBotState((prev) => placeManualOrder(prev, mId, side, type, price, shares))
              }
              onPositionAction={(posId, action) =>
                setBotState((prev) => forcePositionAction(prev, posId, action))
              }
            />
          )}

          {activeTab === 'markets' && (
            <MarketsView
              state={botState}
              config={config}
              selectedMarketId={selectedMarketId}
              discovering={discovering}
              onRefreshApi={syncPolymarketMarkets}
              onSelectAndInspect={(id) => {
                setSelectedMarketId(id);
                setActiveTab('terminal');
              }}
            />
          )}

          {activeTab === 'orders' && (
            <OrdersView
              state={botState}
              onCancelOrder={(orderId) => setBotState((prev) => cancelClobOrder(prev, orderId))}
            />
          )}

          {activeTab === 'livepaper' && <LivePaperView markets={botState.markets} />}

          {activeTab === 'backtest' && <BacktestView botConfig={config} />}

          {activeTab === 'strategy' && (
            <StrategyView
              config={config}
              onUpdateConfig={(updater) => setConfig(updater)}
              onResetDefaults={() => setConfig(DEFAULT_BOT_CONFIG)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
