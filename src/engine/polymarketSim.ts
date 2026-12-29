import type {
  DiscoveredApiMarket,
  OrderBookLevel,
  SimMarket,
  SportType,
  TokenOrderBook,
} from '../types/trading';

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function roundCents(val: number): number {
  return Math.round(clamp(val, 0.01, 0.99) * 100) / 100;
}

export function buildOrderBook(fairProb: number, liquidity: number, spreadHint = 0.02): TokenOrderBook {
  const halfSpread = Math.max(0.01, Math.round((spreadHint / 2) * 100) / 100);
  const bestBid = roundCents(fairProb - halfSpread);
  const bestAsk = roundCents(Math.max(bestBid + 0.01, fairProb + halfSpread));
  const depthScale = Math.max(15, Math.min(300, Math.round(liquidity / 200)));

  const bids: OrderBookLevel[] = [];
  const asks: OrderBookLevel[] = [];

  for (let i = 0; i < 6; i++) {
    const bidPrice = roundCents(bestBid - i * 0.01);
    const askPrice = roundCents(bestAsk + i * 0.01);
    const bidSize = Math.round(depthScale * (1 + i * 0.45) * (0.85 + Math.random() * 0.35));
    const askSize = Math.round(depthScale * (1 + i * 0.45) * (0.85 + Math.random() * 0.35));
    if (!bids.some((b) => b.price === bidPrice)) {
      bids.push({ price: bidPrice, size: bidSize });
    }
    if (!asks.some((a) => a.price === askPrice)) {
      asks.push({ price: askPrice, size: askSize });
    }
  }

  return {
    bids,
    asks,
    bestBid,
    bestAsk,
    mid: roundCents((bestBid + bestAsk) / 2),
    spread: Math.round((bestAsk - bestBid) * 100) / 100,
  };
}

export function buildPairedBooks(
  fairProbA: number,
  liquidity: number,
  spreadHint = 0.02
): [TokenOrderBook, TokenOrderBook] {
  const probA = clamp(fairProbA, 0.03, 0.97);
  const probB = clamp(1 - probA, 0.03, 0.97);
  return [
    buildOrderBook(probA, liquidity, spreadHint),
    buildOrderBook(probB, liquidity, spreadHint),
  ];
}

export function simulateBookExecution(
  book: TokenOrderBook,
  action: 'BUY' | 'SELL',
  sharesNeeded: number
): { avgPrice: number; filledShares: number; feeUsd: number } {
  const levels = action === 'BUY' ? book.asks : book.bids;
  let remaining = sharesNeeded;
  let totalCost = 0;
  let totalFilled = 0;

  for (const level of levels) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, level.size);
    totalCost += take * level.price;
    totalFilled += take;
    remaining -= take;
  }

  if (totalFilled === 0) {
    const fallbackPrice = action === 'BUY' ? book.bestAsk : book.bestBid;
    return { avgPrice: fallbackPrice, filledShares: 0, feeUsd: 0 };
  }

  const avgPrice = Math.round((totalCost / totalFilled) * 1000) / 1000;
  const feeUsd = Math.round(totalCost * 0.0015 * 1000) / 1000;
  return {
    avgPrice,
    filledShares: Math.round(totalFilled * 100) / 100,
    feeUsd,
  };
}

interface MatchTemplate {
  sport: SportType;
  title: string;
  question: string;
  outcomes: [string, string];
  baseProb: number;
  liquidity: number;
  marketKind?: 'BTTS' | 'OU25' | 'WINNER';
  map2FavoredSide?: 0 | 1;
  isSingleMap?: boolean;
}

