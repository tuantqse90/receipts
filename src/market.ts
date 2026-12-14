// Solana market data, read from CoinGecko and normalized: numbers are numbers (or null when CoinGecko has none), times
// are unix milliseconds, and every answer keeps the source of the request it came from. The page (ticker strip,
// Trending, Smart money), the agent engine (triggers, filters, marks) and the Ask tools all read from here.
import { cgGet, num, type CgSource } from "./coingecko";

export const NET = "solana";
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** Tokens that are the money side of a pair: never the thing an agent "discovers". */
export const QUOTE_MINTS = new Set([SOL_MINT, USDC_MINT, USDT_MINT]);

export type Win = "m5" | "m15" | "m30" | "h1" | "h6" | "h24";
const WINS: Win[] = ["m5", "m15", "m30", "h1", "h6", "h24"];
export interface Flow { buys: number | null; sells: number | null; buyers: number | null; sellers: number | null }
export interface PoolRow {
  pool: string; name: string; dex: string | null; dexName: string | null;
  mint: string; symbol: string; tokenName: string | null; image: string | null;
  quoteMint: string | null; quoteSymbol: string | null;
  priceUsd: number | null; liquidityUsd: number | null; fdvUsd: number | null; marketCapUsd: number | null;
  change: Record<Win, number | null>; volumeUsd: Record<Win, number | null>; tx: Record<Win, Flow>;
  /** share of trades that were buys over the last hour, 0-100 */
  buyShare1hPct: number | null;
  createdAt: number | null;
}
export interface Sourced<T> { data: T; source: CgSource; at: number }

