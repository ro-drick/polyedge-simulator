import type { TokenOrderBook } from '../types/trading';

/**
 * Walks real Polymarket CLOB order-book levels to calculate realistic depth-weighted
 * fill price, filled shares, and estimated taker fee. Zero simulated levels.
 */
export function simulateBookExecution(
  book: TokenOrderBook,
  action: 'BUY' | 'SELL',
  sharesNeeded: number
): { avgPrice: number; filledShares: number; feeUsd: number; levelsWalked: number } {
  const levels = action === 'BUY' ? book.asks : book.bids;
  if (!levels || levels.length === 0 || sharesNeeded <= 0) {
    const fallbackPrice = action === 'BUY' ? book.bestAsk : book.bestBid;
    return { avgPrice: fallbackPrice, filledShares: 0, feeUsd: 0, levelsWalked: 0 };
  }

  let remaining = sharesNeeded;
  let totalCost = 0;
  let totalFilled = 0;
  let levelsWalked = 0;

  for (const level of levels) {
    if (remaining <= 0) break;
    if (!Number.isFinite(level.price) || !Number.isFinite(level.size) || level.size <= 0) continue;
    const take = Math.min(remaining, level.size);
    totalCost += take * level.price;
    totalFilled += take;
    remaining -= take;
    levelsWalked += 1;
  }

  if (totalFilled === 0) {
    const fallbackPrice = action === 'BUY' ? book.bestAsk : book.bestBid;
    return { avgPrice: fallbackPrice, filledShares: 0, feeUsd: 0, levelsWalked: 0 };
  }

  const avgPrice = Math.round((totalCost / totalFilled) * 10000) / 10000;
  // Standard taker fee estimate on live CLOB fills (maker limit fills remain 0%)
  const feeUsd = Math.round(totalCost * 0.0015 * 10000) / 10000;
  return {
    avgPrice,
    filledShares: Math.round(totalFilled * 100) / 100,
    feeUsd,
    levelsWalked,
  };
}
