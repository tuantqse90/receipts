// Numbers the sources of one tool call. Every CoinGecko request goes through cgGet (src/coingecko.ts: one cache, one rate
// limit, one usage counter); the Trace only remembers which request got which number, so each fact a tool returns can say
// "src: 2" and the page can list source 2 under the answer. Non-CoinGecko reads (Jupiter, the Solana RPC) are cited by hand.
import { cgGet, CgError, openUrl, type CgParams } from "../coingecko";
import type { Source as PageSource } from "../types";

export interface Source { n: number; provider: string; endpoint: string; url: string; at: string }
/** A tool's own refusal (bad address, no pool, no history). The message is written for the model and the person. */
export class ToolError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = "ToolError"; }
}

export class Trace {
  sources: Source[] = [];

  /** Records a source and returns its number; the same url is one source. The url never carries a key. */
  cite(provider: string, endpoint: string, url: string, at = new Date().toISOString()): number {
    const found = this.sources.find((s) => s.url === url);
    if (found) return found.n;
    const n = this.sources.length + 1;
    this.sources.push({ n, provider, endpoint, url, at });
    return n;
  }

  /** GET a CoinGecko path. `endpoint` is the documented template, e.g. "/onchain/networks/{network}/tokens/{address}". */
  async cg(endpoint: string, path: string, params: CgParams = {}, ttlMs = 20_000): Promise<{ body: any; src: number }> {
    try {
      const a = await cgGet(endpoint, path, params, ttlMs);
      return { body: a.body, src: this.cite("CoinGecko", a.source.endpoint, a.source.url, new Date(a.source.at).toISOString()) };
    } catch (e) {
      if (!(e instanceof CgError)) throw e;
      // 401 / 403 / 422 are what CoinGecko answers for an endpoint the plan does not include (megafilter, top holders, top traders).
      if (e.status === 401 || e.status === 403 || e.status === 422) throw new ToolError(e.status, "PLAN", `CoinGecko refused ${endpoint} (${e.status}): this endpoint needs a paid CoinGecko plan.`);
      if (e.status === 404) throw new ToolError(404, "NOT_FOUND", "CoinGecko has no record of that token or pool on Solana.");
      if (e.status === 429) throw new ToolError(429, "RATE", "CoinGecko is rate limited right now. Try again in a moment.");
      throw new ToolError(502, "DATA_ERROR", `${e.message} for ${endpoint}.`);
    }
  }

  /** The sources as the page lists them: one entry per request, labelled with the endpoint template. */
  forPage(): PageSource[] {
    // the link is one anyone can open (the paid host needs a key); the id stays the request that was made
    return this.sources.map((s) => ({ kind: "web" as const, id: s.url, url: openUrl(s.url), label: `${s.provider} · ${s.endpoint}` }));
  }
}