const MATCH_TEMPLATES: MatchTemplate[] = [
  {
    sport: 'Crypto',
    title: 'BTC 15m Up or Down',
    question: 'Will Bitcoin finish higher over the active 15-minute candle?',
    outcomes: ['Up', 'Down'],
    baseProb: 0.50,
    liquidity: 85000,
  },
  {
    sport: 'Crypto',
    title: 'ETH 15m Up or Down',
    question: 'Will Ethereum finish higher over the active 15-minute candle?',
    outcomes: ['Up', 'Down'],
    baseProb: 0.50,
    liquidity: 62000,
  },
  {
    sport: 'Crypto',
    title: 'SOL 1h Up or Down',
    question: 'Will Solana close positive on the hourly candle?',
    outcomes: ['Up', 'Down'],
    baseProb: 0.50,
    liquidity: 48000,
  },
  {
    sport: 'NBA',
    title: 'NBA Q2 Winner: Celtics @ Knicks',
    question: 'NBA 2nd Quarter Winner: Boston Celtics vs New York Knicks',
    outcomes: ['Celtics', 'Knicks'],
    baseProb: 0.52,
    liquidity: 54000,
  },
  {
    sport: 'NBA',
    title: 'NBA Live: Nuggets @ Timberwolves',
    question: 'NBA Moneyline: Denver Nuggets vs Minnesota Timberwolves',
    outcomes: ['Nuggets', 'Timberwolves'],
    baseProb: 0.49,
    liquidity: 64000,
  },
  {
    sport: 'NBA',
    title: 'NBA Live: Warriors @ Lakers',
    question: 'NBA Moneyline: Golden State Warriors vs Los Angeles Lakers',
    outcomes: ['Warriors', 'Lakers'],
    baseProb: 0.47,
    liquidity: 78000,
  },
  {
    sport: 'Tennis',
    title: 'WTA Rome: Zheng vs Pegula',
    question: 'WTA Rome Semifinal: Qinwen Zheng vs Jessica Pegula',
    outcomes: ['Zheng', 'Pegula'],
    baseProb: 0.48,
    liquidity: 22400,
  },
  {
    sport: 'Tennis',
    title: 'ATP Madrid: Rune vs Musetti',
    question: 'ATP Madrid Quarterfinal: Holger Rune vs Lorenzo Musetti',
    outcomes: ['Rune', 'Musetti'],
    baseProb: 0.51,
    liquidity: 24800,
  },
  {
    sport: 'Esports',
    title: 'CS2 Mirage Map 1: Vitality vs NAVI',
    question: 'CS2 Map 1 Winner (Mirage): Team Vitality vs Natus Vincere',
    outcomes: ['Vitality', 'NAVI'],
    baseProb: 0.52,
    liquidity: 26500,
    isSingleMap: true,
  },
  {
    sport: 'Esports',
    title: 'Valorant Haven Map 2: Fnatic vs Liquid',
    question: 'Valorant Map 2 Winner (Haven): Fnatic vs Team Liquid',
    outcomes: ['Fnatic', 'Liquid'],
    baseProb: 0.48,
    liquidity: 23400,
    isSingleMap: true,
  },
  {
    sport: 'NFL',
    title: 'NFL: Bills @ Chiefs',
    question: 'NFL Moneyline: Buffalo Bills vs Kansas City Chiefs',
    outcomes: ['Bills', 'Chiefs'],
    baseProb: 0.49,
    liquidity: 92000,
  },
  {
    sport: 'Football',
    title: 'EPL: Arsenal vs Liverpool (BTTS)',
    question: 'Premier League: Arsenal vs Liverpool — Both Teams to Score?',
    outcomes: ['BTTS Yes', 'BTTS No'],
    baseProb: 0.55,
    liquidity: 34000,
    marketKind: 'BTTS',
  },
];

let marketCounter = 100;

