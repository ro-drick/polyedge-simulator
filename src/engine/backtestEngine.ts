import type {
  BacktestConfig,
  BacktestEquityPoint,
  BacktestFillRecord,
  BacktestResult,
  BacktestTimelineEvent,
  BacktestTradeResult,
  BotConfig,
  OrderRole,
  OrderType,
  RecordedBookSample,
  RecordedTrade,
  SportType,
} from '../types/trading';

export const DEFAULT_BACKTEST_CONFIG: BacktestConfig = {
  orderLatencyMs: 250,
  cancelDelayMs: 400,
  sportsExtraDelayMs: 1200,
  queuePositionPct: 100,
  queueCancelReliefPct: 50,
  enforceMinOrderSize: true,
  enforceTickSize: true,
  cryptoPeakTakerFeePct: 1.56,
  sportsTakerFeePct: 0.5,
  macroTakerFeePct: 0.15,
  makerFeeBps: 0,
  slippageLevelsExtra: 1,
  markoutHorizonMs: 15000,
  requireTradeThroughForMaker: false,
};

export const NAIVE_BACKTEST_CONFIG: BacktestConfig = {
  orderLatencyMs: 0,
  cancelDelayMs: 0,
  sportsExtraDelayMs: 0,
  queuePositionPct: 0,
  queueCancelReliefPct: 100,
  enforceMinOrderSize: false,
  enforceTickSize: false,
  cryptoPeakTakerFeePct: 0.15,
  sportsTakerFeePct: 0.15,
  macroTakerFeePct: 0.15,
  makerFeeBps: 0,
  slippageLevelsExtra: 0,
  markoutHorizonMs: 15000,
  requireTradeThroughForMaker: false,
};

