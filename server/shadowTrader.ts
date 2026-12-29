import type {
  OrderType,
  RecordedBookSample,
  RecordedTrade,
  ShadowEvidenceEvent,
  ShadowOrderRecord,
  ShadowPaperConfig,
  ShadowReconciliationSummary,
  ShadowStateSnapshot,
  SimMarket,
  SportType,
  TokenOrderBook,
} from '../src/types/trading';

const MAX_ORDERS = 150;
const MAX_EVIDENCE_PER_ORDER = 40;

const DEFAULT_SHADOW_CONFIG: ShadowPaperConfig = {
  running: true,
  autoTradeEnabled: true,
  bankrollUsd: 25,
  stakeUsdPerOrder: 3.5,
  minDipThreshold: 0.015,
  maxSpread: 0.04,
  minEntryProb: 0.15,
  maxEntryProb: 0.85,
  makerEntryOnly: true,
  orderLatencyMs: 250,
  cancelDelayMs: 400,
  sportsExtraDelayMs: 1200,
  queuePositionPct: 100,
  queueCancelReliefPct: 50,
  cryptoPeakTakerFeePct: 1.56,
  sportsTakerFeePct: 0.5,
  macroTakerFeePct: 0.15,
  makerFeeBps: 0,
  orderTtlSec: 180,
  maxActiveOrders: 8,
  cooldownSecPerMarket: 45,
  enabledSports: {
    Crypto: true,
    Tennis: true,
    NBA: true,
    Esports: true,
    NFL: true,
    Football: true,
    Macro: true,
  },
};

