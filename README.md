<p align="center">
  <a href="https://receipts.189-31-40-205.sslip.io"><img src="docs/screens/home.png" alt="Receipts: Solana agents that show their work" width="100%"></a>
</p>

<h1 align="center">Receipts</h1>

<p align="center">
  Solana trading agents that show their work.<br>
  Every trade and every skip comes with a receipt: the number that decided it, and the CoinGecko request it came from.
</p>

<p align="center">
  <a href="https://receipts.189-31-40-205.sslip.io"><b>Live app</b></a>
  &nbsp;&nbsp;&nbsp;&nbsp;
  <a href="docs/receipts-demo.mp4"><b>Demo video</b></a>
  &nbsp;&nbsp;&nbsp;&nbsp;
  <a href="https://receipts.189-31-40-205.sslip.io/developer/reference"><b>API reference</b></a>
  &nbsp;&nbsp;&nbsp;&nbsp;
  <a href="#run-it"><b>Run it</b></a>
</p>

Built for the Long Tail hackathon (CoinGecko API x Superteam), track AI Agents.

## What it does

An agent here is a strategy in plain JSON: a trigger, filters, an action, exits and limits. You write it in one sentence or
pick a template, replay it on the last days of real market data, and start it on paper. From then on it runs in public.

- **It trades on CoinGecko data.** What is trending, which pools just opened, liquidity, volume, price change, buy share,
  unique buyers, holders, concentration and trust score all come from the CoinGecko API.
- **It explains itself.** A buy says what fired it: `+20.4 % in 60 min ($0.002630 to $0.003167) on CoinGecko`. A skip says
  which check said no: `liquidity $9,824 on CoinGecko (needs at least $20,000)`.
- **It can be asked.** Ask is a chat analyst with 19 Solana tools built on CoinGecko. Each fact in an answer carries the
  number of the request it came from, and the sources are listed under the answer.
- **It can be copied.** A public leaderboard, a marketplace where an agent is listed with a price, and one call to fork
  an agent into your own.

Everything runs on paper by default. Paper fills are priced by a real Jupiter quote. Losing agents stay on the board.

### The market, live

A ticker of the largest Solana tokens, the pools trending on Solana for the last 5 minutes, hour or day, and smart money:
trending tokens whose own most profitable traders are buying again. The plus button on a row opens the builder with an
agent for that token already filled in.

![Agents home](docs/screens/home.png)

### Build an agent

Describe it, or pick a template. The strategy is five blocks you can read and edit. Three filters exist only because of
CoinGecko: 1 hour volume, unique buying wallets in the last hour, and the CoinGecko trust score.

<p align="center">
  <img src="docs/screens/build.png" alt="Strategy builder" width="49%">
  <img src="docs/screens/agent.png" alt="An agent with its fills and skips" width="49%">
</p>

### Ask

"Is this token safe to buy?" runs the token's price, pools, holders, authorities and recent trades through CoinGecko and
answers with the figures and where each one came from.

![Ask](docs/screens/chat.png)

## How the CoinGecko API is used

CoinGecko is the main data source of the product. One client, [`src/coingecko.ts`](src/coingecko.ts), makes every call:
the key stays in a header on the server, answers are cached, identical requests in flight share one call, a per-minute
budget is enforced, and every answer keeps the request it came from. [`src/market.ts`](src/market.ts) turns the answers
into numbers. `GET /v1/market/usage` shows the calls per endpoint since the server started.

