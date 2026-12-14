import { beforeEach, describe, expect, it } from "bun:test";
import { addr } from "../bots/_testkit";
import { parseStrategy, type Filter } from "./schema";
import { _resetSnapshots, buildSnapshot, evaluateFilters, poolFilters, type TokenSnapshot } from "./snapshot";
import { fakeFetch, fakeGecko, infoRow, noGecko, poolRow, sourced } from "./_testkit";

const M = addr(501), S1 = addr(511), S2 = addr(512), S3 = addr(513), X1 = addr(521);
const NOW = 1_800_000_000_000;
const filters = (...fs: unknown[]) => parseStrategy({ trigger: { type: "new_token" }, action: { type: "alert" }, filters: fs }).filters;

const jup = {
  id: M, symbol: "TOK", usdPrice: 0.002, liquidity: 45_000, mcap: 2_000_000, fdv: 2_500_000, holderCount: 640, organicScore: 71.5,
  firstPool: { createdAt: new Date(NOW - 90 * 60_000).toISOString() },
  stats5m: { priceChange: 3.2 }, stats1h: { priceChange: -4.5, buyVolume: 30_000, sellVolume: 10_000 }, stats24h: { priceChange: 120, buyVolume: 600_000, sellVolume: 400_000 },
  audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: false, topHoldersPercentage: 31.4 }, tags: ["verified"],
};
const traders = { since: NOW / 1000 - 4000, traders: [
  { wallet: S1, boughtUsd: 600, soldUsd: 0, lastTrade: NOW / 1000 - 300 },
  { wallet: S2, boughtUsd: 200, soldUsd: 100, lastTrade: NOW / 1000 - 600 },
  { wallet: S3, boughtUsd: 500, soldUsd: 0, lastTrade: NOW / 1000 - 5000 }, // bought, but more than an hour ago
  { wallet: X1, boughtUsd: 100, soldUsd: 700, lastTrade: NOW / 1000 - 60 }, // not smart
] };
const smart = async (days: number) => (days === 7 ? [{ wallet: S1 }, { wallet: S3 }] : [{ wallet: S2 }]) as any;

beforeEach(() => _resetSnapshots());

describe("token snapshot", () => {
  it("with CoinGecko down: reads only the sources the filters need, and every field Jupiter and Chord give", async () => {
    const f = fakeFetch({ "/tokens/v2/search": [jup], [`/token/${M}/traders`]: traders, [`/token/${M}?`]: 500 });
    const s1 = await buildSnapshot(M, { filters: filters({ field: "liquidityUsd", op: ">=", value: 1 }), deps: { fetch: f, now: () => NOW, smart, gecko: noGecko } });
    expect(f.calls.length).toBe(1);
    expect(f.calls[0]).toContain("/tokens/v2/search?query=");
    expect(s1).toMatchObject({ liquidityUsd: 45_000, symbol: "TOK", priceUsd: 0.002, from: { liquidityUsd: "jupiter" } });
    expect(s1.holders).toBeNull(); // not asked for

    _resetSnapshots();
    const all = await buildSnapshot(M, { deps: { fetch: f, now: () => NOW, smart, gecko: noGecko } });
    expect(all).toMatchObject({
      liquidityUsd: 45_000, marketCapUsd: 2_000_000, fdvUsd: 2_500_000, volume24hUsd: 1_000_000, ageMin: 90, holders: 640, top10Pct: 31.4,
      priceChange5mPct: 3.2, priceChange1hPct: -4.5, priceChange24hPct: 120, organicScore: 71.5,
      buyShare1hPct: 75, smartBuyers1h: 2, // buy share: Jupiter's 1 h volume now comes before Chord's tape (30k of 40k) // S1 and S2 bought within the hour; S3 bought 83 min ago; X1 is not smart
      safety: { mintAuthorityDisabled: true, freezeAuthorityDisabled: false, verified: true, flagged: false },
    });
    expect(all.from).toMatchObject({ buyShare1hPct: "jupiter", smartBuyers1h: "chordTraders", holders: "jupiter", safety: "jupiter" });
  });

  it("falls back to Chord's tape when Jupiter cannot answer; what nobody gives stays unknown", async () => {
    const view = { token: M, symbol: "TOK", priceUsd: 0.0021, change1hPct: 7, change24hPct: 50, marketCapUsd: 1_900_000, liquidityUsd: 38_000, volume24hUsd: 800_000, firstSeen: NOW / 1000 - 3600, pools: [] };
    const f = fakeFetch({ "/tokens/v2/search": 429, [`/token/${M}?`]: view, [`/token/${M}/traders`]: 503 });
    const s = await buildSnapshot(M, { filters: filters(
      { field: "liquidityUsd", op: ">=", value: 1 }, { field: "priceChange1hPct", op: ">", value: 0 }, { field: "ageMin", op: "<", value: 120 },
      { field: "holders", op: ">=", value: 100 }, { field: "buyShare1hPct", op: ">=", value: 50 }, { safety: "no_mint_authority" }), deps: { fetch: f, now: () => NOW, smart, gecko: noGecko } });
    expect(s).toMatchObject({ liquidityUsd: 38_000, priceChange1hPct: 7, ageMin: 60, holders: null, buyShare1hPct: null, symbol: "TOK", priceUsd: 0.0021 });
    expect(s.from).toEqual({ liquidityUsd: "chordToken", priceChange1hPct: "chordToken", ageMin: "chordToken" });
    expect(s.safety.mintAuthorityDisabled).toBeNull();
    expect(s.errors.join(" ")).toMatch(/Jupiter is rate-limiting \(429\)/);
  });

  it("caches each source 60 s per mint", async () => {
    const f = fakeFetch({ "/tokens/v2/search": [jup] });
    let now = NOW;
    const deps = { fetch: f, now: () => now, smart, gecko: noGecko };
    const fs = filters({ field: "holders", op: ">", value: 1 });
    await buildSnapshot(M, { filters: fs, deps });
    await buildSnapshot(M, { filters: fs, deps });
    now += 59_000;
    await buildSnapshot(M, { filters: fs, deps });
    expect(f.calls.length).toBe(1);
    now += 2_000;
    await buildSnapshot(M, { filters: fs, deps });
    expect(f.calls.length).toBe(2);
  });
});