function round(val: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

export function roundToTick(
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

export function isSportsMarket(sport: SportType): boolean {
  return sport === 'NBA' || sport === 'Tennis' || sport === 'Esports' || sport === 'NFL' || sport === 'Football';
}

export function computeFeeUsd(
  sport: SportType,
  price: number,
  notionalUsd: number,
  isMaker: boolean,
  btConfig: BacktestConfig
): number {
  if (notionalUsd <= 0) return 0;
  if (isMaker) {
    return round(notionalUsd * (btConfig.makerFeeBps / 10000), 4);
  }
  const p = Math.max(0.01, Math.min(0.99, price));
  let rate = btConfig.macroTakerFeePct / 100;
  if (sport === 'Crypto') {
    // Dynamic Polymarket short-duration Crypto curve peaking at 50¢
    const curve = 4 * p * (1 - p);
    rate = (btConfig.cryptoPeakTakerFeePct / 100) * curve;
  } else if (isSportsMarket(sport)) {
    rate = btConfig.sportsTakerFeePct / 100;
  }
  return round(notionalUsd * rate, 4);
}

interface InternalBookState {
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
  bidDepthShares: number;
  askDepthShares: number;
  minOrderSize: number;
  tickSize: number;
  lastTs: number;
}

interface InternalOrder {
  id: string;
  posId: string;
  marketId: string;
  marketTitle: string;
  sport: SportType;
  sideIndex: 0 | 1;
  action: 'BUY' | 'SELL';
  orderType: OrderType;
  role: OrderRole;
  limitPrice: number;
  shares: number;
  filledShares: number;
  reservedUsd: number;
  status: 'PENDING_SUBMIT' | 'LIVE' | 'PENDING_CANCEL' | 'FILLED' | 'CANCELLED';
  submittedAt: number;
  activeAt: number;
  cancelRequestedAt: number | null;
  cancelAt: number | null;
  queueAheadAtPost: number;
  queueAheadShares: number;
  queueDepletedShares: number;
  lastSeenBookSizeAtPrice: number | null;
  snipedDuringCancel: boolean;
}

interface InternalPosition {
  id: string;
  marketId: string;
  marketTitle: string;
  sport: SportType;
  leg1Side: 0 | 1;
  leg2Side: 0 | 1;
  leg1Price: number;
  leg1Shares: number;
  leg1CostUsd: number;
  leg1FeesUsd: number;
  leg2Shares: number;
  leg2CostUsd: number;
  leg2FeesUsd: number;
  leg1OrderId: string;
  leg2OrderId: string | null;
  ocoSellOrderId: string | null;
  status: 'PENDING_ENTRY' | 'OPEN' | 'CLOSED';
  partialEntry: boolean;
  snipedDuringCancel: boolean;
  queueWaitShares: number;
  openedAt: number;
  updateCount: number;
  fillMarkouts: number[];
}

function formatTsLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function executeBacktestRun(
  events: BacktestTimelineEvent[],
  botConfig: BotConfig,
  btConfig: BacktestConfig
): Omit<BacktestResult, 'naiveComparison'> {
  const sorted = [...events].sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    return a.kind === 'book' ? -1 : 1;
  });

  let cash = botConfig.initialBankroll;
  let reserved = 0;
  let ordSeq = 0;
  let posSeq = 0;
  let fillSeq = 0;

  const nextId = (p: string) => {
    if (p === 'ord') return `bt_o_${++ordSeq}`;
    if (p === 'pos') return `bt_p_${++posSeq}`;
    return `bt_f_${++fillSeq}`;
  };

  const booksByMarket = new Map<string, [InternalBookState | null, InternalBookState | null]>();
  const refMidByMarket = new Map<string, [number, number]>();
  const prevMidByMarket = new Map<string, [number, number]>();
  const midSeriesByToken = new Map<string, Array<{ ts: number; mid: number }>>();

  const orders: InternalOrder[] = [];
  const positions: InternalPosition[] = [];
  const fills: BacktestFillRecord[] = [];
  const trades: BacktestTradeResult[] = [];
  const equityCurve: BacktestEquityPoint[] = [];

  let peakEq = botConfig.initialBankroll;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;
  let lastCurveTs = 0;

  // Diagnostics
  let bookEvents = 0;
  let tradeEvents = 0;
  let ordersSubmitted = 0;
  let makerQueueFills = 0;
  let tradeThroughFills = 0;
  let bookCrossFills = 0;
  let takerFills = 0;
  let partialFills = 0;
  let snipedDuringCancel = 0;
  let rejectedMinOrderSize = 0;
  let rejectedTickOrSpread = 0;
  let rejectedInsufficientCash = 0;
  let rejectedInsufficientDepth = 0;
  let subMinDustPositions = 0;
  let totalTakerFeesUsd = 0;
  let totalMakerFeesUsd = 0;

  const getBook = (marketId: string, side: 0 | 1): InternalBookState | null => {
    const pair = booksByMarket.get(marketId);
    return pair ? pair[side] : null;
  };

  const getOppositeMid = (marketId: string, side: 0 | 1): number | null => {
    const opp = getBook(marketId, side === 0 ? 1 : 0);
    if (opp) return opp.mid;
    const same = getBook(marketId, side);
    return same ? round(1 - same.mid, 4) : null;
  };

  const getCurrentEquity = (): number => {
    let holdings = 0;
    for (const pos of positions) {
      if (pos.status !== 'OPEN') continue;
      const b1 = getBook(pos.marketId, pos.leg1Side);
      const b2 = getBook(pos.marketId, pos.leg2Side);
      const mark1 = b1 ? b1.bestBid : pos.leg1Price;
      const mark2 = b2 ? b2.bestBid : (pos.leg2Shares > 0 ? pos.leg2CostUsd / pos.leg2Shares : 0);
      holdings += pos.leg1Shares * mark1 + pos.leg2Shares * mark2;
    }
    return round(cash + reserved + holdings, 2);
  };

  const trackEquity = (ts: number, force = false) => {
    const eq = getCurrentEquity();
    if (eq > peakEq) peakEq = eq;
    const dd = Math.max(0, peakEq - eq);
    if (dd > maxDrawdownUsd) maxDrawdownUsd = dd;
    const ddPct = peakEq > 0 ? (dd / peakEq) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;
    if (force || ts - lastCurveTs >= 2000) {
      equityCurve.push({ ts, label: formatTsLabel(ts), equity: eq });
      lastCurveTs = ts;
    }
  };

  const requestCancel = (ord: InternalOrder | undefined, ts: number) => {
    if (!ord) return;
    if (ord.status === 'FILLED' || ord.status === 'CANCELLED' || ord.status === 'PENDING_CANCEL') return;
    const extra = isSportsMarket(ord.sport) ? btConfig.sportsExtraDelayMs : 0;
    const delay = btConfig.cancelDelayMs + extra;
    if (ord.status === 'PENDING_SUBMIT' && ts < ord.activeAt) {
      // Never reached matching engine if cancel arrives before activation? Still model delay cleanly
      ord.cancelRequestedAt = ts;
      ord.cancelAt = Math.max(ord.activeAt, ts + delay);
      ord.status = 'PENDING_CANCEL';
      return;
    }
    if (delay <= 0) {
      cash = round(cash + ord.reservedUsd, 2);
      reserved = round(Math.max(0, reserved - ord.reservedUsd), 2);
      ord.reservedUsd = 0;
      ord.status = 'CANCELLED';
      return;
    }
    ord.cancelRequestedAt = ts;
    ord.cancelAt = ts + delay;
    ord.status = 'PENDING_CANCEL';
  };

  const processOrderTimers = (ts: number) => {
    for (const ord of orders) {
      if (ord.status === 'PENDING_SUBMIT' && ts >= ord.activeAt) {
        ord.status = 'LIVE';
        const book = getBook(ord.marketId, ord.sideIndex);
        if (book) {
          const atPrice =
            ord.action === 'BUY'
              ? Math.abs(book.bestBid - ord.limitPrice) <= 0.0005
                ? book.bestBidSize
                : book.bidDepthShares * 0.2
              : Math.abs(book.bestAsk - ord.limitPrice) <= 0.0005
                ? book.bestAskSize
                : book.askDepthShares * 0.2;
          const qAhead = round(Math.max(0, atPrice * (btConfig.queuePositionPct / 100)), 2);
          ord.queueAheadAtPost = qAhead;
          ord.queueAheadShares = qAhead;
          ord.lastSeenBookSizeAtPrice = atPrice;
        }
      }
      if (ord.status === 'PENDING_CANCEL' && ord.cancelAt !== null && ts >= ord.cancelAt) {
        cash = round(cash + ord.reservedUsd, 2);
        reserved = round(Math.max(0, reserved - ord.reservedUsd), 2);
        ord.reservedUsd = 0;
        ord.status = 'CANCELLED';

        // If pending Leg 1 entry filled partially before cancel completed, keep partial dust position open
        const pos = positions.find((p) => p.leg1OrderId === ord.id);
        if (pos && pos.status === 'PENDING_ENTRY') {
          if (pos.leg1Shares > 0) {
            pos.status = 'OPEN';
            pos.partialEntry = true;
            const book = getBook(pos.marketId, pos.leg1Side);
            if (book && pos.leg1Shares < book.minOrderSize) {
              subMinDustPositions += 1;
            }
            postExitOrders(pos, ts);
          } else {
            pos.status = 'CLOSED';
          }
        }
      }
    }
  };

  const postExitOrders = (pos: InternalPosition, ts: number) => {
    const b1 = getBook(pos.marketId, pos.leg1Side);
    const tick = b1?.tickSize ?? 0.01;
    const extra = isSportsMarket(pos.sport) ? btConfig.sportsExtraDelayMs : 0;
    const latency = btConfig.orderLatencyMs + extra;

    // Hedge BUY on Leg 2
    const rawHedge = botConfig.targetCombinedCost - pos.leg1Price;
    const hedgePrice = btConfig.enforceTickSize
      ? roundToTick(rawHedge, tick, 'floor')
      : round(Math.max(0.01, Math.min(0.99, rawHedge)), 4);
    const hedgeCostEst = round(pos.leg1Shares * hedgePrice, 2);

    if (hedgeCostEst <= cash && hedgePrice > 0.01) {
      cash = round(cash - hedgeCostEst, 2);
      reserved = round(reserved + hedgeCostEst, 2);
      const hid = nextId('ord');
      pos.leg2OrderId = hid;
      ordersSubmitted += 1;
      orders.push({
        id: hid,
        posId: pos.id,
        marketId: pos.marketId,
        marketTitle: pos.marketTitle,
        sport: pos.sport,
        sideIndex: pos.leg2Side,
        action: 'BUY',
        orderType: 'LIMIT_GTC',
        role: 'LEG_2_HEDGE',
        limitPrice: hedgePrice,
        shares: pos.leg1Shares,
        filledShares: 0,
        reservedUsd: hedgeCostEst,
        status: latency <= 0 ? 'LIVE' : 'PENDING_SUBMIT',
        submittedAt: ts,
        activeAt: ts + latency,
        cancelRequestedAt: null,
        cancelAt: null,
        queueAheadAtPost: 0,
        queueAheadShares: 0,
        queueDepletedShares: 0,
        lastSeenBookSizeAtPrice: null,
        snipedDuringCancel: false,
      });
    }

    // OCO Scalp SELL on Leg 1
    if (botConfig.ocoExitEnabled) {
      const needed = Math.max(tick, 1 - botConfig.targetCombinedCost);
      const rawScalp = pos.leg1Price + needed;
      const scalpPrice = btConfig.enforceTickSize
        ? roundToTick(rawScalp, tick, 'ceil')
        : round(Math.max(0.01, Math.min(0.99, rawScalp)), 4);
      const oid = nextId('ord');
      pos.ocoSellOrderId = oid;
      ordersSubmitted += 1;
      orders.push({
        id: oid,
        posId: pos.id,
        marketId: pos.marketId,
        marketTitle: pos.marketTitle,
        sport: pos.sport,
        sideIndex: pos.leg1Side,
        action: 'SELL',
        orderType: 'LIMIT_GTC',
        role: 'OCO_SCALP_SELL',
        limitPrice: scalpPrice,
        shares: pos.leg1Shares,
        filledShares: 0,
        reservedUsd: 0,
        status: latency <= 0 ? 'LIVE' : 'PENDING_SUBMIT',
        submittedAt: ts,
        activeAt: ts + latency,
        cancelRequestedAt: null,
        cancelAt: null,
        queueAheadAtPost: 0,
        queueAheadShares: 0,
        queueDepletedShares: 0,
        lastSeenBookSizeAtPrice: null,
        snipedDuringCancel: false,
      });
    }
  };

  const closePositionRecord = (
    pos: InternalPosition,
    ts: number,
    outcome: BacktestTradeResult['outcome'],
    proceedsUsd: number,
    exitFeesUsd: number,
    exitPrice: number | null
  ) => {
    pos.status = 'CLOSED';
    const totalCost = pos.leg1CostUsd + pos.leg2CostUsd;
    const totalFees = round(pos.leg1FeesUsd + pos.leg2FeesUsd + exitFeesUsd, 4);
    const grossPnl = round(proceedsUsd - totalCost, 4);
    const netPnl = round(grossPnl - totalFees, 4);
    const avg2 = pos.leg2Shares > 0 ? pos.leg2CostUsd / pos.leg2Shares : null;
    const b1 = getBook(pos.marketId, pos.leg1Side);
    const isDust = Boolean(b1 && pos.leg1Shares < b1.minOrderSize && pos.partialEntry);

    trades.push({
      id: pos.id,
      marketId: pos.marketId,
      marketTitle: pos.marketTitle,
      sport: pos.sport,
      sideIndex: pos.leg1Side,
      entryPrice: round(pos.leg1Price, 4),
      exitPrice: exitPrice !== null ? round(exitPrice, 4) : null,
      sharesEntered: round(pos.leg1Shares, 2),
      sharesHedged: round(pos.leg2Shares, 2),
      partialEntry: pos.partialEntry,
      subMinDust: isDust,
      snipedDuringCancel: pos.snipedDuringCancel,
      combinedCost: avg2 !== null ? round(pos.leg1Price + avg2, 4) : null,
      grossPnlUsd: round(grossPnl, 2),
      feesUsd: round(totalFees, 2),
      netPnlUsd: round(netPnl, 2),
      queueWaitShares: round(pos.queueWaitShares, 1),
      markoutCentsPerShare:
        pos.fillMarkouts.length > 0
          ? round(pos.fillMarkouts.reduce((s, x) => s + x, 0) / pos.fillMarkouts.length, 2)
          : null,
      openedAt: pos.openedAt,
      closedAt: ts,
      holdSeconds: round(Math.max(0, (ts - pos.openedAt) / 1000), 1),
      outcome,
    });
  };

  const applyMakerFill = (
    ord: InternalOrder,
    qty: number,
    ts: number,
    mechanism: 'QUEUE_FIFO' | 'TRADE_THROUGH' | 'BOOK_CROSS'
  ) => {
    const remaining = round(ord.shares - ord.filledShares, 2);
    const fillQty = round(Math.min(remaining, qty), 2);
    if (fillQty <= 0) return;

    const wasCancelPending = ord.status === 'PENDING_CANCEL';
    if (wasCancelPending) {
      ord.snipedDuringCancel = true;
      snipedDuringCancel += 1;
    }

    const notional = round(fillQty * ord.limitPrice, 4);
    const fee = computeFeeUsd(ord.sport, ord.limitPrice, notional, true, btConfig);
    totalMakerFeesUsd = round(totalMakerFeesUsd + fee, 4);

    if (mechanism === 'QUEUE_FIFO') makerQueueFills += 1;
    else if (mechanism === 'TRADE_THROUGH') tradeThroughFills += 1;
    else bookCrossFills += 1;

    const isPartial = fillQty < remaining - 0.01;
    if (isPartial) partialFills += 1;

    ord.filledShares = round(ord.filledShares + fillQty, 2);
    if (ord.filledShares >= ord.shares - 0.01) {
      ord.status = 'FILLED';
      if (ord.reservedUsd > 0) {
        // Release any unspent reserve
        const release = ord.reservedUsd;
        cash = round(cash + release, 2);
        reserved = round(Math.max(0, reserved - release), 2);
        ord.reservedUsd = 0;
        // Deduct exact fill cost
        cash = round(cash - notional - fee, 2);
      }
    } else if (ord.action === 'BUY' && ord.reservedUsd > 0) {
      const partReserve = Math.min(ord.reservedUsd, notional);
      ord.reservedUsd = round(ord.reservedUsd - partReserve, 2);
      reserved = round(Math.max(0, reserved - partReserve), 2);
      cash = round(cash - fee, 2);
    }

    const book = getBook(ord.marketId, ord.sideIndex);
    const midAtFill = book?.mid ?? ord.limitPrice;
    const fillRec: BacktestFillRecord = {
      id: nextId('fill'),
      orderId: ord.id,
      ts,
      marketId: ord.marketId,
      marketTitle: ord.marketTitle,
      sport: ord.sport,
      sideIndex: ord.sideIndex,
      action: ord.action,
      role: ord.role,
      orderType: ord.orderType,
      price: ord.limitPrice,
      shares: fillQty,
      notionalUsd: round(notional, 2),
      feeUsd: fee,
      fillMechanism: mechanism,
      queueAheadAtPost: ord.queueAheadAtPost,
      queueDepletedShares: ord.queueDepletedShares,
      isPartial,
      snipedDuringCancel: wasCancelPending,
      slippageCents: 0,
      midAtFill,
      markoutPrice: null,
      markoutCentsPerShare: null,
      markoutUsd: null,
    };
    fills.push(fillRec);

    const pos = positions.find((p) => p.id === ord.posId);
    if (!pos) return;
    if (wasCancelPending) pos.snipedDuringCancel = true;
    pos.queueWaitShares = Math.max(pos.queueWaitShares, ord.queueAheadAtPost);

    if (ord.role === 'LEG_1_ENTRY') {
      const prevShares = pos.leg1Shares;
      const newShares = round(prevShares + fillQty, 2);
      pos.leg1Price = round((pos.leg1Price * prevShares + ord.limitPrice * fillQty) / newShares, 4);
      pos.leg1Shares = newShares;
      pos.leg1CostUsd = round(pos.leg1CostUsd + notional, 4);
      pos.leg1FeesUsd = round(pos.leg1FeesUsd + fee, 4);
      if (isPartial) pos.partialEntry = true;

      if (ord.status === 'FILLED' && pos.status === 'PENDING_ENTRY') {
        pos.status = 'OPEN';
        postExitOrders(pos, ts);
      }
      return;
    }

    if (ord.role === 'OCO_SCALP_SELL' && pos.status === 'OPEN') {
      const hOrd = orders.find((o) => o.id === pos.leg2OrderId);
      requestCancel(hOrd, ts);
      const proceeds = notional;
      cash = round(cash + proceeds - fee, 2);
      if (ord.status === 'FILLED') {
        closePositionRecord(pos, ts, 'SCALPED_OUT', proceeds, fee, ord.limitPrice);
      }
      return;
    }

    if (ord.role === 'LEG_2_HEDGE' && pos.status === 'OPEN') {
      pos.leg2Shares = round(pos.leg2Shares + fillQty, 2);
      pos.leg2CostUsd = round(pos.leg2CostUsd + notional, 4);
      pos.leg2FeesUsd = round(pos.leg2FeesUsd + fee, 4);

      if (pos.leg2Shares >= pos.leg1Shares - 0.01) {
        const ocoOrd = orders.find((o) => o.id === pos.ocoSellOrderId);
        requestCancel(ocoOrd, ts);
        const mergePayout = round(Math.min(pos.leg1Shares, pos.leg2Shares) * 1.0, 2);
        cash = round(cash + mergePayout, 2);
        closePositionRecord(pos, ts, 'MERGED_INSTANT', mergePayout, 0, pos.leg2CostUsd / pos.leg2Shares);
      }
    }
  };

  const executeTakerExit = (
    pos: InternalPosition,
    book: InternalBookState,
    ts: number,
    isTimeStop: boolean
  ) => {
    const oco = orders.find((o) => o.id === pos.ocoSellOrderId);
    const hOrd = orders.find((o) => o.id === pos.leg2OrderId);
    requestCancel(oco, ts);
    requestCancel(hOrd, ts);

    const tick = book.tickSize || 0.01;
    const slipPenalty = btConfig.slippageLevelsExtra * tick;
    const exitPrice = round(Math.max(0.01, book.bestBid - slipPenalty), 4);
    const avail = book.bestBidSize > 0 ? Math.min(pos.leg1Shares, Math.max(pos.leg1Shares, book.bidDepthShares)) : pos.leg1Shares;

    if (avail <= 0) {
      rejectedInsufficientDepth += 1;
      return;
    }

    const fillQty = round(Math.min(pos.leg1Shares, avail), 2);
    const notional = round(fillQty * exitPrice, 4);
    const fee = computeFeeUsd(pos.sport, exitPrice, notional, false, btConfig);
    totalTakerFeesUsd = round(totalTakerFeesUsd + fee, 4);
    takerFills += 1;
    cash = round(cash + notional - fee, 2);

    fills.push({
      id: nextId('fill'),
      orderId: nextId('ord'),
      ts,
      marketId: pos.marketId,
      marketTitle: pos.marketTitle,
      sport: pos.sport,
      sideIndex: pos.leg1Side,
      action: 'SELL',
      role: isTimeStop ? 'TIME_STOP_EXIT' : 'STOP_LOSS_EXIT',
      orderType: 'MARKET_FOK',
      price: exitPrice,
      shares: fillQty,
      notionalUsd: round(notional, 2),
      feeUsd: fee,
      fillMechanism: 'TAKER_BOOK',
      queueAheadAtPost: 0,
      queueDepletedShares: 0,
      isPartial: fillQty < pos.leg1Shares - 0.01,
      snipedDuringCancel: false,
      slippageCents: round((book.bestBid - exitPrice) * 100, 2),
      midAtFill: book.mid,
      markoutPrice: null,
      markoutCentsPerShare: null,
      markoutUsd: null,
    });

    closePositionRecord(
      pos,
      ts,
      isTimeStop ? 'TIME_STOPPED' : 'STOPPED_OUT',
      notional,
      fee,
      exitPrice
    );
  };

  // --- Main Chronological Event Replay Loop ---
  for (const evt of sorted) {
    processOrderTimers(evt.ts);

    if (evt.kind === 'book') {
      bookEvents += 1;
      const s = evt.data;
      const prevPair = booksByMarket.get(s.marketId) ?? [null, null];
      const prevBook = prevPair[s.outcomeIndex];
      const nextBook: InternalBookState = {
        marketId: s.marketId,
        conditionId: s.conditionId,
        marketTitle: s.marketTitle,
        sport: s.sport,
        tokenId: s.tokenId,
        outcomeIndex: s.outcomeIndex,
        bestBid: s.bestBid,
        bestAsk: s.bestAsk,
        bestBidSize: s.bestBidSize,
        bestAskSize: s.bestAskSize,
        mid: s.mid,
        spread: s.spread,
        bidDepthShares: s.bidDepthShares,
        askDepthShares: s.askDepthShares,
        minOrderSize: s.minOrderSize || 5,
        tickSize: s.tickSize || 0.01,
        lastTs: s.timestamp,
      };
      const updatedPair: [InternalBookState | null, InternalBookState | null] = [
        prevPair[0],
        prevPair[1],
      ];
      updatedPair[s.outcomeIndex] = nextBook;
      booksByMarket.set(s.marketId, updatedPair);

      // Record mid history for adverse-selection markout
      let series = midSeriesByToken.get(`${s.marketId}:${s.outcomeIndex}`);
      if (!series) {
        series = [];
        midSeriesByToken.set(`${s.marketId}:${s.outcomeIndex}`, series);
      }
      series.push({ ts: s.timestamp, mid: s.mid });

      // Track initial observed mid as drift baseline & previous mid for stabilization
      if (!refMidByMarket.has(s.marketId)) {
        const oppM = getOppositeMid(s.marketId, s.outcomeIndex) ?? round(1 - s.mid, 4);
        refMidByMarket.set(
          s.marketId,
          s.outcomeIndex === 0 ? [s.mid, oppM] : [oppM, s.mid]
        );
      }
      const prevMids = prevMidByMarket.get(s.marketId);
      const curPairMids: [number, number] = prevMids ? [prevMids[0], prevMids[1]] : [s.mid, round(1 - s.mid, 4)];
      curPairMids[s.outcomeIndex] = s.mid;
      prevMidByMarket.set(s.marketId, curPairMids);

      // Update queue relief & check crosses for live / pending-cancel orders on this token
      for (const ord of orders) {
        if (ord.status !== 'LIVE' && ord.status !== 'PENDING_CANCEL') continue;
        if (ord.marketId !== s.marketId || ord.sideIndex !== s.outcomeIndex) continue;

        // Conservative queue relief if resting size at price shrunk
        if (ord.action === 'BUY' && Math.abs(s.bestBid - ord.limitPrice) <= 0.0005) {
          if (ord.lastSeenBookSizeAtPrice !== null && s.bestBidSize < ord.lastSeenBookSizeAtPrice) {
            const shrunk = ord.lastSeenBookSizeAtPrice - s.bestBidSize;
            const relieved = round(shrunk * (btConfig.queueCancelReliefPct / 100), 2);
            ord.queueAheadShares = round(Math.max(0, ord.queueAheadShares - relieved), 2);
            ord.queueDepletedShares = round(ord.queueDepletedShares + relieved, 2);
          }
          ord.lastSeenBookSizeAtPrice = s.bestBidSize;
        } else if (ord.action === 'SELL' && Math.abs(s.bestAsk - ord.limitPrice) <= 0.0005) {
          if (ord.lastSeenBookSizeAtPrice !== null && s.bestAskSize < ord.lastSeenBookSizeAtPrice) {
            const shrunk = ord.lastSeenBookSizeAtPrice - s.bestAskSize;
            const relieved = round(shrunk * (btConfig.queueCancelReliefPct / 100), 2);
            ord.queueAheadShares = round(Math.max(0, ord.queueAheadShares - relieved), 2);
            ord.queueDepletedShares = round(ord.queueDepletedShares + relieved, 2);
          }
          ord.lastSeenBookSizeAtPrice = s.bestAskSize;
        }

        // Strict book cross fill check (if allowed without requiring explicit trade-through)
        if (!btConfig.requireTradeThroughForMaker) {
          if (ord.action === 'BUY' && s.bestAsk < ord.limitPrice) {
            applyMakerFill(ord, ord.shares - ord.filledShares, evt.ts, 'BOOK_CROSS');
          } else if (ord.action === 'SELL' && s.bestBid > ord.limitPrice) {
            applyMakerFill(ord, ord.shares - ord.filledShares, evt.ts, 'BOOK_CROSS');
          }
        }
      }

      // Check stops & breakeven tighten on open positions in this market
      for (const pos of positions) {
        if (pos.marketId !== s.marketId) continue;
        if (pos.status === 'PENDING_ENTRY' || pos.status === 'OPEN') {
          pos.updateCount += 1;
        }
        if (pos.status !== 'OPEN') continue;

        const b1 = getBook(pos.marketId, pos.leg1Side);
        const b2 = getBook(pos.marketId, pos.leg2Side);
        if (!b1 || !b2) continue;

        const impliedCombined = pos.leg1Price + b2.bestAsk;
        if (pos.updateCount >= 2 && impliedCombined >= botConfig.stopLossCombined) {
          executeTakerExit(pos, b1, evt.ts, false);
          continue;
        }
        if (pos.updateCount >= botConfig.maxHoldTicks + 4) {
          executeTakerExit(pos, b1, evt.ts, true);
          continue;
        }
      }

      // Check entry signal on this book update
      const activeCount = positions.filter((p) => p.status === 'PENDING_ENTRY' || p.status === 'OPEN').length;
      const alreadyInMarket = positions.some(
        (p) => p.marketId === s.marketId && (p.status === 'PENDING_ENTRY' || p.status === 'OPEN')
      );
      if (activeCount < botConfig.maxOpenUnhedged && !alreadyInMarket && botConfig.enabledSports[s.sport]) {
        if (s.spread > botConfig.maxSpread) {
          rejectedTickOrSpread += 1;
        } else {
          const refMids = refMidByMarket.get(s.marketId);
          const refProb = refMids ? refMids[s.outcomeIndex] : s.mid;
          const entryRef = botConfig.makerEntryOnly ? s.bestBid : s.bestAsk;
          const dip = refProb - entryRef;
          const prevMidVal = prevBook ? prevBook.mid : s.mid;
          const stabilized = s.sport === 'Crypto' || s.mid >= prevMidVal;

          if (
            dip >= botConfig.minDipThreshold &&
            stabilized &&
            entryRef >= botConfig.minEntryProb &&
            entryRef <= botConfig.maxEntryProb
          ) {
            const limitPrice = btConfig.enforceTickSize
              ? roundToTick(entryRef, s.tickSize || 0.01, botConfig.makerEntryOnly ? 'floor' : 'ceil')
              : round(entryRef, 4);

            const curEq = Math.max(5, getCurrentEquity());
            const targetUsd = Math.min(cash * 0.45, curEq * botConfig.stakePctPerLeg);
            const maxRiskUsd = Math.max(0.6, curEq * 0.045);
            const riskPerShare = Math.max(0.1, botConfig.stopLossCombined - 1.0);
            const shares = round(Math.min(targetUsd / limitPrice, maxRiskUsd / riskPerShare), 1);

            if (btConfig.enforceMinOrderSize && shares < (s.minOrderSize || 5)) {
              rejectedMinOrderSize += 1;
            } else if (shares <= 0) {
              rejectedInsufficientCash += 1;
            } else {
              const needed = round(shares * limitPrice, 2);
              const totalEstNeed = round(shares * botConfig.targetCombinedCost, 2);
              if (totalEstNeed > cash || needed > cash) {
                rejectedInsufficientCash += 1;
              } else {
                const posId = nextId('pos');
                const ordId = nextId('ord');
                ordersSubmitted += 1;

                if (botConfig.makerEntryOnly) {
                  cash = round(cash - needed, 2);
                  reserved = round(reserved + needed, 2);
                  const extra = isSportsMarket(s.sport) ? btConfig.sportsExtraDelayMs : 0;
                  const delay = btConfig.orderLatencyMs + extra;

                  positions.push({
                    id: posId,
                    marketId: s.marketId,
                    marketTitle: s.marketTitle,
                    sport: s.sport,
                    leg1Side: s.outcomeIndex,
                    leg2Side: s.outcomeIndex === 0 ? 1 : 0,
                    leg1Price: limitPrice,
                    leg1Shares: 0,
                    leg1CostUsd: 0,
                    leg1FeesUsd: 0,
                    leg2Shares: 0,
                    leg2CostUsd: 0,
                    leg2FeesUsd: 0,
                    leg1OrderId: ordId,
                    leg2OrderId: null,
                    ocoSellOrderId: null,
                    status: 'PENDING_ENTRY',
                    partialEntry: false,
                    snipedDuringCancel: false,
                    queueWaitShares: 0,
                    openedAt: evt.ts,
                    updateCount: 0,
                    fillMarkouts: [],
                  });

                  orders.push({
                    id: ordId,
                    posId,
                    marketId: s.marketId,
                    marketTitle: s.marketTitle,
                    sport: s.sport,
                    sideIndex: s.outcomeIndex,
                    action: 'BUY',
                    orderType: 'LIMIT_GTC',
                    role: 'LEG_1_ENTRY',
                    limitPrice,
                    shares,
                    filledShares: 0,
                    reservedUsd: needed,
                    status: delay <= 0 ? 'LIVE' : 'PENDING_SUBMIT',
                    submittedAt: evt.ts,
                    activeAt: evt.ts + delay,
                    cancelRequestedAt: null,
                    cancelAt: null,
                    queueAheadAtPost: delay <= 0 ? round(s.bestBidSize * (btConfig.queuePositionPct / 100), 2) : 0,
                    queueAheadShares: delay <= 0 ? round(s.bestBidSize * (btConfig.queuePositionPct / 100), 2) : 0,
                    queueDepletedShares: 0,
                    lastSeenBookSizeAtPrice: s.bestBidSize,
                    snipedDuringCancel: false,
                  });
                } else {
                  // Immediate taker entry
                  const avail = s.bestAskSize > 0 ? Math.min(shares, Math.max(shares, s.askDepthShares)) : shares;
                  if (avail <= 0) {
                    rejectedInsufficientDepth += 1;
                  } else {
                    const fillQty = round(Math.min(shares, avail), 2);
                    const notional = round(fillQty * limitPrice, 4);
                    const fee = computeFeeUsd(s.sport, limitPrice, notional, false, btConfig);
                    totalTakerFeesUsd = round(totalTakerFeesUsd + fee, 4);
                    takerFills += 1;
                    cash = round(cash - notional - fee, 2);

                    const newPos: InternalPosition = {
                      id: posId,
                      marketId: s.marketId,
                      marketTitle: s.marketTitle,
                      sport: s.sport,
                      leg1Side: s.outcomeIndex,
                      leg2Side: s.outcomeIndex === 0 ? 1 : 0,
                      leg1Price: limitPrice,
                      leg1Shares: fillQty,
                      leg1CostUsd: notional,
                      leg1FeesUsd: fee,
                      leg2Shares: 0,
                      leg2CostUsd: 0,
                      leg2FeesUsd: 0,
                      leg1OrderId: ordId,
                      leg2OrderId: null,
                      ocoSellOrderId: null,
                      status: 'OPEN',
                      partialEntry: fillQty < shares - 0.01,
                      snipedDuringCancel: false,
                      queueWaitShares: 0,
                      openedAt: evt.ts,
                      updateCount: 0,
                      fillMarkouts: [],
                    };
                    positions.push(newPos);
                    fills.push({
                      id: nextId('fill'),
                      orderId: ordId,
                      ts: evt.ts,
                      marketId: s.marketId,
                      marketTitle: s.marketTitle,
                      sport: s.sport,
                      sideIndex: s.outcomeIndex,
                      action: 'BUY',
                      role: 'LEG_1_ENTRY',
                      orderType: 'MARKET_FOK',
                      price: limitPrice,
                      shares: fillQty,
                      notionalUsd: round(notional, 2),
                      feeUsd: fee,
                      fillMechanism: 'TAKER_BOOK',
                      queueAheadAtPost: 0,
                      queueDepletedShares: 0,
                      isPartial: newPos.partialEntry,
                      snipedDuringCancel: false,
                      slippageCents: round((limitPrice - s.mid) * 100, 2),
                      midAtFill: s.mid,
                      markoutPrice: null,
                      markoutCentsPerShare: null,
                      markoutUsd: null,
                    });
                    postExitOrders(newPos, evt.ts);
                  }
                }
              }
            }
          }
        }
      }

      trackEquity(evt.ts);
    } else {
      // Genuine historical trade print
      tradeEvents += 1;
      const tr = evt.data;
      let series = midSeriesByToken.get(`${tr.marketId}:${tr.outcomeIndex}`);
      if (!series) {
        series = [];
        midSeriesByToken.set(`${tr.marketId}:${tr.outcomeIndex}`, series);
      }
      series.push({ ts: tr.timestamp, mid: tr.price });

      // Feed real trade volume into FIFO queues for resting orders on this market+side
      for (const ord of orders) {
        if (ord.status !== 'LIVE' && ord.status !== 'PENDING_CANCEL') continue;
        if (ord.marketId !== tr.marketId || ord.sideIndex !== tr.outcomeIndex) continue;

        const matchingSellIntoBid = ord.action === 'BUY' && tr.side === 'SELL';
        const matchingBuyIntoAsk = ord.action === 'SELL' && tr.side === 'BUY';
        if (!matchingSellIntoBid && !matchingBuyIntoAsk) continue;

        const strictThrough =
          (matchingSellIntoBid && tr.price < ord.limitPrice - 0.0001) ||
          (matchingBuyIntoAsk && tr.price > ord.limitPrice + 0.0001);
        const atLevel = Math.abs(tr.price - ord.limitPrice) <= 0.0005;

        if (strictThrough) {
          applyMakerFill(ord, tr.size, evt.ts, 'TRADE_THROUGH');
        } else if (atLevel && !btConfig.requireTradeThroughForMaker) {
          if (ord.queueAheadShares > 0) {
            const consumed = Math.min(ord.queueAheadShares, tr.size);
            ord.queueAheadShares = round(ord.queueAheadShares - consumed, 2);
            ord.queueDepletedShares = round(ord.queueDepletedShares + consumed, 2);
            const leftover = round(tr.size - consumed, 2);
            if (leftover > 0) {
              applyMakerFill(ord, leftover, evt.ts, 'QUEUE_FIFO');
            }
          } else {
            applyMakerFill(ord, tr.size, evt.ts, 'QUEUE_FIFO');
          }
        }
      }
    }
  }

  // Mark-to-market any remaining open positions at end of replay
  const endTs = sorted.length > 0 ? sorted[sorted.length - 1].ts : Date.now();
  for (const pos of positions) {
    if (pos.status !== 'OPEN') continue;
    const b1 = getBook(pos.marketId, pos.leg1Side);
    const b2 = getBook(pos.marketId, pos.leg2Side);
    const val = pos.leg1Shares * (b1?.bestBid ?? pos.leg1Price) + pos.leg2Shares * (b2?.bestBid ?? 0);
    closePositionRecord(pos, endTs, 'END_MARK_TO_MARKET', val, 0, b1?.bestBid ?? pos.leg1Price);
  }
  trackEquity(endTs, true);

  // Compute post-fill adverse selection markout for every fill
  let markoutSum = 0;
  let markoutCount = 0;
  let queueAheadSum = 0;
  let queueAheadCount = 0;
  let slipSum = 0;
  let slipCount = 0;

  for (const fill of fills) {
    const series = midSeriesByToken.get(`${fill.marketId}:${fill.sideIndex}`);
    if (series && series.length > 0) {
      const targetTs = fill.ts + btConfig.markoutHorizonMs;
      let futurePt = series[series.length - 1];
      for (const pt of series) {
        if (pt.ts >= targetTs) {
          futurePt = pt;
          break;
        }
      }
      if (futurePt.ts > fill.ts) {
        const diffCents =
          fill.action === 'BUY'
            ? (futurePt.mid - fill.price) * 100
            : (fill.price - futurePt.mid) * 100;
        fill.markoutPrice = futurePt.mid;
        fill.markoutCentsPerShare = round(diffCents, 2);
        fill.markoutUsd = round((diffCents / 100) * fill.shares, 2);
        markoutSum += diffCents;
        markoutCount += 1;
      }
    }
    if (fill.queueAheadAtPost > 0) {
      queueAheadSum += fill.queueAheadAtPost;
      queueAheadCount += 1;
    }
    if (fill.slippageCents > 0) {
      slipSum += fill.slippageCents;
      slipCount += 1;
    }
  }

  const wins = trades.filter((t) => t.netPnlUsd > 0);
  const losses = trades.filter((t) => t.netPnlUsd < 0);
  const grossWinsUsd = round(wins.reduce((s, t) => s + t.netPnlUsd, 0), 2);
  const grossLossesUsd = round(Math.abs(losses.reduce((s, t) => s + t.netPnlUsd, 0)), 2);
  const endingEquity = getCurrentEquity();
  const netPnlUsd = round(endingEquity - botConfig.initialBankroll, 2);
  const totalFees = round(totalTakerFeesUsd + totalMakerFeesUsd, 2);
  const startTs = sorted.length > 0 ? sorted[0].ts : endTs;

  return {
    metrics: {
      initialBankroll: botConfig.initialBankroll,
      endingEquity,
      netPnlUsd,
      returnPct: botConfig.initialBankroll > 0 ? round((netPnlUsd / botConfig.initialBankroll) * 100, 2) : 0,
      maxDrawdownUsd: round(maxDrawdownUsd, 2),
      maxDrawdownPct: round(maxDrawdownPct, 2),
      totalTrades: trades.length,
      wins: wins.length,
      losses: losses.length,
      winRatePct: trades.length > 0 ? round((wins.length / trades.length) * 100, 1) : 0,
      grossWinsUsd,
      grossLossesUsd,
      profitFactor: grossLossesUsd > 0 ? round(grossWinsUsd / grossLossesUsd, 2) : grossWinsUsd > 0 ? 99 : 0,
      avgWinUsd: wins.length > 0 ? round(grossWinsUsd / wins.length, 2) : 0,
      avgLossUsd: losses.length > 0 ? round(-grossLossesUsd / losses.length, 2) : 0,
      expectancyPerTradeUsd: trades.length > 0 ? round(netPnlUsd / trades.length, 3) : 0,
    },
    diagnostics: {
      totalEvents: sorted.length,
      bookEvents,
      tradeEvents,
      durationSec: round(Math.max(0, (endTs - startTs) / 1000), 1),
      ordersSubmitted,
      makerQueueFills,
      tradeThroughFills,
      bookCrossFills,
      takerFills,
      partialFills,
      snipedDuringCancel,
      rejectedMinOrderSize,
      rejectedTickOrSpread,
      rejectedInsufficientCash,
      rejectedInsufficientDepth,
      subMinDustPositions,
      avgQueueAheadShares: queueAheadCount > 0 ? round(queueAheadSum / queueAheadCount, 1) : 0,
      avgSlippageCents: slipCount > 0 ? round(slipSum / slipCount, 2) : 0,
      avgMarkoutCentsPerShare: markoutCount > 0 ? round(markoutSum / markoutCount, 2) : 0,
      totalTakerFeesUsd: round(totalTakerFeesUsd, 2),
      totalMakerFeesUsd: round(totalMakerFeesUsd, 2),
      feeDragPctOfGrossWins: grossWinsUsd > 0 ? round((totalFees / grossWinsUsd) * 100, 1) : 0,
    },
    trades: trades.reverse(),
    fills: fills.reverse(),
    equityCurve,
  };
}