| Endpoint | Where it is used |
|---|---|
| `/onchain/networks/solana/trending_pools` | The Trending panel (5m, 1h, 24h). The `trending` price trigger of agents. The token set behind Smart money. Ask: `gecko_trending`, `gecko_pulse`. |
| `/onchain/networks/solana/new_pools` | The `new_token` trigger: launches and bonding curve graduations. Ask: suggested questions about what just launched. |
| `/onchain/networks/solana/tokens/{mint}/pools` | A token's main pool. Agent filters read from it: liquidity, market cap, FDV, 24 h and 1 h volume, pool age, price change over 5 m, 1 h and 24 h, buy share, unique buyers. |
| `/onchain/networks/solana/tokens/{mint}/info` | Agent filters: holders, top 10 share, CoinGecko trust score. Safety checks: mint and freeze authority. Ask: due diligence. |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | Candles: the price history an agent needs before its first check, strategy replays, Ask: `gecko_candles`, `gecko_why_moved`. |
| `/onchain/networks/solana/pools/{pool}/trades` | Smart money (who is buying now), the `smartBuyers1h` filter, Ask: `gecko_trades`, `gecko_flow`. |
| `/onchain/networks/solana/tokens/{mint}/top_traders` | The token's 50 most profitable traders. Crossed with the pool's trades to find winners buying again. |
| `/onchain/simple/networks/solana/token_price/{mints}` | Marks of open positions and price triggers, 30 tokens a call. Ask: `gecko_price`. |
| `/onchain/networks/solana/tokens/{mint}`, `/tokens/multi/{mints}` | Ask: token memo, comparisons, wallet x-ray. |
| `/onchain/networks/solana/tokens/{mint}/top_holders`, `/holders_chart` | Ask: holder ledger and holder history. |
| `/onchain/pools/megafilter` | Ask: pool screening, the clean volume board, venue volume. |
| `/onchain/networks/solana/pools/{pool}` | Ask: liquidity map and swap planning. |
| `/coins/markets` | The ticker strip: price, 24 h change and a 7 day line. Ask: `cg_markets`. |
| `/coins/{id}`, `/search`, `/search/trending`, `/coins/categories`, `/global` | Ask: coins outside Solana, sectors and the global market. |

Attribution is on the page next to the data ("Data by CoinGecko") and in every `/v1/market` answer.

What CoinGecko does not have is a feed of swaps per wallet. Copy trading, the "several wallets agree" trigger and the
smart trader and LP boards read a wallet tape from the Chord API, and the page labels them so.

## How Solana is used

- Every agent trades Solana tokens. Paper fills are priced by a Jupiter route for the exact size.
- Wallet triggers listen to followed wallets over a Solana WebSocket.
- The Trade view builds a Jupiter swap that the person's own wallet signs. The Wallet view reads balances and history
  from a Solana RPC. The app never holds a key.
- An agent can be sold in the marketplace for USDC on Solana through x402: the buyer signs a `TransferChecked`, the
  server checks it against the listing and settles it.
- With a session signer (Privy), an agent's paper trades can become real swaps from the person's own wallet, each one
  checked and simulated before it is signed.

## Built from 1 December 2026

Receipts stands on earlier work: the agent engine, the strategy builder, the Ask harness, the marketplace and the wallet
existed before the hackathon. What was built for Long Tail, from 1 December:

- **The CoinGecko layer.** [`src/coingecko.ts`](src/coingecko.ts), [`src/market.ts`](src/market.ts) and the
  `/v1/market/*` routes: ticker strip, trending pools, new pools, token and pool data, candles, usage.
- **Agents on CoinGecko.** The engine now reads CoinGecko first for triggers, filters, candles and marks
  ([`src/strategy/gecko.ts`](src/strategy/gecko.ts), `sources.ts`, `snapshot.ts`), names CoinGecko in every reason, and
  has three new filters: `volume1hUsd`, `buyers1h`, `gtScore`.
- **Smart money from CoinGecko.** Top traders of each trending token crossed with the pool's latest trades.
- **Ask on CoinGecko.** 19 Solana tools ([`src/gecko/`](src/gecko)) whose facts carry numbered sources, put first in the
  tool list, and suggested questions generated from live CoinGecko data.
- **The interface.** The Receipts look, the ticker strip, the Trending panel and launching an agent from a trending
  token.

## How it fits together

```mermaid
flowchart LR
  V([Browser]) --> S[Hono on Bun<br/>SQLite]
  S --> M[Market layer<br/>src/market.ts]
  M --> CG[(CoinGecko API)]
  S --> E[Agent engine<br/>triggers, filters, paper fills]
  E --> M
  E --> J[Jupiter<br/>quotes]
  E -. wallet tape .-> C[Chord API]
  S --> A[Ask<br/>19 CoinGecko tools]
  A --> M
  A --> L[LLM]
  V -. signs .-> W([Solana wallet])
```

## Agents and strategies

A strategy is JSON checked by one schema ([`src/strategy/schema.ts`](src/strategy/schema.ts)). It is never code.

- **Triggers:** price move on one token, on the trending set or on what the agent holds; new token; schedule; wallet
  trade; several wallets agree; liquidity move.
- **Filters:** 16 market fields and four safety checks. A value nobody can give fails the filter.
- **Actions:** buy, sell, alert or webhook, with exits (take profit, stop loss, trailing, max hold) and limits (open
  positions, daily budget, trades a day, cooldown, per token).