const img = (u: unknown): string | null => (typeof u === "string" && /^https:\/\//.test(u) && !/missing/.test(u) ? u : null);
const ms = (iso: unknown): number | null => { const t = typeof iso === "string" ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };
const addr = (id: unknown): string | null => (typeof id === "string" && id.startsWith(`${NET}_`) ? id.slice(NET.length + 1) : null);
const wins = <T>(f: (w: Win) => T) => Object.fromEntries(WINS.map((w) => [w, f(w)])) as Record<Win, T>;

/** JSON:API pools (`data` + `included` tokens and dexes) → rows. */
export function parsePools(body: any): PoolRow[] {
  const inc = new Map<string, any>();
  for (const x of Array.isArray(body?.included) ? body.included : []) if (x?.id) inc.set(`${x.type}:${x.id}`, x.attributes ?? {});
  const list = Array.isArray(body?.data) ? body.data : body?.data ? [body.data] : [];
  const out: PoolRow[] = [];
  for (const p of list) {
    const a = p?.attributes; if (!a?.address) continue;
    const baseId = p.relationships?.base_token?.data?.id, quoteId = p.relationships?.quote_token?.data?.id, dexId = p.relationships?.dex?.data?.id ?? null;
    const mint = addr(baseId); if (!mint) continue;
    const bt = inc.get(`token:${baseId}`) ?? {}, qt = inc.get(`token:${quoteId}`) ?? {};
    const [bs, qs] = String(a.name ?? "").split(" / ");
    const tx = wins<Flow>((w) => { const t = a.transactions?.[w] ?? {}; return { buys: num(t.buys), sells: num(t.sells), buyers: num(t.buyers), sellers: num(t.sellers) }; });
    const b = tx.h1.buys, s = tx.h1.sells;
    out.push({
      pool: a.address, name: String(a.name ?? ""), dex: dexId, dexName: inc.get(`dex:${dexId}`)?.name ?? null,
      mint, symbol: String(bt.symbol ?? bs ?? "").trim() || mint.slice(0, 4), tokenName: bt.name ?? null, image: img(bt.image_url),
      quoteMint: addr(quoteId), quoteSymbol: qt.symbol ?? (qs ? qs.trim().split(" ")[0]! : null),
      priceUsd: num(a.base_token_price_usd), liquidityUsd: num(a.reserve_in_usd), fdvUsd: num(a.fdv_usd), marketCapUsd: num(a.market_cap_usd),
      change: wins((w) => num(a.price_change_percentage?.[w])), volumeUsd: wins((w) => num(a.volume_usd?.[w])), tx,
      buyShare1hPct: b != null && s != null && b + s > 0 ? Math.round((b / (b + s)) * 1000) / 10 : null,
      createdAt: ms(a.pool_created_at),
    });
  }
  return out;
}
// A pool row seen in a feed (trending, new pools, a token's pools) is kept a minute per token. The engine asks for a token's
// pool right after a feed named it (to seed candles, to check filters); the row it wants is the one the feed just gave.
const SEEN_MS = 60_000;
const seen = new Map<string, { row: PoolRow; source: CgSource; at: number }>();
function remember(rows: PoolRow[], source: CgSource): void {
  if (seen.size > 2000) { const cut = Date.now() - SEEN_MS; for (const [k, v] of seen) if (v.at < cut) seen.delete(k); }
  for (const row of rows) if (!seen.has(row.mint) || seen.get(row.mint)!.at < source.at) seen.set(row.mint, { row, source, at: source.at });
}
/** The symbol of a token a feed or a pool lookup named, without a call (null when none did). */
export function seenSymbol(mint: string): string | null { return seen.get(mint)?.row.symbol ?? null; }
/** Tests only. */
export function resetMarket(): void { seen.clear(); }

/** One row per token (the first = best ranked), money-side tokens dropped. */
const byToken = (rows: PoolRow[]) => { const seen = new Set<string>(); return rows.filter((r) => !QUOTE_MINTS.has(r.mint) && !seen.has(r.mint) && seen.add(r.mint)); };
const INCLUDE = "base_token,quote_token,dex";

export type Duration = "5m" | "1h" | "6h" | "24h";
/** Pools trending on Solana right now, CoinGecko's ranking for the window. */
export async function trendingPools(duration: Duration = "1h"): Promise<Sourced<PoolRow[]>> {
  const r = await cgGet("/onchain/networks/{network}/trending_pools", `/onchain/networks/${NET}/trending_pools`, { include: INCLUDE, duration, page: 1 }, 45_000);
  const rows = byToken(parsePools(r.body));
  remember(rows, r.source);
  return { data: rows, source: r.source, at: r.source.at };
}
/** The newest pools on Solana (launches and graduations), newest first. */
export async function newPools(): Promise<Sourced<PoolRow[]>> {
  const r = await cgGet("/onchain/networks/{network}/new_pools", `/onchain/networks/${NET}/new_pools`, { include: INCLUDE, page: 1 }, 30_000);
  const rows = parsePools(r.body).filter((p) => !QUOTE_MINTS.has(p.mint));
  remember(rows, r.source);
  return { data: rows, source: r.source, at: r.source.at };
}
/** A token's pools where it is the base token, deepest first. */
export async function tokenPools(mint: string): Promise<Sourced<PoolRow[]>> {
  const r = await cgGet("/onchain/networks/{network}/tokens/{address}/pools", `/onchain/networks/${NET}/tokens/${mint}/pools`, { include: INCLUDE, page: 1 }, 30_000);
  const rows = parsePools(r.body).filter((p) => p.mint === mint).sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
  if (rows[0]) seen.set(mint, { row: rows[0], source: r.source, at: r.source.at });
  return { data: rows, source: r.source, at: r.source.at };
}
/**
 * The token's main pool: where its price, flow and liquidity are read. Null when CoinGecko lists no pool. A row a feed gave
 * within the last minute is used as it is (the pool the token is trending or launching in); otherwise the deepest pool.
 */
export async function topPool(mint: string): Promise<Sourced<PoolRow | null>> {
  const hit = seen.get(mint);
  if (hit && Date.now() - hit.at < SEEN_MS) return { data: hit.row, source: hit.source, at: hit.at };
  const r = await tokenPools(mint);
  return { data: r.data[0] ?? null, source: r.source, at: r.at };
}

export interface TokenInfo {
  mint: string; name: string | null; symbol: string | null; image: string | null; coingeckoId: string | null;
  holders: number | null; top10Pct: number | null; gtScore: number | null; verified: boolean | null;
  /** true = the authority is renounced; null = CoinGecko does not know */
  noMintAuthority: boolean | null; noFreezeAuthority: boolean | null; honeypot: boolean | null;
  devHoldingPct: number | null; categories: string[];
  graduated: boolean | null; graduatedAt: number | null; graduationPct: number | null; graduationPool: string | null;
  twitter: string | null; website: string | null;
}
const yesNo = (v: unknown): boolean | null => (v === "yes" || v === true ? true : v === "no" || v === false ? false : null);
/** Holders, concentration, authorities, launchpad state and CoinGecko's trust score for one token. */
export async function tokenInfo(mint: string): Promise<Sourced<TokenInfo>> {
  const r = await cgGet("/onchain/networks/{network}/tokens/{address}/info", `/onchain/networks/${NET}/tokens/${mint}/info`, {}, 5 * 60_000);
  const a = r.body?.data?.attributes ?? {}, lp = a.launchpad_details ?? {};
  const mintAuth = yesNo(a.mint_authority), freezeAuth = yesNo(a.freeze_authority);
  return {
    data: {
      mint, name: a.name ?? null, symbol: a.symbol ?? null, image: img(a.image_url), coingeckoId: a.coingecko_coin_id ?? null,
      holders: num(a.holders?.count), top10Pct: num(a.holders?.distribution_percentage?.top_10), gtScore: num(a.gt_score), verified: typeof a.gt_verified === "boolean" ? a.gt_verified : null,
      noMintAuthority: mintAuth == null ? null : !mintAuth, noFreezeAuthority: freezeAuth == null ? null : !freezeAuth, honeypot: yesNo(a.is_honeypot),
      devHoldingPct: num(a.developer_holding_percentage), categories: Array.isArray(a.categories) ? a.categories.map(String) : [],
      graduated: typeof lp.completed === "boolean" ? lp.completed : null, graduatedAt: ms(lp.completed_at), graduationPct: num(lp.graduation_percentage), graduationPool: lp.migrated_destination_pool_address ?? null,
      twitter: a.twitter_handle ?? null, website: Array.isArray(a.websites) ? a.websites[0] ?? null : null,
    },
    source: r.source, at: r.source.at,
  };
}

export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }
/** A pool's candles, oldest first. `tf` minute|hour|day with `aggregate` (minute: 1, 5, 15; hour: 1, 4, 12; day: 1). */
export async function ohlcv(pool: string, tf: "minute" | "hour" | "day" = "minute", aggregate = 5, limit = 100): Promise<Sourced<Candle[]>> {
  const r = await cgGet("/onchain/networks/{network}/pools/{pool_address}/ohlcv/{timeframe}", `/onchain/networks/${NET}/pools/${pool}/ohlcv/${tf}`, { aggregate, limit: Math.max(1, Math.min(1000, Math.round(limit))), currency: "usd" }, tf === "minute" ? 60_000 : 5 * 60_000);
  const list: unknown[] = r.body?.data?.attributes?.ohlcv_list ?? [];
  const rows = list.map((x) => (Array.isArray(x) ? { t: Number(x[0]) * 1000, o: Number(x[1]), h: Number(x[2]), l: Number(x[3]), c: Number(x[4]), v: Number(x[5]) } : null))
    .filter((c): c is Candle => !!c && Number.isFinite(c.t) && Number.isFinite(c.c)).sort((a, b) => a.t - b.t);
  return { data: rows, source: r.source, at: r.source.at };
}

