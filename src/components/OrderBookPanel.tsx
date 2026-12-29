import React, { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import type { OrderBookLevel, SimMarket } from '../types/trading';

interface OrderBookPanelProps {
  market: SimMarket | undefined;
  availableCash: number;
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
  onPlaceManualOrder,
}) => {
  const [selectedSide, setSelectedSide] = useState<0 | 1>(0);
  const [orderType, setOrderType] = useState<'LIMIT_GTC' | 'MARKET_FOK'>('LIMIT_GTC');
  const [priceInput, setPriceInput] = useState('0.45');
  const [sharesInput, setSharesInput] = useState('5');
  const [liveBookLoading, setLiveBookLoading] = useState(false);
  const [realBookData, setRealBookData] = useState<{
    bids: OrderBookLevel[];
    asks: OrderBookLevel[];
  } | null>(null);

  useEffect(() => {
    setRealBookData(null);
    if (market) {
      setPriceInput(market.books[selectedSide].bestAsk.toFixed(2));
    }
  }, [market?.id, selectedSide]);

  if (!market) {
    return (
      <div className="p-5 text-sm text-slate-400">
        Select a market from the scanner or active positions to inspect its CLOB order book.
      </div>
    );
  }

  const book = market.books[selectedSide];
  const oppBook = market.books[selectedSide === 0 ? 1 : 0];
  const combinedAsk = Math.round((book.bestAsk + oppBook.bestAsk) * 1000) / 10;

  const asksToShow = (realBookData?.asks.length ? realBookData.asks : book.asks).slice(0, 4).reverse();
  const bidsToShow = (realBookData?.bids.length ? realBookData.bids : book.bids).slice(0, 4);
  const maxSize = Math.max(
    1,
    ...asksToShow.map((l) => l.size),
    ...bidsToShow.map((l) => l.size)
  );

  const parsedShares = Math.max(0, Number(sharesInput) || 0);
  const parsedPrice = Math.max(0.01, Math.min(0.99, Number(priceInput) || book.bestAsk));
  const estPrice = orderType === 'MARKET_FOK' ? book.bestAsk : parsedPrice;
  const estCost = Math.round(parsedShares * estPrice * 100) / 100;
  const canSubmit =
    market.phase !== 'RESOLVED' && parsedShares >= 1 && estCost > 0 && estCost <= availableCash;

  const fetchRealClobBook = async () => {
    if (market.source !== 'polymarket-live') return;
    setLiveBookLoading(true);
    try {
      const res = await fetch(
        `/api/polymarket/book?tokenId=${encodeURIComponent(market.tokenIds[selectedSide])}`
      );
      if (res.ok) {
        const data = (await res.json()) as {
          bids: OrderBookLevel[];
          asks: OrderBookLevel[];
          fallback?: boolean;
        };
        if (!data.fallback && (data.bids.length > 0 || data.asks.length > 0)) {
          setRealBookData({ bids: data.bids, asks: data.asks });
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
          <span>
            {market.sport} · {market.clockLabel} · {market.scoreLabel}
          </span>
          {market.source === 'polymarket-live' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={fetchRealClobBook}
                disabled={liveBookLoading}
                className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 transition-colors cursor-pointer"
                title="Fetch real Polymarket CLOB order book snapshot"
              >
                <RefreshCw className={`w-3 h-3 ${liveBookLoading ? 'animate-spin' : ''}`} />
                <span>Live Book</span>
              </button>
              <a
                href={market.polymarketUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200"
              >
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
        </div>
        <h3 className="mt-1 text-sm font-semibold text-slate-100 leading-snug">
          {market.title}
        </h3>
        <p className="mt-0.5 text-xs text-slate-400 truncate">{market.lastEvent}</p>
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
                {Math.round(market.books[side].bestAsk * 100)}¢
              </span>
            </button>
          );
        })}
      </div>

      {/* Depth ladder */}
      <div className="mt-3 text-xs font-mono tabular-nums">
        <div className="flex justify-between text-[11px] text-slate-500 pb-1 border-b border-slate-800/60">
          <span>Price (USDC)</span>
          <span>Size (Shares)</span>
        </div>

        <div className="py-1 space-y-0.5">
          {asksToShow.map((lvl) => (
            <div
              key={`ask-${lvl.price}`}
              onClick={() => setPriceInput(lvl.price.toFixed(2))}
              className="relative flex items-center justify-between px-1.5 py-0.5 cursor-pointer hover:bg-slate-800/50 rounded"
            >
              <div
                className="absolute inset-y-0 right-0 bg-rose-500/10 rounded-r"
                style={{ width: `${Math.min(100, (lvl.size / maxSize) * 100)}%` }}
              />
              <span className="relative text-rose-400">${lvl.price.toFixed(2)}</span>
              <span className="relative text-slate-300">{lvl.size.toFixed(0)}</span>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between px-1.5 py-1 my-0.5 border-y border-slate-800/80 text-[11px] text-slate-400 bg-slate-900/40">
          <span>Spread {Math.round(book.spread * 100)}¢</span>
          <span>Ask Sum {combinedAsk.toFixed(1)}%</span>
        </div>

        <div className="py-1 space-y-0.5">
          {bidsToShow.map((lvl) => (
            <div
              key={`bid-${lvl.price}`}
              onClick={() => setPriceInput(lvl.price.toFixed(2))}
              className="relative flex items-center justify-between px-1.5 py-0.5 cursor-pointer hover:bg-slate-800/50 rounded"
            >
              <div
                className="absolute inset-y-0 right-0 bg-emerald-500/10 rounded-r"
                style={{ width: `${Math.min(100, (lvl.size / maxSize) * 100)}%` }}
              />
              <span className="relative text-emerald-400">${lvl.price.toFixed(2)}</span>
              <span className="relative text-slate-300">{lvl.size.toFixed(0)}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Manual Simulated CLOB Order Ticket */}
      <div className="mt-3 pt-3 border-t border-slate-800/80 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-300">Manual Order Ticket</span>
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
              {orderType === 'LIMIT_GTC' ? 'Limit Price ($)' : 'Est. Fill ($)'}
            </span>
            <input
              type="number"
              step="0.01"
              min="0.01"
              max="0.99"
              disabled={orderType === 'MARKET_FOK'}
              value={orderType === 'MARKET_FOK' ? book.bestAsk.toFixed(2) : priceInput}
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
          {market.phase === 'RESOLVED'
            ? 'Market Resolved'
            : `Buy ${market.outcomes[selectedSide]} (${orderType === 'LIMIT_GTC' ? '0% Maker' : 'FOK'})`}
        </button>
      </div>
    </div>
  );
};
