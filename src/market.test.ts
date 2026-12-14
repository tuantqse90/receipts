import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetCg, setCgTransport } from "./coingecko";
import { ohlcv, parsePools, poolTrades, resetMarket, smartBuyers1h, smartNow, SOL_MINT, strip, tokenInfo, tokenPrices, topPool, topTraders, trendingPools } from "./market";

const A = "NV2RYH954cTJ3ckFUpvfqaQXU4ARqqDH3562nFSpump", B = "7jHGjfwer6d7eMjvPuHJdxpRxsQk7TDZ7BxVyHEFpump";
const POOL_A = "A6KHMiFzn9AM7VKBtVP4fZNY9bCo2jP63R9dphaW1vrq", POOL_A2 = "HNPsPeDXAPN5keviUiJjzpGfATPNZb5PKpxtg1ex6kLp", POOL_B = "HdngvFTYVLFETcmv5ND3G3upH4yNR5r6NLyFUJtYD5mo";
const W1 = "4GQeEya6ZTwvXre4Br6ZfDyfe2WQMkcDz2QbkJZazVqS", W2 = "FkaLnX17cXZGyeu3kZGdHCNdFMJJzBrPPYVvd18B3MZp", W3 = "6rq8QHA89oeaPix1jUP7raHJ9HwNejB3QV1hZ3qQpump";
const pool = (address: string, base: string, o: Record<string, unknown> = {}) => ({
  id: `solana_${address}`, type: "pool",
  attributes: {
    address, name: "X / SOL", base_token_price_usd: "0.0016", reserve_in_usd: "280000.5", fdv_usd: "1600000", market_cap_usd: null, pool_created_at: "2026-02-05T09:01:05Z",
    price_change_percentage: { m5: "1.2", h1: "-5.1", h24: "40" }, volume_usd: { h1: "90000", h24: "3600000" },
    transactions: { h1: { buys: 60, sells: 40, buyers: 30, sellers: 20 } }, ...o,
  },
  relationships: { base_token: { data: { id: `solana_${base}`, type: "token" } }, quote_token: { data: { id: `solana_${SOL_MINT}`, type: "token" } }, dex: { data: { id: "pumpswap", type: "dex" } } },
});
const included = [
  { id: `solana_${A}`, type: "token", attributes: { address: A, name: "Punch", symbol: "PUNCH", image_url: "https://img.example/a.png" } },
  { id: `solana_${B}`, type: "token", attributes: { address: B, name: "Two", symbol: "TWO", image_url: "missing.png" } },
  { id: `solana_${SOL_MINT}`, type: "token", attributes: { address: SOL_MINT, name: "Wrapped SOL", symbol: "SOL" } },
  { id: "pumpswap", type: "dex", attributes: { name: "PumpSwap" } },
];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let seen: string[] = [];
const serve = (routes: Record<string, unknown>) => setCgTransport(async (url) => {
  seen.push(url);
  const hit = Object.entries(routes).find(([k]) => url.includes(k));
  return hit ? json(hit[1]) : json({}, 404);
}, async () => {});

const env = { key: process.env.COINGECKO_API_KEY, plan: process.env.COINGECKO_PLAN };
beforeEach(() => { resetCg(); resetMarket(); seen = []; process.env.COINGECKO_API_KEY = "k"; process.env.COINGECKO_PLAN = "pro"; });
afterEach(() => { setCgTransport(null); if (env.key === undefined) delete process.env.COINGECKO_API_KEY; else process.env.COINGECKO_API_KEY = env.key; if (env.plan === undefined) delete process.env.COINGECKO_PLAN; else process.env.COINGECKO_PLAN = env.plan; });

