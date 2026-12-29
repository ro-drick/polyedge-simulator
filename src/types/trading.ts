export type SportType =
  | 'Crypto'
  | 'Tennis'
  | 'NBA'
  | 'Esports'
  | 'NFL'
  | 'Football'
  | 'Macro';

export type MatchPhase = 'PRE_MATCH' | 'LIVE' | 'RESOLVED';

export type MarketSource = 'polymarket-live' | 'sim-live';

export interface OrderBookLevel {
  price: number;
  size: number;
}

export interface TokenOrderBook {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  bestBid: number;
  bestAsk: number;
  mid: number;
  spread: number;
}

export interface SportMetaState {
  // Crypto short-duration candle
  strikeDeltaPct?: number;
  candleMinutesLeft?: number;
  // Tennis
  setsA?: number;
  setsB?: number;
  gamesA?: number;
  gamesB?: number;
  // NBA / NFL
  period?: number;
  scoreA?: number;
  scoreB?: number;
  // Esports Single Map / BO3
  mapNumber?: number;
  mapsA?: number;
  mapsB?: number;
  roundsA?: number;
  roundsB?: number;
  map2FavoredSide?: 0 | 1;
  isSingleMap?: boolean;
  // Football
  minute?: number;
  goalsA?: number;
  goalsB?: number;
  marketKind?: 'BTTS' | 'OU25' | 'WINNER';
}

export interface SimMarket {
  id: string;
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
  liveApiConnected: boolean;
  lastDiscoveryAt: number | null;
}
