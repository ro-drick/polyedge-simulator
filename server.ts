import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { PolymarketLiveFeed } from './server/polymarketFeed';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const feed = new PolymarketLiveFeed();

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json());

  feed.start();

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
    feed.stop();
    server.close();
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