export interface PoolTrade { at: number; wallet: string; side: "buy" | "sell"; usd: number | null; priceUsd: number | null; tx: string }
/** The pool's latest trades (up to 300), newest first. `side` is from the base token's point of view. */
export async function poolTrades(pool: string, minUsd = 0): Promise<Sourced<PoolTrade[]>> {
  const r = await cgGet("/onchain/networks/{network}/pools/{pool_address}/trades", `/onchain/networks/${NET}/pools/${pool}/trades`, minUsd > 0 ? { trade_volume_in_usd_greater_than: minUsd } : {}, 45_000);
  const rows: PoolTrade[] = [];
  for (const x of Array.isArray(r.body?.data) ? r.body.data : []) {
    const a = x?.attributes, at = ms(a?.block_timestamp);
    if (!a || at == null || typeof a.tx_from_address !== "string") continue;
    const side = a.kind === "sell" ? "sell" : "buy";
    rows.push({ at, wallet: a.tx_from_address, side, usd: num(a.volume_in_usd), priceUsd: num(side === "buy" ? a.price_to_in_usd : a.price_from_in_usd), tx: String(a.tx_hash ?? "") });
  }
  return { data: rows.sort((a, b) => b.at - a.at), source: r.source, at: r.source.at };
}

export interface TopTrader { wallet: string; realizedUsd: number | null; unrealizedUsd: number | null; buys: number | null; sells: number | null; boughtUsd: number | null; soldUsd: number | null }
/** The token's 50 most profitable traders by realized PnL (a paid CoinGecko endpoint). */
export async function topTraders(mint: string): Promise<Sourced<TopTrader[]>> {
  const r = await cgGet("/onchain/networks/{network}/tokens/{address}/top_traders", `/onchain/networks/${NET}/tokens/${mint}/top_traders`, { traders: 50 }, 10 * 60_000);
  const list: any[] = r.body?.data?.attributes?.traders ?? [];
  const rows = list.filter((t) => typeof t?.address === "string").map((t) => ({ wallet: t.address as string, realizedUsd: num(t.realized_pnl_usd), unrealizedUsd: num(t.unrealized_pnl_usd), buys: num(t.total_buy_count), sells: num(t.total_sell_count), boughtUsd: num(t.total_buy_usd), soldUsd: num(t.total_sell_usd) }));
  return { data: rows, source: r.source, at: r.source.at };
}

