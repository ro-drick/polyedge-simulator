export type SportType =
  | 'Crypto'
  | 'Tennis'
  | 'NBA'
  | 'Esports'
  | 'NFL'
  | 'Football'
  | 'Macro';

export type MatchPhase = 'PRE_MATCH' | 'LIVE' | 'RESOLVED';

export type MarketSource = 'polymarket-live';

export type BookDataSource = 'ws-book' | 'ws-delta' | 'rest-snapshot' | 'gamma';

export interface OrderBookLevel {
  price: number;
  size: number;
}

export interface TokenOrderBook {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  bestBid: number;
  bestAsk: number;
  bestBidSize: number;
  bestAskSize: number;
  mid: number;
  spread: number;
  bidDepthUsd: number;
  askDepthUsd: number;
  bidDepthShares: number;
  askDepthShares: number;
  timestamp: number;
  source: BookDataSource;
}

export interface RecordedTrade {
  id: string;
  marketId: string;
  conditionId: string;
  marketTitle: string;
  sport: SportType;
  tokenId: string;
  outcomeIndex: 0 | 1;
  outcome: string;
  side: 'BUY' | 'SELL';
  price: number;
  size: number;
  notionalUsd: number;
  timestamp: number;
  receivedAt: number;
  txHash?: string;
  source: 'ws' | 'data-api';
}

export interface RecordedBookSample {
  id: string;
  timestamp: number;
  receivedAt: number;
  latencyMs: number;
  marketId: string;
  conditionId: string;
  marketTitle: string;
  sport: SportType;
  tokenId: string;
  outcomeIndex: 0 | 1;
  bestBid: number;
  bestAsk: number;
  bestBidSize: number;
  bestAskSize: number;
  mid: number;
  spread: number;
  combinedAsk: number | null;
  bidLiquidityUsd: number;
  askLiquidityUsd: number;
  bidDepthShares: number;
  askDepthShares: number;
  minOrderSize: number;
  tickSize: number;
  source: 'ws-book' | 'ws-delta' | 'rest-snapshot';
  eventType: string;
}

export interface LiveFeedStatus {
  wsConnected: boolean;
  wsState: 'connecting' | 'open' | 'reconnecting' | 'closed';
  subscribedMarkets: number;
  subscribedTokens: number;
  lastMessageAt: number | null;
  lastBookAt: number | null;
  lastTradeAt: number | null;
  lastDiscoveryAt: number | null;
  totalWsMessages: number;
  totalRecordedSamples: number;
  totalRecordedTrades: number;
  reconnectCount: number;
  startedAt: number;
  lastError: string | null;
}

export interface SportMetaState {
  minOrderSize?: number;
  tickSize?: number;
  negRisk?: boolean;
  endDate?: string;
  marketKind?: 'BTTS' | 'OU25' | 'WINNER' | 'CLOB';
  period?: number;
  scoreA?: number;
  scoreB?: number;
  minute?: number;
  goalsA?: number;
  goalsB?: number;
}

export interface SimMarket {
  id: string;
  conditionId: string;
  title: string;
  question: string;
  sport: SportType;
  source: MarketSource;
  outcomes: [string, string];
  tokenIds: [string, string];
  phase: MatchPhase;
  clockLabel: string;
  scoreLabel: string;
  progress: number;
  preMatchProb: [number, number];
  prevFairProb?: [number, number];
  fairProb: [number, number];
  books: [TokenOrderBook, TokenOrderBook];
  volume24h: number;
  liquidity: number;
  minOrderSize: number;
  tickSize: number;
  lastTradePrice: number | null;
  lastTradeSide: 'BUY' | 'SELL' | null;
  lastTradeSize: number | null;
  lastTradeAt: number | null;
  bookTimestamp: number | null;
  receivedAt: number | null;
  latencyMs: number | null;
  dataSource: BookDataSource;
  endDate: string;
  polymarketUrl: string;
  lastEvent: string;
  resolvedOutcome: 0 | 1 | null;
  sportMeta: SportMetaState;
  tickCount: number;
}