function round(val: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function isSportsMarket(sport: SportType): boolean {
  return (
    sport === 'NBA' ||
    sport === 'Tennis' ||
    sport === 'Esports' ||
    sport === 'NFL' ||
    sport === 'Football'
  );
}

function roundToTick(
  price: number,
  tickSize: number,
  mode: 'floor' | 'ceil' | 'nearest' = 'nearest'
): number {
  const tick = tickSize > 0 && tickSize < 0.5 ? tickSize : 0.01;
  const scaled = price / tick;
  const q =
    mode === 'floor'
      ? Math.floor(scaled + 1e-9)
      : mode === 'ceil'
        ? Math.ceil(scaled - 1e-9)
        : Math.round(scaled);
  return round(Math.max(tick, Math.min(1 - tick, q * tick)), 4);
}

function computeObservedFeeUsd(
  sport: SportType,
  price: number,
  notionalUsd: number,
  isMaker: boolean,
  cfg: ShadowPaperConfig
): number {
  if (notionalUsd <= 0) return 0;
  if (isMaker) {
    return round(notionalUsd * (cfg.makerFeeBps / 10000), 4);
  }
  const p = Math.max(0.01, Math.min(0.99, price));
  let rate = cfg.macroTakerFeePct / 100;
  if (sport === 'Crypto') {
    const curve = 4 * p * (1 - p);
    rate = (cfg.cryptoPeakTakerFeePct / 100) * curve;
  } else if (isSportsMarket(sport)) {
    rate = cfg.sportsTakerFeePct / 100;
  }
  return round(notionalUsd * rate, 4);
}

function computeNaiveFeeUsd(notionalUsd: number, isMaker: boolean): number {
  if (notionalUsd <= 0 || isMaker) return 0;
  return round(notionalUsd * 0.0015, 4);
}

function getDepthAtPrice(
  book: TokenOrderBook,
  action: 'BUY' | 'SELL',
  limitPrice: number
): number {
  const levels = action === 'BUY' ? book.bids : book.asks;
  for (const lvl of levels) {
    if (Math.abs(lvl.price - limitPrice) <= 0.0005) {
      return lvl.size;
    }
  }
  // If resting behind top-of-book without exact match, estimate conservatively from deeper levels
  if (action === 'BUY' && limitPrice < book.bestBid) {
    return round(Math.max(0, book.bestBidSize * 0.25), 2);
  }
  if (action === 'SELL' && limitPrice > book.bestAsk) {
    return round(Math.max(0, book.bestAskSize * 0.25), 2);
  }
  return 0;
}

function walkLiveBook(
  book: TokenOrderBook,
  action: 'BUY' | 'SELL',
  sharesNeeded: number
): { avgPrice: number; filledShares: number } {
  const levels = action === 'BUY' ? book.asks : book.bids;
  let rem = sharesNeeded;
  let cost = 0;
  let filled = 0;
  for (const lvl of levels) {
    if (rem <= 0) break;
    if (!Number.isFinite(lvl.price) || !Number.isFinite(lvl.size) || lvl.size <= 0) continue;
    const take = Math.min(rem, lvl.size);
    cost += take * lvl.price;
    filled += take;
    rem -= take;
  }
  if (filled <= 0) {
    return { avgPrice: action === 'BUY' ? book.bestAsk : book.bestBid, filledShares: 0 };
  }
  return { avgPrice: round(cost / filled, 4), filledShares: round(filled, 2) };
}

function pushEvidence(order: ShadowOrderRecord, event: ShadowEvidenceEvent): void {
  order.evidence.unshift(event);
  if (order.evidence.length > MAX_EVIDENCE_PER_ORDER) {
    order.evidence.length = MAX_EVIDENCE_PER_ORDER;
  }
}

export type ShadowListener = (snapshot: ShadowStateSnapshot) => void;

export interface ManualShadowOrderInput {
  marketId: string;
  sideIndex: 0 | 1;
  action: 'BUY' | 'SELL';
  orderType: OrderType;
  limitPrice: number;
  shares: number;
  reason?: string;
}

export class ShadowPaperTrader {
  private config: ShadowPaperConfig = {
    ...DEFAULT_SHADOW_CONFIG,
    enabledSports: { ...DEFAULT_SHADOW_CONFIG.enabledSports },
  };
  private orders: ShadowOrderRecord[] = [];
  private markets = new Map<string, SimMarket>();
  private baselineMidByToken = new Map<string, number>();
  private prevMidByToken = new Map<string, number>();
  private lastOrderAtByMarket = new Map<string, number>();
  private listeners = new Set<ShadowListener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = Date.now();
  private lastEventAt: number | null = null;
  private orderSeq = 0;
  private lastBroadcastAt = 0;
  private pendingBroadcast: ReturnType<typeof setTimeout> | null = null;

  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick(Date.now());
    }, 1000);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.pendingBroadcast) {
      clearTimeout(this.pendingBroadcast);
      this.pendingBroadcast = null;
    }
  }

  public subscribe(listener: ShadowListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private broadcast(immediate = false): void {
    if (this.listeners.size === 0) return;
    const now = Date.now();
    if (immediate || now - this.lastBroadcastAt >= 450) {
      if (this.pendingBroadcast) {
        clearTimeout(this.pendingBroadcast);
        this.pendingBroadcast = null;
      }
      this.lastBroadcastAt = now;
      const snap = this.getSnapshot();
      for (const listener of this.listeners) {
        try {
          listener(snap);
        } catch {
          // Ignore broken SSE listeners
        }
      }
      return;
    }
    if (!this.pendingBroadcast) {
      this.pendingBroadcast = setTimeout(() => {
        this.pendingBroadcast = null;
        this.broadcast(true);
      }, 450);
    }
  }

  public onMarketsRefresh(markets: SimMarket[]): void {
    for (const m of markets) {
      this.markets.set(m.id, m);
      if (m.dataSource === 'gamma') continue;
      for (const side of [0, 1] as const) {
        const key = `${m.id}:${side}`;
        const mid = m.books[side].mid;
        if (mid > 0 && mid < 1 && !this.baselineMidByToken.has(key)) {
          this.baselineMidByToken.set(key, mid);
          this.prevMidByToken.set(key, mid);
        }
      }
    }
  }

  public onBookUpdate(market: SimMarket, sample?: RecordedBookSample): void {
    const now = Date.now();
    const ts = sample?.timestamp ?? market.bookTimestamp ?? now;
    this.markets.set(market.id, market);
    this.lastEventAt = now;

    if (market.dataSource === 'gamma') return;

    let changed = false;

    for (const side of [0, 1] as const) {
      const book = market.books[side];
      if (!book || book.bids.length === 0 || book.asks.length === 0) continue;
      const key = `${market.id}:${side}`;
      const prevMid = this.prevMidByToken.get(key) ?? book.mid;
      if (!this.baselineMidByToken.has(key)) {
        this.baselineMidByToken.set(key, book.mid);
      }
      this.prevMidByToken.set(key, book.mid);

      // Update active shadow orders on this market + outcome token
      for (const ord of this.orders) {
        if (ord.marketId !== market.id || ord.outcomeIndex !== side) continue;
        ord.latestMid = book.mid;
        ord.latestBid = book.bestBid;
        ord.latestAsk = book.bestAsk;
        ord.latestUpdateTs = now;

        this.sampleMarkoutsForOrder(ord, book.mid, now);

        if (this.isTerminal(ord)) continue;

        this.advanceTimers(ord, market, now);
        if (this.isTerminal(ord)) {
          changed = true;
          continue;
        }

        const isBuy = ord.action === 'BUY';
        const priceAtTouch = isBuy ? book.bestAsk <= ord.limitPrice : book.bestBid >= ord.limitPrice;
        const priceStrictCross = isBuy ? book.bestAsk < ord.limitPrice - 0.0001 : book.bestBid > ord.limitPrice + 0.0001;
        const ownSideAtLevel = isBuy
          ? Math.abs(book.bestBid - ord.limitPrice) <= 0.0005
          : Math.abs(book.bestAsk - ord.limitPrice) <= 0.0005;

        if (isBuy && book.bestAsk < ord.bestPriceSeen) ord.bestPriceSeen = book.bestAsk;
        if (!isBuy && book.bestBid > ord.bestPriceSeen) ord.bestPriceSeen = book.bestBid;

        // Track dwell time when market touches our limit price
        if (ownSideAtLevel || priceAtTouch) {
          ord.touchCount += 1;
          if (ord.lastTouchTs !== null) {
            ord.timeAtPriceMs += Math.max(0, Math.min(10000, now - ord.lastTouchTs));
          }
          ord.lastTouchTs = now;
        } else {
          ord.lastTouchTs = null;
        }

        // 1) Predicted (Optimistic / Naive) model: fills instantly on any ask/bid touch
        if (ord.predictedStatus === 'WAITING' && priceAtTouch) {
          this.markPredictedFilled(
            ord,
            ord.limitPrice,
            priceStrictCross ? 'BOOK_CROSS' : 'BOOK_TOUCH',
            ts,
            now
          );
          changed = true;
        }

        // 2) Observed (Realistic) model: must be LIVE or PENDING_CANCEL (after latency)
        if (ord.observedStatus === 'WAITING' || ord.observedStatus === 'PARTIAL') {
          if (ord.status === 'LIVE' || ord.status === 'PENDING_CANCEL') {
            const depthAtPrice = getDepthAtPrice(book, ord.action, ord.limitPrice);
            if (ord.lastSeenDepthAtPrice !== null && depthAtPrice < ord.lastSeenDepthAtPrice && ownSideAtLevel) {
              const shrunk = round(ord.lastSeenDepthAtPrice - depthAtPrice, 2);
              const relieved = round(shrunk * (this.config.queueCancelReliefPct / 100), 2);
              if (relieved > 0 && ord.queueAheadRemaining > 0) {
                ord.queueAheadRemaining = round(Math.max(0, ord.queueAheadRemaining - relieved), 2);
                ord.cancelReliefShares = round(ord.cancelReliefShares + relieved, 2);
                pushEvidence(ord, {
                  ts,
                  receivedAt: now,
                  kind: 'QUEUE_RELIEF',
                  price: ord.limitPrice,
                  size: relieved,
                  detail: `Depth shrunk -${shrunk.toFixed(1)} sh -> queue relieved to ${ord.queueAheadRemaining.toFixed(1)} sh`,
                });
                changed = true;
              }
            }
            if (ownSideAtLevel || depthAtPrice > 0) {
              ord.lastSeenDepthAtPrice = depthAtPrice;
            }

            if (priceStrictCross) {
              const remaining = round(ord.shares - ord.observedFilledShares, 2);
              const walked = walkLiveBook(book, ord.action, remaining);
              if (walked.filledShares > 0) {
                this.applyObservedFill(
                  ord,
                  walked.filledShares,
                  isBuy ? Math.min(ord.limitPrice, walked.avgPrice) : Math.max(ord.limitPrice, walked.avgPrice),
                  'BOOK_CROSS',
                  ts,
                  now
                );
                changed = true;
              }
            } else if (priceAtTouch && ownSideAtLevel) {
              // Limit touches top of opposite side without crossing strictly; log real touch evidence
              if (ord.evidence.length === 0 || ord.evidence[0].kind !== 'BOOK_TOUCH') {
                pushEvidence(ord, {
                  ts,
                  receivedAt: now,
                  kind: 'BOOK_TOUCH',
                  price: isBuy ? book.bestAsk : book.bestBid,
                  size: isBuy ? book.bestAskSize : book.bestBidSize,
                  detail: `Book touched ${(ord.limitPrice * 100).toFixed(1)}¢ · queue ahead ${ord.queueAheadRemaining.toFixed(1)} sh`,
                });
                changed = true;
              }
            }
          }
        }
      }

      // Check auto-strategy hypothetical entry signal on genuine market updates
      if (this.config.running && this.config.autoTradeEnabled) {
        if (this.maybeSubmitAutoSignal(market, side, prevMid, ts, now)) {
          changed = true;
        }
      }
    }

    if (changed) {
      this.broadcast();
    }
  }

  public onTradePrint(trade: RecordedTrade, market?: SimMarket): void {
    const now = Date.now();
    this.lastEventAt = now;
    if (market) {
      this.markets.set(market.id, market);
    }

    let changed = false;

    for (const ord of this.orders) {
      if (ord.marketId !== trade.marketId || ord.outcomeIndex !== trade.outcomeIndex) continue;
      if (this.isTerminal(ord)) continue;

      const mkt = market ?? this.markets.get(ord.marketId);
      if (mkt) {
        this.advanceTimers(ord, mkt, now);
      }
      if (this.isTerminal(ord)) {
        changed = true;
        continue;
      }

      const isBuy = ord.action === 'BUY';
      const matchingFlow = (isBuy && trade.side === 'SELL') || (!isBuy && trade.side === 'BUY');
      if (!matchingFlow) continue;

      const atOrThrough = isBuy ? trade.price <= ord.limitPrice + 0.0001 : trade.price >= ord.limitPrice - 0.0001;
      if (!atOrThrough) continue;

      const strictThrough = isBuy ? trade.price < ord.limitPrice - 0.0001 : trade.price > ord.limitPrice + 0.0001;

      // 1) Predicted (Naive): assumes instant 100% fill on the very first matching print at/through limit
      if (ord.predictedStatus === 'WAITING') {
        this.markPredictedFilled(ord, ord.limitPrice, 'TRADE_TOUCH', trade.timestamp, now);
        changed = true;
      }

      // 2) Observed (Realistic): only eligible once LIVE or PENDING_CANCEL (after latency)
      if (
        (ord.observedStatus === 'WAITING' || ord.observedStatus === 'PARTIAL') &&
        (ord.status === 'LIVE' || ord.status === 'PENDING_CANCEL')
      ) {
        if (strictThrough) {
          ord.tradeThroughShares = round(ord.tradeThroughShares + trade.size, 2);
          pushEvidence(ord, {
            ts: trade.timestamp,
            receivedAt: now,
            kind: 'TRADE_THROUGH',
            price: trade.price,
            size: trade.size,
            detail: `Real ${trade.side} printed THROUGH at ${(trade.price * 100).toFixed(1)}¢ (${trade.size.toFixed(1)} sh)`,
          });
          this.applyObservedFill(ord, trade.size, ord.limitPrice, 'TRADE_THROUGH', trade.timestamp, now);
          changed = true;
        } else {
          // Exact limit-price trade burns FIFO queue ahead before filling us
          ord.volumeBurnedShares = round(ord.volumeBurnedShares + trade.size, 2);
          if (ord.lastSeenDepthAtPrice !== null) {
            ord.lastSeenDepthAtPrice = round(Math.max(0, ord.lastSeenDepthAtPrice - trade.size), 2);
          }
          const beforeQ = ord.queueAheadRemaining;
          if (ord.queueAheadRemaining > 0) {
            const consumed = Math.min(ord.queueAheadRemaining, trade.size);
            ord.queueAheadRemaining = round(ord.queueAheadRemaining - consumed, 2);
            const leftover = round(trade.size - consumed, 2);
            pushEvidence(ord, {
              ts: trade.timestamp,
              receivedAt: now,
              kind: 'TRADE_AT',
              price: trade.price,
              size: trade.size,
              detail: `Real ${trade.side} ${trade.size.toFixed(1)} sh burned queue ${beforeQ.toFixed(1)} -> ${ord.queueAheadRemaining.toFixed(1)} sh`,
            });
            if (leftover > 0) {
              this.applyObservedFill(ord, leftover, ord.limitPrice, 'QUEUE_FIFO', trade.timestamp, now);
            }
          } else {
            pushEvidence(ord, {
              ts: trade.timestamp,
              receivedAt: now,
              kind: 'TRADE_AT',
              price: trade.price,
              size: trade.size,
              detail: `Real ${trade.side} ${trade.size.toFixed(1)} sh hit our front-of-queue order`,
            });
            this.applyObservedFill(ord, trade.size, ord.limitPrice, 'QUEUE_FIFO', trade.timestamp, now);
          }
          changed = true;
        }
      }
    }

    if (changed) {
      this.broadcast();
    }
  }

  private maybeSubmitAutoSignal(
    market: SimMarket,
    side: 0 | 1,
    prevMid: number,
    ts: number,
    now: number
  ): boolean {
    if (!this.config.enabledSports[market.sport]) return false;

    const activeCount = this.orders.filter((o) => !this.isTerminal(o)).length;
    if (activeCount >= this.config.maxActiveOrders) return false;

    const alreadyActiveInMarket = this.orders.some(
      (o) => o.marketId === market.id && !this.isTerminal(o)
    );
    if (alreadyActiveInMarket) return false;

    const lastAt = this.lastOrderAtByMarket.get(market.id) ?? 0;
    if (now - lastAt < this.config.cooldownSecPerMarket * 1000) return false;

    const book = market.books[side];
    if (book.spread <= 0 || book.spread > this.config.maxSpread) return false;

    const key = `${market.id}:${side}`;
    const baseline = this.baselineMidByToken.get(key) ?? book.mid;
    const refPrice = this.config.makerEntryOnly ? book.bestBid : book.bestAsk;
    const dip = baseline - refPrice;

    if (dip < this.config.minDipThreshold) return false;
    if (refPrice < this.config.minEntryProb || refPrice > this.config.maxEntryProb) return false;
    const stabilized = market.sport === 'Crypto' || book.mid >= prevMid;
    if (!stabilized) return false;

    const tick = market.tickSize || 0.01;
    const limitPrice = roundToTick(
      refPrice,
      tick,
      this.config.makerEntryOnly ? 'floor' : 'ceil'
    );
    const minShares = Math.max(1, market.minOrderSize || 5);
    const rawShares = round(this.config.stakeUsdPerOrder / limitPrice, 1);
    const shares = Math.max(minShares, rawShares);
    if (shares * limitPrice > this.config.bankrollUsd * 0.65) return false;

    const ord = this.createShadowOrder({
      origin: 'AUTO_STRATEGY',
      market,
      sideIndex: side,
      action: 'BUY',
      orderType: this.config.makerEntryOnly ? 'LIMIT_GTC' : 'MARKET_FOK',
      limitPrice,
      shares,
      reason: `Auto dip signal (-${(dip * 100).toFixed(1)}¢ from ${(baseline * 100).toFixed(1)}¢ baseline)`,
      ts,
      now,
    });

    this.lastOrderAtByMarket.set(market.id, now);
    this.orders.unshift(ord);
    if (this.orders.length > MAX_ORDERS) {
      this.orders.length = MAX_ORDERS;
    }
    return true;
  }

  public submitManualOrder(input: ManualShadowOrderInput): ShadowOrderRecord | null {
    const market = this.markets.get(input.marketId);
    if (!market) return null;
    const sideIndex: 0 | 1 = input.sideIndex === 1 ? 1 : 0;
    const book = market.books[sideIndex];
    if (!book || (book.bids.length === 0 && book.asks.length === 0)) return null;

    const now = Date.now();
    const tick = market.tickSize || 0.01;
    const cleanShares = round(Math.max(0.5, Math.min(10000, input.shares)), 2);
    const cleanPrice = roundToTick(
      Math.max(0.01, Math.min(0.99, input.limitPrice)),
      tick,
      input.action === 'BUY' ? 'floor' : 'ceil'
    );

    const ord = this.createShadowOrder({
      origin: 'MANUAL_PROBE',
      market,
      sideIndex,
      action: input.action,
      orderType: input.orderType,
      limitPrice: cleanPrice,
      shares: cleanShares,
      reason:
        input.reason?.trim() ||
        `Manual ${input.orderType === 'LIMIT_GTC' ? 'Maker GTC' : 'Taker FOK'} probe @ ${(cleanPrice * 100).toFixed(1)}¢`,
      ts: market.bookTimestamp ?? now,
      now,
    });

    this.orders.unshift(ord);
    if (this.orders.length > MAX_ORDERS) {
      this.orders.length = MAX_ORDERS;
    }
    this.broadcast(true);
    return ord;
  }

  private createShadowOrder(params: {
    origin: 'AUTO_STRATEGY' | 'MANUAL_PROBE';
    market: SimMarket;
    sideIndex: 0 | 1;
    action: 'BUY' | 'SELL';
    orderType: OrderType;
    limitPrice: number;
    shares: number;
    reason: string;
    ts: number;
    now: number;
  }): ShadowOrderRecord {
    const { origin, market, sideIndex, action, orderType, limitPrice, shares, reason, ts, now } = params;
    const book = market.books[sideIndex];
    const extraDelay = isSportsMarket(market.sport) ? this.config.sportsExtraDelayMs : 0;
    const latency = orderType === 'MARKET_FOK' ? this.config.orderLatencyMs + extraDelay : this.config.orderLatencyMs + extraDelay;
    const activeAt = now + Math.max(0, latency);

    const depthAtPrice = orderType === 'LIMIT_GTC' ? getDepthAtPrice(book, action, limitPrice) : 0;
    const initialQueue =
      orderType === 'LIMIT_GTC' && latency <= 0
        ? round(depthAtPrice * (this.config.queuePositionPct / 100), 2)
        : 0;

    const ord: ShadowOrderRecord = {
      id: `sh_${++this.orderSeq}_${now.toString(36).slice(-4)}`,
      origin,
      marketId: market.id,
      conditionId: market.conditionId,
      marketTitle: market.title,
      sport: market.sport,
      tokenId: market.tokenIds[sideIndex],
      outcomeIndex: sideIndex,
      outcomeName: market.outcomes[sideIndex],
      action,
      orderType,
      limitPrice,
      shares,
      tickSize: market.tickSize || 0.01,
      minOrderSize: market.minOrderSize || 5,
      reason,
      submittedAt: now,
      activeAt,
      cancelRequestedAt: null,
      cancelAt: null,
      expiresAt: now + Math.max(15, this.config.orderTtlSec) * 1000,
      status: latency <= 0 ? 'LIVE' : 'PENDING_SUBMIT',

      submitBestBid: book.bestBid,
      submitBestAsk: book.bestAsk,
      submitBestBidSize: book.bestBidSize,
      submitBestAskSize: book.bestAskSize,
      submitMid: book.mid,
      submitSpread: book.spread,
      submitLatencyMs: market.latencyMs,

      predictedStatus: 'WAITING',
      predictedFilledAt: null,
      predictedPrice: null,
      predictedFilledShares: 0,
      predictedFeeUsd: 0,
      predictedTrigger: 'NONE',

      observedStatus: 'WAITING',
      observedFilledAt: null,
      observedFirstFillAt: null,
      observedAvgPrice: null,
      observedFilledShares: 0,
      observedFeeUsd: 0,
      observedMechanism: 'NONE',
      snipedDuringCancel: false,

      queueAheadInitial: initialQueue,
      queueAheadRemaining: initialQueue,
      volumeBurnedShares: 0,
      cancelReliefShares: 0,
      tradeThroughShares: 0,
      lastSeenDepthAtPrice: depthAtPrice,
      touchCount: 0,
      timeAtPriceMs: 0,
      lastTouchTs: null,
      bestPriceSeen: action === 'BUY' ? book.bestAsk : book.bestBid,
      latestMid: book.mid,
      latestBid: book.bestBid,
      latestAsk: book.bestAsk,
      latestUpdateTs: now,
      fillDelayMs: null,

      markouts: [],
      evidence: [],
    };

    pushEvidence(ord, {
      ts,
      receivedAt: now,
      kind: 'SUBMIT',
      price: limitPrice,
      size: shares,
      detail: `${orderType === 'LIMIT_GTC' ? 'Limit GTC' : 'Market FOK'} · bid ${(book.bestBid * 100).toFixed(1)}¢ / ask ${(book.bestAsk * 100).toFixed(1)}¢ · latency ${latency}ms`,
    });

    // If MARKET_FOK: Predicted fills immediately at current top-of-book!
    if (orderType === 'MARKET_FOK') {
      const topPrice = action === 'BUY' ? book.bestAsk : book.bestBid;
      this.markPredictedFilled(ord, topPrice, 'IMMEDIATE_TAKER', ts, now);
      if (latency <= 0) {
        const walked = walkLiveBook(book, action, shares);
        if (walked.filledShares > 0) {
          this.applyObservedFill(ord, walked.filledShares, walked.avgPrice, 'TAKER_BOOK', ts, now);
        }
      }
    } else if (latency <= 0) {
      pushEvidence(ord, {
        ts,
        receivedAt: now,
        kind: 'ACTIVATED',
        price: limitPrice,
        size: initialQueue,
        detail: `Resting live · ${initialQueue.toFixed(1)} sh ahead in FIFO queue`,
      });
    }

    return ord;
  }

  private markPredictedFilled(
    ord: ShadowOrderRecord,
    fillPrice: number,
    trigger: ShadowOrderRecord['predictedTrigger'],
    ts: number,
    now: number
  ): void {
    if (ord.predictedStatus !== 'WAITING') return;
    const isMaker = ord.orderType === 'LIMIT_GTC';
    const notional = ord.shares * fillPrice;
    ord.predictedStatus = 'FILLED';
    ord.predictedFilledAt = now;
    ord.predictedPrice = round(fillPrice, 4);
    ord.predictedFilledShares = ord.shares;
    ord.predictedFeeUsd = computeNaiveFeeUsd(notional, isMaker);
    ord.predictedTrigger = trigger;

    this.ensureMarkoutTargets(ord, now);
    if (ord.observedFilledAt !== null) {
      ord.fillDelayMs = ord.observedFilledAt - ord.predictedFilledAt;
    }

    pushEvidence(ord, {
      ts,
      receivedAt: now,
      kind: 'PREDICTED_FILL',
      price: fillPrice,
      size: ord.shares,
      detail: `Naive model filled 100% via ${trigger.replace(/_/g, ' ')} @ ${(fillPrice * 100).toFixed(1)}¢`,
    });
  }

  private applyObservedFill(
    ord: ShadowOrderRecord,
    qty: number,
    fillPrice: number,
    mechanism: ShadowOrderRecord['observedMechanism'],
    ts: number,
    now: number
  ): void {
    const remaining = round(ord.shares - ord.observedFilledShares, 2);
    const fillQty = round(Math.min(remaining, qty), 2);
    if (fillQty <= 0) return;

    const wasCancelPending = ord.status === 'PENDING_CANCEL';
    if (wasCancelPending) {
      ord.snipedDuringCancel = true;
    }

    const isMaker = mechanism !== 'TAKER_BOOK';
    const prevFilled = ord.observedFilledShares;
    const prevAvg = ord.observedAvgPrice ?? fillPrice;
    const newFilled = round(prevFilled + fillQty, 2);
    const newAvg = round((prevAvg * prevFilled + fillPrice * fillQty) / newFilled, 4);
    const fillNotional = fillQty * fillPrice;
    const fee = computeObservedFeeUsd(ord.sport, fillPrice, fillNotional, isMaker, this.config);

    ord.observedFilledShares = newFilled;
    ord.observedAvgPrice = newAvg;
    ord.observedFeeUsd = round(ord.observedFeeUsd + fee, 4);
    ord.observedMechanism = mechanism;
    if (ord.observedFirstFillAt === null) {
      ord.observedFirstFillAt = now;
    }

    this.ensureMarkoutTargets(ord, now);

    if (newFilled >= ord.shares - 0.01) {
      ord.observedStatus = 'FILLED';
      ord.observedFilledAt = now;
      ord.status = 'FILLED';
      if (ord.predictedFilledAt !== null) {
        ord.fillDelayMs = now - ord.predictedFilledAt;
      }
    } else {
      ord.observedStatus = 'PARTIAL';
      if (!wasCancelPending) {
        ord.status = 'PARTIAL';
      }
    }

    pushEvidence(ord, {
      ts,
      receivedAt: now,
      kind: 'OBSERVED_FILL',
      price: fillPrice,
      size: fillQty,
      detail: `${wasCancelPending ? 'SNIPED IN CANCEL · ' : ''}Observed ${fillQty.toFixed(1)} sh via ${mechanism.replace(/_/g, ' ')} @ ${(fillPrice * 100).toFixed(1)}¢ (fee $${fee.toFixed(3)})`,
    });
  }

  private ensureMarkoutTargets(ord: ShadowOrderRecord, anchorTs: number): void {
    if (ord.markouts.length > 0) return;
    ord.markouts = ([5, 15, 30] as const).map((h) => ({
      horizonSec: h,
      targetTs: anchorTs + h * 1000,
      sampledTs: null,
      midPrice: null,
      predictedCents: null,
      observedCents: null,
    }));
  }

  private sampleMarkoutsForOrder(ord: ShadowOrderRecord, currentMid: number, now: number): void {
    if (ord.markouts.length === 0) return;
    for (const mk of ord.markouts) {
      if (mk.sampledTs !== null) continue;
      if (now >= mk.targetTs) {
        mk.sampledTs = now;
        mk.midPrice = round(currentMid, 4);
        if (ord.predictedPrice !== null) {
          mk.predictedCents = round(
            (ord.action === 'BUY' ? currentMid - ord.predictedPrice : ord.predictedPrice - currentMid) * 100,
            2
          );
        }
        if (ord.observedAvgPrice !== null) {
          mk.observedCents = round(
            (ord.action === 'BUY' ? currentMid - ord.observedAvgPrice : ord.observedAvgPrice - currentMid) * 100,
            2
          );
        }
      }
    }
  }

  private isTerminal(ord: ShadowOrderRecord): boolean {
    return ord.status === 'FILLED' || ord.status === 'CANCELLED' || ord.status === 'EXPIRED';
  }

  private advanceTimers(ord: ShadowOrderRecord, market: SimMarket | undefined, now: number): boolean {
    let changed = false;

    // 1) Submission latency elapsed -> activate order on live book & snapshot real queue depth
    if (ord.status === 'PENDING_SUBMIT' && now >= ord.activeAt) {
      const book = market?.books[ord.outcomeIndex];
      ord.status = 'LIVE';
      changed = true;

      if (ord.orderType === 'MARKET_FOK' && book) {
        const walked = walkLiveBook(book, ord.action, ord.shares);
        if (walked.filledShares > 0) {
          this.applyObservedFill(ord, walked.filledShares, walked.avgPrice, 'TAKER_BOOK', market.bookTimestamp ?? now, now);
        } else {
          ord.status = 'CANCELLED';
          ord.observedStatus = 'CANCELLED';
        }
      } else if (book) {
        const depthAtPrice = getDepthAtPrice(book, ord.action, ord.limitPrice);
        const qAhead = round(depthAtPrice * (this.config.queuePositionPct / 100), 2);
        ord.queueAheadInitial = qAhead;
        ord.queueAheadRemaining = qAhead;
        ord.lastSeenDepthAtPrice = depthAtPrice;

        pushEvidence(ord, {
          ts: market.bookTimestamp ?? now,
          receivedAt: now,
          kind: 'ACTIVATED',
          price: ord.limitPrice,
          size: qAhead,
          detail: `Order active after ${now - ord.submittedAt}ms · ${qAhead.toFixed(1)} sh ahead in FIFO queue`,
        });

        // If book already crossed while in flight, observed model fills against live book now
        const isBuy = ord.action === 'BUY';
        const crossed = isBuy ? book.bestAsk < ord.limitPrice - 0.0001 : book.bestBid > ord.limitPrice + 0.0001;
        if (crossed) {
          const walked = walkLiveBook(book, ord.action, ord.shares);
          if (walked.filledShares > 0) {
            this.applyObservedFill(
              ord,
              walked.filledShares,
              isBuy ? Math.min(ord.limitPrice, walked.avgPrice) : Math.max(ord.limitPrice, walked.avgPrice),
              'BOOK_CROSS',
              market.bookTimestamp ?? now,
              now
            );
          }
        }
      }
    }

    // 2) Pending cancellation elapsed
    if (ord.status === 'PENDING_CANCEL' && ord.cancelAt !== null && now >= ord.cancelAt) {
      ord.status = 'CANCELLED';
      if (ord.predictedStatus === 'WAITING') ord.predictedStatus = 'CANCELLED';
      if (ord.observedStatus === 'WAITING') ord.observedStatus = 'CANCELLED';
      pushEvidence(ord, {
        ts: now,
        receivedAt: now,
        kind: 'CANCEL_DONE',
        price: ord.limitPrice,
        size: round(ord.shares - ord.observedFilledShares, 2),
        detail: `Cancel confirmed after ${ord.cancelRequestedAt ? now - ord.cancelRequestedAt : 0}ms delay`,
      });
      changed = true;
    }

    // 3) TTL expiration
    if (!this.isTerminal(ord) && now >= ord.expiresAt) {
      ord.status = 'EXPIRED';
      if (ord.predictedStatus === 'WAITING') ord.predictedStatus = 'EXPIRED';
      if (ord.observedStatus === 'WAITING') ord.observedStatus = 'EXPIRED';
      changed = true;
    }

    return changed;
  }

  public requestCancelOrder(orderId: string): ShadowOrderRecord | null {
    const ord = this.orders.find((o) => o.id === orderId);
    if (!ord || this.isTerminal(ord)) return null;
    const now = Date.now();
    const extra = isSportsMarket(ord.sport) ? this.config.sportsExtraDelayMs : 0;
    const delay = Math.max(0, this.config.cancelDelayMs + extra);

    if (delay <= 0) {
      ord.status = 'CANCELLED';
      if (ord.predictedStatus === 'WAITING') ord.predictedStatus = 'CANCELLED';
      if (ord.observedStatus === 'WAITING') ord.observedStatus = 'CANCELLED';
      ord.cancelRequestedAt = now;
      ord.cancelAt = now;
    } else {
      ord.status = 'PENDING_CANCEL';
      ord.cancelRequestedAt = now;
      ord.cancelAt = Math.max(ord.activeAt, now + delay);
    }
    pushEvidence(ord, {
      ts: now,
      receivedAt: now,
      kind: 'CANCEL_REQ',
      price: ord.limitPrice,
      size: round(ord.shares - ord.observedFilledShares, 2),
      detail: `Cancel requested (effective in ${delay}ms · vulnerable to sniping)`,
    });
    this.broadcast(true);
    return ord;
  }

  public tick(now = Date.now()): void {
    let changed = false;
    for (const ord of this.orders) {
      const mkt = this.markets.get(ord.marketId);
      const mid = mkt?.books[ord.outcomeIndex]?.mid ?? ord.latestMid;
      if (mid > 0) {
        const beforeSampled = ord.markouts.filter((m) => m.sampledTs !== null).length;
        this.sampleMarkoutsForOrder(ord, mid, now);
        const afterSampled = ord.markouts.filter((m) => m.sampledTs !== null).length;
        if (afterSampled !== beforeSampled) changed = true;
      }
      if (!this.isTerminal(ord) && this.advanceTimers(ord, mkt, now)) {
        changed = true;
      }
    }
    if (changed) {
      this.broadcast();
    }
  }

  public updateConfig(patch: Partial<ShadowPaperConfig>): ShadowPaperConfig {
    this.config = {
      ...this.config,
      ...patch,
      enabledSports: patch.enabledSports
        ? { ...this.config.enabledSports, ...patch.enabledSports }
        : this.config.enabledSports,
    };
    this.broadcast(true);
    return this.config;
  }

  public reset(): ShadowStateSnapshot {
    this.orders = [];
    this.lastOrderAtByMarket.clear();
    this.baselineMidByToken.clear();
    for (const m of this.markets.values()) {
      if (m.dataSource === 'gamma') continue;
      for (const side of [0, 1] as const) {
        const mid = m.books[side].mid;
        if (mid > 0 && mid < 1) {
          this.baselineMidByToken.set(`${m.id}:${side}`, mid);
        }
      }
    }
    this.startedAt = Date.now();
    this.lastEventAt = null;
    this.orderSeq = 0;
    this.broadcast(true);
    return this.getSnapshot();
  }

  public getSummary(): ShadowReconciliationSummary {
    const total = this.orders.length;
    const activeOrders = this.orders.filter((o) => !this.isTerminal(o)).length;
    const autoOrders = this.orders.filter((o) => o.origin === 'AUTO_STRATEGY').length;
    const manualOrders = this.orders.filter((o) => o.origin === 'MANUAL_PROBE').length;

    const predictedFilled = this.orders.filter((o) => o.predictedStatus === 'FILLED');
    const observedFilled = this.orders.filter((o) => o.observedStatus === 'FILLED');
    const observedPartial = this.orders.filter((o) => o.observedStatus === 'PARTIAL');
    const phantomFills = this.orders.filter(
      (o) => o.predictedStatus === 'FILLED' && o.observedFilledShares <= 0
    );
    const observedOnly = this.orders.filter(
      (o) => o.predictedStatus !== 'FILLED' && o.observedFilledShares > 0
    );
    const snipedCount = this.orders.filter((o) => o.snipedDuringCancel).length;

    const delays = this.orders
      .map((o) => o.fillDelayMs)
      .filter((d): d is number => d !== null && Number.isFinite(d));

    const queueSamples = this.orders
      .filter((o) => o.orderType === 'LIMIT_GTC' && o.queueAheadInitial > 0)
      .map((o) => o.queueAheadInitial);

    const avgHorizon = (h: 5 | 15 | 30): number | null => {
      const vals = this.orders
        .map((o) => o.markouts.find((m) => m.horizonSec === h)?.observedCents ?? o.markouts.find((m) => m.horizonSec === h)?.predictedCents ?? null)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      if (vals.length === 0) return null;
      return round(vals.reduce((s, x) => s + x, 0) / vals.length, 2);
    };

    let predictedFeesUsd = 0;
    let observedFeesUsd = 0;
    let predictedMarkPnlUsd = 0;
    let observedMarkPnlUsd = 0;
    let predictedNotionalUsd = 0;
    let observedNotionalUsd = 0;
    let totalTouchesWithoutFill = 0;

    for (const ord of this.orders) {
      predictedFeesUsd += ord.predictedFeeUsd;
      observedFeesUsd += ord.observedFeeUsd;

      const mkt = this.markets.get(ord.marketId);
      const curMid = mkt?.books[ord.outcomeIndex]?.mid ?? ord.latestMid;
      const dir = ord.action === 'BUY' ? 1 : -1;

      if (ord.predictedStatus === 'FILLED' && ord.predictedPrice !== null) {
        predictedNotionalUsd += ord.predictedFilledShares * ord.predictedPrice;
        predictedMarkPnlUsd += (curMid - ord.predictedPrice) * dir * ord.predictedFilledShares - ord.predictedFeeUsd;
      }
      if (ord.observedFilledShares > 0 && ord.observedAvgPrice !== null) {
        observedNotionalUsd += ord.observedFilledShares * ord.observedAvgPrice;
        observedMarkPnlUsd += (curMid - ord.observedAvgPrice) * dir * ord.observedFilledShares - ord.observedFeeUsd;
      }
      if (ord.observedFilledShares <= 0 && ord.touchCount > 0) {
        totalTouchesWithoutFill += ord.touchCount;
      }
    }

    return {
      totalOrders: total,
      activeOrders,
      autoOrders,
      manualOrders,
      predictedFilledCount: predictedFilled.length,
      observedFilledCount: observedFilled.length,
      observedPartialCount: observedPartial.length,
      phantomFillCount: phantomFills.length,
      observedOnlyCount: observedOnly.length,
      snipedDuringCancelCount: snipedCount,
      predictedFillRatePct: total > 0 ? round((predictedFilled.length / total) * 100, 1) : 0,
      observedFillRatePct: total > 0 ? round(((observedFilled.length + observedPartial.length) / total) * 100, 1) : 0,
      avgQueueAheadShares: queueSamples.length > 0 ? round(queueSamples.reduce((s, x) => s + x, 0) / queueSamples.length, 1) : 0,
      avgFillDelayMs: delays.length > 0 ? Math.round(delays.reduce((s, x) => s + x, 0) / delays.length) : null,
      avgMarkout5sCents: avgHorizon(5),
      avgMarkout15sCents: avgHorizon(15),
      avgMarkout30sCents: avgHorizon(30),
      predictedFeesUsd: round(predictedFeesUsd, 2),
      observedFeesUsd: round(observedFeesUsd, 2),
      predictedMarkPnlUsd: round(predictedMarkPnlUsd, 2),
      observedMarkPnlUsd: round(observedMarkPnlUsd, 2),
      realityGapUsd: round(observedMarkPnlUsd - predictedMarkPnlUsd, 2),
      predictedNotionalUsd: round(predictedNotionalUsd, 2),
      observedNotionalUsd: round(observedNotionalUsd, 2),
      totalTouchesWithoutFill,
      startedAt: this.startedAt,
      lastEventAt: this.lastEventAt,
    };
  }

  public getSnapshot(): ShadowStateSnapshot {
    return {
      config: {
        ...this.config,
        enabledSports: { ...this.config.enabledSports },
      },
      summary: this.getSummary(),
      orders: this.orders,
      trackedMarketsCount: this.markets.size,
    };
  }

  public exportCsv(): string {
    const esc = (v: unknown) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const headers = [
      'id',
      'origin',
      'submitted_iso',
      'market_id',
      'market_title',
      'sport',
      'outcome',
      'action',
      'order_type',
      'limit_price',
      'shares',
      'status',
      'predicted_status',
      'predicted_trigger',
      'predicted_price',
      'predicted_fee_usd',
      'observed_status',
      'observed_mechanism',
      'observed_filled_shares',
      'observed_avg_price',
      'observed_fee_usd',
      'fill_delay_ms',
      'queue_ahead_initial',
      'queue_ahead_remaining',
      'volume_burned_shares',
      'cancel_relief_shares',
      'trade_through_shares',
      'touch_count',
      'sniped_during_cancel',
      'markout_5s_cents',
      'markout_15s_cents',
      'markout_30s_cents',
    ];
    const rows = this.orders.map((o) =>
      [
        o.id,
        o.origin,
        new Date(o.submittedAt).toISOString(),
        o.marketId,
        o.marketTitle,
        o.sport,
        o.outcomeName,
        o.action,
        o.orderType,
        o.limitPrice,
        o.shares,
        o.status,
        o.predictedStatus,
        o.predictedTrigger,
        o.predictedPrice ?? '',
        o.predictedFeeUsd,
        o.observedStatus,
        o.observedMechanism,
        o.observedFilledShares,
        o.observedAvgPrice ?? '',
        o.observedFeeUsd,
        o.fillDelayMs ?? '',
        o.queueAheadInitial,
        o.queueAheadRemaining,
        o.volumeBurnedShares,
        o.cancelReliefShares,
        o.tradeThroughShares,
        o.touchCount,
        o.snipedDuringCancel,
        o.markouts.find((m) => m.horizonSec === 5)?.observedCents ?? '',
        o.markouts.find((m) => m.horizonSec === 15)?.observedCents ?? '',
        o.markouts.find((m) => m.horizonSec === 30)?.observedCents ?? '',
      ]
        .map(esc)
        .join(',')
    );
    return [headers.join(','), ...rows].join('\n');
  }
}