export interface Quote { priceUsd: number; change24hPct: number | null; liquidityUsd: number | null }
/** Prices for many mints in as few calls as possible (30 per request). A mint CoinGecko does not price is left out. */
export async function tokenPrices(mints: string[], ttlMs = 15_000): Promise<{ data: Map<string, Quote>; sources: CgSource[] }> {
  const uniq = [...new Set(mints.filter((m) => typeof m === "string" && m.length >= 32))];
  const out = new Map<string, Quote>(), sources: CgSource[] = [];
  const chunks: string[][] = [];
  for (let i = 0; i < uniq.length; i += 30) chunks.push(uniq.slice(i, i + 30));
  await Promise.all(chunks.map(async (chunk) => {
    const sorted = [...chunk].sort(); // the same set in any order is one cache entry
    const r = await cgGet("/onchain/simple/networks/{network}/token_price/{addresses}", `/onchain/simple/networks/${NET}/token_price/${sorted.join(",")}`, { include_24hr_price_change: true, include_total_reserve_in_usd: true }, ttlMs);
    const a = r.body?.data?.attributes ?? {};
    sources.push(r.source);
    for (const m of chunk) { const p = num(a.token_prices?.[m]); if (p != null && p > 0) out.set(m, { priceUsd: p, change24hPct: num(a.h24_price_change_percentage?.[m]), liquidityUsd: num(a.total_reserve_in_usd?.[m]) }); }
  }));
  return { data: out, sources };
}

