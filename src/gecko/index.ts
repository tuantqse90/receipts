// The Solana tools the Ask chat reads first: 19 CoinGecko-backed lookups (token due diligence, holders, prices, pools,
// candles, trades, liquidity, venues, a wallet's holdings, a swap price check). Each answer carries facts with the number of
// the CoinGecko request they came from, and the step lists one source per request, so every figure can be cited.
import type { Source, Tool, ToolResult } from "../types";
import { ToolInputError } from "../types";
import { openUrl } from "../coingecko";
import type { ToolMeta } from "../chord/services/ask/registry";
import * as T from "./tools";
import { ToolError } from "./trace";

type Spec = {
  name: string; label: string; run: (q: Record<string, string>) => Promise<any>; description: string;
  params: Record<string, string>; required?: string[]; timeoutMs?: number; market?: boolean; dyor?: boolean;
};
const MINT = "Solana mint address (base58)";

export const GECKO_SPECS: Spec[] = [
  { name: "gecko_token_memo", label: "Running due diligence on the token", run: T.tokenMemo, timeoutMs: 30_000,
    description: "Due diligence on one Solana token: price, market cap, FDV, liquidity, holders, mint and freeze authority, honeypot flag, 30 days of price and risk flags. Use for 'is this token safe' or 'tell me about this token'. Every figure carries its CoinGecko source number.", params: { address: MINT }, required: ["address"] },
  { name: "gecko_holders", label: "Reading the holder ledger", run: T.holders,
    description: "Top holders of a Solana token and how concentrated supply is (top 10, 11 to 20, 21 to 40, the rest). Needs a CoinGecko plan with holder data.", params: { address: MINT }, required: ["address"] },
  { name: "gecko_price", label: "Reading spot prices", run: T.price,
    description: "Spot price, market cap, 24h volume and 24h change for 1 to 30 Solana mints (comma separated). The fastest way to price SOL or any Solana token by mint.", params: { addresses: "Comma separated Solana mint addresses, 1 to 30" }, required: ["addresses"] },
  { name: "gecko_price_guard", label: "Checking the quote against the market", run: T.priceGuard, dyor: true,
    description: "Checks a swap quote against CoinGecko's on-chain price and answers pass, flag or block. Pass outAmount to check a quote you hold, or leave it out and Jupiter is asked for one. Analysis only: nothing is signed.", params: { inputMint: "Mint being sold", outputMint: "Mint being bought", amount: "Input amount in the smallest unit, digits only", outAmount: "Optional: quoted output in the smallest unit", maxGapPct: "Optional: the limit in percent, default 2" }, required: ["inputMint", "outputMint", "amount"] },
  { name: "gecko_pool_scout", label: "Screening new pools", run: T.poolScout, timeoutMs: 30_000, market: true, dyor: true,
    description: "New Solana pools screened for thin liquidity, live mint or freeze authority, honeypots and whale-heavy supply, with the reason for each pool dropped. Needs a CoinGecko plan with the megafilter endpoint.", params: { minLiquidityUsd: "Default 20000", minAgeHours: "Default 1", maxAgeHours: "Default 24", minBuyers: "Buyers in 24h, default 50", maxTop10Pct: "Default 60", limit: "Default 5, at most 10" } },
  { name: "gecko_why_moved", label: "Explaining the move", run: T.whyMoved, timeoutMs: 25_000,
    description: "Explains a Solana token's move from price change, volume against its recent average, buyers and sellers, pool age, SOL's own move and its largest trades.", params: { address: MINT }, required: ["address"] },
  { name: "gecko_trending", label: "Scanning trending Solana pools", run: T.trending, market: true,
    description: "Pools trending on Solana over 5m, 1h, 6h or 24h, with price change, volume, liquidity and buyers. Majors (SOL, USDC, USDT) are left out.", params: { duration: "5m, 1h, 6h or 24h. Default 1h", limit: "Default 10, at most 20" } },
  { name: "gecko_board", label: "Reading the clean volume board", run: T.board, market: true, timeoutMs: 25_000,
    description: "Solana's 24 hour volume board with thin pools and volume carried by a few wallets taken out, each removal with its reason. Needs a CoinGecko plan with the megafilter endpoint.", params: { minLiquidityUsd: "Default 50000", minBuyers: "Buyers in 24h, default 200", maxAgeHours: "Optional: only pools younger than this", limit: "Default 10, at most 20" } },
  { name: "gecko_candles", label: "Reading candles", run: T.candles, timeoutMs: 25_000,
    description: "Candles of a Solana token's deepest pool on any timeframe, with the window's high, low, change and volume.", params: { address: MINT, timeframe: "1m, 5m, 15m, 1h, 4h, 12h or 1d. Default 1h", limit: "Candles, default 48, at most 300" }, required: ["address"] },
  { name: "gecko_trades", label: "Reading recent trades", run: T.trades, timeoutMs: 25_000,
    description: "The latest trades of a Solana token's deepest pool: side, size, wallet and transaction.", params: { address: MINT, minUsd: "Only trades of at least this size in USD", limit: "Default 20, at most 100" }, required: ["address"] },
  { name: "gecko_flow", label: "Reading order flow", run: T.flow, timeoutMs: 25_000,
    description: "Who is buying and who is selling a Solana token, wallet by wallet, across the latest trades of its deepest pool.", params: { address: MINT }, required: ["address"] },
  { name: "gecko_token_stats", label: "Reading the token window by window", run: T.tokenStats, timeoutMs: 25_000,
    description: "One Solana token window by window, 5 minutes to 24 hours: price change, buys, sells, buyers, sellers and volume, plus price, market cap, FDV and liquidity.", params: { address: MINT }, required: ["address"] },
  { name: "gecko_liquidity", label: "Mapping the liquidity", run: T.liquidity, timeoutMs: 25_000,
    description: "Where a Solana token's liquidity sits: every pool with its share and age, and how much of the deepest ones is locked.", params: { address: MINT }, required: ["address"] },
  { name: "gecko_holder_trend", label: "Reading holder history", run: T.holderTrend,
    description: "How a Solana token's holder count changed over 7 days, 30 days or all time. Needs a CoinGecko plan with holder history.", params: { address: MINT, days: "7, 30 or max. Default 7" }, required: ["address"] },
  { name: "gecko_wallet_xray", label: "Reading the wallet's holdings", run: T.walletXray, timeoutMs: 35_000,
    description: "What a Solana wallet holds, read from the chain and valued at CoinGecko's on-chain prices: tokens held, priced value, SOL, largest holding.", params: { wallet: "Solana wallet address" }, required: ["wallet"] },
  { name: "gecko_swap_plan", label: "Planning the swap", run: T.swapPlan, dyor: true, timeoutMs: 30_000,
    description: "Plans a Solana swap: Jupiter quote, checked against CoinGecko's price, and, unless blocked, an unsigned transaction. To put a swap in front of the person to sign, use swap_quote; use this to check how a quote compares with the market.", params: { inputMint: "Mint being sold", outputMint: "Mint being bought", amount: "Input amount in the smallest unit, digits only", wallet: "The wallet that would sign", slippageBps: "Default 50", maxGapPct: "Price check limit in percent, default 2" }, required: ["inputMint", "outputMint", "amount", "wallet"] },
  { name: "gecko_compare", label: "Comparing the tokens", run: T.compare, market: true,
    description: "Two to six Solana tokens side by side: price, market cap, FDV, liquidity, 24h volume, and liquidity against FDV.", params: { addresses: "2 to 6 Solana mint addresses, comma separated" }, required: ["addresses"] },
  { name: "gecko_venues", label: "Reading venue volume", run: T.venues, timeoutMs: 25_000,
    description: "Where a Solana token trades: volume and liquidity venue by venue across its busiest pools.", params: { address: MINT }, required: ["address"] },
  { name: "gecko_pulse", label: "Reading the Solana market", run: T.pulse, market: true, timeoutMs: 30_000,
    description: "Solana's market right now: SOL price and move, the busiest pools with wash trading removed, the venues carrying the volume, and what is trending.", params: {} },
];

