# PolyEdge Arbitrage Simulator

**PolyEdge** is a full-stack Polymarket paper-trading simulation bot and trading terminal built around a **$25.00 USDC** starting bankroll. It discovers live two-outcome Polymarket events through the Gamma/CLOB APIs and pairs them with a high-velocity simulation engine modeling multi-market **legged volatility arbitrage** across Crypto 15m/1h candles, NBA, Tennis, Esports, NFL, and Football.

> **Disclaimer:** PolyEdge is a paper-trading simulator only. It does **not** connect a wallet, sign transactions, or submit real orders to Polymarket. All trades, fills, balances, and P&L metrics are simulated locally in the browser.

---

## Strategy Overview

Traditional prediction-market arbitrage waits for both sides of a binary market to trade below `$1.00` simultaneously. PolyEdge instead simulates **legged volatility arbitrage** designed for fast capital turnover:

1. **Leg 1 Entry (Overreaction Dip)**  
   Monitors active 2-outcome markets for sharp live price dips relative to pre-match/reference probability (with a **1-tick stabilization filter** on sports to avoid catching falling knives). Enters via **0%-fee Maker GTC Limit Bids** inside the configured entry band (`38¢–52¢` by default).
2. **Dual OCO Exit Posting**  
   Once Leg 1 fills, the engine simultaneously posts:
   - **Leg 2 Hedge (`LIMIT_GTC` BUY)** on the opposite outcome targeting a combined pair cost `≤ targetCombinedCost` (default `94.5%`).
   - **Direct Scalp (`OCO_SCALP_SELL`)** on Leg 1 requiring zero extra collateral to capture quick mean-reversion bounces directly.
3. **Instant CTF Share Merge**  
   When both legs fill, the simulator immediately models a Conditional Token Framework (CTF) merge (`1 YES + 1 NO → $1.00 USDC`), releasing capital back into `availableCash` instead of locking funds until event settlement.
4. **Breakeven Tighten & Risk Controls**  
   - **Risk-Normalized Share Sizing:** Caps share count per trade so max risk stays proportional (~`4.5%` of equity) and cheap entries do not double share leverage.
   - **Breakeven Tighten:** At `maxHoldTicks` (`10` ticks by default), resting exits tighten toward `99%` combined cost / `+1¢` scalp to clear stale positions.
   - **Hard Stops:** Active from tick 2 onward if implied combined cost exceeds `stopLossCombined` (`122%`), on time-stops (`maxHoldTicks + 4`), pre-expiry (`84%` elapsed), or sport-specific deficit rules (NBA Q4 `-16 pts`, NFL Q4 `-14 pts`, Tennis Set 2 `0-1` down `2+` games).

---

## Key Features

- **Live Polymarket Discovery (`server.ts`)**: Express backend queries Polymarket's public Gamma API across general, Crypto, Sports, NBA, Tennis, Esports, NFL, and Soccer tags to discover active two-outcome markets (`liquidity ≥ $250` or `volume24h ≥ $500`, prices between `6¢–94¢`), plus a CLOB order-book proxy (`/api/polymarket/book`). Falls back seamlessly to simulated live markets if upstream APIs are unavailable.
- **Automated Tick Engine (`src/engine/botEngine.ts`)**: Configurable `1x / 2x / 5x` simulation speeds, manual single-tick stepping (`Step Tick`), start/pause toggle, and full reset back to `$25.00`.
- **CLOB Simulation & Manual Execution (`src/engine/polymarketSim.ts`)**: Models 6-level paired bid/ask books with depth-based slippage, `0%` maker fees, `0.15%` taker fees, optional tiered 2-lot hedging, manual `LIMIT_GTC` / `MARKET_FOK` order placement, and manual `Merge` / `Exit` position overrides.
- **Four-View Terminal Interface**:
  - **Terminal**: Equity/cash/resting-GTC KPI strip, equity curve chart, active/all trades table with inline Merge/Exit actions, interactive order book & manual order ticket, and live execution feed.
  - **Markets**: Filterable directory of discovered live Polymarket and simulated markets with Gamma API sync.
  - **Order Book**: Open GTC orders (with cancellation), filled/cancelled order history, CSV export, and a **Settled Trades** tab featuring a **Trade Analytics Strip** (Win/Loss Profile & payoff ratio, Fast `≤5t` vs. Slow `6t+` hold durations, Entry Price Bands `38–44¢` / `45¢+` / `<38¢`, and Per-Sport P&L).
  - **Strategy**: Live sliders and toggles for combined target, minimum dip, breakeven tighten ticks, stake %, stop-loss ceiling, max unhedged positions, min/max entry prices, auto CTF merge, dual OCO exits, maker-only entry, tiered exits, and per-sport enablement & entry modes (`Pre-Match` / `Live Dip` / `Hybrid`).
