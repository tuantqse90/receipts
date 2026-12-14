import { describe, expect, it } from "bun:test";
import { addr } from "../bots/_testkit";
import { geckoCandles, geckoPrices, geckoSeed, geckoTrending } from "./gecko";
import { getTemplate } from "./templates";
import { fakeGecko, poolRow, sourced } from "./_testkit";

const A = addr(901), B = addr(902);
const T0 = 1_800_000_000_000;

describe("gecko adapters", () => {
  it("candles of the top pool, with the backtest's timeframe mapped to CoinGecko's (minute / hour, aggregate)", async () => {
    const asked: unknown[] = [];
    const g = fakeGecko({
      topPool: async (m) => sourced(m === A ? poolRow({ mint: A, pool: "PP" }) : null),
      ohlcv: async (pool, tf, agg, limit) => { asked.push([pool, tf, agg, limit]); return sourced([{ t: T0, o: 1, h: 3, l: 0.5, c: 2, v: 9 }]); },
    });
    expect(await geckoCandles(A, "5m", 300, g)).toEqual([{ t: T0, o: 1, h: 3, l: 0.5, c: 2 }]);
    await geckoCandles(A, "15m", 672, g); await geckoCandles(A, "4h", 10, g); await geckoCandles(A, "1d", 5, g);
    expect(asked).toEqual([["PP", "minute", 5, 300], ["PP", "minute", 15, 672], ["PP", "hour", 4, 10], ["PP", "day", 1, 5]]);
    expect(await geckoCandles(B, "5m", 10, g)).toEqual([]); // no pool listed: nothing to ask
    expect(asked.length).toBe(4);
  });

  it("seed, prices and trending", async () => {
    const g = fakeGecko({
      topPool: async () => sourced(poolRow({ mint: A, pool: "PP" })), ohlcv: async () => sourced([{ t: T0, o: 1, h: 1, l: 1, c: 1.1, v: 1 }]),
      tokenPrices: async () => ({ data: new Map([[A, { priceUsd: 4, change24hPct: null, liquidityUsd: null }]]) }),
      trendingPools: async () => sourced([poolRow({ mint: A }), poolRow({ mint: B })]),
    });
    expect(await geckoSeed(A, 30, g)).toEqual([{ ts: T0 + 60_000, p: 1.1 }]);
    expect([...(await geckoPrices([A, B], g))]).toEqual([[A, 4]]);
    expect(await geckoTrending(g)).toEqual([A, B]);
  });
});

describe("templates name their source", () => {
  it("Momentum and Graduation sniper say CoinGecko, and need only CoinGecko-backed fields", () => {
    const m = getTemplate("momentum")!, g = getTemplate("graduation-sniper")!;
    expect(m.oneLine).toContain("trending on CoinGecko");
    expect(g.oneLine).toContain("CoinGecko");
    expect(m.strategy.trigger).toMatchObject({ type: "price", mint: "trending" });
    expect(g.strategy.trigger).toMatchObject({ type: "new_token", source: "graduation" });
    for (const t of [m, g]) expect(t.oneLine + t.strategy.description).not.toMatch(/—|→|Chord/);
  });
});
