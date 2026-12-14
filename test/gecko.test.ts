import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { resetCg, setCgTransport } from "../src/coingecko";
import { GECKO_SPECS, geckoTools } from "../src/gecko";
import { Trace, ToolError } from "../src/gecko/trace";
import { ToolInputError } from "../src/types";
import bodies from "./fixtures/gecko/bodies.json";

// Bodies captured once from the live CoinGecko API (BONK, SOL, JUP) and trimmed; no key, no host.
const FIX = bodies as Record<string, any>;
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", SOL = "So11111111111111111111111111111111111111112";
const calls: string[] = [];
const keyOf = (url: string) => (url.startsWith("https://api.geckoterminal.com/api/v2") ? "/onchain" + url.slice("https://api.geckoterminal.com/api/v2".length) : url.replace(/^https:\/\/[^/]+\/api\/v3/, ""));
const cannedTransport = async (url: string) => {
  const k = keyOf(url);
  calls.push(k);
  const hit = FIX[k] ?? Object.entries(FIX).find(([f]) => f.split("?")[0] === k.split("?")[0] && k.includes("?") === f.includes("?"))?.[1];
  return hit ? new Response(JSON.stringify(hit), { status: 200 }) : new Response("{}", { status: 404 });
};
const tool = (name: string) => geckoTools().find((t) => t.name === name)!;

beforeEach(() => { process.env.COINGECKO_RPM = "100000"; resetCg(); calls.length = 0; setCgTransport(cannedTransport, async () => {}); });
afterEach(() => { setCgTransport(null); resetCg(); delete process.env.COINGECKO_RPM; });

