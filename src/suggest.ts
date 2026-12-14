// Suggested questions for the home page, built from live CoinGecko data through src/market.ts: what is trending on Solana
// right now, the newest pools, and the day's biggest movers among large Solana tokens. Each suggestion is the line shown
// (`text`, after an optional token pill) and the question asked (`q`, with the mint so the answer starts from the right
// token). A category is cached a few minutes; a failed or empty source gives the category's static questions instead.
import { newPools, smartNow, strip, trendingPools, SOL_MINT } from "./market";
import type { PoolRow, StripCoin } from "./market";

export type Pill = { symbol: string; name: string | null; logo: string | null };
export type Suggestion = { pill?: Pill; text: string; q: string };
export const CATS = ["trending", "new", "solana", "agents"] as const;
export type Cat = (typeof CATS)[number];

/** The market reads this module needs; tests pass their own. */
export type SuggestMarket = {
  trendingPools: () => Promise<{ data: PoolRow[] }>;
  newPools: () => Promise<{ data: PoolRow[] }>;
  strip: () => Promise<{ data: StripCoin[] }>;
  smartNow: () => Promise<{ tokens: { mint: string; symbol: string | null; logo: string | null; wallets: number }[] }>;
};
const LIVE: SuggestMarket = { trendingPools: () => trendingPools("1h"), newPools, strip, smartNow: () => smartNow(15, 6) };

const TTL_MS = 4 * 60_000;
const cache = new Map<Cat, { at: number; items: Suggestion[] }>();
/** Tests only. */
export const resetSuggest = () => cache.clear();

const fmtUsd = (v?: number | null) => (v == null || !Number.isFinite(v) ? null : v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${v.toFixed(2)}`);
const pct = (v: number) => `${Math.abs(v) >= 10 ? Math.abs(v).toFixed(0) : Math.abs(v).toFixed(1)}%`;
const dir = (v: number) => (v >= 0 ? "up" : "down");
const price = (v: number) => (v >= 1 ? `$${v.toFixed(2)}` : `$${Number(v.toPrecision(2))}`);
const pillOf = (r: { symbol: string; tokenName?: string | null; image?: string | null }): Pill => ({ symbol: r.symbol, name: r.tokenName && r.tokenName !== r.symbol ? r.tokenName : null, logo: r.image ?? null });
const age = (ms: number | null) => {
  if (ms == null) return null;
  const m = Math.max(1, Math.round((Date.now() - ms) / 60_000));
  return m < 60 ? `${m} minute${m === 1 ? "" : "s"}` : m < 2880 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`;
};

const STATIC: Record<Cat, Suggestion[]> = {
  trending: [
    { text: "What is trending on Solana right now?", q: "What is trending on Solana right now? Show price, volume and liquidity for the top five." },
    { text: "Which trending token has the deepest liquidity?", q: "Among the tokens trending on Solana this hour, which has the deepest liquidity?" },
    { text: "Which trending pools are mostly wash trading?", q: "Which of the pools trending on Solana right now look like wash trading?" },
  ],
  new: [
    { text: "Which new Solana pools have real liquidity?", q: "Which Solana pools launched in the last 24 hours with real liquidity and no mint or freeze authority?" },
    { text: "What launched on Solana in the last hour?", q: "What launched on Solana in the last hour, and which of it is safe to look at?" },
    { text: "Which new tokens are whale heavy?", q: "Which new Solana tokens have more than 60% of supply in the top 10 wallets?" },
  ],
  solana: [
    { text: "How is Solana doing today?", q: "How is the Solana market doing right now? SOL, the busiest pools and what is trending." },
    { text: "Who holds BONK, and is supply concentrated?", q: "Who holds BONK (DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263)? Is supply concentrated?" },
    { text: "Does JUP still have a mint or freeze authority?", q: "Does JUP (JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN) still have a mint or freeze authority?" },
    { text: "Swap 5 USDC for SOL: what do I get?", q: "Swap 5 USDC for SOL on Solana. What do I get, and how does the quote compare with the market price?" },
  ],
  agents: [
    { text: "Which Solana traders are worth copying this week?", q: "Which Solana traders are worth copying this week? Rank them by realized profit." },
    { text: "Backtest copying the top five smart traders", q: "Backtest an agent that copies the top five smart Solana traders over the last 7 days." },
    { text: "What agents can I run?", q: "What agent templates can I run here?" },
    { text: "How are my agents doing?", q: "How are my agents doing?" },
  ],
};

const withTail = (live: Suggestion[], cat: Cat, max = 6): Suggestion[] => [...live, ...STATIC[cat].filter((s) => !live.some((l) => l.q === s.q))].slice(0, max);