export interface StripCoin { id: string; symbol: string; name: string; image: string | null; priceUsd: number | null; change24hPct: number | null; spark: number[] }
/** The ticker strip: Solana and its largest ecosystem tokens, each with a 7-day line. */
export const STRIP_IDS = ["solana", "jupiter-exchange-solana", "bonk", "dogwifcoin", "raydium", "jito-governance-token", "pyth-network", "pump-fun", "fartcoin", "render-token", "helium", "pudgy-penguins", "orca", "popcat", "official-trump", "kamino"];
export async function strip(): Promise<Sourced<StripCoin[]>> {
  const r = await cgGet("/coins/markets", "/coins/markets", { vs_currency: "usd", ids: STRIP_IDS.join(","), order: "market_cap_desc", sparkline: true, price_change_percentage: "24h" }, 2 * 60_000);
  const rows = (Array.isArray(r.body) ? r.body : []).map((c: any) => {
    const p: number[] = (c.sparkline_in_7d?.price ?? []).filter((v: unknown) => typeof v === "number");
    const step = Math.max(1, Math.floor(p.length / 40));
    return { id: String(c.id), symbol: String(c.symbol ?? "").toUpperCase(), name: String(c.name ?? ""), image: img(c.image), priceUsd: num(c.current_price), change24hPct: num(c.price_change_percentage_24h), spark: p.filter((_, i) => i % step === 0 || i === p.length - 1) };
  });
  return { data: rows, source: r.source, at: r.source.at };
}

/** A buy smaller than this says nothing about conviction. */
const DUST_USD = 10;
export interface SmartToken { mint: string; symbol: string | null; logo: string | null; wallets: number; usdIn: number; firstBuyAt: number; priceUsd: number | null; movePct: number | null; pool: string }
/**
 * Smart money right now, from CoinGecko alone: for the tokens trending this hour, the token's own most profitable
 * traders (top_traders, realized PnL above zero) who bought again in its main pool within the window.
 */
export async function smartNow(windowMin = 15, tokens = 8): Promise<{ windowMin: number; tokens: SmartToken[]; updatedAt: number; sources: CgSource[] }> {
  const trend = await trendingPools("1h");
  const picks = trend.data.filter((p) => (p.liquidityUsd ?? 0) >= 20_000).slice(0, tokens);
  const since = Date.now() - windowMin * 60_000, sources: CgSource[] = [trend.source];
  const rows = await Promise.all(picks.map(async (p): Promise<SmartToken | null> => {
    try {
      const [top, trades] = await Promise.all([topTraders(p.mint), poolTrades(p.pool)]);
      const smart = new Set(top.data.filter((t) => (t.realizedUsd ?? 0) > 0).map((t) => t.wallet));
      const buys = trades.data.filter((t) => t.side === "buy" && t.at >= since && (t.usd ?? 0) >= DUST_USD && smart.has(t.wallet));
      if (!buys.length) return null;
      sources.push(top.source, trades.source);
      const first = buys.reduce((a, b) => (b.at < a.at ? b : a));
      const move = p.priceUsd != null && first.priceUsd ? Math.round((p.priceUsd / first.priceUsd - 1) * 1000) / 10 : null;
      return { mint: p.mint, symbol: p.symbol, logo: p.image, wallets: new Set(buys.map((b) => b.wallet)).size, usdIn: Math.round(buys.reduce((a, b) => a + (b.usd ?? 0), 0)), firstBuyAt: first.at, priceUsd: p.priceUsd, movePct: move, pool: p.pool };
    } catch { return null; }
  }));
  const list = rows.filter((r): r is SmartToken => !!r).sort((a, b) => b.wallets - a.wallets || b.usdIn - a.usdIn);
  return { windowMin, tokens: list, updatedAt: Date.now(), sources };
}

/** How many of the token's profitable top traders bought in its main pool during the last hour. Null when unknown. */
export async function smartBuyers1h(mint: string, pool?: string | null): Promise<number | null> {
  try {
    const p = pool ?? (await topPool(mint)).data?.pool;
    if (!p) return null;
    const [top, trades] = await Promise.all([topTraders(mint), poolTrades(p)]);
    const smart = new Set(top.data.filter((t) => (t.realizedUsd ?? 0) > 0).map((t) => t.wallet));
    const since = Date.now() - 3_600_000;
    return new Set(trades.data.filter((t) => t.side === "buy" && t.at >= since && (t.usd ?? 0) >= DUST_USD && smart.has(t.wallet)).map((t) => t.wallet)).size;
  } catch { return null; }
}