export function createSimulatedMarket(template: MatchTemplate, startLive = true): SimMarket {
  marketCounter += 1;
  const jitter = (Math.random() - 0.5) * 0.04;
  const probA = clamp(Math.round((template.baseProb + jitter) * 100) / 100, 0.36, 0.64);
  const id = `sim-${template.sport.toLowerCase()}-${marketCounter}`;

  const meta =
    template.sport === 'Crypto'
      ? { strikeDeltaPct: 0, candleMinutesLeft: 15 }
      : template.sport === 'Tennis'
        ? { setsA: 0, setsB: 0, gamesA: 0, gamesB: 0 }
        : template.sport === 'NBA' || template.sport === 'NFL'
          ? { period: 1, scoreA: 0, scoreB: 0 }
          : template.sport === 'Esports'
            ? {
                mapNumber: 1,
                mapsA: 0,
                mapsB: 0,
                roundsA: 0,
                roundsB: 0,
                map2FavoredSide: template.map2FavoredSide ?? 1,
                isSingleMap: template.isSingleMap ?? true,
              }
            : { minute: 0, goalsA: 0, goalsB: 0, marketKind: template.marketKind ?? 'BTTS' };

  const phase = startLive ? 'LIVE' : 'PRE_MATCH';
  const progress = startLive ? 0.05 : 0;

  return {
    id,
    title: template.title,
    question: template.question,
    sport: template.sport,
    source: 'sim-live',
    outcomes: template.outcomes,
    tokenIds: [`tok_${id}_a`, `tok_${id}_b`],
    phase,
    clockLabel: startLive ? getInitialClock(template.sport) : 'Pre-Match',
    scoreLabel: getScoreLabel(template.sport, meta),
    progress,
    preMatchProb: [probA, roundCents(1 - probA)],
    prevFairProb: [probA, roundCents(1 - probA)],
    fairProb: [probA, roundCents(1 - probA)],
    books: buildPairedBooks(probA, template.liquidity, 0.02),
    volume24h: Math.round(template.liquidity * (2.6 + Math.random() * 2.2)),
    liquidity: template.liquidity,
    polymarketUrl: 'https://polymarket.com',
    lastEvent: startLive ? 'Live CLOB streaming' : 'Pre-match book open',
    resolvedOutcome: null,
    sportMeta: meta,
    tickCount: 0,
  };
}

function getInitialClock(sport: SportType): string {
  switch (sport) {
    case 'Crypto':
      return '15m Candle · 14m left';
    case 'Tennis':
      return 'Set 1 · 0-0';
    case 'NBA':
      return 'Q1 · 11:20';
    case 'Esports':
      return 'Map 1 · Rd 1';
    case 'NFL':
      return 'Q1 · 13:45';
    case 'Football':
      return "2' · 1st Half";
    default:
      return 'Live';
  }
}

function getScoreLabel(sport: SportType, meta: SimMarket['sportMeta']): string {
  if (sport === 'Crypto') {
    const delta = meta.strikeDeltaPct ?? 0;
    return `${delta >= 0 ? '+' : ''}${delta.toFixed(2)}%`;
  }
  if (sport === 'Tennis') {
    return `Sets ${meta.setsA ?? 0}-${meta.setsB ?? 0} (${meta.gamesA ?? 0}-${meta.gamesB ?? 0})`;
  }
  if (sport === 'NBA' || sport === 'NFL') {
    return `${meta.scoreA ?? 0} - ${meta.scoreB ?? 0}`;
  }
  if (sport === 'Esports') {
    return meta.isSingleMap
      ? `Rds ${meta.roundsA ?? 0}-${meta.roundsB ?? 0}`
      : `Maps ${meta.mapsA ?? 0}-${meta.mapsB ?? 0} (${meta.roundsA ?? 0}-${meta.roundsB ?? 0})`;
  }
  if (sport === 'Football') {
    return `${meta.goalsA ?? 0} - ${meta.goalsB ?? 0}`;
  }
  return 'Active';
}

export function createInitialMarkets(): SimMarket[] {
  return MATCH_TEMPLATES.map((tpl, idx) => createSimulatedMarket(tpl, idx < 10));
}

export function spawnReplacementMarket(sport: SportType): SimMarket {
  const pool = MATCH_TEMPLATES.filter((m) => m.sport === sport);
  const chosen = pool[Math.floor(Math.random() * pool.length)] || MATCH_TEMPLATES[0];
  return createSimulatedMarket(chosen, true);
}