describe("token snapshot: CoinGecko first", () => {
  const pool = poolRow({
    mint: M, symbol: "CGT", priceUsd: 0.004, liquidityUsd: 80_000, fdvUsd: 3_000_000, marketCapUsd: null, createdAt: NOW - 20 * 60_000, buyShare1hPct: 71.4,
    change: { m5: 1.5, m15: null, m30: null, h1: 22, h6: null, h24: -8 }, volumeUsd: { m5: null, m15: null, m30: null, h1: 12_000, h6: null, h24: 250_000 },
    tx: { m5: { buys: 1, sells: 1, buyers: 1, sellers: 1 }, m15: { buys: 1, sells: 1, buyers: 1, sellers: 1 }, m30: { buys: 1, sells: 1, buyers: 1, sellers: 1 }, h1: { buys: 90, sells: 36, buyers: 55, sellers: 30 }, h6: { buys: 1, sells: 1, buyers: 1, sellers: 1 }, h24: { buys: 1, sells: 1, buyers: 1, sellers: 1 } },
  });
  const info = infoRow({ mint: M, holders: 1200, top10Pct: 18.5, gtScore: 64.2, noMintAuthority: true, noFreezeAuthority: null });
  const deps = (g: ReturnType<typeof fakeGecko>, f = fakeFetch({})) => ({ fetch: f, now: () => NOW, smart, gecko: g });

  it("market fields, holders and the trust score come from CoinGecko; marketCap stays null (never FDV)", async () => {
    const f = fakeFetch({});
    const g = fakeGecko({ topPool: async () => sourced(pool), tokenInfo: async () => sourced(info), smartBuyers1h: async () => 3 });
    const s = await buildSnapshot(M, { filters: ["liquidityUsd", "marketCapUsd", "fdvUsd", "volume24hUsd", "volume1hUsd", "ageMin", "priceChange5mPct", "priceChange1hPct", "priceChange24hPct", "buyShare1hPct", "buyers1h", "holders", "top10Pct", "gtScore", "smartBuyers1h"].map((field) => ({ field, op: ">=", value: 0 }) as Filter), deps: deps(g, f) });
    expect(s).toMatchObject({
      liquidityUsd: 80_000, marketCapUsd: null, fdvUsd: 3_000_000, volume24hUsd: 250_000, volume1hUsd: 12_000, ageMin: 20, priceChange5mPct: 1.5, priceChange1hPct: 22, priceChange24hPct: -8,
      buyShare1hPct: 71.4, buyers1h: 55, holders: 1200, top10Pct: 18.5, gtScore: 64.2, smartBuyers1h: 3, priceUsd: 0.004, symbol: "CGT",
    });
    expect(Object.fromEntries(Object.entries(s.from).filter(([k]) => k !== "marketCapUsd"))).toEqual(Object.fromEntries(Object.keys(s.from).filter((k) => k !== "marketCapUsd").map((k) => [k, "CoinGecko"])));
    expect(s.from.marketCapUsd).toBeUndefined();
    expect(f.calls.length).toBe(2); // marketCap has no CoinGecko value: Jupiter and then Chord's token view were tried (unrouted here); nothing else needed them
  });

  it("a strategy without a holders filter never calls tokenInfo; smart buyers get the pool already read", async () => {
    const asked: unknown[] = [];
    const g = fakeGecko({ topPool: async () => sourced(pool), tokenInfo: async () => sourced(info), smartBuyers1h: async (m, p) => { asked.push([m, p]); return 1; } });
    await buildSnapshot(M, { filters: filters({ field: "liquidityUsd", op: ">=", value: 1 }, { field: "smartBuyers1h", op: ">=", value: 1 }), deps: deps(g) });
    expect(g.calls).not.toContain("tokenInfo");
    expect(asked.length).toBe(1);
    expect((asked[0] as unknown[])[0]).toBe(M);
  });

  it("falls back per field: CoinGecko gap → Jupiter → Chord; the label and errors tell the truth", async () => {
    const view = { token: M, symbol: "TOK", priceUsd: 0.0021, change1hPct: 7, change24hPct: 50, marketCapUsd: 1_900_000, liquidityUsd: 38_000, volume24hUsd: 800_000, firstSeen: NOW / 1000 - 3600, pools: [] };
    const f = fakeFetch({ "/tokens/v2/search": [jup], [`/token/${M}/traders`]: traders, [`/token/${M}?`]: view });
    const g = fakeGecko({ topPool: async () => sourced(poolRow({ mint: M, liquidityUsd: 80_000 })), tokenInfo: async () => { throw new Error("CoinGecko answered 500"); }, smartBuyers1h: async () => null });
    const s = await buildSnapshot(M, { filters: filters({ field: "liquidityUsd", op: ">=", value: 1 }, { field: "marketCapUsd", op: ">=", value: 1 }, { field: "holders", op: ">=", value: 1 }, { field: "smartBuyers1h", op: ">=", value: 1 }), deps: deps(g, f) });
    expect(s).toMatchObject({ liquidityUsd: 80_000, marketCapUsd: 2_000_000, holders: 640, smartBuyers1h: 2 });
    expect(s.from).toEqual({ liquidityUsd: "CoinGecko", marketCapUsd: "jupiter", holders: "jupiter", smartBuyers1h: "chordTraders" });
    expect(s.errors.join(" | ")).toMatch(/CoinGecko: CoinGecko answered 500/);
    expect(s.errors.join(" | ")).toMatch(/CoinGecko: smart buyers could not be read/);
  });

  it("organicScore stays Jupiter's; a missing value fails closed and the failure reason names CoinGecko", async () => {
    const f = fakeFetch({ "/tokens/v2/search": [jup] });
    const g = fakeGecko({ topPool: async () => sourced(pool) });
    const fs = filters({ field: "organicScore", op: ">=", value: 50 }, { field: "liquidityUsd", op: ">=", value: 100_000 });
    const s = await buildSnapshot(M, { filters: fs, deps: deps(g, f) });
    expect(s.from).toMatchObject({ organicScore: "jupiter", liquidityUsd: "CoinGecko" });
    expect(evaluateFilters(fs, s)).toMatchObject({ pass: false, field: "liquidityUsd", value: 80_000, reason: "liquidity $80,000 on CoinGecko (needs at least $100,000)" });
    expect(evaluateFilters(filters({ field: "gtScore", op: ">=", value: 50 }), await buildSnapshot(M, { filters: filters({ field: "gtScore", op: ">=", value: 50 }), deps: deps(fakeGecko({}), f) }))).toMatchObject({ pass: false, reason: "unknown gtScore" });
  });

  it("safety: authorities from CoinGecko first, Jupiter fills the unknown one; verified is Jupiter's; no Jupiter call when CoinGecko knows enough", async () => {
    const f = fakeFetch({ "/tokens/v2/search": [jup] });
    const g = fakeGecko({ tokenInfo: async () => sourced(info) });
    const only = await buildSnapshot(M, { filters: filters({ safety: "no_mint_authority" }), deps: deps(g, f) });
    expect(only.safety.mintAuthorityDisabled).toBe(true);
    expect(only.from.safety).toBe("CoinGecko");
    expect(f.calls.length).toBe(0);

    _resetSnapshots();
    const mixed = await buildSnapshot(M, { filters: filters({ safety: "no_mint_authority" }, { safety: "no_freeze_authority" }, { safety: "verified" }), deps: deps(g, f) });
    expect(mixed.safety).toEqual({ mintAuthorityDisabled: true, freezeAuthorityDisabled: false, verified: true, flagged: false }); // freeze: CoinGecko null → Jupiter's false
    expect(mixed.safetyFrom).toEqual({ no_mint_authority: "CoinGecko", no_freeze_authority: "jupiter", verified: "jupiter", not_flagged: "jupiter" });
    expect(mixed.from.safety).toBe("CoinGecko + jupiter");
    const v = evaluateFilters(filters({ safety: "no_freeze_authority" }), mixed);
    expect(v).toMatchObject({ pass: false, reason: "no freeze authority: the freeze authority is live (holders can be frozen)" });
    // a live authority CoinGecko reports is named
    _resetSnapshots();
    const live = await buildSnapshot(M, { filters: filters({ safety: "no_mint_authority" }), deps: deps(fakeGecko({ tokenInfo: async () => sourced(infoRow({ mint: M, noMintAuthority: false })) }), f) }).catch(() => null);
    expect(evaluateFilters(filters({ safety: "no_mint_authority" }), live!)).toMatchObject({ pass: false, reason: "no mint authority: the mint authority is live (more can be minted) (CoinGecko)" });
  });
});