- **Browser Persistence**: Saves configuration and simulation state automatically in `localStorage` (`polyedge_sim_config_v3` and `polyedge_sim_state_v3`).

---

## Default Strategy Configuration

Defined in `src/engine/botEngine.ts` (`DEFAULT_BOT_CONFIG`):

| Parameter | Default | Description |
|---|---:|---|
| `initialBankroll` | `$25.00` | Starting simulated USDC bankroll |
| `targetCombinedCost` | `0.945` (`94.5%`) | Target paired `Leg 1 + Leg 2` cost (~`+5.8%` ROI per merged pair) |
| `minDipThreshold` | `0.06` (`6¢`) | Minimum live dip on Crypto (sports enforce `≥ 8¢`) |
| `minEntryProb` / `maxEntryProb` | `0.38` – `0.52` | Allowed Leg 1 price band (`38¢–52¢`) |
| `maxSpread` | `0.03` (`3¢`) | Maximum allowed bid/ask spread for entry |
| `maxHoldTicks` | `10` | Tick count at which exits tighten toward breakeven |
| `stopLossCombined` | `1.22` (`122%`) | Combined cost stop-loss ceiling (active from tick 2 onward) |
| `stakePctPerLeg` | `0.14` (`14%`) | Target Leg 1 allocation before equity risk-cap |
| `maxOpenUnhedged` | `2` | Max simultaneous open Leg 1 / partial-hedge positions |
| `makerEntryOnly` | `true` | Post resting `0%`-fee GTC bids for Leg 1 |
| `autoMergePairs` | `true` | Instant CTF merge upon Leg 2 completion |
| `ocoExitEnabled` | `true` | Post sibling `OCO_SCALP_SELL` alongside Leg 2 hedge |
| `tieredHedging` | `false` | Optional 2-lot split for Leg 2 hedge orders |
| `enableSportStateStops` | `true` | Enable NBA/NFL Q4 and Tennis Set-2 deficit stops |

### Event Engines

| Market Category | Default Enabled | Default Mode | Notes |
|---|---:|---|---|
| **Crypto** (BTC/ETH 15m, SOL 1h) | Yes | `LIVE_DIP` | Mean-reverting candle wicks; highest turnover |
| **NBA** (Moneyline & Q2) | Yes | `LIVE_DIP` | Scoring-run dips; Q4 trailing `≥16 pts` stop |
| **Tennis** (WTA / ATP Clay) | Yes | `LIVE_DIP` | Break-of-serve swings; Set 2 `0-1` down `2+` games stop |
| **Esports** (CS2 / Valorant Single Map) | Yes | `LIVE_DIP` | Round/economy swings on single-map winners |
| **NFL** | No | `LIVE_DIP` | Turnover/touchdown dips; Q4 trailing `≥14 pts` stop |
| **Football** (BTTS / Over-Under 2.5) | No | `PRE_MATCH` | Theta-positive pre-match `BTTS No` entry |
| **Macro** (Gamma API discovered) | No | `LIVE_DIP` | Non-sports binary events synced from Polymarket |

---

## Simulated Benchmark & Real-Money Caveats