export function mergeApiMarkets(
  existing: SimMarket[],
  apiMarkets: DiscoveredApiMarket[]
): SimMarket[] {
  const simOnly = existing.filter((m) => m.source === 'sim-live');
  const existingApiMap = new Map(
    existing.filter((m) => m.source === 'polymarket-live').map((m) => [m.id, m])
  );

  const mappedApi: SimMarket[] = apiMarkets.slice(0, 18).map((api) => {
    const prev = existingApiMap.get(api.id);
    if (prev) {
      return {
        ...prev,
        fairProb: [api.prices[0], api.prices[1]],
        books: buildPairedBooks(api.prices[0], Math.max(1500, api.liquidity), Math.min(0.03, api.spread)),
        volume24h: api.volume24h,
        liquidity: api.liquidity,
      };
    }

    return {
      id: api.id,
      title: api.title,
      question: api.question,
      sport: api.sport,
      source: 'polymarket-live',
      outcomes: api.outcomes,
      tokenIds: api.tokenIds,
      phase: 'LIVE',
      clockLabel: 'Polymarket Live',
      scoreLabel: `${Math.round(api.prices[0] * 100)}¢ / ${Math.round(api.prices[1] * 100)}¢`,
      progress: 0.25,
      preMatchProb: [api.prices[0], api.prices[1]],
      fairProb: [api.prices[0], api.prices[1]],
      books: buildPairedBooks(api.prices[0], Math.max(1500, api.liquidity), Math.min(0.03, api.spread)),
      volume24h: api.volume24h,
      liquidity: api.liquidity,
      polymarketUrl: api.polymarketUrl,
      lastEvent: 'Synced from Polymarket Gamma CLOB',
      resolvedOutcome: null,
      sportMeta: { period: 1, scoreA: 0, scoreB: 0, minute: 15, goalsA: 0, goalsB: 0 },
      tickCount: 0,
    };
  });

  return [...simOnly, ...mappedApi];
}

