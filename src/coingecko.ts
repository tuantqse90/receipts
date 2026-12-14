// CoinGecko client: the app's main market data source. Everything that reads CoinGecko goes through cgGet, so there is
// one cache, one rate limit, one usage counter, and every answer says which request it came from.
//
// Key: COINGECKO_API_KEY + COINGECKO_PLAN (pro | demo). The key travels in a header, never in a URL, so a source's url is
// safe to show. Without a key the public endpoints answer at a low rate limit: /onchain/* through GeckoTerminal's public
// API (the same data), the rest through CoinGecko's public API. Paid-only endpoints (megafilter, top holders, top
// traders) then fail and their callers fall back.

/** `url` is the request that was made (it needs the key to repeat); `open` is a link anyone can open to see the same data. */
export interface CgSource { provider: "CoinGecko"; endpoint: string; url: string; open: string; at: number }
export interface CgAnswer<T = any> { body: T; source: CgSource; ageMs: number }
export type CgParams = Record<string, string | number | boolean | undefined>;
export class CgError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = "CgError"; }
}

export const ATTRIBUTION = { text: "Data provided by CoinGecko", url: "https://www.coingecko.com/en/api" };

const key = () => (process.env.COINGECKO_API_KEY ?? "").trim();
export type CgPlan = "pro" | "demo" | "public";
export const cgPlan = (): CgPlan => (!key() ? "public" : (process.env.COINGECKO_PLAN ?? "pro").trim().toLowerCase() === "demo" ? "demo" : "pro");
const rpm = () => { const v = Number(process.env.COINGECKO_RPM); return Number.isFinite(v) && v > 0 ? v : cgPlan() === "pro" ? 300 : cgPlan() === "demo" ? 25 : 10; };

function target(path: string): { url: string; headers: Record<string, string> } {
  const headers: Record<string, string> = { accept: "application/json", "user-agent": "receipts/1.0" };
  const p = cgPlan();
  if (p === "pro") { headers["x-cg-pro-api-key"] = key(); return { url: `https://pro-api.coingecko.com/api/v3${path}`, headers }; }
  if (p === "demo") { headers["x-cg-demo-api-key"] = key(); return { url: `https://api.coingecko.com/api/v3${path}`, headers }; }
  return { url: path.startsWith("/onchain/") ? `https://api.geckoterminal.com/api/v2${path.slice("/onchain".length)}` : `https://api.coingecko.com/api/v3${path}`, headers };
}

/**
 * A link a person can open for a request. The paid host refuses a call without a key, so: the same call on CoinGecko's
 * public API where it exists there (the on-chain endpoints are GeckoTerminal's public API), else the GeckoTerminal page of
 * the token or pool the request is about, else the API reference.
 */
export function openUrl(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return ATTRIBUTION.url; }
  if (u.host !== "pro-api.coingecko.com") return url;
  const path = u.pathname.replace(/^\/api\/v3/, "");
  if (!path.startsWith("/onchain/")) return /^\/(coins\/top_gainers_losers|key|global\/market_cap_chart)/.test(path) ? ATTRIBUTION.url : `https://api.coingecko.com/api/v3${path}${u.search}`;
  const p = path.slice("/onchain".length);
  const paidOnly = /\/(top_holders|top_traders|holders_chart)$|\/pools\/(megafilter|trending_search)|^\/categories/.test(p);
  if (!paidOnly) return `https://api.geckoterminal.com/api/v2${p}${u.search}`;
  const token = p.match(/^\/networks\/([^/]+)\/tokens\/([^/]+)/), pool = p.match(/^\/networks\/([^/]+)\/pools\/([^/]+)/);
  if (token) return `https://www.geckoterminal.com/${token[1]}/tokens/${token[2]}`;
  if (pool && !/^(megafilter|trending_search)$/.test(pool[2]!)) return `https://www.geckoterminal.com/${pool[1]}/pools/${pool[2]}`;
  return ATTRIBUTION.url;
}

type FetchFn = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
let fetchImpl: FetchFn = (url, init) => fetch(url, init);
let sleepImpl = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Tests swap the transport and the clock's sleeps; `null` restores the real ones. */
export function setCgTransport(f: FetchFn | null, sleep?: (ms: number) => Promise<void>) {
  fetchImpl = f ?? ((url, init) => fetch(url, init));
  sleepImpl = sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
}