describe("pools", () => {
  test("parsePools turns CoinGecko's strings into numbers and keeps nulls", () => {
    const [p] = parsePools({ data: [pool(POOL_A, A)], included });
    expect(p).toMatchObject({ pool: POOL_A, mint: A, symbol: "PUNCH", tokenName: "Punch", image: "https://img.example/a.png", dex: "pumpswap", dexName: "PumpSwap", quoteMint: SOL_MINT, quoteSymbol: "SOL", priceUsd: 0.0016, liquidityUsd: 280000.5, fdvUsd: 1600000, marketCapUsd: null, buyShare1hPct: 60 });
    expect(p!.change).toMatchObject({ m5: 1.2, h1: -5.1, h24: 40, h6: null });
    expect(p!.tx.h1).toEqual({ buys: 60, sells: 40, buyers: 30, sellers: 20 });
    expect(p!.createdAt).toBe(Date.parse("2026-02-05T09:01:05Z"));
  });

  test("trending is one row per token, without the money side of pairs", async () => {
    serve({ "/trending_pools": { data: [pool(POOL_A, A), pool(POOL_A2, A), pool("So1pool1111111111111111111111111111111111111", SOL_MINT), pool(POOL_B, B)], included } });
    const r = await trendingPools("1h");
    expect(r.data.map((p) => [p.mint, p.pool])).toEqual([[A, POOL_A], [B, POOL_B]]);
    expect(r.data[1]!.image).toBeNull(); // CoinGecko's "missing.png" is not a picture
    expect(seen[0]).toContain("duration=1h");
    expect(r.source.endpoint).toBe("GET /onchain/networks/{network}/trending_pools");
  });

  test("the top pool is the deepest one where the token is the base", async () => {
    serve({ [`/tokens/${A}/pools`]: { data: [pool(POOL_A2, A, { reserve_in_usd: "100" }), pool(POOL_B, B, { reserve_in_usd: "999999" }), pool(POOL_A, A, { reserve_in_usd: "5000" })], included } });
    expect((await topPool(A)).data?.pool).toBe(POOL_A);
  });
});

test("tokenInfo reads holders, concentration, authorities and the launchpad state", async () => {
  serve({ [`/tokens/${A}/info`]: { data: { attributes: { name: "Punch", symbol: "PUNCH", gt_score: 91.68, gt_verified: true, holders: { count: 31611, distribution_percentage: { top_10: "18.9882" } }, mint_authority: "no", freeze_authority: "yes", is_honeypot: "unknown", developer_holding_percentage: "0.0", categories: ["Meme"], launchpad_details: { graduation_percentage: 100, completed: true, completed_at: "2026-02-05T09:01:05.000Z", migrated_destination_pool_address: POOL_A } } } } });
  const { data } = await tokenInfo(A);
  expect(data).toMatchObject({ holders: 31611, top10Pct: 18.9882, gtScore: 91.68, verified: true, noMintAuthority: true, noFreezeAuthority: false, honeypot: null, devHoldingPct: 0, graduated: true, graduationPool: POOL_A, categories: ["Meme"] });
});

test("ohlcv comes back oldest first, in milliseconds", async () => {
  serve({ "/ohlcv/minute": { data: { attributes: { ohlcv_list: [[1797252000, 2, 3, 1, 2.5, 10], [1797251700, 1, 2, 1, 2, 5]] } } } });
  const { data } = await ohlcv(POOL_A, "minute", 5, 2);
  expect(data).toEqual([{ t: 1797251700000, o: 1, h: 2, l: 1, c: 2, v: 5 }, { t: 1797252000000, o: 2, h: 3, l: 1, c: 2.5, v: 10 }]);
  expect(seen[0]).toContain("aggregate=5");
});

const trade = (wallet: string, kind: "buy" | "sell", agoMin: number, usd = 100) => ({ attributes: { block_timestamp: new Date(Date.now() - agoMin * 60_000).toISOString(), tx_hash: `tx${wallet}${agoMin}`, tx_from_address: wallet, kind, volume_in_usd: String(usd), price_to_in_usd: "0.002", price_from_in_usd: "0.0021" } });
const traders = (rows: [string, string][]) => ({ data: { attributes: { traders: rows.map(([address, pnl]) => ({ address, realized_pnl_usd: pnl, unrealized_pnl_usd: "None", total_buy_count: "3", total_sell_count: "2", total_buy_usd: "10", total_sell_usd: "20" })) } } });

test("trades and top traders are normalized", async () => {
  serve({ "/trades": { data: [trade(W1, "buy", 30), trade(W2, "sell", 1)] }, "/top_traders": traders([[W1, "500.5"], [W2, "-3"]]) });
  const t = await poolTrades(POOL_A);
  expect(t.data.map((x) => [x.wallet, x.side, x.usd, x.priceUsd])).toEqual([[W2, "sell", 100, 0.0021], [W1, "buy", 100, 0.002]]);
  const top = await topTraders(A);
  expect(top.data[0]).toMatchObject({ wallet: W1, realizedUsd: 500.5, unrealizedUsd: null, buys: 3, sells: 2 });
  expect(seen.find((u) => u.includes("top_traders"))).toContain("traders=50");
});