describe("Trace", () => {
  it("numbers each distinct request once, from 1, and lists them for the page", async () => {
    const t = new Trace();
    const a = await t.cg("/onchain/networks/{network}/tokens/{address}", `/onchain/networks/solana/tokens/${BONK}`, { include: "top_pools" });
    const b = await t.cg("/onchain/networks/{network}/tokens/{address}/info", `/onchain/networks/solana/tokens/${BONK}/info`);
    const again = await t.cg("/onchain/networks/{network}/tokens/{address}", `/onchain/networks/solana/tokens/${BONK}`, { include: "top_pools" });
    expect([a.src, b.src, again.src]).toEqual([1, 2, 1]);
    expect(t.sources.map((s) => s.n)).toEqual([1, 2]);
    expect(t.cite("Jupiter", "GET /swap/v1/quote", "https://lite-api.jup.ag/swap/v1/quote?x=1")).toBe(3);
    expect(t.cite("Jupiter", "GET /swap/v1/quote", "https://lite-api.jup.ag/swap/v1/quote?x=1")).toBe(3);
    const page = t.forPage();
    expect(page[0]).toMatchObject({ kind: "web", label: "CoinGecko · GET /onchain/networks/{network}/tokens/{address}" });
    // the id is the request that was made; the link is the same call on the public API, which opens without a key
    expect(page[0]!.id).toContain(`/onchain/networks/solana/tokens/${BONK}`);
    expect(page[0]!.url).toBe(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${BONK}?include=top_pools`);
  });
  it("never puts a key in a url, and says plainly when a paid endpoint is refused", async () => {
    const was = process.env.COINGECKO_API_KEY;
    process.env.COINGECKO_API_KEY = "test-key-value";
    try {
      const t = new Trace();
      await t.cg("/x", `/onchain/networks/solana/tokens/${BONK}/info`);
      expect(t.sources[0]!.url).not.toContain("test-key-value");
    } finally { if (was === undefined) delete process.env.COINGECKO_API_KEY; else process.env.COINGECKO_API_KEY = was; }
    setCgTransport(async () => new Response("{}", { status: 403 }), async () => {});
    resetCg();
    const e = await new Trace().cg("/onchain/pools/megafilter", "/onchain/pools/megafilter").catch((x) => x);
    expect(e).toBeInstanceOf(ToolError);
    expect(e.message).toContain("paid CoinGecko plan");
  });
});

describe("gecko tools", () => {
  it("ships 19 tools named gecko_*, provider CoinGecko, with schemas and no em dashes", () => {
    const list = geckoTools();
    expect(list.length).toBe(19);
    expect(GECKO_SPECS.length).toBe(19);
    for (const t of list) {
      expect(t.name).toMatch(/^gecko_[a-z_]+$/);
      expect(t.provider).toBe("CoinGecko");
      expect(t.parameters.type).toBe("object");
      expect(t.description.length).toBeGreaterThan(40);
      expect(`${t.label} ${t.description}`).not.toContain("—");
    }
  });

  it("token_memo: facts carry the number of the request they came from, and every source is listed", async () => {
    const r = await tool("gecko_token_memo").run({ address: BONK });
    const d = r.data as any;
    expect(d.token.address).toBe(BONK);
    const price = d.facts.find((f: any) => f.key === "price_usd");
    expect(price.value).toBeGreaterThan(0);
    expect(r.sources[price.src - 1]!.label).toBe("CoinGecko · GET /onchain/networks/{network}/tokens/{address}");
    expect(d.facts.find((f: any) => f.key === "holders").src).not.toBe(price.src);
    expect(r.sources.length).toBe(d.sources.length);
    // id = the request made; url = a link to the same data that opens without a key
    expect(r.sources.every((s) => s.kind === "web" && !/api[-_]?key/i.test(s.url!) && !s.url!.includes("pro-api.coingecko.com"))).toBe(true);
    expect(r.sources[price.src - 1]!.url).toMatch(/^https:\/\/api\.geckoterminal\.com\/api\/v2\/networks\/solana\/tokens\//);
    expect(["clean", "watch", "caution", "danger"]).toContain(d.verdict);
    expect(r.summary).toMatch(/facts from \d+ sources/);
  });

  it("price: one request for several mints, numbers from the fixture", async () => {
    const r = await tool("gecko_price").run({ addresses: `${SOL},${BONK}` });
    const d = r.data as any;
    expect(d.prices.map((p: any) => p.address)).toEqual([SOL, BONK]);
    expect(d.prices[0].priceUsd).toBeGreaterThan(0);
    expect(r.sources.length).toBe(1);
    expect(calls.length).toBe(1);
  });

  it("holders: concentration facts and the ledger with solscan links", async () => {
    const d = (await tool("gecko_holders").run({ address: BONK })).data as any;
    expect(d.facts.map((f: any) => f.key)).toEqual(["holders", "top10_pct", "rank11_20_pct", "rank21_40_pct", "rest_pct"]);
    expect(d.holders[0].url).toMatch(/^https:\/\/solscan\.io\/account\//);
  });

  it("candles: window facts from the deepest pool, newest candle last", async () => {
    const r = await tool("gecko_candles").run({ address: BONK, timeframe: "1h", limit: "8" });
    const d = r.data as any;
    expect(d.timeframe).toBe("1h");
    expect(d.candles.length).toBeGreaterThan(1);
    expect(d.candles[0].t < d.candles.at(-1).t).toBe(true);
    const hi = d.facts.find((f: any) => f.label.startsWith("High")).value, lo = d.facts.find((f: any) => f.label.startsWith("Low")).value;
    expect(hi).toBeGreaterThanOrEqual(lo);
    expect(r.sources.some((s) => s.label.includes("/ohlcv/{timeframe}"))).toBe(true);
  });

  it("trades and flow: buys plus sells add up to the trades read", async () => {
    const tr = (await tool("gecko_trades").run({ address: BONK, limit: 5 })).data as any;
    const f = (k: string) => tr.facts.find((x: any) => x.key === k).value;
    expect(f("buys") + f("sells")).toBe(f("trades_read"));
    expect(tr.trades.length).toBeLessThanOrEqual(5);
    const fl = (await tool("gecko_flow").run({ address: BONK })).data as any;
    const g = (k: string) => fl.facts.find((x: any) => x.key === k).value;
    expect(Math.abs(g("bought_usd") - g("sold_usd") - g("net_usd"))).toBeLessThan(1);
  });

  it("liquidity and venues: shares add up and cite the pools request", async () => {
    const l = (await tool("gecko_liquidity").run({ address: BONK })).data as any;
    expect(l.pools[0].sharePct).toBeGreaterThan(0);
    const v = (await tool("gecko_venues").run({ address: BONK })).data as any;
    expect(v.venues.reduce((s: number, x: any) => s + x.volumeSharePct, 0)).toBeGreaterThan(95);
  });

  it("compare: names the deepest of two tokens; trending: majors are left out", async () => {
    const c = (await tool("gecko_compare").run({ addresses: `${BONK},${JUP}` })).data as any;
    expect(c.compare.length).toBe(2);
    expect(c.facts.find((f: any) => f.key === "deepest").value).toMatch(/BONK|JUP/);
    const t = (await tool("gecko_trending").run({ duration: "1h", limit: 5 })).data as any;
    expect(t.rows.length).toBeGreaterThan(0);
    expect(t.rows.some((r: any) => r.token === SOL)).toBe(false);
    expect(t.rows[0].rank).toBe(1);
  });

  it("bad input and refusals reach the model as plain words, not a crash", async () => {
    const e1 = await tool("gecko_holders").run({ address: "not-a-mint" }).catch((x) => x);
    expect(e1).toBeInstanceOf(ToolInputError);
    expect(e1.message).toContain("Solana mint address");
    setCgTransport(async () => new Response("{}", { status: 403 }), async () => {});
    resetCg();
    const e2 = await tool("gecko_pool_scout").run({}).catch((x) => x);
    expect(e2).toBeInstanceOf(ToolInputError);
    expect(e2.message).toContain("paid CoinGecko plan");
  });

  it("numbers sent as numbers still work (everything arrives as text)", async () => {
    const r = await tool("gecko_trending").run({ limit: 3, duration: "1h" });
    expect((r.data as any).rows.length).toBeLessThanOrEqual(3);
  });
});
