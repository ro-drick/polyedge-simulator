import type {
  BookDataSource,
  LiveFeedStatus,
  OrderBookLevel,
  RecordedBookSample,
  RecordedTrade,
  SimMarket,
  SportType,
  TokenOrderBook,
} from '../src/types/trading';

const GAMMA_BASE = 'https://gamma-api.polymarket.com';
const CLOB_BASE = 'https://clob.polymarket.com';
const DATA_V2_BASE = 'https://data-api.polymarket.com/v2';
const CLOB_WS_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';

const MAX_ACTIVE_MARKETS = 24;
const MAX_RECORDED_SAMPLES = 2000;
const MAX_RECORDED_TRADES = 1000;
const MAX_LEVELS = 10;
const SAMPLE_THROTTLE_MS = 1000;

interface GammaMarket {
  id: string;
  conditionId?: string;
  question?: string;
  slug?: string;
  outcomes?: string | string[];
  outcomePrices?: string | string[];
  clobTokenIds?: string | string[];
  volume24hr?: number | string;
  liquidity?: number | string;
  liquidityNum?: number;
  volumeNum?: number;
  bestBid?: number;
  bestAsk?: number;
  spread?: number;
  active?: boolean;
  closed?: boolean;
  acceptingOrders?: boolean;
  endDate?: string;
  sportsMarketType?: string;
  negRisk?: boolean;
  orderPriceMinTickSize?: number;
  orderMinSize?: number;
}

interface GammaEvent {
  id: string;
  title?: string;
  slug?: string;
  endDate?: string;
  volume24hr?: number;
  liquidity?: number;
  tags?: Array<{ slug?: string; label?: string }>;
  markets?: GammaMarket[];
}

interface ClobRestBook {
  market?: string;
  asset_id?: string;
  timestamp?: string | number;
  hash?: string;
  bids?: Array<{ price: string; size: string }>;
  asks?: Array<{ price: string; size: string }>;
  min_order_size?: string | number;
  tick_size?: string | number;
  neg_risk?: boolean;
  last_trade_price?: string | number;
}

interface DataV2Trade {
  side?: string;
  token_id?: string;
  condition_id?: string;
  size?: number | string;
  price?: number | string;
  timestamp?: number | string;
  title?: string;
  outcome?: string;
  outcome_index?: number;
  transaction_hash?: string;
}

interface WsBookMessage {
  event_type?: string;
  market?: string;
  asset_id?: string;
  timestamp?: string | number;
  hash?: string;
  bids?: Array<{ price: string; size: string }>;
  asks?: Array<{ price: string; size: string }>;
  min_order_size?: string | number;
  tick_size?: string | number;
  last_trade_price?: string | number;
}

interface WsPriceChangeItem {
  asset_id?: string;
  price?: string | number;
  size?: string | number;
  side?: string;
  best_bid?: string | number;
  best_ask?: string | number;
  seq?: number;
}

interface WsLastTradeMessage {
  event_type?: string;
  market?: string;
  asset_id?: string;
  price?: string | number;
  size?: string | number;
  side?: string;
  timestamp?: string | number;
  transaction_hash?: string;
}

export type FeedListener = (event: {
  type: 'markets:refresh' | 'book:update' | 'trade:print' | 'feed:status';
  markets?: SimMarket[];
  market?: SimMarket;
  trade?: RecordedTrade;
  sample?: RecordedBookSample;
  feedStatus?: LiveFeedStatus;
}) => void;

function parseJsonArray(raw: string | string[] | undefined): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function classifySport(
  title: string,
  question: string,
  tags: Array<{ slug?: string; label?: string }> = []
): SportType {
  const blob = `${title} ${question} ${tags.map((t) => `${t.slug || ''} ${t.label || ''}`).join(' ')}`.toLowerCase();

  if (/\b(btc|bitcoin|eth|ethereum|sol|solana|xrp|crypto|up or down|above \$|price of|memecoin|doge)\b/.test(blob)) {
    return 'Crypto';
  }
  if (/\b(atp|wta|tennis|wimbledon|roland garros|us open|australian open|grand slam|djokovic|alcaraz|sinner|swiatek|sabalenka|gauff)\b/.test(blob)) {
    return 'Tennis';
  }
  if (/\b(nba|basketball|wnba|ncaa basketball|lakers|celtics|warriors|nuggets|knicks|bucks|thunder|cavaliers|mavericks|timberwolves|76ers)\b/.test(blob)) {
    return 'NBA';
  }
  if (/\b(esports|cs2|counter-strike|csgo|league of legends|lol|dota|valorant|vct|blast|iem|lck|lec|bo3|bo5)\b/.test(blob)) {
    return 'Esports';
  }
  if (/\b(nfl|super bowl|touchdown|quarterback|chiefs|eagles|bills|ravens|49ers|lions|cowboys|packers|steelers|bengals)\b/.test(blob)) {
    return 'NFL';
  }
  if (/\b(soccer|football|premier league|champions league|la liga|serie a|bundesliga|btts|both teams to score|epl|mls|uefa|fifa|arsenal|liverpool|barcelona|real madrid|manchester|chelsea)\b/.test(blob)) {
    return 'Football';
  }
  return 'Macro';
}

