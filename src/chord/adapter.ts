// the Ask harness's tool families as this app's tools. Each family keeps Chord's contract (OpenAI schemas, registry rows, a runner
// that answers {data, addresses, citations}); this file maps that onto this app's Tool: citations become sources, the
// addresses a family vouches for go to the answer's allow list, and third-party text (untrusted families) never adds
// addresses on its own. Families appear only when their key is set (CoinGlass, X, web search, Elfa).
import type { Tool, ToolResult } from "../types";
import type { ToolMeta } from "./services/ask/registry";
import type { ExtToolResult } from "./services/ask/extHttp";
import { EXT_TOOL_META, EXT_TOOL_SCHEMAS, extToolOffered, runExtTool } from "./services/ask/extTools";
import { NEWS_TOOL_META, NEWS_TOOL_SCHEMAS, newsToolOffered, runNewsTool } from "./services/ask/newsTools";
import { MARKET_TOOL_META, MARKET_TOOL_SCHEMAS, marketToolOffered, runMarketTool } from "./services/ask/marketTools";
import { ACCOUNT_TOOL_META, ACCOUNT_TOOL_SCHEMAS, accountToolOffered, runAccountTool } from "./services/ask/accountTools";
import { RHCHAIN_TOOL_META, RHCHAIN_TOOL_SCHEMAS, rhChainToolOffered, runRhChainTool } from "./services/ask/rhChainTools";

type Schema = { type: "function"; function: { name: string; description: string; parameters: any } };
export type Family = { schemas: readonly Schema[]; meta: Record<string, ToolMeta>; offered: (name: string) => boolean; run: (name: string, args: Record<string, any>, ctx?: { session?: string }) => Promise<ExtToolResult> };

/** Who answers, by registry group (shown on each lookup step on the page). */
const PROVIDER: Record<string, string> = {
  dexscan: "GeckoTerminal · DexScreener", safety: "GoPlus", lighter: "Lighter", predict: "Polymarket · Kalshi",
  solana: "Jupiter", btc: "mempool.space", social: "Elfa", util: "Calculator",
  coingecko: "CoinGecko", coinglass: "CoinGlass", defillama: "DefiLlama", markets: "Market data", hl: "Hyperliquid", derivs: "Exchange APIs",
  dex: "DexScreener", news: "News feeds", x: "X", web: "Web",
  memory: "Your profile", journal: "Your journal", clarify: "Ask",
};
/** By name where a group is shared: Chord's Solana tape (swaps and its LP lane) sits in the "solana" group with Jupiter. */
const PROVIDER_BY_NAME = (name: string): string | null => (name.startsWith("sol_tape_") || name.startsWith("sol_lp_") ? "Chord · Solana tape" : null);

const families: Family[] = [
  { schemas: EXT_TOOL_SCHEMAS as unknown as Schema[], meta: EXT_TOOL_META, offered: extToolOffered, run: runExtTool },
  { schemas: NEWS_TOOL_SCHEMAS as unknown as Schema[], meta: NEWS_TOOL_META, offered: newsToolOffered, run: runNewsTool },
  { schemas: MARKET_TOOL_SCHEMAS as unknown as Schema[], meta: MARKET_TOOL_META, offered: marketToolOffered, run: runMarketTool },
  { schemas: ACCOUNT_TOOL_SCHEMAS as unknown as Schema[], meta: ACCOUNT_TOOL_META, offered: accountToolOffered, run: (n, a, ctx) => runAccountTool(n, a, { session: ctx?.session ?? "" }) },
  { schemas: RHCHAIN_TOOL_SCHEMAS as unknown as Schema[], meta: RHCHAIN_TOOL_META, offered: rhChainToolOffered, run: runRhChainTool },
];

/** Receipts is Solana only: these registry groups (Arc, Robinhood Chain / stock tokens, EVM chain index, EVM wallets, EVM lending
 *  and launchpads, US stocks, Chord's own product facts, the Arc LP lane) and the few single tools below are not offered. The
 *  Solana tape (sol_tape_*, sol_lp_*) sits in the Robinhood family's file but its group is "solana", so it stays. */
const REMOVED_GROUPS = new Set(["arc_market", "arc_token", "arc_wallet", "trade", "lp", "rh", "monad", "chains", "chord", "launchpad", "yield", "stocks", "wallet_any"]);
const REMOVED_NAMES = new Set(["arc_fx", "earnings_calendar", "arc_picks", "arc_attention"]);
export const offeredHere = (name: string, group: string | undefined): boolean => !REMOVED_NAMES.has(name) && !(group && REMOVED_GROUPS.has(group));

/** Harness playbook text with the old brand taken out (the Solana tape keeps its name: that is where the data comes from). */
export const scrubBrand = (t: string): string => t.replace(/\bChord(?!'s own tape|'s Solana tape)(?:'s)?/g, (m) => (m.endsWith("'s") ? "this app's" : "this app"));

/** Chord's tools cite some of Chord's own pages by path (/ask/perp/BTC): those open on getchord.xyz. */
const absolute = (href: string): string | null => (/^https:\/\//.test(href) ? href : href.startsWith("/") ? `https://getchord.xyz${href}` : null);
/** Families ported later register here (market data, news / X / web, wallets). */
export function registerFamily(f: Family): void { families.push(f); }

const summaryOf = (name: string, r: ExtToolResult): string => {
  const d = r.data as any;
  if (d && typeof d === "object" && d.error) return String(d.error).slice(0, 140);
  const rows = Array.isArray(d) ? d.length : Array.isArray(d?.rows) ? d.rows.length : Array.isArray(d?.items) ? d.items.length : null;
  return rows != null ? `${rows} row${rows === 1 ? "" : "s"}` : `${name.replace(/_/g, " ")} read`;
};

function toTool(f: Family, s: Schema): Tool {
  const name = s.function.name;
  const meta = f.meta[name];
  return {
    name, via: "ext", provider: PROVIDER_BY_NAME(name) ?? PROVIDER[meta?.group ?? ""] ?? "Third-party API", label: meta?.label ?? name,
    description: s.function.description, parameters: s.function.parameters,
    untrusted: !!meta?.untrusted, timeoutMs: meta?.timeoutMs, group: meta?.group,
    async run(args, ctx): Promise<ToolResult> {
      const r = await f.run(name, args, ctx);
      return {
        data: r.data,
        sources: r.citations.flatMap((c) => { const url = absolute(c.href); return url ? [{ kind: "web" as const, id: url, label: c.label, url }] : []; }),
        summary: summaryOf(name, r),
        addresses: r.addresses,
        viz: r.viz,
        assets: r.assets,
        chipCandidates: r.chipCandidates,
      };
    },
  };
}

/** Every third-party tool this server can offer now (keys checked at call time), Solana-relevant ones only. */
export function chordTools(): Tool[] {
  const out: Tool[] = [];
  const seen = new Set<string>();
  for (const f of families) for (const s of f.schemas) {
    const n = s.function.name;
    if (seen.has(n) || !f.offered(n) || !offeredHere(n, f.meta[n]?.group)) continue;
    seen.add(n);
    out.push(toTool(f, s));
  }
  return out;
}
