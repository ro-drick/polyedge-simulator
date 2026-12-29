import React, { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import type { OrderBookLevel, RecordedTrade, SimMarket } from '../types/trading';

interface OrderBookPanelProps {
  market: SimMarket | undefined;
  availableCash: number;
  recentTrades?: RecordedTrade[];
  onPlaceManualOrder: (
    marketId: string,
    sideIndex: 0 | 1,
    orderType: 'LIMIT_GTC' | 'MARKET_FOK',
    limitPrice: number,
    shares: number
  ) => void;
}

export const OrderBookPanel: React.FC<OrderBookPanelProps> = ({
  market,
  availableCash,
  recentTrades = [],
  onPlaceManualOrder,
}) => {
  const [selectedSide, setSelectedSide] = useState<0 | 1>(0);
  const [orderType, setOrderType] = useState<'LIMIT_GTC' | 'MARKET_FOK'>('LIMIT_GTC');
  const [priceInput, setPriceInput] = useState('0.45');
  const [sharesInput, setSharesInput] = useState('5');
  const [liveBookLoading, setLiveBookLoading] = useState(false);
  const [manualSnapshot, setManualSnapshot] = useState<{
    bids: OrderBookLevel[];
    asks: OrderBookLevel[];
    timestamp: number;
    spread: number;
    bidDepthUsd: number;
    askDepthUsd: number;
  } | null>(null);
  const [marketTrades, setMarketTrades] = useState<RecordedTrade[]>([]);

  useEffect(() => {
    setManualSnapshot(null);
    if (market) {
      setPriceInput(market.books[selectedSide].bestAsk.toFixed(3).replace(/0$/, ''));
      setSharesInput(String(Math.max(1, market.minOrderSize || 5)));
    }
  }, [market?.id, selectedSide]);

  // Seed real recent trade prints from Data API v2 whenever market changes
  useEffect(() => {
    if (!market?.conditionId) {
      setMarketTrades([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/polymarket/trades?conditionId=${encodeURIComponent(market.conditionId)}&limit=12`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { trades?: RecordedTrade[] } | null) => {
        if (!cancelled && data?.trades) {
          setMarketTrades(data.trades);
        }
      })
      .catch(() => {
        // Live WS prints still arrive via recentTrades prop
      });
    return () => {
      cancelled = true;
    };
  }, [market?.conditionId]);

  if (!market) {
    return (
      <div className="p-5 text-sm text-slate-400">
        Connecting to Polymarket CLOB order books...
      </div>
    );
  }

  const book = market.books[selectedSide];
  const oppBook = market.books[selectedSide === 0 ? 1 : 0];
  const combinedAsk = Math.round((book.bestAsk + oppBook.bestAsk) * 1000) / 10;

  const bids = manualSnapshot?.bids.length ? manualSnapshot.bids : book.bids;
  const asks = manualSnapshot?.asks.length ? manualSnapshot.asks : book.asks;
  const asksToShow = asks.slice(0, 5).reverse();
  const bidsToShow = bids.slice(0, 5);
  const spreadCents = ((manualSnapshot?.spread ?? book.spread) * 100).toFixed(1);
  const bidDepthUsd = manualSnapshot?.bidDepthUsd ?? book.bidDepthUsd;
  const askDepthUsd = manualSnapshot?.askDepthUsd ?? book.askDepthUsd;
  const bookTs = manualSnapshot?.timestamp ?? book.timestamp;

  const maxSize = Math.max(
    1,
    ...asksToShow.map((l) => l.size),
    ...bidsToShow.map((l) => l.size)
  );

  // Combine live WS trades with REST-seeded Data API v2 trades
  const liveForMarket = recentTrades.filter((t) => t.marketId === market.id || t.conditionId === market.conditionId);
  const seenIds = new Set<string>();
  const combinedTrades = [...liveForMarket, ...marketTrades]
    .filter((t) => {
      if (seenIds.has(t.id)) return false;
      seenIds.add(t.id);
      return true;
    })
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 6);

  const parsedShares = Math.max(0, Number(sharesInput) || 0);
  const parsedPrice = Math.max(0.001, Math.min(0.999, Number(priceInput) || book.bestAsk));
  const estPrice = orderType === 'MARKET_FOK' ? book.bestAsk : parsedPrice;
  const estCost = Math.round(parsedShares * estPrice * 100) / 100;
  const canSubmit =
    market.phase !== 'RESOLVED' && parsedShares >= 1 && estCost > 0 && estCost <= availableCash;

  const fetchRealClobBook = async () => {
    setLiveBookLoading(true);
    try {
      const res = await fetch(
        `/api/polymarket/book?tokenId=${encodeURIComponent(market.tokenIds[selectedSide])}`
      );
      if (res.ok) {
        const data = (await res.json()) as {
          bids: OrderBookLevel[];
          asks: OrderBookLevel[];
          timestamp: number;
          spread: number;
          bidDepthUsd: number;
          askDepthUsd: number;
          fallback?: boolean;
        };
        if (!data.fallback && (data.bids.length > 0 || data.asks.length > 0)) {
          setManualSnapshot({
            bids: data.bids,
            asks: data.asks,
            timestamp: data.timestamp,
            spread: data.spread,
            bidDepthUsd: data.bidDepthUsd,
            askDepthUsd: data.askDepthUsd,
          });
        }
      }
    } finally {
      setLiveBookLoading(false);
    }
  };

  return (
    <div className="flex flex-col">
      {/* Market header */}
      <div className="pb-3 border-b border-slate-800/80">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
          <span className="truncate font-mono tabular-nums">
            {market.sport} · {book.source} · {bookTs ? new Date(bookTs).toLocaleTimeString([], { hour12: false }) : '—'}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={fetchRealClobBook}
              disabled={liveBookLoading}
              className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 transition-colors cursor-pointer"
              title="Refresh REST snapshot from clob.polymarket.com"
            >
              <RefreshCw className={`w-3 h-3 ${liveBookLoading ? 'animate-spin' : ''}`} />
              <span>Snapshot</span>
            </button>
            <a
              href={market.polymarketUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200"
              title="Open on Polymarket"
            >
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
        <h3 className="mt-1 text-sm font-semibold text-slate-100 leading-snug">
          {market.title}
        </h3>
        <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
          <span>Min {market.minOrderSize} sh · Tick ${market.tickSize}</span>
          <span>
            {market.latencyMs !== null ? `${market.latencyMs}ms lag` : 'WS live'}
          </span>
        </div>
      </div>

      {/* Outcome selector */}
      <div className="grid grid-cols-2 gap-1.5 p-1 mt-3 bg-slate-900/90 border border-slate-800 rounded-lg">
        {[0, 1].map((idx) => {
          const side = idx as 0 | 1;
          const active = selectedSide === side;
          return (
            <button
              key={side}
              type="button"
              onClick={() => setSelectedSide(side)}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors flex items-center justify-between gap-1 cursor-pointer ${
                active
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className="truncate">{market.outcomes[side]}</span>
              <span className="font-mono tabular-nums text-slate-200 shrink-0">
                {(market.books[side].bestAsk * 100).toFixed(1)}¢
              </span>
            </button>
          );
        })}
      </div>

      {/* Genuine depth ladder */}
      <div className="mt-3 text-xs font-mono tabular-nums">
        <div className="flex justify-between text-[11px] text-slate-500 pb-1 border-b border-slate-800/60">
          <span>Price (USDC)</span>
          <span>Liquidity (Sh)</span>
        </div>

        <div className="py-1 space-y-0.5">
          {asksToShow.length === 0 ? (
            <div className="text-[11px] text-slate-500 py-1 text-center">No resting asks</div>
          ) : (
            asksToShow.map((lvl) => (
              <div
                key={`ask-${lvl.price}`}
                onClick={() => setPriceInput(lvl.price.toFixed(3))}
                className="relative flex items-center justify-between px-1.5 py-0.5 cursor-pointer hover:bg-slate-800/50 rounded"
              >
                <div
                  className="absolute inset-y-0 right-0 bg-rose-500/10 rounded-r"
                  style={{ width: `${Math.min(100, (lvl.size / maxSize) * 100)}%` }}
                />
                <span className="relative text-rose-400">${lvl.price.toFixed(3)}</span>
                <span className="relative text-slate-300">{lvl.size.toFixed(1)}</span>
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between px-1.5 py-1 my-0.5 border-y border-slate-800/80 text-[11px] text-slate-400 bg-slate-900/40">
          <span>Spread {spreadCents}¢</span>
          <span>Ask Sum {combinedAsk.toFixed(1)}%</span>
        </div>

        <div className="py-1 space-y-0.5">
          {bidsToShow.length === 0 ? (
            <div className="text-[11px] text-slate-500 py-1 text-center">No resting bids</div>
          ) : (
            bidsToShow.map((lvl) => (
              <div
                key={`bid-${lvl.price}`}
                onClick={() => setPriceInput(lvl.price.toFixed(3))}
                className="relative flex items-center justify-between px-1.5 py-0.5 cursor-pointer hover:bg-slate-800/50 rounded"
              >
                <div
                  className="absolute inset-y-0 right-0 bg-emerald-500/10 rounded-r"
                  style={{ width: `${Math.min(100, (lvl.size / maxSize) * 100)}%` }}
                />
                <span className="relative text-emerald-400">${lvl.price.toFixed(3)}</span>
                <span className="relative text-slate-300">{lvl.size.toFixed(1)}</span>
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1 border-t border-slate-800/60">
          <span>Bid Liq: ${bidDepthUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
          <span>Ask Liq: ${askDepthUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
        </div>
      </div>

      {/* Live Polymarket Trade Tape for Selected Market */}
      <div className="mt-3 pt-3 border-t border-slate-800/80">
        <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1.5">
          <span className="font-medium text-slate-300">Recent Live Trades</span>
          <span className="font-mono tabular-nums text-slate-500">Data API / WS</span>
        </div>
        {combinedTrades.length === 0 ? (
          <div className="text-[11px] text-slate-500 py-1">Waiting for live trade prints…</div>
        ) : (
          <div className="space-y-1 text-[11px] font-mono tabular-nums">
            {combinedTrades.map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-2">
                <span className={t.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}>
                  {t.side} {t.outcome.slice(0, 10)}
                </span>
                <span className="text-slate-200">
                  {(t.price * 100).toFixed(1)}¢ × {t.size.toFixed(1)}
                </span>
                <span className="text-slate-500">
                  {new Date(t.timestamp).toLocaleTimeString([], { hour12: false })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Manual Paper Order Ticket */}
      <div className="mt-3 pt-3 border-t border-slate-800/80 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-300">Paper Order Ticket</span>
          <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded p-0.5">
            {(['LIMIT_GTC', 'MARKET_FOK'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setOrderType(t)}
                className={`px-2 py-0.5 text-[11px] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  orderType === t
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t === 'LIMIT_GTC' ? 'Limit GTC' : 'Market FOK'}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-[11px] text-slate-400">
              {orderType === 'LIMIT_GTC' ? 'Limit Price ($)' : 'Top Ask ($)'}
            </span>
            <input
              type="number"
              step={String(market.tickSize || 0.01)}
              min="0.001"
              max="0.999"
              disabled={orderType === 'MARKET_FOK'}
              value={orderType === 'MARKET_FOK' ? book.bestAsk.toFixed(3) : priceInput}
              onChange={(e) => setPriceInput(e.target.value)}
              className="mt-1 w-full bg-slate-900 border border-slate-800 rounded-md px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500 disabled:opacity-60"
            />
          </label>
          <label className="block">
            <span className="text-[11px] text-slate-400">Shares</span>
            <input
              type="number"
              step="1"
              min="1"
              value={sharesInput}
              onChange={(e) => setSharesInput(e.target.value)}
              className="mt-1 w-full bg-slate-900 border border-slate-800 rounded-md px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </label>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-400 font-mono tabular-nums">
          <span>Cost: ${estCost.toFixed(2)}</span>
          <span>Payout: ${parsedShares.toFixed(2)}</span>
        </div>

        <button
          type="button"
          disabled={!canSubmit}
          onClick={() =>
            onPlaceManualOrder(
              market.id,
              selectedSide,
              orderType,
              estPrice,
              parsedShares
            )
          }
          className="w-full py-2 px-4 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
        >
          {`Paper Buy ${market.outcomes[selectedSide]} (${orderType === 'LIMIT_GTC' ? '0% Maker' : 'FOK'})`}
        </button>
      </div>
    </div>
  );
};
