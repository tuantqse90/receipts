// /v1/market: Solana market data for the page, read from CoinGecko through this server (the API key never reaches a
// browser). Every answer carries `source` (the CoinGecko request it came from, without the key) and `at`.
//   GET /strip                      SOL and the largest Solana tokens with a 7-day line (the ticker strip)
//   GET /trending?window=5m|1h|24h  pools trending on Solana, one row per token
//   GET /new                        the newest pools
//   GET /smart                      trending tokens their own top traders are buying again (last 15 min)
//   GET /token/:mint                the token's main pool, holders, authorities, trust score
//   GET /token/:mint/top-traders    its 50 most profitable traders
//   GET /pool/:pool/ohlcv?tf=&aggregate=&limit=
//   GET /usage                      CoinGecko calls since boot, per endpoint
import { Hono } from "hono";
import { ATTRIBUTION, CgError, cgUsage } from "./coingecko";
import { newPools, ohlcv, smartNow, strip, tokenInfo, tokenPools, topTraders, trendingPools, type Duration } from "./market";
import { swr } from "./swr";

export const market = new Hono();
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const fail = (c: any, e: unknown) => {
  const status = e instanceof CgError ? (e.status === 404 ? 404 : e.status === 429 ? 429 : 502) : 500;
  return c.json({ error: status === 404 ? "not_found" : status === 429 ? "rate_limited" : "unavailable", message: String((e as Error)?.message ?? e).slice(0, 160) }, status);
};
const DUR: Record<string, Duration> = { "5m": "5m", m5: "5m", "1h": "1h", h1: "1h", "6h": "6h", h6: "6h", "24h": "24h", h24: "24h" };

market.get("/strip", async (c) => { try { const r = await strip(); return c.json({ coins: r.data, source: r.source, at: r.at, attribution: ATTRIBUTION }); } catch (e) { return fail(c, e); } });
market.get("/trending", async (c) => {
  const window = DUR[c.req.query("window") ?? "1h"] ?? "1h";
  try { const r = await trendingPools(window); return c.json({ window, pools: r.data, source: r.source, at: r.at, attribution: ATTRIBUTION }); } catch (e) { return fail(c, e); }
});
market.get("/new", async (c) => { try { const r = await newPools(); return c.json({ pools: r.data, source: r.source, at: r.at, attribution: ATTRIBUTION }); } catch (e) { return fail(c, e); } });
/** Smart money now: the last good answer at once, refreshed in the background (about 17 CoinGecko calls a refresh). */
export const smartNowCached = () => swr("market:smart", 120_000, () => smartNow());
market.get("/smart", async (c) => { try { return c.json({ ...(await smartNowCached()), attribution: ATTRIBUTION }); } catch (e) { return fail(c, e); } });
market.get("/token/:mint", async (c) => {
  const mint = c.req.param("mint");
  if (!ADDR.test(mint)) return c.json({ error: "bad_mint" }, 400);
  try {
    const [pools, info] = await Promise.all([tokenPools(mint), tokenInfo(mint).catch(() => null)]);
    return c.json({ mint, pool: pools.data[0] ?? null, pools: pools.data.slice(0, 5), info: info?.data ?? null, sources: [pools.source, ...(info ? [info.source] : [])], at: pools.at, attribution: ATTRIBUTION });
  } catch (e) { return fail(c, e); }
});
market.get("/token/:mint/top-traders", async (c) => {
  const mint = c.req.param("mint");
  if (!ADDR.test(mint)) return c.json({ error: "bad_mint" }, 400);
  try { const r = await topTraders(mint); return c.json({ mint, traders: r.data, source: r.source, at: r.at, attribution: ATTRIBUTION }); } catch (e) { return fail(c, e); }
});
market.get("/pool/:pool/ohlcv", async (c) => {
  const pool = c.req.param("pool");
  if (!ADDR.test(pool)) return c.json({ error: "bad_pool" }, 400);
  const tf = c.req.query("tf"), agg = Number(c.req.query("aggregate")), limit = Number(c.req.query("limit"));
  const frame = tf === "hour" || tf === "day" ? tf : "minute";
  try { const r = await ohlcv(pool, frame, Number.isFinite(agg) && agg > 0 ? agg : frame === "minute" ? 5 : 1, Number.isFinite(limit) && limit > 0 ? limit : 100); return c.json({ pool, tf: frame, candles: r.data, source: r.source, at: r.at, attribution: ATTRIBUTION }); } catch (e) { return fail(c, e); }
});
market.get("/usage", (c) => c.json({ ...cgUsage(), attribution: ATTRIBUTION }));