export type OrderAction = 'BUY' | 'SELL';
export type OrderType = 'LIMIT_GTC' | 'MARKET_FOK';
export type OrderRole =
  | 'LEG_1_ENTRY'
  | 'LEG_2_HEDGE'
  | 'OCO_SCALP_SELL'
  | 'STOP_LOSS_EXIT'
  | 'TIME_STOP_EXIT'
  | 'MANUAL';
export type OrderStatus = 'OPEN' | 'PARTIAL' | 'FILLED' | 'CANCELLED';

export interface ClobOrder {
  id: string;
  marketId: string;
  marketTitle: string;
  sport: SportType;
  sideIndex: 0 | 1;
  outcomeName: string;
  action: OrderAction;
  orderType: OrderType;
  role: OrderRole;
  limitPrice: number;
  avgFillPrice: number | null;
  shares: number;
  filledShares: number;
  reservedUsd: number;
  feeUsd: number;
  status: OrderStatus;
  createdAt: number;
  updatedAt: number;
  reason: string;
}

export type PositionStatus =
  | 'LEG1_PENDING'
  | 'LEG1_OPEN'
  | 'PARTIAL_HEDGE'
  | 'PAIRED_LOCKED'
  | 'MERGED_INSTANT'
  | 'SCALPED_OUT'
  | 'TIME_STOPPED'
  | 'STOPPED_OUT'
  | 'SETTLED_PAIRED'
  | 'SETTLED_WIN'
  | 'SETTLED_LOSS';

export interface ArbPosition {
  id: string;
  marketId: string;
  marketTitle: string;
  sport: SportType;
  outcomes: [string, string];
  leg1Side: 0 | 1;
  leg1Price: number;
  leg1Shares: number;
  leg1CostUsd: number;
  leg1OrderId: string;
  leg2Side: 0 | 1;
  leg2TargetPrice: number;
  leg2AvgPrice: number | null;
  leg2FilledShares: number;
  leg2CostUsd: number;
  leg2OrderIds: string[];
  ocoSellOrderId?: string;
  ocoSellTargetPrice?: number;
  status: PositionStatus;
  combinedProb: number | null;
  lockedProfitUsd: number | null;
  realizedPnlUsd: number;
  ticksHeld: number;
  openedTick: number;
  openedAt: number;
  closedAt: number | null;
}

export type EntryMode = 'PRE_MATCH' | 'LIVE_DIP' | 'HYBRID';

export interface BotConfig {
  initialBankroll: number;
  targetCombinedCost: number;
  tieredHedging: boolean;
  autoMergePairs: boolean;
  ocoExitEnabled: boolean;
  makerEntryOnly: boolean;
  maxHoldTicks: number;
  minDipThreshold: number;
  stakePctPerLeg: number;
  maxOpenUnhedged: number;
  minEntryProb: number;
  maxEntryProb: number;
  maxSpread: number;
  stopLossCombined: number;
  enableSportStateStops: boolean;
  tickSpeed: 1 | 2 | 5;
  enabledSports: Record<SportType, boolean>;
  sportEntryMode: Record<'Crypto' | 'Tennis' | 'NBA' | 'Esports' | 'NFL' | 'Football', EntryMode>;
}

export type LogType =
  | 'DISCOVER'
  | 'ENTRY'
  | 'HEDGE_POST'
  | 'HEDGE_FILL'
  | 'MERGE'
  | 'SCALP_EXIT'
  | 'TIME_STOP'
  | 'STOP_LOSS'
  | 'SETTLE'
  | 'SYSTEM';

export interface BotLogEntry {
  id: string;
  timestamp: number;
  type: LogType;
  marketTitle: string;
  sport: SportType;
  message: string;
  amountUsd?: number;
}

export interface EquityPoint {
  t: number;
  label: string;
  equity: number;
  cash: number;
}

export interface DiscoveredApiMarket {
  id: string;
  conditionId: string;
  eventId: string;
  title: string;
  question: string;
  slug: string;
  sport: SportType;
  marketType: string;
  outcomes: [string, string];
  prices: [number, number];
  tokenIds: [string, string];
  volume24h: number;
  liquidity: number;
  spread: number;
  endDate: string;
  polymarketUrl: string;
}

