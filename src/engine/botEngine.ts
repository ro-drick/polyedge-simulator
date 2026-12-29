import type {
  ArbPosition,
  BotConfig,
  BotLogEntry,
  BotState,
  ClobOrder,
  EquityPoint,
  LiveFeedStatus,
  RecordedBookSample,
  RecordedTrade,
  SimMarket,
} from '../types/trading';
import { simulateBookExecution } from './polymarketSim';

let idSeq = 1;
function nextHexId(prefix: string): string {
  idSeq += 1;
  const rand = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, '0');
  return `${prefix}${idSeq.toString(16).padStart(3, '0')}${rand}`;
}

export const EMPTY_FEED_STATUS: LiveFeedStatus = {
  wsConnected: false,
  wsState: 'connecting',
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

export const DEFAULT_BOT_CONFIG: BotConfig = {
  initialBankroll: 25.0,
  targetCombinedCost: 0.945,
  tieredHedging: false,
  autoMergePairs: true,
  ocoExitEnabled: true,
  makerEntryOnly: true,
  maxHoldTicks: 10,
  minDipThreshold: 0.06,
  stakePctPerLeg: 0.14,
  maxOpenUnhedged: 2,
  minEntryProb: 0.38,
  maxEntryProb: 0.52,
  maxSpread: 0.03,
  stopLossCombined: 1.22,
  enableSportStateStops: true,
  tickSpeed: 1,
  enabledSports: {
    Crypto: true,
    Tennis: true,
    NBA: true,
    Esports: true,
    NFL: true,
    Football: true,
    Macro: true,
  },
  sportEntryMode: {
    Crypto: 'LIVE_DIP',
    Tennis: 'LIVE_DIP',
    NBA: 'LIVE_DIP',
    Esports: 'LIVE_DIP',
    NFL: 'LIVE_DIP',
    Football: 'LIVE_DIP',
  },
};

export function createInitialBotState(config: BotConfig = DEFAULT_BOT_CONFIG): BotState {
  const now = Date.now();
  return {
    running: true,
    availableCash: config.initialBankroll,
    reservedInOrders: 0,
    realizedPnl: 0,
    mergedCount: 0,
    scalpedCount: 0,
    totalHoldTicks: 0,
    closedTradeCount: 0,
    tickStep: 0,
    markets: [],
    orders: [],
    positions: [],
    logs: [
      {
        id: nextHexId('log_'),
        timestamp: now,
        type: 'SYSTEM',
        marketTitle: 'Polymarket Live CLOB Feed',
        sport: 'Crypto',
        message: `Paper bankroll $${config.initialBankroll.toFixed(2)} USDC · Connecting to live Polymarket REST snapshots & WebSocket stream`,
        amountUsd: config.initialBankroll,
      },
    ],
    equityHistory: [
      {
        t: now,
        label: 'Start',
        equity: config.initialBankroll,
        cash: config.initialBankroll,
      },
    ],
    recordedTrades: [],
    recordedSamples: [],
    feedStatus: { ...EMPTY_FEED_STATUS, startedAt: now },
    liveApiConnected: false,
    lastDiscoveryAt: null,
  };
}

export function computePositionMarkValue(pos: ArbPosition, market?: SimMarket): number {
  if (
    pos.status === 'LEG1_PENDING' ||
    pos.status === 'MERGED_INSTANT' ||
    pos.status === 'SCALPED_OUT' ||
    pos.status === 'TIME_STOPPED' ||
    pos.status === 'STOPPED_OUT' ||
    pos.status.startsWith('SETTLED_')
  ) {
    return 0;
  }
  if (pos.status === 'PAIRED_LOCKED') {
    const pairedShares = Math.min(pos.leg1Shares, pos.leg2FilledShares);
    const excessLeg1 = Math.max(0, pos.leg1Shares - pairedShares);
    const excessVal = market ? excessLeg1 * market.books[pos.leg1Side].bestBid : excessLeg1 * pos.leg1Price;
    return pairedShares * 1.0 + excessVal;
  }
  const bid1 = market ? market.books[pos.leg1Side].bestBid : pos.leg1Price;
  const bid2 = market ? market.books[pos.leg2Side].bestBid : (pos.leg2AvgPrice ?? 0);
  return pos.leg1Shares * bid1 + pos.leg2FilledShares * bid2;
}

export function computeTotalEquity(state: BotState): number {
  const marketMap = new Map(state.markets.map((m) => [m.id, m]));
  let holdingsValue = 0;
  for (const pos of state.positions) {
    holdingsValue += computePositionMarkValue(pos, marketMap.get(pos.marketId));
  }
  return Math.round((state.availableCash + state.reservedInOrders + holdingsValue) * 100) / 100;
}

function formatTimeLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function shouldTriggerEntrySignal(
  market: SimMarket,
  config: BotConfig
): { enter: boolean; side: 0 | 1; reason: string } {
  if (market.phase === 'RESOLVED') return { enter: false, side: 0, reason: '' };
  if (market.dataSource === 'gamma') return { enter: false, side: 0, reason: '' };
  if (!config.enabledSports[market.sport]) return { enter: false, side: 0, reason: '' };

  const book0 = market.books[0];
  const book1 = market.books[1];
  if (book0.bids.length === 0 || book0.asks.length === 0 || book1.bids.length === 0 || book1.asks.length === 0) {
    return { enter: false, side: 0, reason: '' };
  }
  if (book0.spread > config.maxSpread || book1.spread > config.maxSpread) {
    return { enter: false, side: 0, reason: '' };
  }

  const entryRef0 = config.makerEntryOnly ? book0.bestBid : book0.bestAsk;
  const entryRef1 = config.makerEntryOnly ? book1.bestBid : book1.bestAsk;

  const dip0 = market.preMatchProb[0] - entryRef0;
  const dip1 = market.preMatchProb[1] - entryRef1;
  const reqDip = market.sport === 'Crypto' ? config.minDipThreshold : Math.max(config.minDipThreshold, 0.04);

  const prev0 = market.prevFairProb ? market.prevFairProb[0] : market.fairProb[0];
  const prev1 = market.prevFairProb ? market.prevFairProb[1] : market.fairProb[1];
  const stabilized0 = market.sport === 'Crypto' || market.fairProb[0] >= prev0;
  const stabilized1 = market.sport === 'Crypto' || market.fairProb[1] >= prev1;

  if (dip0 >= reqDip && stabilized0 && entryRef0 >= config.minEntryProb && entryRef0 <= config.maxEntryProb) {
    return {
      enter: true,
      side: 0,
      reason: `Live CLOB dip (-${(dip0 * 100).toFixed(1)}¢) on ${market.outcomes[0]} @ ${(entryRef0 * 100).toFixed(1)}¢`,
    };
  }
  if (dip1 >= reqDip && stabilized1 && entryRef1 >= config.minEntryProb && entryRef1 <= config.maxEntryProb) {
    return {
      enter: true,
      side: 1,
      reason: `Live CLOB dip (-${(dip1 * 100).toFixed(1)}¢) on ${market.outcomes[1]} @ ${(entryRef1 * 100).toFixed(1)}¢`,
    };
  }

  return { enter: false, side: 0, reason: '' };
}

function shouldTriggerStopLoss(
  pos: ArbPosition,
  market: SimMarket,
  config: BotConfig
): { stop: boolean; isTimeStop: boolean; reason: string } {
  if (pos.status !== 'LEG1_OPEN' && pos.status !== 'PARTIAL_HEDGE') {
    return { stop: false, isTimeStop: false, reason: '' };
  }
  const oppBook = market.books[pos.leg2Side];
  if (oppBook.asks.length === 0) return { stop: false, isTimeStop: false, reason: '' };

  const impliedCombined = pos.leg1Price + oppBook.bestAsk;

  if (pos.ticksHeld >= 2 && impliedCombined >= config.stopLossCombined) {
    return {
      stop: true,
      isTimeStop: false,
      reason: `Live combined cost hit ${(impliedCombined * 100).toFixed(1)}% (stop ${Math.round(config.stopLossCombined * 100)}%)`,
    };
  }

  if (pos.ticksHeld >= config.maxHoldTicks + 4) {
    return {
      stop: true,
      isTimeStop: true,
      reason: `Time-stop (${pos.ticksHeld} live updates held)`,
    };
  }

  return { stop: false, isTimeStop: false, reason: '' };
}

function postExitOrdersForPosition(
  pos: ArbPosition,
  market: SimMarket,
  config: BotConfig,
  now: number,
  availableCash: number,
  reservedInOrders: number,
  targetCombined: number
): {
  orders: ClobOrder[];
  availableCash: number;
  reservedInOrders: number;
  leg2OrderIds: string[];
  ocoSellOrderId?: string;
  ocoSellTargetPrice?: number;
  primaryTargetPrice: number;
} {
  let cash = availableCash;
  let reserved = reservedInOrders;
  const createdOrders: ClobOrder[] = [];
  const leg2OrderIds: string[] = [];

  const primaryTargetPrice = Math.max(
    0.01,
    Math.round((targetCombined - pos.leg1Price) * 1000) / 1000
  );

  if (config.tieredHedging && pos.leg1Shares >= Math.max(10, market.minOrderSize * 2)) {
    const tier1Shares = Math.round((pos.leg1Shares / 2) * 100) / 100;
    const tier2Shares = Math.round((pos.leg1Shares - tier1Shares) * 100) / 100;
    const tier1Price = Math.max(0.01, Math.round((Math.min(0.98, targetCombined + 0.02) - pos.leg1Price) * 1000) / 1000);
    const tier2Price = Math.max(0.01, Math.round((Math.max(0.84, targetCombined - 0.02) - pos.leg1Price) * 1000) / 1000);
    const res1 = Math.round(tier1Shares * tier1Price * 100) / 100;
    const res2 = Math.round(tier2Shares * tier2Price * 100) / 100;

    if (res1 + res2 <= cash) {
      cash = Math.round((cash - res1 - res2) * 100) / 100;
      reserved = Math.round((reserved + res1 + res2) * 100) / 100;
      const id1 = nextHexId('0x');
      const id2 = nextHexId('0x');
      leg2OrderIds.push(id1, id2);
      createdOrders.push(
        {
          id: id1,
          marketId: market.id,
          marketTitle: market.title,
          sport: market.sport,
          sideIndex: pos.leg2Side,
          outcomeName: market.outcomes[pos.leg2Side],
          action: 'BUY',
          orderType: 'LIMIT_GTC',
          role: 'LEG_2_HEDGE',
          limitPrice: tier1Price,
          avgFillPrice: null,
          shares: tier1Shares,
          filledShares: 0,
          reservedUsd: res1,
          feeUsd: 0,
          status: 'OPEN',
          createdAt: now,
          updatedAt: now,
          reason: `Tier-1 hedge @ ${(tier1Price * 100).toFixed(1)}¢`,
        },
        {
          id: id2,
          marketId: market.id,
          marketTitle: market.title,
          sport: market.sport,
          sideIndex: pos.leg2Side,
          outcomeName: market.outcomes[pos.leg2Side],
          action: 'BUY',
          orderType: 'LIMIT_GTC',
          role: 'LEG_2_HEDGE',
          limitPrice: tier2Price,
          avgFillPrice: null,
          shares: tier2Shares,
          filledShares: 0,
          reservedUsd: res2,
          feeUsd: 0,
          status: 'OPEN',
          createdAt: now,
          updatedAt: now,
          reason: `Tier-2 hedge @ ${(tier2Price * 100).toFixed(1)}¢`,
        }
      );
    }
  }

  if (leg2OrderIds.length === 0) {
    const res = Math.round(pos.leg1Shares * primaryTargetPrice * 100) / 100;
    if (res <= cash) {
      cash = Math.round((cash - res) * 100) / 100;
      reserved = Math.round((reserved + res) * 100) / 100;
      const hid = nextHexId('0x');
      leg2OrderIds.push(hid);
      createdOrders.push({
        id: hid,
        marketId: market.id,
        marketTitle: market.title,
        sport: market.sport,
        sideIndex: pos.leg2Side,
        outcomeName: market.outcomes[pos.leg2Side],
        action: 'BUY',
        orderType: 'LIMIT_GTC',
        role: 'LEG_2_HEDGE',
        limitPrice: primaryTargetPrice,
        avgFillPrice: null,
        shares: pos.leg1Shares,
        filledShares: 0,
        reservedUsd: res,
        feeUsd: 0,
        status: 'OPEN',
        createdAt: now,
        updatedAt: now,
        reason: `Hedge GTC @ ${(primaryTargetPrice * 100).toFixed(1)}¢ (${(targetCombined * 100).toFixed(1)}% lock)`,
      });
    }
  }

  let ocoSellOrderId: string | undefined;
  let ocoSellTargetPrice: number | undefined;
  if (config.ocoExitEnabled) {
    const profitNeeded = Math.max(0.01, 1 - targetCombined);
    ocoSellTargetPrice = Math.min(0.99, Math.round((pos.leg1Price + profitNeeded) * 1000) / 1000);
    ocoSellOrderId = nextHexId('0x');
    createdOrders.push({
      id: ocoSellOrderId,
      marketId: market.id,
      marketTitle: market.title,
      sport: market.sport,
      sideIndex: pos.leg1Side,
      outcomeName: market.outcomes[pos.leg1Side],
      action: 'SELL',
      orderType: 'LIMIT_GTC',
      role: 'OCO_SCALP_SELL',
      limitPrice: ocoSellTargetPrice,
      avgFillPrice: null,
      shares: pos.leg1Shares,
      filledShares: 0,
      reservedUsd: 0,
      feeUsd: 0,
      status: 'OPEN',
      createdAt: now,
      updatedAt: now,
      reason: `OCO Scalp Sell @ ${(ocoSellTargetPrice * 100).toFixed(1)}¢ (0% maker)`,
    });
  }

  return {
    orders: createdOrders,
    availableCash: cash,
    reservedInOrders: reserved,
    leg2OrderIds,
    ocoSellOrderId,
    ocoSellTargetPrice,
    primaryTargetPrice,
  };
}

/**
 * Merges an authoritative live server snapshot (init or periodic discovery refresh)
 * while preserving the user's open paper positions and orders.
 */
export function applyLiveSnapshot(
  state: BotState,
  markets: SimMarket[],
  feedStatus: LiveFeedStatus,
  recordedTrades: RecordedTrade[] = [],
  recordedSamples: RecordedBookSample[] = []
): BotState {
  const existingMap = new Map(state.markets.map((m) => [m.id, m]));
  const mergedMarkets = markets.map((m) => {
    const prev = existingMap.get(m.id);
    if (prev && prev.preMatchProb) {
      return {
        ...m,
        // Keep the first genuinely observed real book midpoint as the drift reference
        preMatchProb: prev.dataSource !== 'gamma' ? prev.preMatchProb : m.preMatchProb,
        prevFairProb: prev.fairProb,
      };
    }
    return m;
  });

  const now = Date.now();
  const isFirstConnect = state.markets.length === 0 && mergedMarkets.length > 0;
  const newLogs = isFirstConnect
    ? [
        {
          id: nextHexId('log_'),
          timestamp: now,
          type: 'DISCOVER' as const,
          marketTitle: 'Polymarket Live CLOB',
          sport: 'Crypto' as const,
          message: `Synced ${mergedMarkets.length} live 2-outcome markets (${feedStatus.subscribedTokens} token feeds) · WebSocket ${feedStatus.wsState}`,
        },
        ...state.logs,
      ]
    : state.logs;

  return {
    ...state,
    markets: mergedMarkets,
    feedStatus,
    recordedTrades: recordedTrades.length > 0 ? recordedTrades.slice(0, 250) : state.recordedTrades,
    recordedSamples: recordedSamples.length > 0 ? recordedSamples.slice(0, 250) : state.recordedSamples,
    liveApiConnected: mergedMarkets.length > 0,
    lastDiscoveryAt: feedStatus.lastDiscoveryAt ?? state.lastDiscoveryAt,
    logs: newLogs.slice(0, 100),
  };
}

/**
 * Applies a single real Polymarket WebSocket order-book update (`book` or `price_change`)
 * and evaluates resting paper orders against the actual live spread & liquidity.
 */
export function applyLiveBookUpdate(
  state: BotState,
  updatedMarket: SimMarket,
  sample: RecordedBookSample | undefined,
  feedStatus: LiveFeedStatus | undefined,
  config: BotConfig
): BotState {
  const prevMarket = state.markets.find((m) => m.id === updatedMarket.id);
  const patchedMarket: SimMarket = prevMarket
    ? {
        ...updatedMarket,
        preMatchProb: prevMarket.dataSource !== 'gamma' ? prevMarket.preMatchProb : updatedMarket.preMatchProb,
        prevFairProb: prevMarket.fairProb,
      }
    : updatedMarket;

  const markets = prevMarket
    ? state.markets.map((m) => (m.id === patchedMarket.id ? patchedMarket : m))
    : [...state.markets, patchedMarket];

  const nextSamples = sample
    ? [sample, ...state.recordedSamples.filter((s) => s.id !== sample.id)].slice(0, 250)
    : state.recordedSamples;

  const nextState: BotState = {
    ...state,
    markets,
    recordedSamples: nextSamples,
    feedStatus: feedStatus ?? state.feedStatus,
    liveApiConnected: true,
  };

  return evaluateOrdersAndSignals(nextState, config, patchedMarket.id, null);
}

/**
 * Applies a real Polymarket WebSocket `last_trade_price` print and checks whether any
 * resting paper limit order would have been touched by genuine trade flow.
 */
export function applyLiveTradePrint(
  state: BotState,
  trade: RecordedTrade,
  updatedMarket: SimMarket | undefined,
  feedStatus: LiveFeedStatus | undefined,
  config: BotConfig
): BotState {
  const alreadySeen = state.recordedTrades.some((t) => t.id === trade.id);
  const recordedTrades = alreadySeen
    ? state.recordedTrades
    : [trade, ...state.recordedTrades].slice(0, 250);

  let markets = state.markets;
  if (updatedMarket) {
    const prev = state.markets.find((m) => m.id === updatedMarket.id);
    const patched: SimMarket = prev
      ? {
          ...updatedMarket,
          preMatchProb: prev.dataSource !== 'gamma' ? prev.preMatchProb : updatedMarket.preMatchProb,
          prevFairProb: prev.fairProb,
        }
      : updatedMarket;
    markets = prev
      ? state.markets.map((m) => (m.id === patched.id ? patched : m))
      : [...state.markets, patched];
  }

  const nextState: BotState = {
    ...state,
    markets,
    recordedTrades,
    feedStatus: feedStatus ?? state.feedStatus,
    liveApiConnected: true,
  };

  return evaluateOrdersAndSignals(nextState, config, trade.marketId, trade);
}

/**
 * Evaluates resting orders, stop-losses, and dip-entry signals strictly against genuine
 * Polymarket CLOB order books and real trade prints. No random fills or synthetic drift.
 */
export function evaluateOrdersAndSignals(
  state: BotState,
  config: BotConfig,
  focusMarketId?: string,
  triggerTrade?: RecordedTrade | null
): BotState {
  const now = Date.now();
  let availableCash = state.availableCash;
  let reservedInOrders = state.reservedInOrders;
  let realizedPnl = state.realizedPnl;
  let mergedCount = state.mergedCount;
  let scalpedCount = state.scalpedCount;
  let totalHoldTicks = state.totalHoldTicks;
  let closedTradeCount = state.closedTradeCount;

  const marketMap = new Map(state.markets.map((m) => [m.id, m]));
  let orders = state.orders.map((o) => ({ ...o }));
  let positions = state.positions.map((p) => ({ ...p, leg2OrderIds: [...p.leg2OrderIds] }));
  const newLogs: BotLogEntry[] = [];

  const cancelOrderById = (ordId?: string) => {
    if (!ordId) return;
    const ord = orders.find((o) => o.id === ordId);
    if (!ord || (ord.status !== 'OPEN' && ord.status !== 'PARTIAL')) return;
    availableCash = Math.round((availableCash + ord.reservedUsd) * 100) / 100;
    reservedInOrders = Math.round(Math.max(0, reservedInOrders - ord.reservedUsd) * 100) / 100;
    ord.reservedUsd = 0;
    ord.status = 'CANCELLED';
    ord.updatedAt = now;
  };

  // Increment live update counter only for the market that actually updated
  if (focusMarketId) {
    for (const pos of positions) {
      if (
        pos.marketId === focusMarketId &&
        (pos.status === 'LEG1_PENDING' || pos.status === 'LEG1_OPEN' || pos.status === 'PARTIAL_HEDGE')
      ) {
        pos.ticksHeld += 1;
      }
    }
  }

  // Match resting GTC limit orders strictly against real bestBid/bestAsk or real trade prints
  for (const order of orders) {
    if (order.status !== 'OPEN' && order.status !== 'PARTIAL') continue;
    if (focusMarketId && order.marketId !== focusMarketId) continue;
    const market = marketMap.get(order.marketId);
    if (!market) continue;

    const book = market.books[order.sideIndex];
    const tradeMatchesToken =
      triggerTrade &&
      triggerTrade.marketId === order.marketId &&
      triggerTrade.outcomeIndex === order.sideIndex;

    // A) Pending Leg 1 Maker Buy Bid
    if (order.role === 'LEG_1_ENTRY' && order.action === 'BUY') {
      const crossedBook = book.asks.length > 0 && book.bestAsk <= order.limitPrice;
      const tradedThrough = Boolean(
        tradeMatchesToken &&
          triggerTrade?.side === 'SELL' &&
          triggerTrade.price <= order.limitPrice
      );
      const pos = positions.find((p) => p.leg1OrderId === order.id);

      if ((crossedBook || tradedThrough) && pos && pos.status === 'LEG1_PENDING') {
        const fillPrice = order.limitPrice;
        const fillCost = Math.round(order.shares * fillPrice * 100) / 100;
        const excess = Math.round((order.reservedUsd - fillCost) * 100) / 100;
        availableCash = Math.round((availableCash + Math.max(0, excess)) * 100) / 100;
        reservedInOrders = Math.round(Math.max(0, reservedInOrders - order.reservedUsd) * 100) / 100;

        order.reservedUsd = 0;
        order.filledShares = order.shares;
        order.avgFillPrice = fillPrice;
        order.feeUsd = 0;
        order.status = 'FILLED';
        order.updatedAt = now;

        pos.status = 'LEG1_OPEN';
        pos.leg1Price = fillPrice;
        pos.leg1CostUsd = fillCost;
        pos.ticksHeld = 0;

        const exitSetup = postExitOrdersForPosition(
          pos,
          market,
          config,
          now,
          availableCash,
          reservedInOrders,
          config.targetCombinedCost
        );
        availableCash = exitSetup.availableCash;
        reservedInOrders = exitSetup.reservedInOrders;
        pos.leg2OrderIds = exitSetup.leg2OrderIds;
        pos.leg2TargetPrice = exitSetup.primaryTargetPrice;
        pos.ocoSellOrderId = exitSetup.ocoSellOrderId;
        pos.ocoSellTargetPrice = exitSetup.ocoSellTargetPrice;
        orders = [...exitSetup.orders, ...orders];

        newLogs.push({
          id: nextHexId('log_'),
          timestamp: now,
          type: 'ENTRY',
          marketTitle: pos.marketTitle,
          sport: pos.sport,
          message: `Maker Leg 1 filled (${crossedBook ? 'book cross' : 'live trade print'}): ${pos.leg1Shares} ${pos.outcomes[pos.leg1Side]} @ ${(fillPrice * 100).toFixed(1)}¢`,
          amountUsd: fillCost,
        });
      }
      continue;
    }

    // B) OCO Direct Scalp LIMIT_SELL on Leg 1
    if (order.role === 'OCO_SCALP_SELL' && order.action === 'SELL') {
      const pos = positions.find((p) => p.ocoSellOrderId === order.id);
      if (!pos || (pos.status !== 'LEG1_OPEN' && pos.status !== 'PARTIAL_HEDGE')) continue;

      const crossedBid = book.bids.length > 0 && book.bestBid >= order.limitPrice;
      const tradedThrough = Boolean(
        tradeMatchesToken &&
          triggerTrade?.side === 'BUY' &&
          triggerTrade.price >= order.limitPrice
      );

      if (crossedBid || tradedThrough) {
        const fillPrice = order.limitPrice;
        const remainingShares = Math.round((pos.leg1Shares - pos.leg2FilledShares) * 100) / 100;
        const proceeds = Math.round(remainingShares * fillPrice * 100) / 100;

        order.filledShares = remainingShares;
        order.avgFillPrice = fillPrice;
        order.feeUsd = 0;
        order.status = 'FILLED';
        order.updatedAt = now;

        for (const hid of pos.leg2OrderIds) cancelOrderById(hid);

        const pnl = Math.round((proceeds - pos.leg1CostUsd) * 100) / 100;
        availableCash = Math.round((availableCash + proceeds) * 100) / 100;
        realizedPnl = Math.round((realizedPnl + pnl) * 100) / 100;

        pos.status = 'SCALPED_OUT';
        pos.realizedPnlUsd = pnl;
        pos.closedAt = now;
        scalpedCount += 1;
        totalHoldTicks += pos.ticksHeld;
        closedTradeCount += 1;

        newLogs.push({
          id: nextHexId('log_'),
          timestamp: now,
          type: 'SCALP_EXIT',
          marketTitle: pos.marketTitle,
          sport: pos.sport,
          message: `OCO Scalp filled @ ${(fillPrice * 100).toFixed(1)}¢ (${crossedBid ? 'bid touch' : 'live print'}) · ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}`,
          amountUsd: pnl,
        });
      }
      continue;
    }

    // C) Leg 2 Hedge LIMIT_BUY
    if (order.role === 'LEG_2_HEDGE' && order.action === 'BUY') {
      const crossedAsk = book.asks.length > 0 && book.bestAsk <= order.limitPrice;
      const tradedThrough = Boolean(
        tradeMatchesToken &&
          triggerTrade?.side === 'SELL' &&
          triggerTrade.price <= order.limitPrice
      );
      if (!crossedAsk && !tradedThrough) continue;

      const pos = positions.find((p) => p.leg2OrderIds.includes(order.id));
      if (!pos || (pos.status !== 'LEG1_OPEN' && pos.status !== 'PARTIAL_HEDGE')) continue;

      const fillPrice = order.limitPrice;
      const remainingShares = Math.round((order.shares - order.filledShares) * 100) / 100;
      const fillCost = Math.round(remainingShares * fillPrice * 100) / 100;

      const excessReserve = Math.round((order.reservedUsd - fillCost) * 100) / 100;
      availableCash = Math.round((availableCash + Math.max(0, excessReserve)) * 100) / 100;
      reservedInOrders = Math.round(Math.max(0, reservedInOrders - order.reservedUsd) * 100) / 100;

      order.reservedUsd = 0;
      order.filledShares = order.shares;
      order.avgFillPrice = fillPrice;
      order.feeUsd = 0;
      order.status = 'FILLED';
      order.updatedAt = now;

      const totalLeg2Shares = Math.round((pos.leg2FilledShares + remainingShares) * 100) / 100;
      const totalLeg2Cost = Math.round((pos.leg2CostUsd + fillCost) * 100) / 100;
      pos.leg2FilledShares = totalLeg2Shares;
      pos.leg2CostUsd = totalLeg2Cost;
      pos.leg2AvgPrice = Math.round((totalLeg2Cost / totalLeg2Shares) * 1000) / 1000;

      if (totalLeg2Shares >= pos.leg1Shares - 0.01) {
        cancelOrderById(pos.ocoSellOrderId);

        const combined = Math.round((pos.leg1Price + pos.leg2AvgPrice) * 1000) / 1000;
        const locked = Math.round((pos.leg1Shares * 1.0 - (pos.leg1CostUsd + totalLeg2Cost)) * 100) / 100;
        pos.combinedProb = combined;
        pos.lockedProfitUsd = locked;

        if (config.autoMergePairs) {
          const mergePayout = Math.round(pos.leg1Shares * 1.0 * 100) / 100;
          availableCash = Math.round((availableCash + mergePayout) * 100) / 100;
          realizedPnl = Math.round((realizedPnl + locked) * 100) / 100;
          pos.status = 'MERGED_INSTANT';
          pos.realizedPnlUsd = locked;
          pos.closedAt = now;
          mergedCount += 1;
          totalHoldTicks += pos.ticksHeld;
          closedTradeCount += 1;

          newLogs.push({
            id: nextHexId('log_'),
            timestamp: now,
            type: 'MERGE',
            marketTitle: pos.marketTitle,
            sport: pos.sport,
            message: `Hedge @ ${(fillPrice * 100).toFixed(1)}¢ (${(combined * 100).toFixed(1)}%) · CTF Merged ${pos.leg1Shares.toFixed(1)} pairs -> $${mergePayout.toFixed(2)} (${locked >= 0 ? '+' : ''}$${locked.toFixed(2)})`,
            amountUsd: locked,
          });
        } else {
          pos.status = 'PAIRED_LOCKED';
          newLogs.push({
            id: nextHexId('log_'),
            timestamp: now,
            type: 'HEDGE_FILL',
            marketTitle: pos.marketTitle,
            sport: pos.sport,
            message: `Hedge paired @ ${(fillPrice * 100).toFixed(1)}¢ · Locked ${locked >= 0 ? '+' : ''}$${locked.toFixed(2)}`,
            amountUsd: locked,
          });
        }
      } else {
        pos.status = 'PARTIAL_HEDGE';
      }
    }
  }

  // Evaluate breakeven tightening & stop-losses when bot is running
  if (state.running) {
    for (const pos of positions) {
      if (focusMarketId && pos.marketId !== focusMarketId) continue;
      if (
        pos.status !== 'LEG1_OPEN' &&
        pos.status !== 'PARTIAL_HEDGE'
      ) {
        continue;
      }
      const market = marketMap.get(pos.marketId);
      if (!market) continue;

      // Tighten to breakeven at maxHoldTicks
      if (pos.status === 'LEG1_OPEN' && pos.ticksHeld === config.maxHoldTicks) {
        const oppAsk = market.books[pos.leg2Side].bestAsk;
        if (market.books[pos.leg1Side].bestBid >= pos.leg1Price) {
          cancelOrderById(pos.ocoSellOrderId);
          for (const hid of pos.leg2OrderIds) cancelOrderById(hid);
          const exec = simulateBookExecution(market.books[pos.leg1Side], 'SELL', pos.leg1Shares);
          const proceeds = Math.max(0, exec.filledShares * exec.avgPrice - exec.feeUsd);
          const pnl = Math.round((proceeds - pos.leg1CostUsd) * 100) / 100;
          availableCash = Math.round((availableCash + proceeds) * 100) / 100;
          realizedPnl = Math.round((realizedPnl + pnl) * 100) / 100;
          pos.status = 'SCALPED_OUT';
          pos.realizedPnlUsd = pnl;
          pos.closedAt = now;
          scalpedCount += 1;
          totalHoldTicks += pos.ticksHeld;
          closedTradeCount += 1;
          newLogs.push({
            id: nextHexId('log_'),
            timestamp: now,
            type: 'SCALP_EXIT',
            marketTitle: pos.marketTitle,
            sport: pos.sport,
            message: `Stale trade exited @ live bid ${(exec.avgPrice * 100).toFixed(1)}¢ (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)})`,
            amountUsd: pnl,
          });
          continue;
        } else if (pos.leg1Price + oppAsk > config.targetCombinedCost) {
          const beHedgePrice = Math.max(0.01, Math.round((0.99 - pos.leg1Price) * 1000) / 1000);
          const beScalpPrice = Math.min(0.99, Math.round((pos.leg1Price + 0.01) * 1000) / 1000);
          const ocoOrd = orders.find((o) => o.id === pos.ocoSellOrderId && o.status === 'OPEN');
          if (ocoOrd) {
            ocoOrd.limitPrice = beScalpPrice;
            pos.ocoSellTargetPrice = beScalpPrice;
          }
          const hOrd = orders.find((o) => pos.leg2OrderIds.includes(o.id) && o.status === 'OPEN');
          if (hOrd && beHedgePrice > hOrd.limitPrice) {
            const newRes = Math.round(hOrd.shares * beHedgePrice * 100) / 100;
            const diff = Math.round((newRes - hOrd.reservedUsd) * 100) / 100;
            if (diff <= availableCash) {
              availableCash = Math.round((availableCash - diff) * 100) / 100;
              reservedInOrders = Math.round((reservedInOrders + diff) * 100) / 100;
              hOrd.limitPrice = beHedgePrice;
              hOrd.reservedUsd = newRes;
              pos.leg2TargetPrice = beHedgePrice;
            }
          }
        }
      }

      const stopCheck = shouldTriggerStopLoss(pos, market, config);
      if (stopCheck.stop) {
        cancelOrderById(pos.ocoSellOrderId);
        for (const hid of pos.leg2OrderIds) cancelOrderById(hid);

        const exec1 = simulateBookExecution(market.books[pos.leg1Side], 'SELL', pos.leg1Shares);
        const proceeds1 = Math.max(0, exec1.filledShares * exec1.avgPrice - exec1.feeUsd);
        let proceeds2 = 0;
        if (pos.leg2FilledShares > 0) {
          const exec2 = simulateBookExecution(market.books[pos.leg2Side], 'SELL', pos.leg2FilledShares);
          proceeds2 = Math.max(0, exec2.filledShares * exec2.avgPrice - exec2.feeUsd);
        }

        const totalProceeds = Math.round((proceeds1 + proceeds2) * 100) / 100;
        const totalCost = Math.round((pos.leg1CostUsd + pos.leg2CostUsd) * 100) / 100;
        const pnl = Math.round((totalProceeds - totalCost) * 100) / 100;

        availableCash = Math.round((availableCash + totalProceeds) * 100) / 100;
        realizedPnl = Math.round((realizedPnl + pnl) * 100) / 100;
        pos.status = stopCheck.isTimeStop ? 'TIME_STOPPED' : 'STOPPED_OUT';
        pos.realizedPnlUsd = pnl;
        pos.closedAt = now;
        totalHoldTicks += pos.ticksHeld;
        closedTradeCount += 1;

        orders = [
          {
            id: nextHexId('0x'),
            marketId: pos.marketId,
            marketTitle: pos.marketTitle,
            sport: pos.sport,
            sideIndex: pos.leg1Side,
            outcomeName: pos.outcomes[pos.leg1Side],
            action: 'SELL',
            orderType: 'MARKET_FOK',
            role: stopCheck.isTimeStop ? 'TIME_STOP_EXIT' : 'STOP_LOSS_EXIT',
            limitPrice: market.books[pos.leg1Side].bestBid,
            avgFillPrice: exec1.avgPrice,
            shares: pos.leg1Shares,
            filledShares: exec1.filledShares,
            reservedUsd: 0,
            feeUsd: exec1.feeUsd,
            status: 'FILLED',
            createdAt: now,
            updatedAt: now,
            reason: stopCheck.reason,
          },
          ...orders,
        ];

        newLogs.push({
          id: nextHexId('log_'),
          timestamp: now,
          type: stopCheck.isTimeStop ? 'TIME_STOP' : 'STOP_LOSS',
          marketTitle: pos.marketTitle,
          sport: pos.sport,
          message: `${stopCheck.reason} · Exited live @ ${(exec1.avgPrice * 100).toFixed(1)}¢ (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)})`,
          amountUsd: pnl,
        });
      }
    }

    // Check live entry signals
    const openUnhedgedCount = positions.filter(
      (p) =>
        p.status === 'LEG1_PENDING' ||
        p.status === 'LEG1_OPEN' ||
        p.status === 'PARTIAL_HEDGE'
    ).length;

    if (openUnhedgedCount < config.maxOpenUnhedged) {
      const currentEquity = Math.max(5, availableCash + reservedInOrders);
      const activeMarketIds = new Set(
        positions
          .filter(
            (p) =>
              p.status === 'LEG1_PENDING' ||
              p.status === 'LEG1_OPEN' ||
              p.status === 'PARTIAL_HEDGE' ||
              p.status === 'PAIRED_LOCKED'
          )
          .map((p) => p.marketId)
      );

      const candidateMarkets = focusMarketId
        ? state.markets.filter((m) => m.id === focusMarketId)
        : state.markets;

      for (const market of candidateMarkets) {
        if (activeMarketIds.has(market.id)) continue;
        const signal = shouldTriggerEntrySignal(market, config);
        if (!signal.enter) continue;

        const leg1Side = signal.side;
        const leg2Side: 0 | 1 = leg1Side === 0 ? 1 : 0;
        const book1 = market.books[leg1Side];

        const targetLeg1Usd = Math.max(
          1.2,
          Math.min(availableCash * 0.45, currentEquity * config.stakePctPerLeg)
        );
        const entryPriceEst = config.makerEntryOnly ? book1.bestBid : book1.bestAsk;
        const maxRiskUsd = Math.max(0.6, currentEquity * 0.045);
        const riskPerShare = Math.max(0.1, config.stopLossCombined - 1.0);
        const maxSharesByRisk = Math.floor((maxRiskUsd / riskPerShare) * 10) / 10;
        const rawShares = Math.floor((targetLeg1Usd / entryPriceEst) * 10) / 10;
        const minShares = Math.max(1, market.minOrderSize || 5);
        const shares = Math.min(rawShares, maxSharesByRisk);
        if (shares < minShares) continue;

        const targetP2Est = Math.max(0.01, Math.round((config.targetCombinedCost - entryPriceEst) * 1000) / 1000);
        const estimatedTotalNeed = shares * (entryPriceEst + targetP2Est) + 0.05;
        if (estimatedTotalNeed > availableCash) continue;

        if (config.makerEntryOnly) {
          const bidCost = Math.round(shares * entryPriceEst * 100) / 100;
          availableCash = Math.round((availableCash - bidCost) * 100) / 100;
          reservedInOrders = Math.round((reservedInOrders + bidCost) * 100) / 100;
          const leg1OrderId = nextHexId('0x');

          const pendingOrder: ClobOrder = {
            id: leg1OrderId,
            marketId: market.id,
            marketTitle: market.title,
            sport: market.sport,
            sideIndex: leg1Side,
            outcomeName: market.outcomes[leg1Side],
            action: 'BUY',
            orderType: 'LIMIT_GTC',
            role: 'LEG_1_ENTRY',
            limitPrice: entryPriceEst,
            avgFillPrice: null,
            shares,
            filledShares: 0,
            reservedUsd: bidCost,
            feeUsd: 0,
            status: 'OPEN',
            createdAt: now,
            updatedAt: now,
            reason: signal.reason,
          };

          const pendingPos: ArbPosition = {
            id: nextHexId('pos_'),
            marketId: market.id,
            marketTitle: market.title,
            sport: market.sport,
            outcomes: market.outcomes,
            leg1Side,
            leg1Price: entryPriceEst,
            leg1Shares: shares,
            leg1CostUsd: bidCost,
            leg1OrderId,
            leg2Side,
            leg2TargetPrice: targetP2Est,
            leg2AvgPrice: null,
            leg2FilledShares: 0,
            leg2CostUsd: 0,
            leg2OrderIds: [],
            status: 'LEG1_PENDING',
            combinedProb: null,
            lockedProfitUsd: null,
            realizedPnlUsd: 0,
            ticksHeld: 0,
            openedTick: state.tickStep,
            openedAt: now,
            closedAt: null,
          };

          orders = [pendingOrder, ...orders];
          positions = [pendingPos, ...positions];
          newLogs.push({
            id: nextHexId('log_'),
            timestamp: now,
            type: 'HEDGE_POST',
            marketTitle: market.title,
            sport: market.sport,
            message: `${signal.reason} (Maker Bid ${shares} sh, min ${minShares})`,
            amountUsd: bidCost,
          });
          break;
        } else {
          const exec1 = simulateBookExecution(book1, 'BUY', shares);
          if (exec1.filledShares < minShares) continue;
          const actualShares = exec1.filledShares;
          const leg1CostUsd = Math.round((actualShares * exec1.avgPrice + exec1.feeUsd) * 100) / 100;
          if (leg1CostUsd > availableCash) continue;
          availableCash = Math.round((availableCash - leg1CostUsd) * 100) / 100;

          const leg1OrderId = nextHexId('0x');
          const leg1Order: ClobOrder = {
            id: leg1OrderId,
            marketId: market.id,
            marketTitle: market.title,
            sport: market.sport,
            sideIndex: leg1Side,
            outcomeName: market.outcomes[leg1Side],
            action: 'BUY',
            orderType: 'MARKET_FOK',
            role: 'LEG_1_ENTRY',
            limitPrice: book1.bestAsk,
            avgFillPrice: exec1.avgPrice,
            shares: actualShares,
            filledShares: actualShares,
            reservedUsd: 0,
            feeUsd: exec1.feeUsd,
            status: 'FILLED',
            createdAt: now,
            updatedAt: now,
            reason: signal.reason,
          };

          const newPos: ArbPosition = {
            id: nextHexId('pos_'),
            marketId: market.id,
            marketTitle: market.title,
            sport: market.sport,
            outcomes: market.outcomes,
            leg1Side,
            leg1Price: Math.round(exec1.avgPrice * 10000) / 10000,
            leg1Shares: actualShares,
            leg1CostUsd,
            leg1OrderId,
            leg2Side,
            leg2TargetPrice: targetP2Est,
            leg2AvgPrice: null,
            leg2FilledShares: 0,
            leg2CostUsd: 0,
            leg2OrderIds: [],
            status: 'LEG1_OPEN',
            combinedProb: null,
            lockedProfitUsd: null,
            realizedPnlUsd: 0,
            ticksHeld: 0,
            openedTick: state.tickStep,
            openedAt: now,
            closedAt: null,
          };

          const exitSetup = postExitOrdersForPosition(
            newPos,
            market,
            config,
            now,
            availableCash,
            reservedInOrders,
            config.targetCombinedCost
          );
          availableCash = exitSetup.availableCash;
          reservedInOrders = exitSetup.reservedInOrders;
          newPos.leg2OrderIds = exitSetup.leg2OrderIds;
          newPos.leg2TargetPrice = exitSetup.primaryTargetPrice;
          newPos.ocoSellOrderId = exitSetup.ocoSellOrderId;
          newPos.ocoSellTargetPrice = exitSetup.ocoSellTargetPrice;

          orders = [...exitSetup.orders, leg1Order, ...orders];
          positions = [newPos, ...positions];
          newLogs.push({
            id: nextHexId('log_'),
            timestamp: now,
            type: 'ENTRY',
            marketTitle: market.title,
            sport: market.sport,
            message: `Taker FOK ${actualShares} ${market.outcomes[leg1Side]} @ ${(exec1.avgPrice * 100).toFixed(1)}¢ (${exec1.levelsWalked} lvl)`,
            amountUsd: leg1CostUsd,
          });
          break;
        }
      }
    }
  }

  const hasChanges =
    newLogs.length > 0 ||
    orders.length !== state.orders.length ||
    (focusMarketId && positions.some((p) => p.marketId === focusMarketId));

  const nextTickStep = focusMarketId ? state.tickStep + 1 : state.tickStep;
  const nextState: BotState = {
    ...state,
    availableCash,
    reservedInOrders,
    realizedPnl,
    mergedCount,
    scalpedCount,
    totalHoldTicks,
    closedTradeCount,
    tickStep: nextTickStep,
    orders: orders.slice(0, 140),
    positions: positions.slice(0, 90),
    logs: newLogs.length > 0 ? [...newLogs, ...state.logs].slice(0, 100) : state.logs,
  };

  // Append equity point on meaningful events or at most once every 5s
  const lastPt = state.equityHistory[state.equityHistory.length - 1];
  if (hasChanges || !lastPt || now - lastPt.t >= 5000) {
    const equity = computeTotalEquity(nextState);
    const nextPoint: EquityPoint = { t: now, label: formatTimeLabel(now), equity, cash: availableCash };
    return {
      ...nextState,
      equityHistory: [...state.equityHistory, nextPoint].slice(-100),
    };
  }

  return nextState;
}

export function placeManualOrder(
  state: BotState,
  marketId: string,
  sideIndex: 0 | 1,
  orderType: 'LIMIT_GTC' | 'MARKET_FOK',
  limitPrice: number,
  shares: number
): BotState {
  const market = state.markets.find((m) => m.id === marketId);
  if (!market || market.phase === 'RESOLVED' || shares <= 0) return state;

  const now = Date.now();
  const cleanShares = Math.round(shares * 100) / 100;

  if (orderType === 'LIMIT_GTC') {
    const cleanPrice = Math.max(0.01, Math.min(0.99, Math.round(limitPrice * 1000) / 1000));
    const needed = Math.round(cleanShares * cleanPrice * 100) / 100;
    if (needed > state.availableCash) return state;

    const order: ClobOrder = {
      id: nextHexId('0x'),
      marketId: market.id,
      marketTitle: market.title,
      sport: market.sport,
      sideIndex,
      outcomeName: market.outcomes[sideIndex],
      action: 'BUY',
      orderType: 'LIMIT_GTC',
      role: 'MANUAL',
      limitPrice: cleanPrice,
      avgFillPrice: null,
      shares: cleanShares,
      filledShares: 0,
      reservedUsd: needed,
      feeUsd: 0,
      status: 'OPEN',
      createdAt: now,
      updatedAt: now,
      reason: `Manual GTC limit buy @ ${(cleanPrice * 100).toFixed(1)}¢`,
    };

    const log: BotLogEntry = {
      id: nextHexId('log_'),
      timestamp: now,
      type: 'HEDGE_POST',
      marketTitle: market.title,
      sport: market.sport,
      message: `Manual GTC Buy ${cleanShares} ${market.outcomes[sideIndex]} @ ${(cleanPrice * 100).toFixed(1)}¢`,
      amountUsd: needed,
    };

    return {
      ...state,
      availableCash: Math.round((state.availableCash - needed) * 100) / 100,
      reservedInOrders: Math.round((state.reservedInOrders + needed) * 100) / 100,
      orders: [order, ...state.orders].slice(0, 140),
      logs: [log, ...state.logs].slice(0, 100),
    };
  }

  const exec = simulateBookExecution(market.books[sideIndex], 'BUY', cleanShares);
  if (exec.filledShares <= 0) return state;
  const cost = Math.round((exec.filledShares * exec.avgPrice + exec.feeUsd) * 100) / 100;
  if (cost > state.availableCash) return state;

  const orderId = nextHexId('0x');
  const order: ClobOrder = {
    id: orderId,
    marketId: market.id,
    marketTitle: market.title,
    sport: market.sport,
    sideIndex,
    outcomeName: market.outcomes[sideIndex],
    action: 'BUY',
    orderType: 'MARKET_FOK',
    role: 'MANUAL',
    limitPrice: market.books[sideIndex].bestAsk,
    avgFillPrice: exec.avgPrice,
    shares: exec.filledShares,
    filledShares: exec.filledShares,
    reservedUsd: 0,
    feeUsd: exec.feeUsd,
    status: 'FILLED',
    createdAt: now,
    updatedAt: now,
    reason: `Manual FOK buy @ ${(exec.avgPrice * 100).toFixed(1)}¢ (${exec.levelsWalked} lvl)`,
  };

  let positions = state.positions.map((p) => ({ ...p, leg2OrderIds: [...p.leg2OrderIds] }));
  const openOppPos = positions.find(
    (p) =>
      p.marketId === market.id &&
      p.leg2Side === sideIndex &&
      (p.status === 'LEG1_OPEN' || p.status === 'PARTIAL_HEDGE')
  );

  if (openOppPos) {
    openOppPos.leg2FilledShares = Math.round((openOppPos.leg2FilledShares + exec.filledShares) * 100) / 100;
    openOppPos.leg2CostUsd = Math.round((openOppPos.leg2CostUsd + cost) * 100) / 100;
    openOppPos.leg2AvgPrice = Math.round((openOppPos.leg2CostUsd / openOppPos.leg2FilledShares) * 1000) / 1000;
    openOppPos.leg2OrderIds.push(orderId);
    if (openOppPos.leg2FilledShares >= openOppPos.leg1Shares - 0.01) {
      openOppPos.status = 'PAIRED_LOCKED';
      openOppPos.combinedProb = Math.round((openOppPos.leg1Price + openOppPos.leg2AvgPrice) * 1000) / 1000;
      openOppPos.lockedProfitUsd =
        Math.round((openOppPos.leg1Shares * 1.0 - (openOppPos.leg1CostUsd + openOppPos.leg2CostUsd)) * 100) / 100;
    } else {
      openOppPos.status = 'PARTIAL_HEDGE';
    }
  } else {
    positions = [
      {
        id: nextHexId('pos_'),
        marketId: market.id,
        marketTitle: market.title,
        sport: market.sport,
        outcomes: market.outcomes,
        leg1Side: sideIndex,
        leg1Price: Math.round(exec.avgPrice * 1000) / 1000,
        leg1Shares: exec.filledShares,
        leg1CostUsd: cost,
        leg1OrderId: orderId,
        leg2Side: sideIndex === 0 ? 1 : 0,
        leg2TargetPrice: Math.max(0.01, Math.round((0.945 - exec.avgPrice) * 1000) / 1000),
        leg2AvgPrice: null,
        leg2FilledShares: 0,
        leg2CostUsd: 0,
        leg2OrderIds: [],
        status: 'LEG1_OPEN',
        combinedProb: null,
        lockedProfitUsd: null,
        realizedPnlUsd: 0,
        ticksHeld: 0,
        openedTick: state.tickStep,
        openedAt: now,
        closedAt: null,
      },
      ...positions,
    ];
  }

  return {
    ...state,
    availableCash: Math.round((state.availableCash - cost) * 100) / 100,
    orders: [order, ...state.orders].slice(0, 140),
    positions: positions.slice(0, 90),
    logs: [
      {
        id: nextHexId('log_'),
        timestamp: now,
        type: 'ENTRY' as const,
        marketTitle: market.title,
        sport: market.sport,
        message: `Manual FOK filled ${exec.filledShares} ${market.outcomes[sideIndex]} @ ${(exec.avgPrice * 100).toFixed(1)}¢ (${exec.levelsWalked} lvl)`,
        amountUsd: cost,
      },
      ...state.logs,
    ].slice(0, 100),
  };
}

export function cancelClobOrder(state: BotState, orderId: string): BotState {
  const target = state.orders.find((o) => o.id === orderId);
  if (!target || (target.status !== 'OPEN' && target.status !== 'PARTIAL')) return state;

  const now = Date.now();
  const orders = state.orders.map((o) =>
    o.id === orderId
      ? { ...o, status: 'CANCELLED' as const, reservedUsd: 0, updatedAt: now }
      : o
  );

  return {
    ...state,
    availableCash: Math.round((state.availableCash + target.reservedUsd) * 100) / 100,
    reservedInOrders: Math.round(Math.max(0, state.reservedInOrders - target.reservedUsd) * 100) / 100,
    orders,
    logs: [
      {
        id: nextHexId('log_'),
        timestamp: now,
        type: 'SYSTEM' as const,
        marketTitle: target.marketTitle,
        sport: target.sport,
        message: `Cancelled GTC order ${target.id} ($${target.reservedUsd.toFixed(2)} released)`,
      },
      ...state.logs,
    ].slice(0, 100),
  };
}

export function forcePositionAction(
  state: BotState,
  positionId: string,
  action: 'FORCE_HEDGE' | 'SCRATCH_EXIT'
): BotState {
  const pos = state.positions.find((p) => p.id === positionId);
  if (!pos || (pos.status !== 'LEG1_OPEN' && pos.status !== 'PARTIAL_HEDGE')) return state;

  const market = state.markets.find((m) => m.id === pos.marketId);
  if (!market || market.phase === 'RESOLVED') return state;

  const now = Date.now();
  let availableCash = state.availableCash;
  let reservedInOrders = state.reservedInOrders;
  let realizedPnl = state.realizedPnl;
  let mergedCount = state.mergedCount;
  let totalHoldTicks = state.totalHoldTicks;
  let closedTradeCount = state.closedTradeCount;

  let orders = state.orders.map((o) => {
    if (
      (pos.leg2OrderIds.includes(o.id) || pos.ocoSellOrderId === o.id) &&
      (o.status === 'OPEN' || o.status === 'PARTIAL')
    ) {
      availableCash = Math.round((availableCash + o.reservedUsd) * 100) / 100;
      reservedInOrders = Math.round(Math.max(0, reservedInOrders - o.reservedUsd) * 100) / 100;
      return { ...o, status: 'CANCELLED' as const, reservedUsd: 0, updatedAt: now };
    }
    return o;
  });

  if (action === 'FORCE_HEDGE') {
    const neededShares = Math.round((pos.leg1Shares - pos.leg2FilledShares) * 100) / 100;
    if (neededShares <= 0) return state;

    const exec = simulateBookExecution(market.books[pos.leg2Side], 'BUY', neededShares);
    const cost = Math.round((exec.filledShares * exec.avgPrice + exec.feeUsd) * 100) / 100;
    if (exec.filledShares <= 0 || cost > availableCash) return state;

    availableCash = Math.round((availableCash - cost) * 100) / 100;
    const ordId = nextHexId('0x');
    orders = [
      {
        id: ordId,
        marketId: pos.marketId,
        marketTitle: pos.marketTitle,
        sport: pos.sport,
        sideIndex: pos.leg2Side,
        outcomeName: pos.outcomes[pos.leg2Side],
        action: 'BUY',
        orderType: 'MARKET_FOK',
        role: 'LEG_2_HEDGE',
        limitPrice: market.books[pos.leg2Side].bestAsk,
        avgFillPrice: exec.avgPrice,
        shares: exec.filledShares,
        filledShares: exec.filledShares,
        reservedUsd: 0,
        feeUsd: exec.feeUsd,
        status: 'FILLED',
        createdAt: now,
        updatedAt: now,
        reason: `Manual hedge & CTF merge @ ${(exec.avgPrice * 100).toFixed(1)}¢`,
      },
      ...orders,
    ];

    const totalLeg2Shares = Math.round((pos.leg2FilledShares + exec.filledShares) * 100) / 100;
    const totalLeg2Cost = Math.round((pos.leg2CostUsd + cost) * 100) / 100;
    const avg2 = Math.round((totalLeg2Cost / totalLeg2Shares) * 1000) / 1000;
    const combined = Math.round((pos.leg1Price + avg2) * 1000) / 1000;
    const locked = Math.round((pos.leg1Shares * 1.0 - (pos.leg1CostUsd + totalLeg2Cost)) * 100) / 100;

    const mergePayout = Math.round(pos.leg1Shares * 1.0 * 100) / 100;
    availableCash = Math.round((availableCash + mergePayout) * 100) / 100;
    realizedPnl = Math.round((realizedPnl + locked) * 100) / 100;
    mergedCount += 1;
    totalHoldTicks += pos.ticksHeld;
    closedTradeCount += 1;

    const positions = state.positions.map((p) =>
      p.id === pos.id
        ? {
            ...p,
            leg2FilledShares: totalLeg2Shares,
            leg2CostUsd: totalLeg2Cost,
            leg2AvgPrice: avg2,
            leg2OrderIds: [...p.leg2OrderIds, ordId],
            status: 'MERGED_INSTANT' as const,
            combinedProb: combined,
            lockedProfitUsd: locked,
            realizedPnlUsd: locked,
            closedAt: now,
          }
        : p
    );

    return {
      ...state,
      availableCash,
      reservedInOrders,
      realizedPnl,
      mergedCount,
      totalHoldTicks,
      closedTradeCount,
      orders,
      positions,
      logs: [
        {
          id: nextHexId('log_'),
          timestamp: now,
          type: 'MERGE' as const,
          marketTitle: pos.marketTitle,
          sport: pos.sport,
          message: `Manual hedge @ ${(exec.avgPrice * 100).toFixed(1)}¢ · CTF Merged -> $${mergePayout.toFixed(2)} (${locked >= 0 ? '+' : ''}$${locked.toFixed(2)})`,
          amountUsd: locked,
        },
        ...state.logs,
      ].slice(0, 100),
    };
  }

  const exec1 = simulateBookExecution(market.books[pos.leg1Side], 'SELL', pos.leg1Shares);
  const proceeds1 = Math.max(0, exec1.filledShares * exec1.avgPrice - exec1.feeUsd);
  let proceeds2 = 0;
  if (pos.leg2FilledShares > 0) {
    const exec2 = simulateBookExecution(market.books[pos.leg2Side], 'SELL', pos.leg2FilledShares);
    proceeds2 = Math.max(0, exec2.filledShares * exec2.avgPrice - exec2.feeUsd);
  }
  const totalProceeds = Math.round((proceeds1 + proceeds2) * 100) / 100;
  const totalCost = Math.round((pos.leg1CostUsd + pos.leg2CostUsd) * 100) / 100;
  const pnl = Math.round((totalProceeds - totalCost) * 100) / 100;

  availableCash = Math.round((availableCash + totalProceeds) * 100) / 100;
  realizedPnl = Math.round((realizedPnl + pnl) * 100) / 100;
  totalHoldTicks += pos.ticksHeld;
  closedTradeCount += 1;

  orders = [
    {
      id: nextHexId('0x'),
      marketId: pos.marketId,
      marketTitle: pos.marketTitle,
      sport: pos.sport,
      sideIndex: pos.leg1Side,
      outcomeName: pos.outcomes[pos.leg1Side],
      action: 'SELL',
      orderType: 'MARKET_FOK',
      role: 'STOP_LOSS_EXIT',
      limitPrice: market.books[pos.leg1Side].bestBid,
      avgFillPrice: exec1.avgPrice,
      shares: pos.leg1Shares,
      filledShares: exec1.filledShares,
      reservedUsd: 0,
      feeUsd: exec1.feeUsd,
      status: 'FILLED',
      createdAt: now,
      updatedAt: now,
      reason: 'Manual live scratch exit',
    },
    ...orders,
  ];

  const positions = state.positions.map((p) =>
    p.id === pos.id
      ? { ...p, status: 'STOPPED_OUT' as const, realizedPnlUsd: pnl, closedAt: now }
      : p
  );

  return {
    ...state,
    availableCash,
    reservedInOrders,
    realizedPnl,
    totalHoldTicks,
    closedTradeCount,
    orders,
    positions,
    logs: [
      {
        id: nextHexId('log_'),
        timestamp: now,
        type: 'STOP_LOSS' as const,
        marketTitle: pos.marketTitle,
        sport: pos.sport,
        message: `Manual scratch exit live @ ${(exec1.avgPrice * 100).toFixed(1)}¢ (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)})`,
        amountUsd: pnl,
      },
      ...state.logs,
    ].slice(0, 100),
  };
}
