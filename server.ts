import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { PolymarketLiveFeed } from './server/polymarketFeed';
import { ShadowPaperTrader } from './server/shadowTrader';
import type { OrderType, ShadowPaperConfig, SportType } from './src/types/trading';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const feed = new PolymarketLiveFeed();
const shadowTrader = new ShadowPaperTrader();

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json());

  feed.subscribe((evt) => {
    if (evt.type === 'markets:refresh' && evt.markets) {
      shadowTrader.onMarketsRefresh(evt.markets);
    } else if (evt.type === 'book:update' && evt.market) {
      shadowTrader.onBookUpdate(evt.market, evt.sample);
    } else if (evt.type === 'trade:print' && evt.trade) {
      shadowTrader.onTradePrint(evt.trade, evt.market);
    }
  });

  feed.start();
  shadowTrader.start();

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      timestamp: Date.now(),
      feedStatus: feed.getFeedStatus(),
    });
  });

  app.get('/api/polymarket/state', (_req, res) => {
    res.json(feed.getSnapshot());
  });

  app.get('/api/polymarket/discover', async (_req, res) => {
    try {
      const markets = await feed.discoverAndSync();
      const snapshot = feed.getSnapshot();
      res.json({
        markets,
        liveConnected: markets.length > 0,
        feedStatus: snapshot.feedStatus,
        recordedTrades: snapshot.recordedTrades,
        recordedSamples: snapshot.recordedSamples,
      });
    } catch {
      res.json({
        markets: [],
        liveConnected: false,
        feedStatus: feed.getFeedStatus(),
        recordedTrades: [],
        recordedSamples: [],
      });
    }
  });

  app.get('/api/polymarket/book', async (req, res) => {
    const tokenId = typeof req.query.tokenId === 'string' ? req.query.tokenId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(tokenId)) {
      res.status(400).json({ error: 'Invalid tokenId' });
      return;
    }
    const snap = await feed.fetchRestBookSnapshot(tokenId);
    res.json(snap);
  });

  app.get('/api/polymarket/trades', async (req, res) => {
    const conditionId = typeof req.query.conditionId === 'string' ? req.query.conditionId.trim() : '';
    const limitRaw = Number(req.query.limit || 25);
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.round(limitRaw))) : 25;

    if (!conditionId) {
      res.json({ trades: feed.getRecordedTrades(limit) });
      return;
    }
    if (!/^0x[a-fA-F0-9]{16,128}$/.test(conditionId)) {
      res.status(400).json({ error: 'Invalid conditionId' });
      return;
    }
    await feed.fetchAndRecordConditionTrades(conditionId, limit);
    res.json({ trades: feed.getTradesForCondition(conditionId, limit) });
  });

  app.get('/api/polymarket/recordings', (req, res) => {
    const type = req.query.type === 'trades' ? 'trades' : 'samples';
    const format = req.query.format === 'csv' ? 'csv' : 'json';
    const limitRaw = Number(req.query.limit || 500);
    const limit = Number.isFinite(limitRaw) ? Math.min(2000, Math.max(1, Math.round(limitRaw))) : 500;

    if (format === 'csv') {
      const csv = feed.exportCsv(type);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="polymarket_${type}_${stamp}.csv"`);
      res.send(csv);
      return;
    }

    if (type === 'trades') {
      res.json({ type, count: feed.getRecordedTrades(limit).length, data: feed.getRecordedTrades(limit) });
    } else {
      res.json({ type, count: feed.getRecordedSamples(limit).length, data: feed.getRecordedSamples(limit) });
    }
  });

  app.get('/api/polymarket/history', (req, res) => {
    const marketId = typeof req.query.marketId === 'string' && req.query.marketId.trim()
      ? req.query.marketId.trim()
      : undefined;
    if (marketId && !/^[a-zA-Z0-9_-]{1,128}$/.test(marketId)) {
      res.status(400).json({ error: 'Invalid marketId' });
      return;
    }
    const events = feed.getHistoryTimeline(marketId);
    const markets = feed.getRecordedMarketSummaries();
    res.json({
      marketId: marketId ?? null,
      markets,
      count: events.length,
      events,
    });
  });

  app.get('/api/polymarket/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    // Send immediate authoritative snapshot
    sendEvent({ type: 'init', ...feed.getSnapshot() });

    const unsubscribe = feed.subscribe((evt) => {
      sendEvent(evt);
    });

    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
      res.end();
    });
  });

  // --- Live-Data Shadow Paper Trading & Execution Reconciliation ---
  app.get('/api/shadow/state', (_req, res) => {
    res.json(shadowTrader.getSnapshot());
  });

  app.get('/api/shadow/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent({ type: 'shadow:init', ...shadowTrader.getSnapshot() });
    const unsubscribe = shadowTrader.subscribe((snapshot) => {
      sendEvent({ type: 'shadow:update', ...snapshot });
    });

    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
      res.end();
    });
  });

  app.post('/api/shadow/config', (req, res) => {
    const body = req.body as Partial<ShadowPaperConfig> | undefined;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid config payload' });
      return;
    }
    const patch: Partial<ShadowPaperConfig> = {};
    if (typeof body.running === 'boolean') patch.running = body.running;
    if (typeof body.autoTradeEnabled === 'boolean') patch.autoTradeEnabled = body.autoTradeEnabled;
    if (typeof body.makerEntryOnly === 'boolean') patch.makerEntryOnly = body.makerEntryOnly;

    const numBounds: Array<[keyof ShadowPaperConfig, number, number]> = [
      ['stakeUsdPerOrder', 0.5, 500],
      ['minDipThreshold', 0.002, 0.25],
      ['maxSpread', 0.005, 0.2],
      ['minEntryProb', 0.02, 0.9],
      ['maxEntryProb', 0.1, 0.98],
      ['orderLatencyMs', 0, 5000],
      ['cancelDelayMs', 0, 5000],
      ['sportsExtraDelayMs', 0, 5000],
      ['queuePositionPct', 0, 100],
      ['queueCancelReliefPct', 0, 100],
      ['orderTtlSec', 15, 3600],
      ['maxActiveOrders', 1, 25],
      ['cooldownSecPerMarket', 5, 600],
      ['cryptoPeakTakerFeePct', 0, 5],
      ['sportsTakerFeePct', 0, 5],
      ['macroTakerFeePct', 0, 5],
      ['makerFeeBps', -100, 100],
    ];
    for (const [key, min, max] of numBounds) {
      const val = body[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        (patch as Record<string, unknown>)[key] = Math.max(min, Math.min(max, val));
      }
    }
    if (body.enabledSports && typeof body.enabledSports === 'object') {
      const allowed: SportType[] = ['Crypto', 'Tennis', 'NBA', 'Esports', 'NFL', 'Football', 'Macro'];
      const cleaned = { ...shadowTrader.getSnapshot().config.enabledSports };
      for (const sp of allowed) {
        const v = (body.enabledSports as Record<string, unknown>)[sp];
        if (typeof v === 'boolean') cleaned[sp] = v;
      }
      patch.enabledSports = cleaned;
    }

    const updated = shadowTrader.updateConfig(patch);
    res.json({ config: updated, snapshot: shadowTrader.getSnapshot() });
  });

  app.post('/api/shadow/order', (req, res) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid order payload' });
      return;
    }
    const marketId = typeof body.marketId === 'string' ? body.marketId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(marketId)) {
      res.status(400).json({ error: 'Invalid marketId' });
      return;
    }
    const sideIndex: 0 | 1 = Number(body.sideIndex) === 1 ? 1 : 0;
    const action: 'BUY' | 'SELL' = body.action === 'SELL' ? 'SELL' : 'BUY';
    const orderType: OrderType = body.orderType === 'MARKET_FOK' ? 'MARKET_FOK' : 'LIMIT_GTC';
    const limitPrice = Number(body.limitPrice);
    const shares = Number(body.shares);
    if (!Number.isFinite(limitPrice) || limitPrice <= 0 || limitPrice >= 1) {
      res.status(400).json({ error: 'limitPrice must be between 0 and 1' });
      return;
    }
    if (!Number.isFinite(shares) || shares <= 0 || shares > 10000) {
      res.status(400).json({ error: 'shares must be positive and <= 10000' });
      return;
    }
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 120) : undefined;
    const order = shadowTrader.submitManualOrder({
      marketId,
      sideIndex,
      action,
      orderType,
      limitPrice,
      shares,
      reason,
    });
    if (!order) {
      res.status(404).json({ error: 'Market not available or book empty' });
      return;
    }
    res.json({ order, snapshot: shadowTrader.getSnapshot() });
  });

  app.post('/api/shadow/order/:id/cancel', (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      res.status(400).json({ error: 'Invalid order id' });
      return;
    }
    const order = shadowTrader.requestCancelOrder(id);
    if (!order) {
      res.status(404).json({ error: 'Order not active or not found' });
      return;
    }
    res.json({ order, snapshot: shadowTrader.getSnapshot() });
  });

  app.post('/api/shadow/reset', (_req, res) => {
    res.json(shadowTrader.reset());
  });

  app.get('/api/shadow/export', (req, res) => {
    if (req.query.format === 'csv') {
      const csv = shadowTrader.exportCsv();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="polyedge_shadow_audit_${stamp}.csv"`);
      res.send(csv);
      return;
    }
    res.json(shadowTrader.getSnapshot());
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

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`PolyEdge live server running on port ${PORT}`);
  });

  process.on('SIGTERM', () => {
    shadowTrader.stop();
    feed.stop();
    server.close();
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