/** Registry rows (status label, deadline, flags) so the loop treats these like every other family. */
export const GECKO_META: Record<string, ToolMeta> = Object.fromEntries(GECKO_SPECS.map((s) => [s.name, { group: "coingecko", label: s.label, market: s.market, dyor: s.dyor, timeoutMs: s.timeoutMs }])) as Record<string, ToolMeta>;

/** One entry per request the tool made: kind web, url = a link to the same data that opens without a key (the request
 *  itself goes to the paid host with the key in a header). */
export const pageSources = (list: { provider: string; endpoint: string; url: string }[] | undefined): Source[] =>
  (list ?? []).map((s) => ({ kind: "web" as const, id: s.url, url: openUrl(s.url), label: `${s.provider} · ${s.endpoint}` }));

function summaryOf(spec: Spec, d: any): string {
  const facts = Array.isArray(d?.facts) ? d.facts.length : null, n = d?.sources?.length ?? 0;
  const who = d?.token?.symbol ? `${d.token.symbol}: ` : "";
  const rows = Array.isArray(d?.rows) ? `${d.rows.length} rows` : Array.isArray(d?.kept) ? `${d.kept.length} kept, ${d.dropped?.length ?? 0} dropped` : Array.isArray(d?.prices) ? `${d.prices.length} prices` : null;
  return `${who}${[facts != null ? `${facts} facts` : null, rows].filter(Boolean).join(", ") || spec.name.replace(/^gecko_/, "").replace(/_/g, " ")} from ${n} source${n === 1 ? "" : "s"}`;
}

export function geckoTools(): Tool[] {
  return GECKO_SPECS.map((spec): Tool => ({
    name: spec.name, via: "ext", provider: "CoinGecko", label: spec.label, description: spec.description, group: "coingecko", timeoutMs: spec.timeoutMs,
    parameters: { type: "object", properties: Object.fromEntries(Object.entries(spec.params).map(([k, d]) => [k, { type: "string", description: d }])), required: spec.required ?? [] },
    async run(args): Promise<ToolResult> {
      // The model sometimes sends numbers where the tools read text ("limit": 10): everything arrives as a string.
      const q: Record<string, string> = {};
      for (const [k, v] of Object.entries(args ?? {})) if (v !== undefined && v !== null && v !== "") q[k] = String(v);
      try {
        const data = await spec.run(q);
        return { data, sources: pageSources(data?.sources), summary: summaryOf(spec, data) };
      } catch (e) {
        // A refusal (bad mint, no pool, paid endpoint) reaches the model and the step list as plain words, never a crash.
        if (e instanceof ToolError) throw new ToolInputError(e.message);
        throw e;
      }
    },
  }));
}
