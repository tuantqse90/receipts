// CoinGecko, as the strategy engine reads it: thin adapters from src/market.ts (normalized Solana market data) to the shapes the
// triggers, filters, candles and backtest expect. Everything goes through one `GeckoApi` object so the engine's dependency
// injection stays simple: tests hand in a fake and never touch the network. The old sources (Jupiter, Chord) are the callers' fallback.
import * as market from "../market";
import type { Candle as CgCandle, PoolRow, Sourced, TokenInfo } from "../market";
import type { Candle, Timeframe } from "./chord";

/** The label every skip / fill reason and `snap.from` uses for this source. */
export const GECKO = "CoinGecko";

export interface GeckoApi {
  trendingPools: (duration: market.Duration) => Promise<Sourced<PoolRow[]>>;
  newPools: () => Promise<Sourced<PoolRow[]>>;
  topPool: (mint: string) => Promise<Sourced<PoolRow | null>>;
  tokenInfo: (mint: string) => Promise<Sourced<TokenInfo>>;
  ohlcv: (pool: string, tf: "minute" | "hour" | "day", aggregate: number, limit: number) => Promise<Sourced<CgCandle[]>>;
  tokenPrices: (mints: string[]) => Promise<{ data: Map<string, { priceUsd: number }> }>;
  smartBuyers1h: (mint: string, pool?: string | null) => Promise<number | null>;
}
/** Looked up at call time (not captured), so a test that spies on src/market.ts is honoured. */
export const geckoApi: GeckoApi = {
  trendingPools: (d) => market.trendingPools(d), newPools: () => market.newPools(), topPool: (m) => market.topPool(m), tokenInfo: (m) => market.tokenInfo(m),
  ohlcv: (p, tf, a, l) => market.ohlcv(p, tf, a, l), tokenPrices: (m) => market.tokenPrices(m), smartBuyers1h: (m, p) => market.smartBuyers1h(m, p),
};

/** Trending Solana tokens, CoinGecko's 1 h ranking (one row per token, money-side tokens already dropped). */
export async function geckoTrending(api: GeckoApi = geckoApi): Promise<string[]> {
  return (await api.trendingPools("1h")).data.map((p) => p.mint);
}

/** The timeframe the backtest asks for → CoinGecko's (timeframe, aggregate) pair. */
const TF: Record<Timeframe, ["minute" | "hour" | "day", number]> = { "1m": ["minute", 1], "5m": ["minute", 5], "15m": ["minute", 15], "1h": ["hour", 1], "4h": ["hour", 4], "1d": ["day", 1] };

/** The candles of the token's deepest pool, oldest first, in the shape Chord's candles have. [] when CoinGecko lists no pool. */
export async function geckoCandles(mint: string, tf: Timeframe, limit: number, api: GeckoApi = geckoApi): Promise<Candle[]> {
  const pool = (await api.topPool(mint)).data?.pool;
  if (!pool) return [];
  const [unit, agg] = TF[tf];
  const cs = (await api.ohlcv(pool, unit, agg, limit)).data;
  return cs.map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c }));
}

/** Older prices (1-minute closes up to 1,000, 5-minute beyond) so change_pct does not wait a whole window. `ts` = the candle's close. */
export async function geckoSeed(mint: string, windowMin: number, api: GeckoApi = geckoApi): Promise<{ ts: number; p: number }[]> {
  const fine = windowMin + 2 <= 1000;
  const step = fine ? 60_000 : 300_000;
  const need = fine ? windowMin + 2 : Math.ceil(windowMin / 5) + 2;
  // agents with different windows watch the same trending tokens: asking for the same number of candles lets them share one request
  const ask = need <= 122 ? 122 : need <= 300 ? 300 : 1000;
  const cs = (await geckoCandles(mint, fine ? "1m" : "5m", ask, api)).slice(-need);
  return cs.map((c) => ({ ts: c.t + step, p: c.c }));
}

/** USD prices for many mints (30 per CoinGecko call); a mint it does not price is left out. */
export async function geckoPrices(mints: string[], api: GeckoApi = geckoApi): Promise<Map<string, number>> {
  const r = await api.tokenPrices(mints);
  return new Map([...r.data].map(([m, q]) => [m, q.priceUsd]));
}