export function advanceMarketTick(market: SimMarket): SimMarket {
  if (market.phase === 'RESOLVED') return market;

  // Real Polymarket live markets simulate realistic micro-volatility wicks around synced price
  if (market.source === 'polymarket-live') {
    const revert = (market.preMatchProb[0] - market.fairProb[0]) * 0.22;
    const shock = (Math.random() - 0.5) * 0.045;
    const nextProb = clamp(market.fairProb[0] + revert + shock, 0.08, 0.92);
    const nextProbRounded = Math.round(nextProb * 1000) / 1000;
    return {
      ...market,
      tickCount: market.tickCount + 1,
      prevFairProb: market.fairProb,
      fairProb: [nextProbRounded, Math.round((1 - nextProbRounded) * 1000) / 1000],
      books: buildPairedBooks(nextProbRounded, Math.max(2000, market.liquidity), 0.02),
      scoreLabel: `${Math.round(nextProbRounded * 100)}¢ / ${Math.round((1 - nextProbRounded) * 100)}¢`,
    };
  }

  const nextTick = market.tickCount + 1;

  if (market.phase === 'PRE_MATCH') {
    if (nextTick >= 3) {
      return {
        ...market,
        phase: 'LIVE',
        tickCount: nextTick,
        prevFairProb: market.fairProb,
        clockLabel: getInitialClock(market.sport),
        lastEvent: 'Event live · Fast CLOB flow active',
      };
    }
    const drift = (Math.random() - 0.5) * 0.015;
    const pA = clamp(market.fairProb[0] + drift, 0.30, 0.70);
    const pARounded = Math.round(pA * 1000) / 1000;
    return {
      ...market,
      tickCount: nextTick,
      prevFairProb: market.fairProb,
      fairProb: [pARounded, Math.round((1 - pARounded) * 1000) / 1000],
      books: buildPairedBooks(pARounded, market.liquidity, 0.02),
    };
  }

  const meta = { ...market.sportMeta };
  let probA = market.fairProb[0];
  let progress = market.progress;
  let clockLabel = market.clockLabel;
  let lastEvent = market.lastEvent;
  let resolvedOutcome: 0 | 1 | null = null;

  if (market.sport === 'Crypto') {
    progress = Math.min(1, progress + 0.045);
    const minsLeft = Math.max(0, Math.round((1 - progress) * 15));
    meta.candleMinutesLeft = minsLeft;
    clockLabel = `15m Candle · ${minsLeft}m left`;

    // Mean-reverting micro-wicks (spot impulses + partial pullbacks)
    const prevDelta = meta.strikeDeltaPct ?? 0;
    const impulse = (Math.random() - 0.5) * 0.24;
    const meanRev = -prevDelta * 0.24;
    const nextDelta = clamp(prevDelta + impulse + meanRev, -0.8, 0.8);
    meta.strikeDeltaPct = Math.round(nextDelta * 100) / 100;

    const sensitivity = 2.6 + progress * 3.8;
    probA = clamp(1 / (1 + Math.exp(-(nextDelta * sensitivity))), 0.04, 0.96);

    if (Math.abs(impulse) > 0.08) {
      lastEvent =
        impulse > 0
          ? `Spot wick up (+${impulse.toFixed(2)}%)`
          : `Spot wick down (${impulse.toFixed(2)}%)`;
    }

    if (progress >= 1) {
      resolvedOutcome = nextDelta >= 0 ? 0 : 1;
      lastEvent = `Candle closed ${nextDelta >= 0 ? 'Up' : 'Down'} (${nextDelta >= 0 ? '+' : ''}${nextDelta.toFixed(2)}%)`;
    }
  } else if (market.sport === 'Tennis') {
    progress = Math.min(1, progress + 0.032);
    const setsA = meta.setsA ?? 0;
    const setsB = meta.setsB ?? 0;
    let gamesA = meta.gamesA ?? 0;
    let gamesB = meta.gamesB ?? 0;

    // High-break-rate WTA/clay oscillation around pre-match parity
    const parityPull = (market.preMatchProb[0] - probA) * 0.45;
    const aWinsGame = Math.random() < clamp(market.preMatchProb[0] + parityPull * 0.35 + (Math.random() - 0.5) * 0.24, 0.32, 0.68);
    const isBreak = Math.random() < 0.42;
    if (aWinsGame) {
      gamesA += 1;
      probA = clamp(probA + (isBreak ? 0.08 : 0.025), 0.08, 0.92);
      if (isBreak) lastEvent = `${market.outcomes[0]} breaks serve`;
    } else {
      gamesB += 1;
      probA = clamp(probA - (isBreak ? 0.08 : 0.025), 0.08, 0.92);
      if (isBreak) lastEvent = `${market.outcomes[1]} breaks serve`;
    }

    if ((gamesA >= 6 && gamesA - gamesB >= 2) || gamesA === 7) {
      meta.setsA = setsA + 1;
      gamesA = 0;
      gamesB = 0;
      probA = clamp(probA + 0.11, 0.08, 0.96);
      lastEvent = `${market.outcomes[0]} wins Set ${setsA + setsB + 1}`;
    } else if ((gamesB >= 6 && gamesB - gamesA >= 2) || gamesB === 7) {
      meta.setsB = setsB + 1;
      gamesA = 0;
      gamesB = 0;
      probA = clamp(probA - 0.11, 0.04, 0.92);
      lastEvent = `${market.outcomes[1]} wins Set ${setsA + setsB + 1}`;
    }

    meta.gamesA = gamesA;
    meta.gamesB = gamesB;
    const curSet = (meta.setsA ?? 0) + (meta.setsB ?? 0) + 1;
    clockLabel = `Set ${Math.min(3, curSet)} · ${gamesA}-${gamesB}`;

    if ((meta.setsA ?? 0) >= 2) {
      resolvedOutcome = 0;
      progress = 1;
    } else if ((meta.setsB ?? 0) >= 2) {
      resolvedOutcome = 1;
      progress = 1;
    }
  } else if (market.sport === 'NBA') {
    progress = Math.min(1, progress + 0.036);
    const quarter = Math.min(4, Math.floor(progress * 4) + 1);
    meta.period = quarter;
    const remMins = Math.max(0, Math.round((1 - ((progress * 4) % 1)) * 12));
    clockLabel = `Q${quarter} · ${String(remMins).padStart(2, '0')}:00`;

    // Fast mean-reverting NBA runs (rubber-band momentum)
    const curMargin = (meta.scoreA ?? 0) - (meta.scoreB ?? 0);
    const rubberBand = clamp(-curMargin * 0.018, -0.18, 0.18);
    const runSwing = Math.random() < 0.45;
    const dir = Math.random() < clamp(market.preMatchProb[0] + rubberBand, 0.25, 0.75) ? 1 : -1;
    const ptsA = dir > 0 ? (runSwing ? 8 : 4) : runSwing ? 2 : 3;
    const ptsB = dir < 0 ? (runSwing ? 8 : 4) : runSwing ? 2 : 3;

    meta.scoreA = (meta.scoreA ?? 0) + ptsA;
    meta.scoreB = (meta.scoreB ?? 0) + ptsB;
    const margin = (meta.scoreA ?? 0) - (meta.scoreB ?? 0);

    const timeWeight = 0.06 + progress * 0.13;
    const preBias = (market.preMatchProb[0] - 0.5) * (1 - progress) * 1.3;
    probA = clamp(1 / (1 + Math.exp(-(margin * timeWeight + preBias))), 0.04, 0.96);

    if (runSwing) {
      lastEvent =
        dir > 0
          ? `${market.outcomes[0]} 8-2 run`
          : `${market.outcomes[1]} 8-2 run`;
    }

    if (progress >= 1) {
      if (meta.scoreA === meta.scoreB) meta.scoreA = (meta.scoreA ?? 0) + 3;
      resolvedOutcome = (meta.scoreA ?? 0) > (meta.scoreB ?? 0) ? 0 : 1;
    }
  } else if (market.sport === 'Esports') {
    progress = Math.min(1, progress + 0.045);
    let roundsA = meta.roundsA ?? 0;
    let roundsB = meta.roundsB ?? 0;

    // Single-map gun/eco swings: pistol swing early, gun-round mean-reversion mid-half
    const roundMargin = roundsA - roundsB;
    const econBalance = clamp(-roundMargin * 0.035, -0.16, 0.16);
    const aWinsRound = Math.random() < clamp(market.preMatchProb[0] + econBalance + (Math.random() - 0.5) * 0.16, 0.28, 0.72);
    if (aWinsRound) {
      roundsA += 1;
      probA = clamp(probA + 0.055, 0.06, 0.94);
    } else {
      roundsB += 1;
      probA = clamp(probA - 0.055, 0.06, 0.94);
    }

    meta.roundsA = roundsA;
    meta.roundsB = roundsB;
    clockLabel = `Map 1 · Rd ${roundsA + roundsB}`;
    lastEvent = aWinsRound
      ? `${market.outcomes[0]} wins round (${roundsA}-${roundsB})`
      : `${market.outcomes[1]} wins round (${roundsA}-${roundsB})`;

    if (roundsA >= 13 && roundsA - roundsB >= 2) {
      resolvedOutcome = 0;
      progress = 1;
    } else if (roundsB >= 13 && roundsB - roundsA >= 2) {
      resolvedOutcome = 1;
      progress = 1;
    } else if (roundsA + roundsB >= 24) {
      resolvedOutcome = roundsA >= roundsB ? 0 : 1;
      progress = 1;
    }
  } else if (market.sport === 'NFL') {
    progress = Math.min(1, progress + 0.034);
    const quarter = Math.min(4, Math.floor(progress * 4) + 1);
    meta.period = quarter;
    const remMins = Math.max(0, Math.round((1 - ((progress * 4) % 1)) * 15));
    clockLabel = `Q${quarter} · ${String(remMins).padStart(2, '0')}:00`;

    const eventRoll = Math.random();
    if (eventRoll < 0.25) {
      const side = Math.random() < probA ? 0 : 1;
      if (side === 0) {
        meta.scoreA = (meta.scoreA ?? 0) + 7;
        lastEvent = `${market.outcomes[0]} Touchdown`;
      } else {
        meta.scoreB = (meta.scoreB ?? 0) + 7;
        lastEvent = `${market.outcomes[1]} Touchdown`;
      }
    } else if (eventRoll < 0.42) {
      const side = Math.random() < 0.5 ? 0 : 1;
      if (side === 0) {
        meta.scoreA = (meta.scoreA ?? 0) + 3;
        lastEvent = `${market.outcomes[0]} Field Goal`;
      } else {
        meta.scoreB = (meta.scoreB ?? 0) + 3;
        lastEvent = `${market.outcomes[1]} Field Goal`;
      }
    } else if (eventRoll < 0.55) {
      const turnoverForA = Math.random() < 0.5;
      probA = clamp(probA + (turnoverForA ? 0.07 : -0.07), 0.05, 0.95);
      lastEvent = turnoverForA
        ? `${market.outcomes[0]} turnover swing`
        : `${market.outcomes[1]} turnover swing`;
    }

    const margin = (meta.scoreA ?? 0) - (meta.scoreB ?? 0);
    const timeWeight = 0.08 + progress * 0.2;
    const preBias = (market.preMatchProb[0] - 0.5) * (1 - progress) * 1.2;
    probA = clamp(1 / (1 + Math.exp(-(margin * timeWeight + preBias))), 0.04, 0.96);

    if (progress >= 1) {
      if (meta.scoreA === meta.scoreB) meta.scoreA = (meta.scoreA ?? 0) + 3;
      resolvedOutcome = (meta.scoreA ?? 0) > (meta.scoreB ?? 0) ? 0 : 1;
    }
  } else {
    // Football (realistic ~2.4 total goals across 90 minutes)
    progress = Math.min(1, progress + 0.035);
    const minute = Math.min(90, Math.round(progress * 90));
    meta.minute = minute;
    clockLabel = `${minute}' · ${minute <= 45 ? '1st Half' : '2nd Half'}`;

    let gA = meta.goalsA ?? 0;
    let gB = meta.goalsB ?? 0;
    const goalRoll = Math.random();
    if (goalRoll < 0.042) {
      if (Math.random() < 0.52) {
        gA += 1;
        lastEvent = `Goal Home team (${minute}')`;
      } else {
        gB += 1;
        lastEvent = `Goal Away team (${minute}')`;
      }
    }
    meta.goalsA = gA;
    meta.goalsB = gB;

    if (meta.marketKind === 'BTTS') {
      if (gA > 0 && gB > 0) {
        probA = 0.99;
        resolvedOutcome = 0;
        progress = 1;
        lastEvent = `Both teams scored (${gA}-${gB}) · BTTS Yes`;
      } else {
        const rem = Math.max(0.02, 1 - progress);
        const bothNeededProb = gA === 0 && gB === 0 ? 0.55 * rem : 0.68 * Math.sqrt(rem);
        probA = clamp(bothNeededProb, 0.04, 0.92);
      }
    } else {
      const total = gA + gB;
      if (total >= 3) {
        probA = 0.99;
        resolvedOutcome = 0;
        progress = 1;
        lastEvent = `Over 2.5 Goals hit (${gA}-${gB})`;
      } else {
        const rem = Math.max(0.02, 1 - progress);
        probA = clamp((total === 2 ? 0.85 : total === 1 ? 0.52 : 0.36) * Math.sqrt(rem), 0.04, 0.92);
      }
    }

    if (progress >= 1 && resolvedOutcome === null) {
      resolvedOutcome =
        meta.marketKind === 'BTTS'
          ? gA > 0 && gB > 0
            ? 0
            : 1
          : gA + gB >= 3
            ? 0
            : 1;
    }
  }

  const pARounded = Math.round(probA * 1000) / 1000;
  const pBRounded = Math.round((1 - pARounded) * 1000) / 1000;
  const nextPhase = resolvedOutcome !== null ? 'RESOLVED' : 'LIVE';

  return {
    ...market,
    phase: nextPhase,
    clockLabel: resolvedOutcome !== null ? 'Final · Settled' : clockLabel,
    scoreLabel: getScoreLabel(market.sport, meta),
    progress,
    prevFairProb: market.fairProb,
    fairProb: [pARounded, pBRounded],
    books: buildPairedBooks(pARounded, market.liquidity, 0.02),
    lastEvent,
    resolvedOutcome,
    sportMeta: meta,
    tickCount: nextTick,
  };
}