export interface BotState {
  running: boolean;
  availableCash: number;
  reservedInOrders: number;
  realizedPnl: number;
  mergedCount: number;
  scalpedCount: number;
  totalHoldTicks: number;
  closedTradeCount: number;
  tickStep: number;
  markets: SimMarket[];
  orders: ClobOrder[];
  positions: ArbPosition[];
  logs: BotLogEntry[];
  equityHistory: EquityPoint[];
  recordedTrades: RecordedTrade[];
  recordedSamples: RecordedBookSample[];
  feedStatus: LiveFeedStatus;
  liveApiConnected: boolean;
  lastDiscoveryAt: number | null;
}

export interface LiveStreamPayload {
  type: 'init' | 'markets:refresh' | 'book:update' | 'trade:print' | 'feed:status';
  markets?: SimMarket[];
  market?: SimMarket;
  trade?: RecordedTrade;
  sample?: RecordedBookSample;
  recordedTrades?: RecordedTrade[];
  recordedSamples?: RecordedBookSample[];
  feedStatus?: LiveFeedStatus;
}

// --- Realistic Historical Backtester Types ---

export interface BacktestMarketSummary {
  marketId: string;
  conditionId: string;
  marketTitle: string;
  sport: SportType;
  sampleCount: number;
  tradeCount: number;
  firstTs: number;
  lastTs: number;
  avgSpread: number;
  avgLiquidityUsd: number;
}

export type BacktestTimelineEvent =
  | { kind: 'book'; ts: number; data: RecordedBookSample }
  | { kind: 'trade'; ts: number; data: RecordedTrade };

export interface BacktestConfig {
  orderLatencyMs: number;
  cancelDelayMs: number;
  sportsExtraDelayMs: number;
  queuePositionPct: number; // 0 = front of queue, 100 = strict back of FIFO queue
  queueCancelReliefPct: number; // fraction of shrinking book depth assumed canceled ahead of us
  enforceMinOrderSize: boolean;
  enforceTickSize: boolean;
  cryptoPeakTakerFeePct: number; // dynamic p*(1-p)*4 peak fee at 50c (e.g. 1.56%)
  sportsTakerFeePct: number;
  macroTakerFeePct: number;
  makerFeeBps: number; // 0 = zero fee, negative = rebate
  slippageLevelsExtra: number; // extra ticks/cents penalty on emergency market exits
  markoutHorizonMs: number; // post-fill adverse selection markout window
  requireTradeThroughForMaker: boolean;
}

export interface BacktestFillRecord {
  id: string;
  orderId: string;
  ts: number;
  marketId: string;
  marketTitle: string;
  sport: SportType;
  sideIndex: 0 | 1;
  action: 'BUY' | 'SELL';
  role: OrderRole;
  orderType: OrderType;
  price: number;
  shares: number;
  notionalUsd: number;
  feeUsd: number;
  fillMechanism: 'QUEUE_FIFO' | 'TRADE_THROUGH' | 'BOOK_CROSS' | 'TAKER_BOOK';
  queueAheadAtPost: number;
  queueDepletedShares: number;
  isPartial: boolean;
  snipedDuringCancel: boolean;
  slippageCents: number;
  midAtFill: number;
  markoutPrice: number | null;
  markoutCentsPerShare: number | null;
  markoutUsd: number | null;
}

export interface BacktestTradeResult {
  id: string;
  marketId: string;
  marketTitle: string;
  sport: SportType;
  sideIndex: 0 | 1;
  entryPrice: number;
  exitPrice: number | null;
  sharesEntered: number;
  sharesHedged: number;
  partialEntry: boolean;
  subMinDust: boolean;
  snipedDuringCancel: boolean;
  combinedCost: number | null;
  grossPnlUsd: number;
  feesUsd: number;
  netPnlUsd: number;
  queueWaitShares: number;
  markoutCentsPerShare: number | null;
  openedAt: number;
  closedAt: number;
  holdSeconds: number;
  outcome:
    | 'MERGED_INSTANT'
    | 'SCALPED_OUT'
    | 'STOPPED_OUT'
    | 'TIME_STOPPED'
    | 'END_MARK_TO_MARKET';
}