function trendingSets(rows: PoolRow[]): Suggestion[] {
  const out: Suggestion[] = [];
  const pick = rows.filter((r) => r.symbol).slice(0, 4);
  pick.forEach((r, i) => {
    const pill = pillOf(r), id = `${r.symbol} (${r.mint})`, vol = fmtUsd(r.volumeUsd.h1 ?? r.volumeUsd.h24), liq = fmtUsd(r.liquidityUsd), c1 = r.change.h1;
    if (i % 3 === 0 && c1 != null) out.push({ pill, text: `is ${dir(c1)} ${pct(c1)} in the last hour${vol ? ` on ${vol} of volume` : ""}. What is behind the move?`, q: `${id} is ${dir(c1)} ${pct(c1)} in the last hour${vol ? ` on ${vol} of volume` : ""}. What is behind the move, and is it thin?` });
    else if (i % 3 === 1 && r.buyShare1hPct != null) out.push({ pill, text: `has a ${Math.round(r.buyShare1hPct)}% buy share this hour${liq ? ` and ${liq} of liquidity` : ""}. Who is buying?`, q: `${id} has a ${Math.round(r.buyShare1hPct)}% buy share this hour${liq ? ` and ${liq} of liquidity` : ""}. Who is buying and who is selling?` });
    else out.push({ pill, text: "is trending. Holders, authorities and liquidity?", q: `${id} is trending on Solana. Check it: holders, mint and freeze authority, and liquidity.` });
  });
  return withTail(out, "trending");
}

function newSets(rows: PoolRow[]): Suggestion[] {
  const real = rows.filter((r) => r.symbol && (r.liquidityUsd ?? 0) >= 10_000).slice(0, 4);
  const out: Suggestion[] = real.map((r, i) => {
    const pill = pillOf(r), id = `${r.symbol} (${r.mint})`, a = age(r.createdAt), liq = fmtUsd(r.liquidityUsd);
    return i % 2 === 0
      ? { pill, text: `launched ${a ? `${a} ago ` : ""}with ${liq} of liquidity. Safe to look at?`, q: `${id} launched ${a ? `${a} ago ` : "recently "}with ${liq} of liquidity. Run the checks: authorities, holders and who is buying.` }
      : { pill, text: `is a new pool with ${liq} of liquidity. Who holds it?`, q: `${id} is a new Solana pool with ${liq} of liquidity. Who holds it, and is supply concentrated?` };
  });
  return withTail(out, "new");
}

function solanaSets(coins: StripCoin[]): Suggestion[] {
  const out: Suggestion[] = [];
  const sol = coins.find((c) => c.id === "solana");
  if (sol?.priceUsd != null && sol.change24hPct != null) out.push({ pill: { symbol: "SOL", name: "Solana", logo: sol.image }, text: `is ${dir(sol.change24hPct)} ${pct(sol.change24hPct)} at ${price(sol.priceUsd)}. What is driving it?`, q: `SOL (${SOL_MINT}) is ${dir(sol.change24hPct)} ${pct(sol.change24hPct)} at ${price(sol.priceUsd)}. What is driving it, and how does Solana's on-chain activity look?` });
  const movers = coins.filter((c) => c.id !== "solana" && c.change24hPct != null).sort((a, b) => Math.abs(b.change24hPct!) - Math.abs(a.change24hPct!));
  const top = movers[0], second = movers.find((c) => c !== top && Math.sign(c.change24hPct!) !== Math.sign(top?.change24hPct ?? 0));
  if (top) out.push({ pill: { symbol: top.symbol, name: top.name, logo: top.image }, text: `is the biggest mover among large Solana tokens, ${dir(top.change24hPct!)} ${pct(top.change24hPct!)} today. Why?`, q: `${top.name} (${top.symbol}) is ${dir(top.change24hPct!)} ${pct(top.change24hPct!)} in 24 hours, the biggest move among large Solana tokens. What is behind it?` });
  if (second) out.push({ pill: { symbol: second.symbol, name: second.name, logo: second.image }, text: `is ${dir(second.change24hPct!)} ${pct(second.change24hPct!)}, the other way. What changed?`, q: `${second.name} (${second.symbol}) is ${dir(second.change24hPct!)} ${pct(second.change24hPct!)} in 24 hours while the leading mover went the other way. What changed?` });
  return withTail(out, "solana");
}

async function agentSets(m: SuggestMarket): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  // Smart wallets buying right now (CoinGecko top traders): worth a question, and slow, so it never holds the list up long.
  const smart = await Promise.race([m.smartNow().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 6000))]);
  const t = smart?.tokens[0];
  if (t?.symbol) out.push({ pill: { symbol: t.symbol, name: null, logo: t.logo }, text: `was just bought by ${t.wallets} profitable wallet${t.wallets === 1 ? "" : "s"}. Worth following?`, q: `${t.symbol} (${t.mint}) was just bought by ${t.wallets} profitable Solana wallet${t.wallets === 1 ? "" : "s"}. Who are they, and is it worth following?` });
  return withTail(out, "agents");
}

async function build(cat: Cat, m: SuggestMarket): Promise<Suggestion[]> {
  if (cat === "trending") return trendingSets((await m.trendingPools()).data);
  if (cat === "new") return newSets((await m.newPools()).data);
  if (cat === "solana") return solanaSets((await m.strip()).data);
  return agentSets(m);
}

/** The suggestions for one category, cached a few minutes; a failed source gives the category's static questions. */
export async function suggestions(cat: Cat, market?: SuggestMarket): Promise<Suggestion[]> {
  const hit = market ? undefined : cache.get(cat);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.items;
  try {
    const items = await build(cat, market ?? LIVE);
    if (!market) cache.set(cat, { at: Date.now(), items });
    return items;
  } catch {
    // Keep serving the last good list if there is one.
    return cache.get(cat)?.items ?? STATIC[cat];
  }
}
