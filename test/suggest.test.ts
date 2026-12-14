import { afterEach, describe, expect, it } from "bun:test";
import { CATS, resetSuggest, suggestions, type SuggestMarket } from "../src/suggest";
import type { PoolRow, StripCoin } from "../src/market";

const flow = { buys: null, sells: null, buyers: null, sellers: null };
const zero = { m5: null, m15: null, m30: null, h1: null, h6: null, h24: null };
const pool = (o: Partial<PoolRow> & { symbol: string; mint: string }): PoolRow => ({
  pool: `pool-${o.symbol}`, name: `${o.symbol} / SOL`, dex: null, dexName: null, tokenName: null, image: null, quoteMint: null, quoteSymbol: "SOL", priceUsd: 1, liquidityUsd: 250_000, fdvUsd: null, marketCapUsd: null,
  change: { ...zero, h1: 18.4 }, volumeUsd: { ...zero, h1: 2_100_000 }, tx: { m5: flow, m15: flow, m30: flow, h1: flow, h6: flow, h24: flow }, buyShare1hPct: 63.2, createdAt: Date.now() - 12 * 60_000, ...o,
});
const coin = (id: string, symbol: string, change: number | null, priceUsd = 1.5): StripCoin => ({ id, symbol, name: symbol, image: null, priceUsd, change24hPct: change, spark: [] });
const MINT_A = "7jHGjfwer6d7eMjvPuHJdxpRxsQk7TDZ7BxVyHEFpump", MINT_B = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

const market = (o: Partial<SuggestMarket> = {}): SuggestMarket => ({
  trendingPools: async () => ({ data: [pool({ symbol: "TWO", mint: MINT_A }), pool({ symbol: "BONK", mint: MINT_B, change: { ...zero, h1: -3.2 }, buyShare1hPct: 41.5 })] }),
  newPools: async () => ({ data: [pool({ symbol: "FRESH", mint: MINT_A, liquidityUsd: 48_000 }), pool({ symbol: "THIN", mint: MINT_B, liquidityUsd: 900 })] }),
  strip: async () => ({ data: [coin("solana", "SOL", 2.14, 57.35), coin("bonk", "BONK", -6.2), coin("jupiter-exchange-solana", "JUP", 4.1), coin("orca", "ORCA", null)] }),
  smartNow: async () => ({ tokens: [{ mint: MINT_A, symbol: "TWO", logo: null, wallets: 3 }] }),
  ...o,
});
afterEach(resetSuggest);

describe("suggestions", () => {
  it("categories are the product's: trending, new, solana, agents", () => { expect([...CATS]).toEqual(["trending", "new", "solana", "agents"]); });

  it("trending: built from the trending pools, with the mint in the question", async () => {
    const s = await suggestions("trending", market());
    expect(s[0]!.pill?.symbol).toBe("TWO");
    expect(s[0]!.text).toBe("is up 18% in the last hour on $2.1M of volume. What is behind the move?");
    expect(s[0]!.q).toContain(`TWO (${MINT_A}) is up 18% in the last hour`);
    expect(s[1]!.text).toBe("has a 42% buy share this hour and $250k of liquidity. Who is buying?");
    expect(s.length).toBeGreaterThan(2);
  });

  it("new: only pools with real liquidity, age in the line", async () => {
    const s = await suggestions("new", market());
    expect(s[0]!.pill?.symbol).toBe("FRESH");
    expect(s[0]!.text).toBe("launched 12 minutes ago with $48k of liquidity. Safe to look at?");
    expect(s.some((x) => x.pill?.symbol === "THIN")).toBe(false);
  });

  it("solana: SOL and the biggest movers among large Solana tokens, from strip()", async () => {
    const s = await suggestions("solana", market());
    expect(s[0]!.text).toBe("is up 2.1% at $57.35. What is driving it?");
    expect(s[1]!.pill?.symbol).toBe("BONK");
    expect(s[1]!.text).toBe("is the biggest mover among large Solana tokens, down 6.2% today. Why?");
    expect(s[2]!.pill?.symbol).toBe("JUP");
  });

  it("agents: smart wallets buying now, then the static agent questions", async () => {
    const s = await suggestions("agents", market());
    expect(s[0]!.text).toBe("was just bought by 3 profitable wallets. Worth following?");
    expect(s.some((x) => x.q === "What agent templates can I run here?")).toBe(true);
  });

  it("a failed or empty market gives the static questions, never throws; no em dashes or arrows anywhere", async () => {
    const down = market({ trendingPools: async () => { throw new Error("503"); }, newPools: async () => ({ data: [] }), strip: async () => { throw new Error("x"); }, smartNow: async () => { throw new Error("x"); } });
    for (const cat of CATS) {
      const s = await suggestions(cat, down);
      expect(s.length).toBeGreaterThan(1);
      for (const x of [...s, ...(await suggestions(cat, market()))]) expect(`${x.text} ${x.q}`).not.toMatch(/[—→←➔➜]|->|=>/);
    }
  });
});