function round(val: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function normalizeLevels(
  rawLevels: Array<{ price: string | number; size: string | number }> | undefined,
  side: 'bids' | 'asks',
  limit = MAX_LEVELS
): OrderBookLevel[] {
  if (!Array.isArray(rawLevels)) return [];
  const dedup = new Map<number, number>();
  for (const lvl of rawLevels) {
    const price = Number(lvl.price);
    const size = Number(lvl.size);
    if (!Number.isFinite(price) || !Number.isFinite(size) || price <= 0 || price >= 1 || size <= 0) {
      continue;
    }
    const p = round(price, 4);
    dedup.set(p, round(size, 2));
  }
  const arr = Array.from(dedup.entries()).map(([price, size]) => ({ price, size }));
  arr.sort((a, b) => (side === 'bids' ? b.price - a.price : a.price - b.price));
  return arr.slice(0, limit);
}

export function buildTokenBook(
  bids: OrderBookLevel[],
  asks: OrderBookLevel[],
  timestamp: number,
  source: BookDataSource,
  fallbackPrice = 0.5
): TokenOrderBook {
  const sortedBids = [...bids].filter((b) => b.size > 0 && b.price > 0 && b.price < 1).sort((a, b) => b.price - a.price).slice(0, MAX_LEVELS);
  const sortedAsks = [...asks].filter((a) => a.size > 0 && a.price > 0 && a.price < 1).sort((a, b) => a.price - b.price).slice(0, MAX_LEVELS);

  const bestBid = sortedBids[0]?.price ?? Math.max(0.01, round(fallbackPrice - 0.01, 3));
  const bestAsk = sortedAsks[0]?.price ?? Math.min(0.99, round(Math.max(bestBid + 0.01, fallbackPrice + 0.01), 3));
  const bestBidSize = sortedBids[0]?.size ?? 0;
  const bestAskSize = sortedAsks[0]?.size ?? 0;
  const spread = round(Math.max(0, bestAsk - bestBid), 4);
  const mid = round((bestBid + bestAsk) / 2, 4);

  const bidDepthShares = round(sortedBids.reduce((s, l) => s + l.size, 0), 2);
  const askDepthShares = round(sortedAsks.reduce((s, l) => s + l.size, 0), 2);
  const bidDepthUsd = round(sortedBids.reduce((s, l) => s + l.price * l.size, 0), 2);
  const askDepthUsd = round(sortedAsks.reduce((s, l) => s + l.price * l.size, 0), 2);

  return {
    bids: sortedBids,
    asks: sortedAsks,
    bestBid,
    bestAsk,
    bestBidSize,
    bestAskSize,
    mid,
    spread,
    bidDepthUsd,
    askDepthUsd,
    bidDepthShares,
    askDepthShares,
    timestamp,
    source,
  };
}

function parseExchangeTimestamp(raw: string | number | undefined, fallbackMs: number): number {
  if (raw === undefined || raw === null || raw === '') return fallbackMs;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallbackMs;
  // Unix seconds vs milliseconds
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 4500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'PolyEdge-LiveTerminal/1.0',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export class PolymarketLiveFeed {
  private markets = new Map<string, SimMarket>();
  private tokenIndex = new Map<string, { marketId: string; sideIndex: 0 | 1 }>();
  private rawLevels = new Map<string, { bids: Map<number, number>; asks: Map<number, number> }>();
  private recordedSamples: RecordedBookSample[] = [];
  private recordedTrades: RecordedTrade[] = [];
  private seenTradeKeys = new Set<string>();
  private lastSampleAtByToken = new Map<string, number>();
  private listeners = new Set<FeedListener>();

  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private discoverInFlight: Promise<SimMarket[]> | null = null;
  private sampleSeq = 0;

  private status: LiveFeedStatus = {
    wsConnected: false,
    wsState: 'closed',
    subscribedMarkets: 0,
    subscribedTokens: 0,
    lastMessageAt: null,
    lastBookAt: null,
    lastTradeAt: null,
    lastDiscoveryAt: null,
    totalWsMessages: 0,
    totalRecordedSamples: 0,
    totalRecordedTrades: 0,
    reconnectCount: 0,
    startedAt: Date.now(),
    lastError: null,
  };

  public start(): void {
    void this.discoverAndSync();
    if (!this.refreshTimer) {
      this.refreshTimer = setInterval(() => {
        void this.discoverAndSync();
      }, 5 * 60 * 1000);
    }
  }

  public stop(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.refreshTimer = null;
    this.pingTimer = null;
    this.reconnectTimer = null;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
  }

  public subscribe(listener: FeedListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: Parameters<FeedListener>[0]): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  public getSnapshot(): {
    markets: SimMarket[];
    feedStatus: LiveFeedStatus;
    recordedTrades: RecordedTrade[];
    recordedSamples: RecordedBookSample[];
  } {
    return {
      markets: Array.from(this.markets.values()),
      feedStatus: { ...this.status },
      recordedTrades: this.recordedTrades.slice(0, 200),
      recordedSamples: this.recordedSamples.slice(0, 200),
    };
  }

  public getMarkets(): SimMarket[] {
    return Array.from(this.markets.values());
  }

  public getFeedStatus(): LiveFeedStatus {
    return { ...this.status };
  }

  public getTradesForCondition(conditionId: string, limit = 40): RecordedTrade[] {
    return this.recordedTrades.filter((t) => t.conditionId === conditionId).slice(0, limit);
  }

  public getRecordedSamples(limit = 500): RecordedBookSample[] {
    return this.recordedSamples.slice(0, limit);
  }

  public getRecordedTrades(limit = 500): RecordedTrade[] {
    return this.recordedTrades.slice(0, limit);
  }

  public getRecordedMarketSummaries(): Array<{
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
  }> {
    const map = new Map<
      string,
      {
        marketId: string;
        conditionId: string;
        marketTitle: string;
        sport: SportType;
        sampleCount: number;
        tradeCount: number;
        firstTs: number;
        lastTs: number;
        spreadSum: number;
        liqSum: number;
      }
    >();

    for (const s of this.recordedSamples) {
      const cur = map.get(s.marketId);
      const liq = s.bidLiquidityUsd + s.askLiquidityUsd;
      if (!cur) {
        map.set(s.marketId, {
          marketId: s.marketId,
          conditionId: s.conditionId,
          marketTitle: s.marketTitle,
          sport: s.sport,
          sampleCount: 1,
          tradeCount: 0,
          firstTs: s.timestamp,
          lastTs: s.timestamp,
          spreadSum: s.spread,
          liqSum: liq,
        });
      } else {
        cur.sampleCount += 1;
        cur.firstTs = Math.min(cur.firstTs, s.timestamp);
        cur.lastTs = Math.max(cur.lastTs, s.timestamp);
        cur.spreadSum += s.spread;
        cur.liqSum += liq;
      }
    }

    for (const t of this.recordedTrades) {
      const cur = map.get(t.marketId);
      if (!cur) {
        map.set(t.marketId, {
          marketId: t.marketId,
          conditionId: t.conditionId,
          marketTitle: t.marketTitle,
          sport: t.sport,
          sampleCount: 0,
          tradeCount: 1,
          firstTs: t.timestamp,
          lastTs: t.timestamp,
          spreadSum: 0,
          liqSum: 0,
        });
      } else {
        cur.tradeCount += 1;
        cur.firstTs = Math.min(cur.firstTs, t.timestamp);
        cur.lastTs = Math.max(cur.lastTs, t.timestamp);
      }
    }

    return Array.from(map.values())
      .map((item) => ({
        marketId: item.marketId,
        conditionId: item.conditionId,
        marketTitle: item.marketTitle,
        sport: item.sport,
        sampleCount: item.sampleCount,
        tradeCount: item.tradeCount,
        firstTs: item.firstTs,
        lastTs: item.lastTs,
        avgSpread: item.sampleCount > 0 ? round(item.spreadSum / item.sampleCount, 4) : 0,
        avgLiquidityUsd: item.sampleCount > 0 ? Math.round(item.liqSum / item.sampleCount) : 0,
      }))
      .sort((a, b) => b.sampleCount + b.tradeCount - (a.sampleCount + a.tradeCount));
  }

  public getHistoryTimeline(marketId?: string): Array<
    | { kind: 'book'; ts: number; data: RecordedBookSample }
    | { kind: 'trade'; ts: number; data: RecordedTrade }
  > {
    const samples = marketId
      ? this.recordedSamples.filter((s) => s.marketId === marketId)
      : this.recordedSamples;
    const trades = marketId
      ? this.recordedTrades.filter((t) => t.marketId === marketId)
      : this.recordedTrades;

    const events: Array<
      | { kind: 'book'; ts: number; data: RecordedBookSample }
      | { kind: 'trade'; ts: number; data: RecordedTrade }
    > = [];

    for (const s of samples) events.push({ kind: 'book', ts: s.timestamp, data: s });
    for (const t of trades) events.push({ kind: 'trade', ts: t.timestamp, data: t });

    events.sort((a, b) => {
      if (a.ts !== b.ts) return a.ts - b.ts;
      // Apply book update before trade at exact same timestamp
      return a.kind === 'book' ? -1 : 1;
    });
    return events;
  }

  public exportCsv(type: 'samples' | 'trades'): string {
    const esc = (v: string | number | boolean | null | undefined) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    if (type === 'trades') {
      const headers = [
        'id',
        'exchange_iso',
        'exchange_ts_ms',
        'received_ts_ms',
        'market_id',
        'condition_id',
        'market_title',
        'sport',
        'outcome',
        'side',
        'price',
        'size_shares',
        'notional_usd',
        'source',
        'tx_hash',
      ];
      const rows = this.recordedTrades.map((t) =>
        [
          t.id,
          new Date(t.timestamp).toISOString(),
          t.timestamp,
          t.receivedAt,
          t.marketId,
          t.conditionId,
          t.marketTitle,
          t.sport,
          t.outcome,
          t.side,
          t.price,
          t.size,
          t.notionalUsd,
          t.source,
          t.txHash || '',
        ]
          .map(esc)
          .join(',')
      );
      return [headers.join(','), ...rows].join('\n');
    }

    const headers = [
      'id',
      'exchange_iso',
      'exchange_ts_ms',
      'received_ts_ms',
      'latency_ms',
      'market_id',
      'condition_id',
      'market_title',
      'sport',
      'outcome_index',
      'best_bid',
      'best_bid_size',
      'best_ask',
      'best_ask_size',
      'mid',
      'spread',
      'combined_ask',
      'bid_liquidity_usd',
      'ask_liquidity_usd',
      'bid_depth_shares',
      'ask_depth_shares',
      'min_order_size',
      'tick_size',
      'source',
      'event_type',
    ];
    const rows = this.recordedSamples.map((s) =>
      [
        s.id,
        new Date(s.timestamp).toISOString(),
        s.timestamp,
        s.receivedAt,
        s.latencyMs,
        s.marketId,
        s.conditionId,
        s.marketTitle,
        s.sport,
        s.outcomeIndex,
        s.bestBid,
        s.bestBidSize,
        s.bestAsk,
        s.bestAskSize,
        s.mid,
        s.spread,
        s.combinedAsk,
        s.bidLiquidityUsd,
        s.askLiquidityUsd,
        s.bidDepthShares,
        s.askDepthShares,
        s.minOrderSize,
        s.tickSize,
        s.source,
        s.eventType,
      ]
        .map(esc)
        .join(',')
    );
    return [headers.join(','), ...rows].join('\n');
  }

  public async fetchRestBookSnapshot(tokenId: string): Promise<{
    bids: OrderBookLevel[];
    asks: OrderBookLevel[];
    bestBid: number;
    bestAsk: number;
    spread: number;
    bidDepthUsd: number;
    askDepthUsd: number;
    bidDepthShares: number;
    askDepthShares: number;
    minOrderSize: number;
    tickSize: number;
    lastTradePrice: number | null;
    timestamp: number;
    receivedAt: number;
    fallback: boolean;
  }> {
    const receivedAt = Date.now();
    try {
      const raw = (await fetchJsonWithTimeout(
        `${CLOB_BASE}/book?token_id=${encodeURIComponent(tokenId)}`,
        4000
      )) as ClobRestBook;
      const bids = normalizeLevels(raw.bids, 'bids', MAX_LEVELS);
      const asks = normalizeLevels(raw.asks, 'asks', MAX_LEVELS);
      const ts = parseExchangeTimestamp(raw.timestamp, receivedAt);
      const book = buildTokenBook(bids, asks, ts, 'rest-snapshot');
      const minOrderSize = Number(raw.min_order_size) > 0 ? Number(raw.min_order_size) : 5;
      const tickSize = Number(raw.tick_size) > 0 ? Number(raw.tick_size) : 0.01;
      const ltp =
        raw.last_trade_price !== undefined && Number.isFinite(Number(raw.last_trade_price))
          ? Number(raw.last_trade_price)
          : null;

      return {
        bids: book.bids,
        asks: book.asks,
        bestBid: book.bestBid,
        bestAsk: book.bestAsk,
        spread: book.spread,
        bidDepthUsd: book.bidDepthUsd,
        askDepthUsd: book.askDepthUsd,
        bidDepthShares: book.bidDepthShares,
        askDepthShares: book.askDepthShares,
        minOrderSize,
        tickSize,
        lastTradePrice: ltp,
        timestamp: ts,
        receivedAt,
        fallback: false,
      };
    } catch {
      return {
        bids: [],
        asks: [],
        bestBid: 0,
        bestAsk: 0,
        spread: 0,
        bidDepthUsd: 0,
        askDepthUsd: 0,
        bidDepthShares: 0,
        askDepthShares: 0,
        minOrderSize: 5,
        tickSize: 0.01,
        lastTradePrice: null,
        timestamp: receivedAt,
        receivedAt,
        fallback: true,
      };
    }
  }

  public async fetchAndRecordConditionTrades(
    conditionId: string,
    limit = 20
  ): Promise<RecordedTrade[]> {
    const market = Array.from(this.markets.values()).find((m) => m.conditionId === conditionId);
    const receivedAt = Date.now();
    try {
      const res = (await fetchJsonWithTimeout(
        `${DATA_V2_BASE}/trades?condition_id=${encodeURIComponent(conditionId)}&limit=${Math.min(50, Math.max(1, limit))}`,
        4500
      )) as { data?: DataV2Trade[] };
      const rows = Array.isArray(res?.data) ? res.data : [];
      const added: RecordedTrade[] = [];
      for (const row of rows) {
        const price = Number(row.price);
        const size = Number(row.size);
        if (!Number.isFinite(price) || !Number.isFinite(size) || size <= 0) continue;
        const ts = parseExchangeTimestamp(row.timestamp, receivedAt);
        const tokenId = String(row.token_id || '');
        const outcomeIndex: 0 | 1 =
          market && tokenId === market.tokenIds[1]
            ? 1
            : row.outcome_index === 1
              ? 1
              : 0;
        const trade: RecordedTrade = {
          id: row.transaction_hash
            ? `${row.transaction_hash.slice(0, 14)}_${tokenId.slice(-6)}_${ts}`
            : `api_${tokenId.slice(-6)}_${ts}_${Math.round(size * 100)}`,
          marketId: market?.id || conditionId,
          conditionId,
          marketTitle: market?.title || String(row.title || 'Polymarket Market'),
          sport: market?.sport || 'Macro',
          tokenId,
          outcomeIndex,
          outcome: market?.outcomes[outcomeIndex] || String(row.outcome || (outcomeIndex === 0 ? 'Yes' : 'No')),
          side: row.side === 'SELL' ? 'SELL' : 'BUY',
          price: round(price, 4),
          size: round(size, 2),
          notionalUsd: round(price * size, 2),
          timestamp: ts,
          receivedAt,
          txHash: row.transaction_hash,
          source: 'data-api',
        };
        if (this.recordTrade(trade)) {
          added.push(trade);
          if (market) {
            this.applyTradeToMarket(market, trade);
          }
        }
      }
      return added;
    } catch {
      return [];
    }
  }

  public async discoverAndSync(): Promise<SimMarket[]> {
    if (this.discoverInFlight) return this.discoverInFlight;
    this.discoverInFlight = this._runDiscovery().finally(() => {
      this.discoverInFlight = null;
    });
    return this.discoverInFlight;
  }

  private async _runDiscovery(): Promise<SimMarket[]> {
    const urls = [
      `${GAMMA_BASE}/events?active=true&closed=false&limit=50&order=volume24hr&ascending=false`,
      `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=crypto&limit=40&order=volume24hr&ascending=false`,
      `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=sports&limit=60&order=volume24hr&ascending=false`,
      `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=nba&limit=25&order=volume24hr&ascending=false`,
      `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=tennis&limit=25&order=volume24hr&ascending=false`,
      `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=esports&limit=25&order=volume24hr&ascending=false`,
      `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=nfl&limit=20&order=volume24hr&ascending=false`,
      `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=soccer&limit=25&order=volume24hr&ascending=false`,
    ];

    const settled = await Promise.allSettled(urls.map((u) => fetchJsonWithTimeout(u, 4500)));
    const seenIds = new Set<string>();
    const candidates: Array<{
      id: string;
      conditionId: string;
      eventId: string;
      title: string;
      question: string;
      slug: string;
      sport: SportType;
      outcomes: [string, string];
      prices: [number, number];
      tokenIds: [string, string];
      volume24h: number;
      liquidity: number;
      spread: number;
      endDate: string;
      minOrderSize: number;
      tickSize: number;
      negRisk: boolean;
      polymarketUrl: string;
    }> = [];

    let anySuccess = false;
    for (const res of settled) {
      if (res.status !== 'fulfilled' || !Array.isArray(res.value)) continue;
      anySuccess = true;
      for (const ev of res.value as GammaEvent[]) {
        if (!ev || !Array.isArray(ev.markets)) continue;
        for (const m of ev.markets) {
          if (!m || !m.id || !m.conditionId || seenIds.has(m.id)) continue;
          if (m.closed || m.active === false || m.acceptingOrders === false) continue;

          const outcomes = parseJsonArray(m.outcomes);
          const rawPrices = parseJsonArray(m.outcomePrices).map(Number);
          const tokenIds = parseJsonArray(m.clobTokenIds);
          if (outcomes.length !== 2 || rawPrices.length !== 2 || tokenIds.length !== 2) continue;
          if (Number.isNaN(rawPrices[0]) || Number.isNaN(rawPrices[1])) continue;
          if (rawPrices[0] < 0.1 || rawPrices[0] > 0.9 || rawPrices[1] < 0.1 || rawPrices[1] > 0.9) continue;

          const liquidity = Number(m.liquidityNum ?? m.liquidity ?? 0);
          const volume24h = Number(m.volumeNum ?? m.volume24hr ?? ev.volume24hr ?? 0);
          if (liquidity < 500 && volume24h < 1000) continue;

          seenIds.add(m.id);
          const title = (m.question || ev.title || 'Polymarket Event').trim();
          const question = (m.question || ev.title || title).trim();
          const sport = classifySport(ev.title || '', question, ev.tags);

          const bestBid = typeof m.bestBid === 'number' && m.bestBid > 0 ? m.bestBid : Math.max(0.01, rawPrices[0] - 0.01);
          const bestAsk = typeof m.bestAsk === 'number' && m.bestAsk > 0 ? m.bestAsk : Math.min(0.99, rawPrices[0] + 0.01);
          const spread = round(Math.max(0.001, typeof m.spread === 'number' && m.spread > 0 ? m.spread : bestAsk - bestBid), 4);

          candidates.push({
            id: m.id,
            conditionId: m.conditionId,
            eventId: ev.id,
            title,
            question,
            slug: ev.slug || m.slug || m.id,
            sport,
            outcomes: [outcomes[0], outcomes[1]],
            prices: [round(rawPrices[0], 4), round(rawPrices[1], 4)],
            tokenIds: [tokenIds[0], tokenIds[1]],
            volume24h: Math.round(volume24h),
            liquidity: Math.round(liquidity),
            spread,
            endDate: m.endDate || ev.endDate || new Date(Date.now() + 86400000).toISOString(),
            minOrderSize: Number(m.orderMinSize) > 0 ? Number(m.orderMinSize) : 5,
            tickSize: Number(m.orderPriceMinTickSize) > 0 ? Number(m.orderPriceMinTickSize) : 0.01,
            negRisk: Boolean(m.negRisk),
            polymarketUrl: `https://polymarket.com/event/${ev.slug || m.slug || ''}`,
          });
        }
      }
    }

    if (!anySuccess) {
      this.status.lastError = 'Gamma API unreachable';
      this.emit({ type: 'feed:status', feedStatus: this.getFeedStatus() });
      return this.getMarkets();
    }

    // Prioritize diverse sports/crypto events near balanced 50¢ pricing with high liquidity
    candidates.sort((a, b) => {
      const aSports = a.sport !== 'Macro' ? 1 : 0;
      const bSports = b.sport !== 'Macro' ? 1 : 0;
      if (aSports !== bSports) return bSports - aSports;
      const aMidDist = Math.abs(0.5 - a.prices[0]);
      const bMidDist = Math.abs(0.5 - b.prices[0]);
      if (Math.abs(aMidDist - bMidDist) > 0.12) return aMidDist - bMidDist;
      return b.liquidity - a.liquidity;
    });

    // Limit to 2 markets per eventId for broad coverage
    const eventCounts = new Map<string, number>();
    const sportCounts = new Map<SportType, number>();
    const selected: typeof candidates = [];
    for (const c of candidates) {
      if (selected.length >= MAX_ACTIVE_MARKETS) break;
      const evCount = eventCounts.get(c.eventId) ?? 0;
      if (evCount >= 2) continue;
      const spCount = sportCounts.get(c.sport) ?? 0;
      if (spCount >= 6) continue;
      eventCounts.set(c.eventId, evCount + 1);
      sportCounts.set(c.sport, spCount + 1);
      selected.push(c);
    }

    // Fallback pass if category caps left room
    if (selected.length < MAX_ACTIVE_MARKETS) {
      const selIds = new Set(selected.map((x) => x.id));
      for (const c of candidates) {
        if (selected.length >= MAX_ACTIVE_MARKETS) break;
        if (selIds.has(c.id)) continue;
        selected.push(c);
        selIds.add(c.id);
      }
    }

    const now = Date.now();
    const nextTokenIndex = new Map<string, { marketId: string; sideIndex: 0 | 1 }>();
    const nextMarkets = new Map<string, SimMarket>();

    for (const c of selected) {
      const existing = this.markets.get(c.id);
      if (existing) {
        nextMarkets.set(c.id, {
          ...existing,
          volume24h: c.volume24h,
          liquidity: c.liquidity,
          endDate: c.endDate,
        });
      } else {
        const book0 = buildTokenBook([], [], now, 'gamma', c.prices[0]);
        const book1 = buildTokenBook([], [], now, 'gamma', c.prices[1]);
        nextMarkets.set(c.id, {
          id: c.id,
          conditionId: c.conditionId,
          title: c.title,
          question: c.question,
          sport: c.sport,
          source: 'polymarket-live',
          outcomes: c.outcomes,
          tokenIds: c.tokenIds,
          phase: 'LIVE',
          clockLabel: 'CLOB Live',
          scoreLabel: `${Math.round(c.prices[0] * 100)}¢ / ${Math.round(c.prices[1] * 100)}¢`,
          progress: 0.2,
          preMatchProb: [c.prices[0], c.prices[1]],
          prevFairProb: [c.prices[0], c.prices[1]],
          fairProb: [c.prices[0], c.prices[1]],
          books: [book0, book1],
          volume24h: c.volume24h,
          liquidity: c.liquidity,
          minOrderSize: c.minOrderSize,
          tickSize: c.tickSize,
          lastTradePrice: null,
          lastTradeSide: null,
          lastTradeSize: null,
          lastTradeAt: null,
          bookTimestamp: now,
          receivedAt: now,
          latencyMs: null,
          dataSource: 'gamma',
          endDate: c.endDate,
          polymarketUrl: c.polymarketUrl,
          lastEvent: 'Syncing CLOB snapshot…',
          resolvedOutcome: null,
          sportMeta: {
            minOrderSize: c.minOrderSize,
            tickSize: c.tickSize,
            negRisk: c.negRisk,
            endDate: c.endDate,
            marketKind: 'CLOB',
          },
          tickCount: 0,
        });
      }
      nextTokenIndex.set(c.tokenIds[0], { marketId: c.id, sideIndex: 0 });
      nextTokenIndex.set(c.tokenIds[1], { marketId: c.id, sideIndex: 1 });
    }

    const tokensChanged =
      nextTokenIndex.size !== this.tokenIndex.size ||
      Array.from(nextTokenIndex.keys()).some((k) => !this.tokenIndex.has(k));

    this.markets = nextMarkets;
    this.tokenIndex = nextTokenIndex;
    this.status.subscribedMarkets = this.markets.size;
    this.status.subscribedTokens = this.tokenIndex.size;
    this.status.lastDiscoveryAt = now;
    this.status.lastError = null;

    // Fetch real initial CLOB REST snapshots in small parallel batches
    const marketsArr = Array.from(this.markets.values());
    await this.seedRestBooks(marketsArr);

    // Seed recent real trades from Data API v2 for the top 10 most liquid markets
    await Promise.allSettled(
      marketsArr.slice(0, 10).map((m) => this.fetchAndRecordConditionTrades(m.conditionId, 8))
    );

    if (tokensChanged || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.connectWebSocket();
    }

    this.emit({
      type: 'markets:refresh',
      markets: this.getMarkets(),
      feedStatus: this.getFeedStatus(),
    });

    return this.getMarkets();
  }

  private async seedRestBooks(marketsArr: SimMarket[]): Promise<void> {
    const batchSize = 6;
    for (let i = 0; i < marketsArr.length; i += batchSize) {
      const batch = marketsArr.slice(i, i + batchSize);
      await Promise.allSettled(
        batch.flatMap((m) => [
          this.applyRestBookToMarket(m.id, 0),
          this.applyRestBookToMarket(m.id, 1),
        ])
      );
    }
  }

  private async applyRestBookToMarket(marketId: string, sideIndex: 0 | 1): Promise<void> {
    const market = this.markets.get(marketId);
    if (!market) return;
    const tokenId = market.tokenIds[sideIndex];
    const snap = await this.fetchRestBookSnapshot(tokenId);
    if (snap.fallback || (snap.bids.length === 0 && snap.asks.length === 0)) return;

    this.rawLevels.set(tokenId, {
      bids: new Map(snap.bids.map((l) => [l.price, l.size])),
      asks: new Map(snap.asks.map((l) => [l.price, l.size])),
    });

    const book = buildTokenBook(snap.bids, snap.asks, snap.timestamp, 'rest-snapshot', market.fairProb[sideIndex]);
    const nextBooks: [TokenOrderBook, TokenOrderBook] = [market.books[0], market.books[1]];
    nextBooks[sideIndex] = book;

    const mid0 = nextBooks[0].mid;
    const mid1 = nextBooks[1].mid;
    const prevFair = market.fairProb;
    const latencyMs = Math.max(0, snap.receivedAt - snap.timestamp);

    const updated: SimMarket = {
      ...market,
      books: nextBooks,
      prevFairProb: prevFair,
      fairProb: [mid0, mid1],
      preMatchProb:
        market.dataSource === 'gamma' && sideIndex === 0 ? [mid0, round(1 - mid0, 4)] : market.preMatchProb,
      liquidity: Math.round(nextBooks[0].bidDepthUsd + nextBooks[0].askDepthUsd),
      minOrderSize: snap.minOrderSize,
      tickSize: snap.tickSize,
      lastTradePrice: snap.lastTradePrice ?? market.lastTradePrice,
      bookTimestamp: snap.timestamp,
      receivedAt: snap.receivedAt,
      latencyMs,
      dataSource: 'rest-snapshot',
      scoreLabel: `${Math.round(nextBooks[0].bestBid * 100)}¢ / ${Math.round(nextBooks[0].bestAsk * 100)}¢`,
      lastEvent: `REST snapshot · Spread ${round(nextBooks[0].spread * 100, 1)}¢ · Depth $${Math.round(nextBooks[0].bidDepthUsd + nextBooks[0].askDepthUsd).toLocaleString()}`,
      tickCount: market.tickCount + 1,
    };

    this.markets.set(marketId, updated);
    this.status.lastBookAt = snap.receivedAt;
    this.recordSample(updated, sideIndex, book, 'rest-snapshot', 'rest_snapshot', true);
  }

  private connectWebSocket(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }

    const tokenIds = Array.from(this.tokenIndex.keys());
    if (tokenIds.length === 0) return;

    this.status.wsState = this.status.reconnectCount > 0 ? 'reconnecting' : 'connecting';
    this.status.wsConnected = false;
    this.emit({ type: 'feed:status', feedStatus: this.getFeedStatus() });

    try {
      const ws = new WebSocket(CLOB_WS_URL);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.status.wsConnected = true;
        this.status.wsState = 'open';
        this.status.lastError = null;
        this.emit({ type: 'feed:status', feedStatus: this.getFeedStatus() });

        ws.send(
          JSON.stringify({
            assets_ids: tokenIds,
            type: 'market',
            custom_feature_enabled: true,
          })
        );

        this.pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send('PING');
            } catch {
              // Ignore send error
            }
          }
        }, 10000);
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
        if (text === 'PONG' || text === 'PING' || !text.trim()) return;
        this.handleWsPayload(text);
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        this.status.lastError = 'CLOB WebSocket error';
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.status.wsConnected = false;
        this.status.wsState = 'reconnecting';
        this.status.reconnectCount += 1;
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        this.emit({ type: 'feed:status', feedStatus: this.getFeedStatus() });

        const delayMs = Math.min(30000, 2000 * 2 ** Math.min(4, this.status.reconnectCount - 1));
        this.reconnectTimer = setTimeout(() => {
          this.connectWebSocket();
        }, delayMs);
      };
    } catch (err) {
      this.status.wsConnected = false;
      this.status.wsState = 'closed';
      this.status.lastError = err instanceof Error ? err.message : 'WS connection failed';
      this.emit({ type: 'feed:status', feedStatus: this.getFeedStatus() });
    }
  }

  private handleWsPayload(text: string): void {
    const receivedAt = Date.now();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }

    this.status.totalWsMessages += 1;
    this.status.lastMessageAt = receivedAt;

    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const msg = rawItem as Record<string, unknown>;

      if (Array.isArray(msg.price_changes)) {
        this.handlePriceChanges(msg.price_changes as WsPriceChangeItem[], msg.timestamp as string | number | undefined, receivedAt);
        continue;
      }

      const eventType = String(msg.event_type || '');
      if (eventType === 'last_trade_price') {
        this.handleLastTradePrice(msg as WsLastTradeMessage, receivedAt);
        continue;
      }
      if (eventType === 'tick_size_change') {
        const assetId = String(msg.asset_id || '');
        const info = this.tokenIndex.get(assetId);
        const newTick = Number(msg.new_tick_size);
        if (info && Number.isFinite(newTick) && newTick > 0) {
          const market = this.markets.get(info.marketId);
          if (market) {
            this.markets.set(info.marketId, { ...market, tickSize: newTick });
          }
        }
        continue;
      }
      if (Array.isArray(msg.bids) || Array.isArray(msg.asks)) {
        this.handleBookSnapshot(msg as WsBookMessage, receivedAt);
      }
    }
  }

  private handleBookSnapshot(msg: WsBookMessage, receivedAt: number): void {
    const tokenId = String(msg.asset_id || '');
    const info = this.tokenIndex.get(tokenId);
    if (!info) return;
    const market = this.markets.get(info.marketId);
    if (!market) return;

    const bids = normalizeLevels(msg.bids, 'bids', MAX_LEVELS);
    const asks = normalizeLevels(msg.asks, 'asks', MAX_LEVELS);
    this.rawLevels.set(tokenId, {
      bids: new Map(bids.map((l) => [l.price, l.size])),
      asks: new Map(asks.map((l) => [l.price, l.size])),
    });

    const ts = parseExchangeTimestamp(msg.timestamp, receivedAt);
    const book = buildTokenBook(bids, asks, ts, 'ws-book', market.fairProb[info.sideIndex]);
    const nextBooks: [TokenOrderBook, TokenOrderBook] = [market.books[0], market.books[1]];
    nextBooks[info.sideIndex] = book;

    const latencyMs = Math.max(0, receivedAt - ts);
    const minOrderSize = Number(msg.min_order_size) > 0 ? Number(msg.min_order_size) : market.minOrderSize;
    const tickSize = Number(msg.tick_size) > 0 ? Number(msg.tick_size) : market.tickSize;
    const ltp =
      msg.last_trade_price !== undefined && Number.isFinite(Number(msg.last_trade_price))
        ? Number(msg.last_trade_price)
        : market.lastTradePrice;

    const updated: SimMarket = {
      ...market,
      books: nextBooks,
      prevFairProb: market.fairProb,
      fairProb: [nextBooks[0].mid, nextBooks[1].mid],
      liquidity: Math.round(nextBooks[0].bidDepthUsd + nextBooks[0].askDepthUsd),
      minOrderSize,
      tickSize,
      lastTradePrice: ltp,
      bookTimestamp: ts,
      receivedAt,
      latencyMs,
      dataSource: 'ws-book',
      scoreLabel: `${Math.round(nextBooks[0].bestBid * 100)}¢ / ${Math.round(nextBooks[0].bestAsk * 100)}¢`,
      lastEvent: `WS book · ${market.outcomes[info.sideIndex]} spread ${round(book.spread * 100, 1)}¢ · $${Math.round(book.bidDepthUsd + book.askDepthUsd).toLocaleString()} depth`,
      tickCount: market.tickCount + 1,
    };

    this.markets.set(info.marketId, updated);
    this.status.lastBookAt = receivedAt;

    const sample = this.recordSample(updated, info.sideIndex, book, 'ws-book', 'book', true);
    this.emit({
      type: 'book:update',
      market: updated,
      sample: sample ?? undefined,
      feedStatus: this.getFeedStatus(),
    });
  }

  private handlePriceChanges(
    changes: WsPriceChangeItem[],
    rawTs: string | number | undefined,
    receivedAt: number
  ): void {
    const ts = parseExchangeTimestamp(rawTs, receivedAt);
    const touchedMarkets = new Map<string, { sideIndex: 0 | 1 }>();

    for (const ch of changes) {
      const tokenId = String(ch.asset_id || '');
      const info = this.tokenIndex.get(tokenId);
      if (!info) continue;

      const price = round(Number(ch.price), 4);
      const size = round(Number(ch.size), 2);
      if (!Number.isFinite(price) || price <= 0 || price >= 1 || !Number.isFinite(size)) continue;

      let levels = this.rawLevels.get(tokenId);
      if (!levels) {
        levels = { bids: new Map(), asks: new Map() };
        this.rawLevels.set(tokenId, levels);
      }

      const sideMap = ch.side === 'SELL' ? levels.asks : levels.bids;
      if (size <= 0) {
        sideMap.delete(price);
      } else {
        sideMap.set(price, size);
      }

      // Guard against crossed book remnants using exchange-provided best bid/ask when present
      if (ch.best_bid !== undefined && Number.isFinite(Number(ch.best_bid))) {
        const bb = Number(ch.best_bid);
        for (const p of levels.bids.keys()) {
          if (p > bb + 0.0001) levels.bids.delete(p);
        }
      }
      if (ch.best_ask !== undefined && Number.isFinite(Number(ch.best_ask))) {
        const ba = Number(ch.best_ask);
        for (const p of levels.asks.keys()) {
          if (p < ba - 0.0001) levels.asks.delete(p);
        }
      }

      touchedMarkets.set(info.marketId, { sideIndex: info.sideIndex });
    }

    for (const [marketId, meta] of touchedMarkets.entries()) {
      const market = this.markets.get(marketId);
      if (!market) continue;
      const sideIndex = meta.sideIndex;
      const tokenId = market.tokenIds[sideIndex];
      const levels = this.rawLevels.get(tokenId);
      if (!levels) continue;

      const bids = Array.from(levels.bids.entries())
        .map(([price, size]) => ({ price, size }))
        .sort((a, b) => b.price - a.price)
        .slice(0, MAX_LEVELS);
      const asks = Array.from(levels.asks.entries())
        .map(([price, size]) => ({ price, size }))
        .sort((a, b) => a.price - b.price)
        .slice(0, MAX_LEVELS);

      if (bids.length === 0 && asks.length === 0) continue;

      const book = buildTokenBook(bids, asks, ts, 'ws-delta', market.fairProb[sideIndex]);
      const nextBooks: [TokenOrderBook, TokenOrderBook] = [market.books[0], market.books[1]];
      nextBooks[sideIndex] = book;

      const latencyMs = Math.max(0, receivedAt - ts);
      const updated: SimMarket = {
        ...market,
        books: nextBooks,
        prevFairProb: market.fairProb,
        fairProb: [nextBooks[0].mid, nextBooks[1].mid],
        liquidity: Math.round(nextBooks[0].bidDepthUsd + nextBooks[0].askDepthUsd),
        bookTimestamp: ts,
        receivedAt,
        latencyMs,
        dataSource: 'ws-delta',
        scoreLabel: `${Math.round(nextBooks[0].bestBid * 100)}¢ / ${Math.round(nextBooks[0].bestAsk * 100)}¢`,
        lastEvent: `WS delta · Spread ${round(nextBooks[0].spread * 100, 1)}¢ · $${Math.round(nextBooks[0].bidDepthUsd + nextBooks[0].askDepthUsd).toLocaleString()} depth`,
        tickCount: market.tickCount + 1,
      };

      this.markets.set(marketId, updated);
      this.status.lastBookAt = receivedAt;

      const sample = this.recordSample(updated, sideIndex, book, 'ws-delta', 'price_change', false);
      this.emit({
        type: 'book:update',
        market: updated,
        sample: sample ?? undefined,
        feedStatus: this.getFeedStatus(),
      });
    }
  }

  private handleLastTradePrice(msg: WsLastTradeMessage, receivedAt: number): void {
    const tokenId = String(msg.asset_id || '');
    const info = this.tokenIndex.get(tokenId);
    if (!info) return;
    const market = this.markets.get(info.marketId);
    if (!market) return;

    const price = Number(msg.price);
    const size = Number(msg.size);
    if (!Number.isFinite(price) || price <= 0 || price >= 1) return;
    const cleanSize = Number.isFinite(size) && size > 0 ? round(size, 2) : 0;
    const ts = parseExchangeTimestamp(msg.timestamp, receivedAt);

    const trade: RecordedTrade = {
      id: msg.transaction_hash
        ? `${msg.transaction_hash.slice(0, 14)}_${tokenId.slice(-6)}_${ts}`
        : `ws_${tokenId.slice(-6)}_${ts}_${Math.round(price * 1000)}`,
      marketId: market.id,
      conditionId: market.conditionId,
      marketTitle: market.title,
      sport: market.sport,
      tokenId,
      outcomeIndex: info.sideIndex,
      outcome: market.outcomes[info.sideIndex],
      side: msg.side === 'SELL' ? 'SELL' : 'BUY',
      price: round(price, 4),
      size: cleanSize,
      notionalUsd: round(price * cleanSize, 2),
      timestamp: ts,
      receivedAt,
      txHash: msg.transaction_hash,
      source: 'ws',
    };

    if (!this.recordTrade(trade)) return;
    const updated = this.applyTradeToMarket(market, trade);

    this.emit({
      type: 'trade:print',
      market: updated,
      trade,
      feedStatus: this.getFeedStatus(),
    });
  }

  private applyTradeToMarket(market: SimMarket, trade: RecordedTrade): SimMarket {
    const updated: SimMarket = {
      ...market,
      lastTradePrice: trade.price,
      lastTradeSide: trade.side,
      lastTradeSize: trade.size,
      lastTradeAt: trade.timestamp,
      lastEvent: `Trade ${trade.side} ${trade.size.toFixed(1)} ${trade.outcome} @ ${(trade.price * 100).toFixed(1)}¢`,
    };
    this.markets.set(market.id, updated);
    this.status.lastTradeAt = trade.receivedAt;
    return updated;
  }

  private recordTrade(trade: RecordedTrade): boolean {
    const key = trade.txHash
      ? `${trade.txHash}_${trade.tokenId}_${trade.side}_${trade.price}`
      : `${trade.tokenId}_${trade.timestamp}_${trade.side}_${trade.price}_${trade.size}`;
    if (this.seenTradeKeys.has(key)) return false;
    this.seenTradeKeys.add(key);
    if (this.seenTradeKeys.size > MAX_RECORDED_TRADES * 2) {
      const first = this.seenTradeKeys.values().next().value;
      if (first) this.seenTradeKeys.delete(first);
    }

    this.recordedTrades.unshift(trade);
    if (this.recordedTrades.length > MAX_RECORDED_TRADES) {
      this.recordedTrades.length = MAX_RECORDED_TRADES;
    }
    this.status.totalRecordedTrades += 1;
    return true;
  }

  private recordSample(
    market: SimMarket,
    outcomeIndex: 0 | 1,
    book: TokenOrderBook,
    source: 'ws-book' | 'ws-delta' | 'rest-snapshot',
    eventType: string,
    force: boolean
  ): RecordedBookSample | null {
    const tokenId = market.tokenIds[outcomeIndex];
    const now = Date.now();
    const lastAt = this.lastSampleAtByToken.get(tokenId) ?? 0;
    if (!force && now - lastAt < SAMPLE_THROTTLE_MS) return null;
    this.lastSampleAtByToken.set(tokenId, now);

    this.sampleSeq += 1;
    const opp = market.books[outcomeIndex === 0 ? 1 : 0];
    const combinedAsk =
      opp && opp.bestAsk > 0 && book.bestAsk > 0
        ? round(book.bestAsk + opp.bestAsk, 4)
        : null;

    const sample: RecordedBookSample = {
      id: `smp_${this.sampleSeq}`,
      timestamp: book.timestamp || now,
      receivedAt: now,
      latencyMs: Math.max(0, now - (book.timestamp || now)),
      marketId: market.id,
      conditionId: market.conditionId,
      marketTitle: market.title,
      sport: market.sport,
      tokenId,
      outcomeIndex,
      bestBid: book.bestBid,
      bestAsk: book.bestAsk,
      bestBidSize: book.bestBidSize,
      bestAskSize: book.bestAskSize,
      mid: book.mid,
      spread: book.spread,
      combinedAsk,
      bidLiquidityUsd: book.bidDepthUsd,
      askLiquidityUsd: book.askDepthUsd,
      bidDepthShares: book.bidDepthShares,
      askDepthShares: book.askDepthShares,
      minOrderSize: market.minOrderSize,
      tickSize: market.tickSize,
      source,
      eventType,
    };

    this.recordedSamples.unshift(sample);
    if (this.recordedSamples.length > MAX_RECORDED_SAMPLES) {
      this.recordedSamples.length = MAX_RECORDED_SAMPLES;
    }
    this.status.totalRecordedSamples += 1;
    return sample;
  }
}