const STALE_MS = 10 * 60_000; // a failed refresh may serve an answer this old
const MAX_ENTRIES = 3000;
const cache = new Map<string, { at: number; body: unknown }>();
const flying = new Map<string, Promise<{ at: number; body: unknown }>>();
const hits: number[] = []; // request times inside the last minute
const usage = new Map<string, { calls: number; cached: number; errors: number; lastAt: number }>();
let since = Date.now();

const count = (endpoint: string, field: "calls" | "cached" | "errors") => {
  const u = usage.get(endpoint) ?? { calls: 0, cached: 0, errors: 0, lastAt: 0 };
  u[field]++; u.lastAt = Date.now(); usage.set(endpoint, u);
};
/** Calls since boot per documented endpoint: `calls` reached CoinGecko, `cached` were answered from memory. */
export function cgUsage() {
  const byEndpoint = [...usage.entries()].map(([endpoint, u]) => ({ endpoint, ...u })).sort((a, b) => b.calls + b.cached - (a.calls + a.cached));
  return { plan: cgPlan(), since, calls: byEndpoint.reduce((a, u) => a + u.calls, 0), cached: byEndpoint.reduce((a, u) => a + u.cached, 0), perMinuteNow: hits.filter((t) => Date.now() - t < 60_000).length, perMinuteLimit: rpm(), byEndpoint };
}
/** Tests only. */
export function resetCg() { cache.clear(); flying.clear(); hits.length = 0; usage.clear(); since = Date.now(); }

/** Wait for room in the per-minute budget (at most `maxWaitMs`), then take a slot. False = no room. */
async function takeSlot(maxWaitMs: number): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    const now = Date.now();
    while (hits.length && now - hits[0]! >= 60_000) hits.shift();
    if (hits.length < rpm()) { hits.push(now); return true; }
    if (now - start >= maxWaitMs) return false;
    await sleepImpl(Math.min(250, maxWaitMs));
  }
}

async function load(url: string, headers: Record<string, string>, endpoint: string): Promise<{ at: number; body: unknown }> {
  let last: CgError = new CgError(502, "CoinGecko could not be reached");
  for (let i = 0; i < 3; i++) {
    if (!(await takeSlot(3_000))) { last = new CgError(429, "CoinGecko rate limit reached"); break; }
    count(endpoint, "calls");
    let res: Response | null = null;
    try { res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(12_000) }); } catch { res = null; }
    if (res && res.ok) return { at: Date.now(), body: await res.json() };
    if (res && res.status === 404) throw new CgError(404, "CoinGecko has no record of that");
    if (res && res.status !== 429 && res.status < 500) throw new CgError(res.status, `CoinGecko answered ${res.status}`);
    last = new CgError(res ? res.status : 502, res ? `CoinGecko answered ${res.status}` : "CoinGecko could not be reached");
    await sleepImpl(400 * (i + 1));
  }
  throw last;
}

/**
 * GET a CoinGecko path. `endpoint` is the documented template ("/onchain/networks/{network}/trending_pools"), kept for the
 * usage table and for sources; `path` is the real one. Fresh within `ttlMs`; identical requests in flight share one call;
 * when a refresh fails an answer up to 10 minutes old is served instead.
 */
export async function cgGet<T = any>(endpoint: string, path: string, params: CgParams = {}, ttlMs = 30_000): Promise<CgAnswer<T>> {
  const qs = Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).sort().join("&");
  const { url, headers } = target(path + (qs ? `?${qs}` : ""));
  const answer = (hit: { at: number; body: unknown }): CgAnswer<T> => ({ body: hit.body as T, source: { provider: "CoinGecko", endpoint: `GET ${endpoint}`, url, open: openUrl(url), at: hit.at }, ageMs: Date.now() - hit.at });
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttlMs) { count(endpoint, "cached"); return answer(hit); }
  let p = flying.get(url);
  if (!p) {
    p = load(url, headers, endpoint).finally(() => flying.delete(url));
    flying.set(url, p);
  } else count(endpoint, "cached");
  try {
    const fresh = await p;
    cache.set(url, fresh);
    if (cache.size > MAX_ENTRIES) { const cut = Date.now() - STALE_MS; for (const [k, v] of cache) if (v.at < cut || cache.size > MAX_ENTRIES) cache.delete(k); }
    return answer(fresh);
  } catch (e) {
    count(endpoint, "errors");
    if (hit && Date.now() - hit.at < STALE_MS && !(e instanceof CgError && e.status === 404)) return answer(hit);
    throw e instanceof CgError ? e : new CgError(502, String((e as Error)?.message ?? e));
  }
}

/** A number from CoinGecko's strings ("0.00166…", null, ""). */
export const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