describe("filters fail closed", () => {
  const snap = (o: Partial<TokenSnapshot>): TokenSnapshot => ({
    mint: M, symbol: "TOK", at: NOW, priceUsd: 1, liquidityUsd: null, marketCapUsd: null, fdvUsd: null, volume24hUsd: null, ageMin: null, holders: null, top10Pct: null,
    priceChange5mPct: null, priceChange1hPct: null, priceChange24hPct: null, organicScore: null, buyShare1hPct: null, smartBuyers1h: null, volume1hUsd: null, buyers1h: null, gtScore: null,
    safety: { mintAuthorityDisabled: null, freezeAuthorityDisabled: null, verified: null, flagged: null }, from: {}, errors: [], ...o,
  });
  const ev = (fs: Filter[], o: Partial<TokenSnapshot>) => evaluateFilters(fs, snap(o));

  it("a field no source gave fails with 'unknown <field>'", () => {
    expect(ev(filters({ field: "holders", op: ">=", value: 150 }), {})).toEqual({ pass: false, filter: { field: "holders", op: ">=", value: 150 }, field: "holders", value: null, reason: "unknown holders" });
    expect(ev(filters({ safety: "no_freeze_authority" }), {})).toMatchObject({ pass: false, field: "no_freeze_authority", value: null, reason: "unknown no_freeze_authority" });
    expect(ev(filters({ safety: "not_flagged" }), {})).toMatchObject({ pass: false, reason: "unknown not_flagged" });
  });

  it("says which filter said no and the value it saw, in order", () => {
    const fs = filters({ field: "liquidityUsd", op: ">=", value: 30_000 }, { field: "top10Pct", op: "<=", value: 40 }, { field: "ageMin", op: "between", value: [0, 30] }, { safety: "no_mint_authority" });
    expect(ev(fs, { liquidityUsd: 12_345.6, top10Pct: 90 })).toMatchObject({ pass: false, field: "liquidityUsd", value: 12_345.6, reason: "liquidity $12,346 (needs at least $30,000)" });
    expect(ev(fs, { liquidityUsd: 31_000, top10Pct: 55 })).toMatchObject({ field: "top10Pct", value: 55, reason: "top-10 holders' share 55 % (needs at most 40 %)" });
    expect(ev(fs, { liquidityUsd: 31_000, top10Pct: 20, ageMin: 45 })).toMatchObject({ field: "ageMin", value: 45, reason: "age 45 min (needs between 0 min and 30 min)" });
    expect(ev(fs, { liquidityUsd: 31_000, top10Pct: 20, ageMin: 5, safety: { mintAuthorityDisabled: false, freezeAuthorityDisabled: true, verified: false, flagged: false } }))
      .toMatchObject({ field: "no_mint_authority", value: false, reason: "no mint authority: the mint authority is live (more can be minted)" });
    expect(ev(fs, { liquidityUsd: 31_000, top10Pct: 20, ageMin: 5, safety: { mintAuthorityDisabled: true, freezeAuthorityDisabled: null, verified: null, flagged: null } })).toEqual({ pass: true });
    expect(ev(filters({ field: "priceChange1hPct", op: "<", value: -20 }), { priceChange1hPct: -25 })).toEqual({ pass: true });
  });
});

describe("poolFilters", () => {
  it("keeps the filters the pool row answers alone", () => {
    const filters: Filter[] = [{ field: "holders", op: ">=", value: 150 }, { field: "liquidityUsd", op: ">=", value: 20000 }, { safety: "no_mint_authority" }, { field: "smartBuyers1h", op: ">=", value: 2 }, { field: "buyers1h", op: ">=", value: 50 }, { field: "organicScore", op: ">=", value: 50 }];
    expect(poolFilters(filters)).toEqual([{ field: "liquidityUsd", op: ">=", value: 20000 }, { field: "buyers1h", op: ">=", value: 50 }]);
  });
});