describe("smart money", () => {
  test("smartBuyers1h counts profitable top traders who bought in the last hour", async () => {
    serve({ "/trades": { data: [trade(W1, "buy", 10), trade(W1, "buy", 20), trade(W2, "buy", 5), trade(W3, "buy", 90), trade(W3, "sell", 2)] }, "/top_traders": traders([[W1, "500"], [W2, "-3"], [W3, "40"]]) });
    expect(await smartBuyers1h(A, POOL_A)).toBe(1); // W2 lost money, W3 bought 90 minutes ago and only sold since
  });

  test("smartBuyers1h is null when CoinGecko cannot answer", async () => {
    serve({});
    expect(await smartBuyers1h(A, POOL_A)).toBeNull();
  });

  test("smartNow keeps trending tokens their own winners are buying again", async () => {
    serve({
      "/trending_pools": { data: [pool(POOL_A, A, { base_token_price_usd: "0.0022" }), pool(POOL_B, B), pool(POOL_A2, "9vv3fTog9tHyUV14QyxoRf1zT8WaerH7pLfCbYj6pump", { reserve_in_usd: "900" })], included },
      [`/pools/${POOL_A}/trades`]: { data: [trade(W1, "buy", 3, 400), trade(W3, "buy", 9, 100), trade(W2, "buy", 1, 9999)] },
      [`/pools/${POOL_B}/trades`]: { data: [trade(W1, "buy", 40)] },
      [`/tokens/${A}/top_traders`]: traders([[W1, "500"], [W3, "40"], [W2, "-3"]]),
      [`/tokens/${B}/top_traders`]: traders([[W1, "500"]]),
    });
    const r = await smartNow(15, 8);
    expect(r.tokens.map((t) => t.mint)).toEqual([A]); // B's only smart buy is 40 minutes old; the third pool is too thin to be asked about
    expect(r.tokens[0]).toMatchObject({ symbol: "PUNCH", wallets: 2, usdIn: 500, priceUsd: 0.0022, movePct: 10, pool: POOL_A });
    expect(seen.some((u) => u.includes(POOL_A2))).toBe(false);
    expect(r.sources.length).toBe(3);
  });
});

test("tokenPrices batches 30 mints a call and leaves out what CoinGecko does not price", async () => {
  const mints = Array.from({ length: 31 }, (_, i) => `${"1".repeat(31)}${"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghi"[i]}`);
  setCgTransport(async (url) => {
    seen.push(url);
    const list = decodeURIComponent(url.split("/token_price/")[1]!.split("?")[0]!).split(",");
    return json({ data: { attributes: { token_prices: Object.fromEntries(list.map((m, i) => [m, i === 0 ? null : "1.5"])), h24_price_change_percentage: Object.fromEntries(list.map((m) => [m, "2"])), total_reserve_in_usd: {} } } });
  }, async () => {});
  const r = await tokenPrices(mints);
  expect(seen.length).toBe(2);
  expect(r.data.size).toBe(29); // the first mint of each call came back null
  expect(r.data.get(mints[1]!)).toEqual({ priceUsd: 1.5, change24hPct: 2, liquidityUsd: null });
});

test("the strip thins each 7-day line to about 40 points", async () => {
  serve({ "/coins/markets": [{ id: "solana", symbol: "sol", name: "Solana", image: "https://img.example/sol.png", current_price: 57.2, price_change_percentage_24h: -1.5, sparkline_in_7d: { price: Array.from({ length: 168 }, (_, i) => i) } }] });
  const { data } = await strip();
  expect(data[0]).toMatchObject({ id: "solana", symbol: "SOL", priceUsd: 57.2, change24hPct: -1.5 });
  expect(data[0]!.spark.length).toBeGreaterThan(30);
  expect(data[0]!.spark.length).toBeLessThan(50);
  expect(data[0]!.spark.at(-1)).toBe(167);
});

test("a pool a feed just named is not asked for again", async () => {
  resetMarket();
  serve({ "/trending_pools": { data: [pool(POOL_A, A)], included }, [`/tokens/${B}/pools`]: { data: [pool(POOL_B, B)], included } });
  await trendingPools("1h");
  const calls = seen.length;
  const a = await topPool(A);
  expect(a.data?.pool).toBe(POOL_A);
  expect(a.source.endpoint).toBe("GET /onchain/networks/{network}/trending_pools"); // the source stays the request the row came from
  expect(seen.length).toBe(calls);
  expect((await topPool(B)).data?.pool).toBe(POOL_B); // a token no feed named is looked up
  expect(seen.length).toBe(calls + 1);
});