export interface BacktestEquityPoint {
  ts: number;
  label: string;
  equity: number;
  naiveEquity?: number;
}

export interface BacktestDiagnostics {
  totalEvents: number;
  bookEvents: number;
  tradeEvents: number;
  durationSec: number;
  ordersSubmitted: number;
  makerQueueFills: number;
  tradeThroughFills: number;
  bookCrossFills: number;
  takerFills: number;
  partialFills: number;
  snipedDuringCancel: number;
  rejectedMinOrderSize: number;
  rejectedTickOrSpread: number;
  rejectedInsufficientCash: number;
  rejectedInsufficientDepth: number;
  subMinDustPositions: number;
  avgQueueAheadShares: number;
  avgSlippageCents: number;
  avgMarkoutCentsPerShare: number;
  totalTakerFeesUsd: number;
  totalMakerFeesUsd: number;
  feeDragPctOfGrossWins: number;
}

export interface BacktestMetrics {
  initialBankroll: number;
  endingEquity: number;
  netPnlUsd: number;
  returnPct: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  grossWinsUsd: number;
  grossLossesUsd: number;
  profitFactor: number;
  avgWinUsd: number;
  avgLossUsd: number;
  expectancyPerTradeUsd: number;
}

export interface BacktestResult {
  metrics: BacktestMetrics;
  diagnostics: BacktestDiagnostics;
  trades: BacktestTradeResult[];
  fills: BacktestFillRecord[];
  equityCurve: BacktestEquityPoint[];
  naiveComparison: {
    endingEquity: number;
    netPnlUsd: number;
    totalTrades: number;
    winRatePct: number;
    totalFeesUsd: number;
    realityGapUsd: number;
  } | null;
}

// --- Live-Data Shadow Paper Trading & Execution Reconciliation Types ---

export type ShadowOrderStatus =
  | 'PENDING_SUBMIT'
  | 'LIVE'
  | 'PENDING_CANCEL'
  | 'PARTIAL'
  | 'FILLED'
  | 'CANCELLED'
  | 'EXPIRED';

export type ShadowPredictedTrigger =
  | 'NONE'
  | 'BOOK_TOUCH'
  | 'BOOK_CROSS'
  | 'TRADE_TOUCH'
  | 'IMMEDIATE_TAKER';

export type ShadowObservedMechanism =
  | 'NONE'
  | 'QUEUE_FIFO'
  | 'TRADE_THROUGH'
  | 'BOOK_CROSS'
  | 'TAKER_BOOK';

export interface ShadowEvidenceEvent {
  ts: number;
  receivedAt: number;
  kind: 'SUBMIT' | 'ACTIVATED' | 'BOOK_TOUCH' | 'QUEUE_RELIEF' | 'TRADE_AT' | 'TRADE_THROUGH' | 'CANCEL_REQ' | 'CANCEL_DONE' | 'PREDICTED_FILL' | 'OBSERVED_FILL' | 'MARKOUT';
  price: number;
  size: number;
  detail: string;
}

export interface ShadowMarkoutSample {
  horizonSec: 5 | 15 | 30;
  targetTs: number;
  sampledTs: number | null;
  midPrice: number | null;
  predictedCents: number | null;
  observedCents: number | null;
}

export interface ShadowOrderRecord {
  id: string;
  origin: 'AUTO_STRATEGY' | 'MANUAL_PROBE';
  marketId: string;
  conditionId: string;
  marketTitle: string;
  sport: SportType;
  tokenId: string;
  outcomeIndex: 0 | 1;
  outcomeName: string;
  action: 'BUY' | 'SELL';
  orderType: OrderType;
  limitPrice: number;
  shares: number;
  tickSize: number;
  minOrderSize: number;
  reason: string;
  submittedAt: number;
  activeAt: number;
  cancelRequestedAt: number | null;
  cancelAt: number | null;
  expiresAt: number;
  status: ShadowOrderStatus;