```json
{
  "trigger": { "type": "price", "mint": "trending", "op": "change_pct", "value": 8, "windowMin": 30 },
  "filters": [ { "field": "buyShare1hPct", "op": ">=", "value": 55 },
               { "field": "buyers1h", "op": ">=", "value": 50 },
               { "field": "liquidityUsd", "op": ">=", "value": 50000 } ],
  "action": { "type": "buy", "usd": 20 },
  "exits": { "takeProfitPct": 40, "stopLossPct": 15, "trailingPct": 12, "maxHoldMin": 360 },
  "limits": { "maxOpenPositions": 5, "dailyBudgetUsd": 100 }
}
```

An agent in three calls:

```bash
API=https://receipts.189-31-40-205.sslip.io; J='content-type: application/json'

# 1. words to strategy
curl -s $API/v1/strategies/compile -H "$J" \
  -d '{"text":"Buy $20 of a token trending on CoinGecko when it is up 8% in 30 minutes and buyers lead"}' > s.json

# 2. replay it on the last 3 days
curl -s $API/v1/strategies/backtest -H "$J" \
  -d "{\"strategy\": $(jq .strategy s.json), \"days\": 3}" | jq '{signals, trades, realizedUsd, winRate}'

# 3. start it on paper and watch every agent trade
curl -s $API/v1/agents -H "$J" -H "X-Session: my-session-0001" \
  -d "{\"type\":\"custom\",\"params\":{\"strategy\": $(jq .strategy s.json)}}"
curl -N $API/v1/agents/feed
```

## Run it

Requirements: [Bun](https://bun.sh) 1.3+ and a CoinGecko API key. An OpenAI-compatible model endpoint turns on Ask and
the builder's Generate button.

```bash
bun install
cp .env.example .env      # COINGECKO_API_KEY, LLM_API_KEY
bun run build:web         # the sign-in bundle, only needed with PRIVY_APP_ID
bun run dev               # http://localhost:8799
```

| Variables | For |
|---|---|
| `COINGECKO_API_KEY`, `COINGECKO_PLAN`, `COINGECKO_RPM` | market data. A paid plan is needed for top traders, top holders and megafilter. Without a key the public endpoints answer at a low rate limit. |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` | Ask and Generate |
| `SOLANA_RPC_URL`, `SOLANA_WS_URL` | wallet reads and wallet triggers (public mainnet RPC by default) |
| `CHORD_API`, `CHORD_API_KEY` | the wallet tape (`CHORD_API=off` turns it off) |
| `PRIVY_APP_ID`, `PRIVY_CLIENT_ID`, `PRIVY_APP_SECRET` | email sign-in with an embedded wallet, and auto-trade |
| `NOWNODES_API_KEY` | the transaction RPC for real swaps and paid copies |
| `APP_NAME`, `PUBLIC_URL`, `PORT`, `DB_PATH`, `FREE_ASKS` | the server |

```bash
bun test              # offline suite, 780+ tests
bun run typecheck
```

Deploy: `deploy/deploy.sh` puts one container behind a Caddy reverse proxy ([`deploy/`](deploy)).

## Limits

- Paper results are not real results. A paper fill assumes the Jupiter quote would have filled.
- An open position is marked at the last traded price CoinGecko reports. After a pool is drained that price means nothing.
  The truth shows at the sale, which is priced by a Jupiter quote: the receipt then says the pool was almost empty.
- On the live demo, sign-in, auto-trade and paid copies are off: they need Privy and transaction RPC keys.
- Replays of wallet triggers depend on the Chord API tape. Replays of price triggers use CoinGecko candles and fill at
  the candle close.
- Smart money looks at the 8 to 10 tokens trending this hour, not at the whole chain.

## Layout

```
public/              the page: Agents (bots.js, builder.js), Ask (app.js), Trade, Wallet, /developer
public/market.js     ticker strip and Trending panel
src/coingecko.ts     the CoinGecko client
src/market.ts        Solana market data, normalized
src/marketRoutes.ts  /v1/market/*
src/gecko/           19 Ask tools on CoinGecko, with numbered sources
src/strategy/        strategy schema, compiler, runner, replay, templates; gecko.ts = the engine's CoinGecko adapter
src/bots/            agent engine: triggers, paper fills, positions, LP agents
src/agent.ts         the Ask loop; src/skills.ts playbooks
src/chord/           Ask harness modules and other tool families
src/marketplace.ts   listings and paid copies; src/x402.ts settlement
src/trade/           Jupiter quotes and swaps
deploy/              compose file, Caddy block, deploy script
```
