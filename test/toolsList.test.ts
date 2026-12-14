import { describe, expect, it } from "bun:test";
import { activeTools } from "../src/tools";

describe("activeTools", () => {
  const names = activeTools().map((t) => t.name);
  it("puts the 19 gecko_* tools first, then the Solana chain reads", () => {
    expect(names.slice(0, 19).every((n) => n.startsWith("gecko_"))).toBe(true);
    expect(names.slice(19).some((n) => n.startsWith("gecko_"))).toBe(false);
    expect(names[19]).toBe("sol_wallet");
    expect(new Set(names).size).toBe(names.length);
  });
  it("keeps cg_*, Solana RPC, the Solana tape and LP lane, the swap quote and the agent tools", () => {
    for (const n of ["cg_coin", "cg_markets", "cg_trending", "cg_global", "cg_categories", "cg_chart", "sol_token", "sol_wallet", "sol_tape_market", "sol_tape_wallet", "sol_lp_pools", "sol_lp_top", "swap_quote", "agent_create", "lp_scan", "token_safety", "calc", "news_latest"]) expect(names).toContain(n);
  });
  it("no longer offers Arc, Robinhood Chain, EVM chain index, EVM wallet, Cardano, Monad, Pendle / Morpho or stock tools", () => {
    const gone = names.filter((n) => /^(arc_|rh_|monad_|chain_|ada_|pendle_|morpho_|virtuals_|chord_|stock_)/.test(n) || ["wallet_balances", "earnings_calendar", "lp_pools", "lp_pool", "lp_plan", "lp_overview"].includes(n));
    expect(gone).toEqual([]);
  });
});
