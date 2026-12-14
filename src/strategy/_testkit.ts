// Test helpers for the strategy side (offline): a fake HTTP transport that answers by URL, and source trades.
import type { SourceTrade } from "../bots/types";
import type { Fetch } from "./chord";

export type Route = unknown | ((url: string) => unknown);
/** A transport that answers the first route whose key the URL contains (a number = that HTTP status, empty body). Every URL
 *  asked is kept in `calls`. Unrouted URLs answer 599 so a test notices. */
export function fakeFetch(routes: Record<string, Route>): Fetch & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (input: string) => {
    calls.push(input);
    const key = Object.keys(routes).find((k) => input.includes(k));
    if (key === undefined) return new Response("unrouted", { status: 599 });
    let v = routes[key];
    if (typeof v === "function") v = (v as (u: string) => unknown)(input);
    if (typeof v === "number") return new Response("", { status: v });
    if (v instanceof Error) throw v;
    return new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as Fetch & { calls: string[] };
  f.calls = calls;
  return f;
}

export function trade(o: Partial<SourceTrade> & { wallet: string; mint: string; ts: number }): SourceTrade {
  return { tx: `tx${o.ts}${o.wallet.slice(0, 3)}`, side: "buy", symbol: "TOK", usd: 100, priceUsd: 1, via: "tape", ...o };
}

// ── CoinGecko fakes (the engine's GeckoApi) ─────────────────────────────────────────────────────────────────────────
import type { PoolRow, Sourced, TokenInfo } from "../market";
import type { GeckoApi } from "./gecko";

const down = () => Promise.reject(new Error("CoinGecko is off in this test"));
/** A CoinGecko that cannot be read: every call fails, so the engine falls back to the old sources. */
export const noGecko: GeckoApi = { trendingPools: down, newPools: down, topPool: down, tokenInfo: down, ohlcv: down, tokenPrices: down, smartBuyers1h: down };
/** A CoinGecko that answers what the test gives it (the rest fails). `calls` lists the methods asked. */
export function fakeGecko(o: Partial<GeckoApi>): GeckoApi & { calls: string[] } {
  const calls: string[] = [];
  const api = { ...noGecko, ...o } as GeckoApi & { calls: string[] };
  for (const k of Object.keys(noGecko) as (keyof GeckoApi)[]) { const f = api[k] as (...a: unknown[]) => unknown; (api as any)[k] = (...a: unknown[]) => { calls.push(k); return f(...a); }; }
  api.calls = calls;
  return api;
}
const src = { provider: "CoinGecko" as const, endpoint: "GET /test", url: "https://example.test", open: "https://example.test", at: 0 };
export const sourced = <T>(data: T): Sourced<T> => ({ data, source: src, at: 0 });
const flow = { buys: null, sells: null, buyers: null, sellers: null };
export function poolRow(o: Partial<PoolRow> & { mint: string }): PoolRow {
  const nul = { m5: null, m15: null, m30: null, h1: null, h6: null, h24: null };
  return {
    pool: `pool-${o.mint.slice(0, 6)}`, name: "TOK / SOL", dex: "pumpswap", dexName: "PumpSwap", symbol: "TOK", tokenName: null, image: null, quoteMint: null, quoteSymbol: "SOL",
    priceUsd: null, liquidityUsd: null, fdvUsd: null, marketCapUsd: null, change: nul, volumeUsd: nul,
    tx: { m5: flow, m15: flow, m30: flow, h1: flow, h6: flow, h24: flow }, buyShare1hPct: null, createdAt: null, ...o,
  };
}
export function infoRow(o: Partial<TokenInfo> & { mint: string }): TokenInfo {
  return { name: null, symbol: null, image: null, coingeckoId: null, holders: null, top10Pct: null, gtScore: null, verified: null, noMintAuthority: null, noFreezeAuthority: null, honeypot: null, devHoldingPct: null, categories: [], graduated: null, graduatedAt: null, graduationPct: null, graduationPool: null, twitter: null, website: null, ...o };
}
