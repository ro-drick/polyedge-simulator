import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const GAMMA_BASE = 'https://gamma-api.polymarket.com';
const CLOB_BASE = 'https://clob.polymarket.com';

interface GammaMarket {
  id: string;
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

export interface DiscoveredMarketPayload {
  id: string;
  eventId: string;
  title: string;
  question: string;
  slug: string;
  sport: 'Crypto' | 'Tennis' | 'NBA' | 'Esports' | 'NFL' | 'Football' | 'Macro';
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
): 'Crypto' | 'Tennis' | 'NBA' | 'Esports' | 'NFL' | 'Football' | 'Macro' {
  const blob = `${title} ${question} ${tags.map((t) => `${t.slug || ''} ${t.label || ''}`).join(' ')}`.toLowerCase();

  if (/\b(btc|bitcoin|eth|ethereum|sol|solana|xrp|crypto|up or down|above \$|price of)\b/.test(blob)) {
    return 'Crypto';
  }
  if (/\b(atp|wta|tennis|wimbledon|roland garros|us open|australian open|grand slam|djokovic|alcaraz|sinner|swiatek|sabalenka|gauff)\b/.test(blob)) {
    return 'Tennis';
  }
  if (/\b(nba|basketball|wnba|ncaa basketball|lakers|celtics|warriors|nuggets|knicks|bucks|thunder|cavaliers|mavericks|timberwolves|76ers)\b/.test(blob)) {
    return 'NBA';
  }
  if (/\b(esports|cs2|counter-strike|csgo|league of legends|lol|dota|valorant|vct|blast|iem|lck|lec|major)\b/.test(blob)) {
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

async function fetchJsonWithTimeout(url: string, timeoutMs = 4500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'PolyEdge-Simulator/1.0',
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

async function discoverPolymarketMarkets(): Promise<{
  markets: DiscoveredMarketPayload[];
  liveConnected: boolean;
}> {
  const urls = [
    `${GAMMA_BASE}/events?active=true&closed=false&limit=50&order=volume24hr&ascending=false`,
    `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=crypto&limit=40&order=volume24hr&ascending=false`,
    `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=sports&limit=50&order=volume24hr&ascending=false`,
    `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=nba&limit=25`,
    `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=tennis&limit=25`,
    `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=esports&limit=25`,
    `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=nfl&limit=25`,
    `${GAMMA_BASE}/events?active=true&closed=false&tag_slug=soccer&limit=25`,
  ];

  const settled = await Promise.allSettled(urls.map((u) => fetchJsonWithTimeout(u, 4500)));
  const seenMarketIds = new Set<string>();
  const discovered: DiscoveredMarketPayload[] = [];
  let anySuccess = false;

  for (const result of settled) {
    if (result.status !== 'fulfilled' || !Array.isArray(result.value)) continue;
    anySuccess = true;

    for (const ev of result.value as GammaEvent[]) {
      if (!ev || !Array.isArray(ev.markets)) continue;
      for (const m of ev.markets) {
        if (!m || !m.id || seenMarketIds.has(m.id)) continue;
        if (m.closed || m.active === false || m.acceptingOrders === false) continue;

        const outcomes = parseJsonArray(m.outcomes);
        const rawPrices = parseJsonArray(m.outcomePrices).map(Number);
        const tokenIds = parseJsonArray(m.clobTokenIds);

        if (outcomes.length !== 2 || rawPrices.length !== 2 || tokenIds.length !== 2) continue;
        if (Number.isNaN(rawPrices[0]) || Number.isNaN(rawPrices[1])) continue;
        if (rawPrices[0] < 0.06 || rawPrices[0] > 0.94 || rawPrices[1] < 0.06 || rawPrices[1] > 0.94) continue;

        const liquidity = Number(m.liquidityNum ?? m.liquidity ?? 0);
        const volume24h = Number(m.volumeNum ?? m.volume24hr ?? ev.volume24hr ?? 0);
        if (liquidity < 250 && volume24h < 500) continue;

        seenMarketIds.add(m.id);
        const title = (ev.title || m.question || 'Polymarket Event').trim();
        const question = (m.question || title).trim();
        const sport = classifySport(title, question, ev.tags);

        const bestBid = typeof m.bestBid === 'number' && m.bestBid > 0 ? m.bestBid : Math.max(0.01, rawPrices[0] - 0.01);
        const bestAsk = typeof m.bestAsk === 'number' && m.bestAsk > 0 ? m.bestAsk : Math.min(0.99, rawPrices[0] + 0.01);
        const spread = Number(
          Math.max(0.01, typeof m.spread === 'number' && m.spread > 0 ? m.spread : bestAsk - bestBid).toFixed(3)
        );

        discovered.push({
          id: m.id,
          eventId: ev.id,
          title,
          question,
          slug: ev.slug || m.slug || m.id,
          sport,
          marketType: m.sportsMarketType || '2-Outcome CLOB',
          outcomes: [outcomes[0], outcomes[1]],
          prices: [Number(rawPrices[0].toFixed(3)), Number(rawPrices[1].toFixed(3))],
          tokenIds: [tokenIds[0], tokenIds[1]],
          volume24h: Math.round(volume24h),
          liquidity: Math.round(liquidity),
          spread,
          endDate: m.endDate || ev.endDate || new Date(Date.now() + 86400000).toISOString(),
          polymarketUrl: `https://polymarket.com/event/${ev.slug || m.slug || ''}`,
        });
      }
    }
  }

  // Sort sports first, then balanced 38c-62c probability range, then liquidity
  discovered.sort((a, b) => {
    const aSport = a.sport !== 'Macro' ? 1 : 0;
    const bSport = b.sport !== 'Macro' ? 1 : 0;
    if (aSport !== bSport) return bSport - aSport;
    const aBalance = Math.abs(0.5 - a.prices[0]);
    const bBalance = Math.abs(0.5 - b.prices[0]);
    if (Math.abs(aBalance - bBalance) > 0.08) return aBalance - bBalance;
    return b.liquidity - a.liquidity;
  });

  return {
    markets: discovered.slice(0, 45),
    liveConnected: anySuccess,
  };
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  app.get('/api/polymarket/discover', async (_req, res) => {
    try {
      const result = await discoverPolymarketMarkets();
      res.json(result);
    } catch {
      res.json({ markets: [], liveConnected: false });
    }
  });

  app.get('/api/polymarket/book', async (req, res) => {
    const tokenId = typeof req.query.tokenId === 'string' ? req.query.tokenId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(tokenId)) {
      res.status(400).json({ error: 'Invalid tokenId' });
      return;
    }
    try {
      const raw = (await fetchJsonWithTimeout(`${CLOB_BASE}/book?token_id=${encodeURIComponent(tokenId)}`, 3500)) as {
        bids?: Array<{ price: string; size: string }>;
        asks?: Array<{ price: string; size: string }>;
      };
      const bids = (raw.bids || [])
        .map((b) => ({ price: Number(b.price), size: Number(b.size) }))
        .filter((b) => Number.isFinite(b.price) && Number.isFinite(b.size) && b.size > 0)
        .sort((a, b) => b.price - a.price)
        .slice(0, 8);
      const asks = (raw.asks || [])
        .map((a) => ({ price: Number(a.price), size: Number(a.size) }))
        .filter((a) => Number.isFinite(a.price) && Number.isFinite(a.size) && a.size > 0)
        .sort((a, b) => a.price - b.price)
        .slice(0, 8);
      res.json({ bids, asks, fallback: false });
    } catch {
      res.json({ bids: [], asks: [], fallback: true });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PolyEdge server running on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