export function runHistoricalBacktest(
  events: BacktestTimelineEvent[],
  botConfig: BotConfig,
  btConfig: BacktestConfig
): BacktestResult {
  const realistic = executeBacktestRun(events, botConfig, btConfig);
  const naive = executeBacktestRun(events, botConfig, NAIVE_BACKTEST_CONFIG);

  const naiveFees = round(naive.diagnostics.totalTakerFeesUsd + naive.diagnostics.totalMakerFeesUsd, 2);

  // Merge naive equity timestamps onto realistic curve points for comparison plotting
  const mergedCurve = realistic.equityCurve.map((pt) => {
    let nearestNaive = naive.equityCurve[0]?.equity ?? botConfig.initialBankroll;
    for (const np of naive.equityCurve) {
      if (np.ts <= pt.ts) nearestNaive = np.equity;
      else break;
    }
    return { ...pt, naiveEquity: nearestNaive };
  });

  return {
    ...realistic,
    equityCurve: mergedCurve,
    naiveComparison: {
      endingEquity: naive.metrics.endingEquity,
      netPnlUsd: naive.metrics.netPnlUsd,
      totalTrades: naive.metrics.totalTrades,
      winRatePct: naive.metrics.winRatePct,
      totalFeesUsd: naiveFees,
      realityGapUsd: round(realistic.metrics.netPnlUsd - naive.metrics.netPnlUsd, 2),
    },
  };
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/**
 * Parses uploaded CSV (Books CSV or Trades CSV exported by PolyEdge) or JSON replay files
 * into chronological BacktestTimelineEvent items.
 */
export function parseUploadedReplayFile(
  filename: string,
  content: string
): BacktestTimelineEvent[] {
  const trimmed = content.trim();
  if (!trimmed) return [];

  if (filename.toLowerCase().endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed: unknown = JSON.parse(trimmed);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { events?: unknown[] }).events)
        ? (parsed as { events: unknown[] }).events
        : Array.isArray((parsed as { data?: unknown[] }).data)
          ? (parsed as { data: unknown[] }).data
          : [];

    const events: BacktestTimelineEvent[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      if (obj.kind === 'book' && obj.data) {
        const d = obj.data as RecordedBookSample;
        events.push({ kind: 'book', ts: Number(obj.ts || d.timestamp), data: d });
      } else if (obj.kind === 'trade' && obj.data) {
        const d = obj.data as RecordedTrade;
        events.push({ kind: 'trade', ts: Number(obj.ts || d.timestamp), data: d });
      } else if ('bestBid' in obj && 'bestAsk' in obj) {
        const d = obj as unknown as RecordedBookSample;
        events.push({ kind: 'book', ts: Number(d.timestamp || Date.now()), data: d });
      } else if ('side' in obj && 'price' in obj && 'size' in obj) {
        const d = obj as unknown as RecordedTrade;
        events.push({ kind: 'trade', ts: Number(d.timestamp || Date.now()), data: d });
      }
    }
    return events.sort((a, b) => a.ts - b.ts);
  }

  // CSV parsing (supports both PolyEdge Books CSV and Trades CSV exports)
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const headers = splitCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const col = (name: string) => headers.indexOf(name);

  const isBooksCsv = col('best_bid') !== -1 && col('best_ask') !== -1;
  const isTradesCsv = col('size_shares') !== -1 && col('side') !== -1;

  const events: BacktestTimelineEvent[] = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = splitCsvLine(lines[i]);
    const get = (name: string) => {
      const idx = col(name);
      return idx >= 0 && idx < vals.length ? vals[idx] : '';
    };
    const ts = Number(get('exchange_ts_ms')) || Date.parse(get('exchange_iso')) || 0;
    if (!Number.isFinite(ts) || ts <= 0) continue;

    if (isBooksCsv) {
      const bestBid = Number(get('best_bid'));
      const bestAsk = Number(get('best_ask'));
      if (!Number.isFinite(bestBid) || !Number.isFinite(bestAsk)) continue;
      const sample: RecordedBookSample = {
        id: get('id') || `up_s_${i}`,
        timestamp: ts,
        receivedAt: Number(get('received_ts_ms')) || ts,
        latencyMs: Number(get('latency_ms')) || 0,
        marketId: get('market_id') || 'uploaded',
        conditionId: get('condition_id') || '',
        marketTitle: get('market_title') || 'Uploaded Market',
        sport: (get('sport') || 'Macro') as SportType,
        tokenId: get('market_id') || 'tok',
        outcomeIndex: Number(get('outcome_index')) === 1 ? 1 : 0,
        bestBid,
        bestAsk,
        bestBidSize: Number(get('best_bid_size')) || 50,
        bestAskSize: Number(get('best_ask_size')) || 50,
        mid: Number(get('mid')) || (bestBid + bestAsk) / 2,
        spread: Number(get('spread')) || round(bestAsk - bestBid, 4),
        combinedAsk: get('combined_ask') ? Number(get('combined_ask')) : null,
        bidLiquidityUsd: Number(get('bid_liquidity_usd')) || 0,
        askLiquidityUsd: Number(get('ask_liquidity_usd')) || 0,
        bidDepthShares: Number(get('bid_depth_shares')) || 100,
        askDepthShares: Number(get('ask_depth_shares')) || 100,
        minOrderSize: Number(get('min_order_size')) || 5,
        tickSize: Number(get('tick_size')) || 0.01,
        source: (get('source') === 'ws-book' ? 'ws-book' : get('source') === 'rest-snapshot' ? 'rest-snapshot' : 'ws-delta'),
        eventType: get('event_type') || 'upload',
      };
      events.push({ kind: 'book', ts, data: sample });
    } else if (isTradesCsv) {
      const price = Number(get('price'));
      const size = Number(get('size_shares'));
      if (!Number.isFinite(price) || !Number.isFinite(size)) continue;
      const trade: RecordedTrade = {
        id: get('id') || `up_t_${i}`,
        marketId: get('market_id') || 'uploaded',
        conditionId: get('condition_id') || '',
        marketTitle: get('market_title') || 'Uploaded Market',
        sport: (get('sport') || 'Macro') as SportType,
        tokenId: get('market_id') || 'tok',
        outcomeIndex: 0,
        outcome: get('outcome') || 'Yes',
        side: get('side') === 'SELL' ? 'SELL' : 'BUY',
        price,
        size,
        notionalUsd: Number(get('notional_usd')) || round(price * size, 2),
        timestamp: ts,
        receivedAt: Number(get('received_ts_ms')) || ts,
        txHash: get('tx_hash') || undefined,
        source: get('source') === 'ws' ? 'ws' : 'data-api',
      };
      events.push({ kind: 'trade', ts, data: trade });
    }
  }
  return events.sort((a, b) => a.ts - b.ts);
}
