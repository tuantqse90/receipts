import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CgError, cgGet, cgPlan, cgUsage, num, openUrl, resetCg, setCgTransport } from "./coingecko";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const env = { key: process.env.COINGECKO_API_KEY, plan: process.env.COINGECKO_PLAN, rpm: process.env.COINGECKO_RPM };
let calls: { url: string; headers: Record<string, string> }[] = [];
const serve = (answer: (url: string, n: number) => Response | Promise<Response>) =>
  setCgTransport(async (url, init) => { calls.push({ url, headers: init.headers }); return answer(url, calls.length); }, async () => {});

beforeEach(() => { resetCg(); calls = []; process.env.COINGECKO_API_KEY = "test-key"; process.env.COINGECKO_PLAN = "pro"; delete process.env.COINGECKO_RPM; });
afterEach(() => {
  setCgTransport(null);
  for (const [k, v] of [["COINGECKO_API_KEY", env.key], ["COINGECKO_PLAN", env.plan], ["COINGECKO_RPM", env.rpm]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

describe("cgGet", () => {
  test("sends the key in a header, never in the url, and names its source", async () => {
    serve(() => json({ ok: 1 }));
    const r = await cgGet("/onchain/networks/{network}/trending_pools", "/onchain/networks/solana/trending_pools", { page: 1, duration: "1h", skip: undefined });
    expect(r.body).toEqual({ ok: 1 });
    expect(calls[0]!.url).toBe("https://pro-api.coingecko.com/api/v3/onchain/networks/solana/trending_pools?duration=1h&page=1");
    expect(calls[0]!.headers["x-cg-pro-api-key"]).toBe("test-key");
    expect(r.source.url).not.toContain("test-key");
    expect(r.source).toMatchObject({ provider: "CoinGecko", endpoint: "GET /onchain/networks/{network}/trending_pools" });
  });

  test("the plan picks the host and the header", async () => {
    serve(() => json({}));
    process.env.COINGECKO_PLAN = "demo";
    await cgGet("/global", "/global");
    expect(calls[0]!.url).toBe("https://api.coingecko.com/api/v3/global");
    expect(calls[0]!.headers["x-cg-demo-api-key"]).toBe("test-key");
    delete process.env.COINGECKO_API_KEY;
    expect(cgPlan()).toBe("public");
    await cgGet("/onchain/networks/{network}/new_pools", "/onchain/networks/solana/new_pools");
    await cgGet("/simple/price", "/simple/price", { ids: "solana" });
    expect(calls[1]!.url).toBe("https://api.geckoterminal.com/api/v2/networks/solana/new_pools");
    expect(calls[2]!.url).toBe("https://api.coingecko.com/api/v3/simple/price?ids=solana");
    expect(Object.keys(calls[1]!.headers).some((h) => h.startsWith("x-cg"))).toBe(false);
  });

  test("a fresh answer is served from memory", async () => {
    serve((_u, n) => json({ n }));
    const a = await cgGet("/global", "/global", {}, 60_000), b = await cgGet("/global", "/global", {}, 60_000);
    expect([a.body.n, b.body.n]).toEqual([1, 1]);
    expect(calls.length).toBe(1);
    expect(cgUsage().byEndpoint[0]).toMatchObject({ endpoint: "/global", calls: 1, cached: 1 });
  });

  test("identical requests in flight share one call", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    serve(async () => { await gate; return json({ v: 7 }); });
    const both = Promise.all([cgGet("/global", "/global"), cgGet("/global", "/global")]);
    release();
    const [a, b] = await both;
    expect([a.body.v, b.body.v]).toEqual([7, 7]);
    expect(calls.length).toBe(1);
  });

  test("429 and 5xx are retried", async () => {
    serve((_u, n) => (n === 1 ? json({}, 429) : n === 2 ? json({}, 503) : json({ ok: true })));
    expect((await cgGet("/global", "/global")).body).toEqual({ ok: true });
    expect(calls.length).toBe(3);
  });

  test("a failed refresh serves the last good answer; with none it throws", async () => {
    let down = false;
    serve(() => (down ? json({}, 500) : json({ v: 1 })));
    await cgGet("/global", "/global", {}, 0);
    down = true;
    const stale = await cgGet("/global", "/global", {}, 0);
    expect(stale.body).toEqual({ v: 1 });
    await expect(cgGet("/coins/list", "/coins/list")).rejects.toBeInstanceOf(CgError);
  });

  test("404 is not retried and not papered over", async () => {
    serve(() => json({}, 404));
    const e = await cgGet("/onchain/networks/{network}/tokens/{address}", "/onchain/networks/solana/tokens/x").catch((x) => x);
    expect(e).toBeInstanceOf(CgError);
    expect((e as CgError).status).toBe(404);
    expect(calls.length).toBe(1);
  });

  test("the per-minute budget stops calls instead of hammering CoinGecko", async () => {
    process.env.COINGECKO_RPM = "2";
    serve(() => json({}));
    await cgGet("/a", "/a"); await cgGet("/b", "/b");
    const e = await cgGet("/c", "/c").catch((x) => x);
    expect((e as CgError).status).toBe(429);
    expect(calls.length).toBe(2);
  });
});

test("num reads CoinGecko's strings", () => {
  expect([num("0.5"), num(3), num(null), num(""), num("None"), num(undefined)]).toEqual([0.5, 3, null, null, null, null]);
});

test("openUrl gives a link that works without a key", () => {
  const P = "https://pro-api.coingecko.com/api/v3";
  expect(openUrl(`${P}/onchain/networks/solana/tokens/MINT?include=top_pools`)).toBe("https://api.geckoterminal.com/api/v2/networks/solana/tokens/MINT?include=top_pools");
  expect(openUrl(`${P}/onchain/simple/networks/solana/token_price/A,B`)).toBe("https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/A,B");
  expect(openUrl(`${P}/onchain/networks/solana/tokens/MINT/top_traders?traders=50`)).toBe("https://www.geckoterminal.com/solana/tokens/MINT");
  expect(openUrl(`${P}/onchain/pools/megafilter?networks=solana`)).toBe("https://www.coingecko.com/en/api");
  expect(openUrl(`${P}/coins/markets?ids=solana&vs_currency=usd`)).toBe("https://api.coingecko.com/api/v3/coins/markets?ids=solana&vs_currency=usd");
  expect(openUrl("https://api.geckoterminal.com/api/v2/networks/solana/new_pools")).toBe("https://api.geckoterminal.com/api/v2/networks/solana/new_pools");
});