Internal backtests using the current simulation engine (50 runs × 200 ticks, **Crypto + NBA + Esports** enabled, Tennis off) produced **94% profitable runs** (`$29.13` average equity from `$25.00`, `90.0%` win rate across 1,266 closed trades, `2.61` profit factor), with Crypto and Esports driving net gains and Tennis/low-price NBA (`38–41¢`) generating the majority of combined-cost stop-outs.

These figures reflect **simulated order books only**. Before attempting live trading with real USDC on Polymarket, account for:
- **Adverse Selection:** Real maker bids are more likely to fill when informed flow breaks through your level rather than bouncing cleanly.
- **Dynamic Taker Fees:** Polymarket charges dynamic taker fees on short-duration Crypto markets (especially near `50¢`) that are higher than the simulator's flat `0.15%` taker fee.
- **Sports Latency & Matching Delays:** Live sports orders face matching delays where resting quotes can be sniped before cancellations land.
- **Minimum Order Sizes & Partial Fills:** Polymarket enforces share/notional minimums that can leave a `$25` bankroll holding awkward sub-minimum partial fills.
- **Stop-Loss Slippage:** During fast wicks or liquidity vacuums, market exits can fill significantly worse than the modeled 6-level book.
- **Oracle & Resolution Rules:** Always verify exact settlement sources, overtime rules, and CTF merge gas/relayer timing.

---

## Architecture & Tech Stack

- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS v4, `lucide-react`
- **Backend:** Express 4 proxy server (`server.ts`) mounting Vite middleware in development and serving `dist/` in production on port `3000`
- **External APIs:**
  - `https://gamma-api.polymarket.com` (public event/market discovery)
  - `https://clob.polymarket.com` (public token order book snapshots)

### API Routes

| Endpoint | Method | Description |
|---|---|---|
| `/api/health` | `GET` | Server health check (`{ ok: true, timestamp }`) |
| `/api/polymarket/discover` | `GET` | Discovers and classifies up to 45 active 2-outcome Polymarket events |
| `/api/polymarket/book?tokenId=<id>` | `GET` | Fetches top 8 bid/ask levels for a Polymarket CLOB token ID |

---

## Project Structure

```text
.
├── server.ts                      # Express server, Vite middleware, Polymarket Gamma/CLOB proxy
├── index.html                     # HTML entry point
├── metadata.json                  # App metadata
├── package.json                   # Scripts and dependencies
└── src/
    ├── App.tsx                    # Top-level layout, sidebar controls, tick loop, localStorage sync
    ├── index.css                  # Tailwind CSS v4 entry
    ├── main.tsx                   # React root mount
    ├── types/
    │   └── trading.ts             # Shared market, order, position, config, and log types
    ├── engine/
    │   ├── botEngine.ts           # Strategy rules, order lifecycle, risk sizing, CTF merge/OCO logic
    │   └── polymarketSim.ts       # Paired CLOB order books, slippage model, sport/candle simulators
    └── components/
        ├── TerminalView.tsx       # Main KPI strip, equity chart, active trades, execution feed
        ├── EquityChart.tsx        # SVG equity curve visualization
        ├── OrderBookPanel.tsx     # Live paired book display and manual order ticket
        ├── MarketsView.tsx        # Market scanner and live Gamma API directory
        ├── OrdersView.tsx         # Open orders, fill history, CSV export, settled trade analytics
        └── StrategyView.tsx       # Interactive strategy sliders, toggles, and sport playbooks
```

---

## Local Development

### Prerequisites
- Node.js 20+ (with `npm`)

### Setup & Commands

```bash
# Install dependencies
npm install

# Start full-stack dev server (Express + Vite middleware on http://localhost:3000)
npm run dev

# Type-check with TypeScript
npm run lint

# Build production frontend bundle into dist/
npm run build

# Clean build artifacts
npm run clean
```

> **Note:** Running `npm start` executes `node server.ts` (requires a Node version supporting TypeScript execution, or compile/run via `npx tsx server.ts`). The server listens on `PORT` (defaults to `3000`). No API keys are required to run the Polymarket discovery proxy or simulation engine.