  // Market context snapshot at submission time
  submitBestBid: number;
  submitBestAsk: number;
  submitBestBidSize: number;
  submitBestAskSize: number;
  submitMid: number;
  submitSpread: number;
  submitLatencyMs: number | null;

  // Predicted (Optimistic / Naive) Execution Model
  predictedStatus: 'WAITING' | 'FILLED' | 'CANCELLED' | 'EXPIRED';
  predictedFilledAt: number | null;
  predictedPrice: number | null;
  predictedFilledShares: number;
  predictedFeeUsd: number;
  predictedTrigger: ShadowPredictedTrigger;

  // Observed (Realistic Live-Tape) Execution Model
  observedStatus: 'WAITING' | 'PARTIAL' | 'FILLED' | 'CANCELLED' | 'EXPIRED';
  observedFilledAt: number | null;
  observedFirstFillAt: number | null;
  observedAvgPrice: number | null;
  observedFilledShares: number;
  observedFeeUsd: number;
  observedMechanism: ShadowObservedMechanism;
  snipedDuringCancel: boolean;

  // Live Queue & Microstructure Telemetry
  queueAheadInitial: number;
  queueAheadRemaining: number;
  volumeBurnedShares: number;
  cancelReliefShares: number;
  tradeThroughShares: number;
  lastSeenDepthAtPrice: number | null;
  touchCount: number;
  timeAtPriceMs: number;
  lastTouchTs: number | null;
  bestPriceSeen: number;
  latestMid: number;
  latestBid: number;
  latestAsk: number;
  latestUpdateTs: number;
  fillDelayMs: number | null;

  // Post-fill adverse selection markouts (based on actual future mids)
  markouts: ShadowMarkoutSample[];

  // Audit trail of real observed market events impacting this order
  evidence: ShadowEvidenceEvent[];
}

export interface ShadowPaperConfig {
  running: boolean;
  autoTradeEnabled: boolean;
  bankrollUsd: number;
  stakeUsdPerOrder: number;
  minDipThreshold: number; // e.g. 0.015 (1.5c drop from observed baseline mid)
  maxSpread: number;
  minEntryProb: number;
  maxEntryProb: number;
  makerEntryOnly: boolean;
  orderLatencyMs: number;
  cancelDelayMs: number;
  sportsExtraDelayMs: number;
  queuePositionPct: number;
  queueCancelReliefPct: number;
  cryptoPeakTakerFeePct: number;
  sportsTakerFeePct: number;
  macroTakerFeePct: number;
  makerFeeBps: number;
  orderTtlSec: number;
  maxActiveOrders: number;
  cooldownSecPerMarket: number;
  enabledSports: Record<SportType, boolean>;
}

export interface ShadowReconciliationSummary {
  totalOrders: number;
  activeOrders: number;
  autoOrders: number;
  manualOrders: number;
  predictedFilledCount: number;
  observedFilledCount: number;
  observedPartialCount: number;
  phantomFillCount: number; // Predicted filled, observed NEVER filled (queue/move/expiry)
  observedOnlyCount: number;
  snipedDuringCancelCount: number;
  predictedFillRatePct: number;
  observedFillRatePct: number;
  avgQueueAheadShares: number;
  avgFillDelayMs: number | null;
  avgMarkout5sCents: number | null;
  avgMarkout15sCents: number | null;
  avgMarkout30sCents: number | null;
  predictedFeesUsd: number;
  observedFeesUsd: number;
  predictedMarkPnlUsd: number;
  observedMarkPnlUsd: number;
  realityGapUsd: number;
  predictedNotionalUsd: number;
  observedNotionalUsd: number;
  totalTouchesWithoutFill: number;
  startedAt: number;
  lastEventAt: number | null;
}

export interface ShadowStateSnapshot {
  config: ShadowPaperConfig;
  summary: ShadowReconciliationSummary;
  orders: ShadowOrderRecord[];
  trackedMarketsCount: number;
}
