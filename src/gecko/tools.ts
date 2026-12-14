// The data tools skills call. Each one reads Solana data from CoinGecko, works the figures out here, and returns
// facts that carry the number of the source they came from. Nothing is estimated: a missing figure is null.

// Ported from the Frog SI Market tools: same logic and facts, over this app's CoinGecko client (src/coingecko.ts).

import { ATTRIBUTION, num } from "../coingecko";
import { rpc as solRpc } from "../rpc/solana";
import { isPubkey } from "../solana/tokens";
import { ToolError, Trace } from "./trace";

const NET = "solana";
const SOL = "So11111111111111111111111111111111111111112";

export interface Fact { key: string; label: string; value: number | string | boolean | null; unit?: string; src: number }
interface Flag { level: "danger" | "caution"; text: string; src: number }

const fact = (key: string, label: string, value: Fact["value"], src: number, unit?: string): Fact => ({ key, label, value, src, ...(unit ? { unit } : {}) });
const round = (n: number | null, d = 2) => (n === null ? null : Number(n.toFixed(d)));
const pct = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : round(((a - b) / b) * 100));
const hoursSince = (iso: string | null | undefined) => (iso ? round((Date.now() - Date.parse(iso)) / 3_600_000, 1) : null);
const wrap = (tool: string, t: Trace, body: Record<string, unknown>) => ({ tool, network: NET, ...body, sources: t.sources, attribution: ATTRIBUTION });

function needMint(v: string | undefined, name = "address"): string {
  if (!v || !isPubkey(v)) throw new ToolError(400, "BAD_ADDRESS", `${name} must be a Solana mint address (base58, 32 bytes).`);
  return v;
}

async function tokenWithPools(t: Trace, address: string) {
  const { body, src } = await t.cg("/onchain/networks/{network}/tokens/{address}", `/onchain/networks/${NET}/tokens/${address}`, { include: "top_pools" });
  const a = body.data.attributes;
  const pools: any[] = (body.included ?? []).filter((x: any) => x.type === "pool");
  return { a, pools, src };
}

function poolBrief(p: any) {
  const a = p.attributes;
  return {
    address: a.address as string, name: a.name as string, dex: p.relationships?.dex?.data?.id ?? null,
    liquidityUsd: round(num(a.reserve_in_usd)), volume24hUsd: round(num(a.volume_usd?.h24)), createdAt: a.pool_created_at ?? null,
    ageHours: hoursSince(a.pool_created_at), url: `https://www.geckoterminal.com/solana/pools/${a.address}`,
  };
}

/** Due diligence on one token: market, liquidity, holders, authorities, 30 days of price, and the flags that follow. */
export async function tokenMemo(q: { address?: string }) {
  const address = needMint(q.address);
  const t = new Trace();
  const [tok, info, holders] = await Promise.all([
    tokenWithPools(t, address),
    t.cg("/onchain/networks/{network}/tokens/{address}/info", `/onchain/networks/${NET}/tokens/${address}/info`),
    t.cg("/onchain/networks/{network}/tokens/{address}/top_holders", `/onchain/networks/${NET}/tokens/${address}/top_holders`).catch(() => null),
  ]);
  const a = tok.a, i = info.body.data.attributes;
  const top = tok.pools[0] ? poolBrief(tok.pools[0]) : null;
  const price = num(a.price_usd), fdv = num(a.fdv_usd), mcap = num(a.market_cap_usd), liq = num(a.total_reserve_in_usd), vol = num(a.volume_usd?.h24);
  const facts: Fact[] = [
    fact("price_usd", "Price", price, tok.src, "USD"),
    fact("market_cap_usd", "Market cap", round(mcap), tok.src, "USD"),
    fact("fdv_usd", "Fully diluted value", round(fdv), tok.src, "USD"),
    fact("liquidity_usd", "Liquidity in pools", round(liq), tok.src, "USD"),
    fact("volume_24h_usd", "24h volume", round(vol), tok.src, "USD"),
    fact("liquidity_to_fdv_pct", "Liquidity as a share of FDV", liq !== null && fdv ? round((liq / fdv) * 100) : null, tok.src, "%"),
  ];
  const flags: Flag[] = [];
  const top10 = num(i.holders?.distribution_percentage?.top_10);
  facts.push(
    fact("holders", "Holders", num(i.holders?.count), info.src),
    fact("top10_pct", "Held by the top 10 wallets", top10, info.src, "%"),
    fact("mint_authority", "Mint authority", i.mint_authority ?? null, info.src),
    fact("freeze_authority", "Freeze authority", i.freeze_authority ?? null, info.src),
    fact("honeypot", "Honeypot", i.is_honeypot ?? null, info.src),
    fact("developer_holding_pct", "Held by the developer wallet", num(i.developer_holding_percentage), info.src, "%"),
    fact("gt_score", "GeckoTerminal score (0 to 100)", round(num(i.gt_score), 1), info.src),
  );
  if (i.mint_authority === "yes") flags.push({ level: "danger", text: "Mint authority is live: supply can still be printed.", src: info.src });
  if (i.freeze_authority === "yes") flags.push({ level: "danger", text: "Freeze authority is live: token accounts can be frozen.", src: info.src });
  if (i.is_honeypot === "yes") flags.push({ level: "danger", text: "Flagged as a honeypot.", src: info.src });
  if (top10 !== null && top10 > 50) flags.push({ level: "caution", text: `The top 10 wallets hold ${top10}% of supply.`, src: info.src });
  if (liq !== null && liq < 50_000) flags.push({ level: "caution", text: `Only $${Math.round(liq).toLocaleString("en-US")} of liquidity across pools.`, src: tok.src });
  if (liq !== null && fdv && liq / fdv < 0.01) flags.push({ level: "caution", text: "Liquidity is under 1% of fully diluted value: large sells will move the price.", src: tok.src });

  let topHolders: { rank: number; address: string; label: string | null; pct: number | null; valueUsd: number | null; src: number }[] = [];
  if (holders) {
    topHolders = (holders.body.data.attributes.holders ?? []).slice(0, 10).map((h: any) => ({ rank: h.rank, address: h.address, label: h.label ?? null, pct: num(h.percentage), valueUsd: round(num(h.value)), src: holders.src }));
    const biggest = topHolders[0];
    if (biggest) facts.push(fact("largest_holder_pct", "Largest single wallet", biggest.pct, holders.src, "%"));
    if (biggest?.pct && biggest.pct > 20 && !biggest.label) flags.push({ level: "caution", text: `One unlabelled wallet holds ${biggest.pct}%.`, src: holders.src });
  }

  if (top) {
    facts.push(fact("top_pool_age_hours", `Age of the deepest pool (${top.name})`, top.ageHours, tok.src, "hours"));
    if (top.ageHours !== null && top.ageHours < 72) flags.push({ level: "caution", text: `The deepest pool is ${top.ageHours} hours old.`, src: tok.src });
    const o = await t.cg("/onchain/networks/{network}/pools/{pool_address}/ohlcv/{timeframe}", `/onchain/networks/${NET}/pools/${top.address}/ohlcv/day`, { limit: 30 }).catch(() => null);
    const rows: number[][] = o?.body.data.attributes.ohlcv_list ?? [];
    if (o && rows.length > 1) {
      const closes = rows.map((r) => r[4]!).reverse();
      let peak = closes[0]!, dd = 0;
      for (const c of closes) { peak = Math.max(peak, c); dd = Math.min(dd, (c - peak) / peak); }
      facts.push(
        fact("change_window_pct", `Price change over ${closes.length} days`, pct(closes.at(-1)!, closes[0]!), o.src, "%"),
        fact("max_drawdown_pct", `Deepest fall from a peak in ${closes.length} days`, round(dd * 100), o.src, "%"),
      );
    }
  }
  const danger = flags.some((f) => f.level === "danger");
  return wrap("token-memo", t, {
    token: { address, name: a.name, symbol: a.symbol, decimals: a.decimals, coingeckoId: a.coingecko_coin_id ?? null, categories: i.categories ?? [], url: `https://www.geckoterminal.com/solana/tokens/${address}` },
    verdict: danger ? "danger" : flags.length >= 2 ? "caution" : flags.length ? "watch" : "clean",
    flags, facts, pools: tok.pools.slice(0, 3).map((x) => ({ ...poolBrief(x), src: tok.src })), topHolders,
  });
}

/** Who holds a token and how concentrated it is. */
export async function holders(q: { address?: string }) {
  const address = needMint(q.address);
  const t = new Trace();
  const [info, h] = await Promise.all([
    t.cg("/onchain/networks/{network}/tokens/{address}/info", `/onchain/networks/${NET}/tokens/${address}/info`),
    t.cg("/onchain/networks/{network}/tokens/{address}/top_holders", `/onchain/networks/${NET}/tokens/${address}/top_holders`),
  ]);
  const i = info.body.data.attributes, d = i.holders?.distribution_percentage ?? {};
  return wrap("holders", t, {
    token: { address, name: i.name, symbol: i.symbol },
    facts: [
      fact("holders", "Holders", num(i.holders?.count), info.src),
      fact("top10_pct", "Top 10 wallets", num(d.top_10), info.src, "%"),
      fact("rank11_20_pct", "Wallets 11 to 20", num(d["11_20"]), info.src, "%"),
      fact("rank21_40_pct", "Wallets 21 to 40", num(d["21_40"]), info.src, "%"),
      fact("rest_pct", "Everyone else", num(d.rest), info.src, "%"),
    ],
    holders: (h.body.data.attributes.holders ?? []).map((x: any) => ({ rank: x.rank, address: x.address, label: x.label ?? null, amount: num(x.amount), pct: num(x.percentage), valueUsd: round(num(x.value)), url: `https://solscan.io/account/${x.address}`, src: h.src })),
  });
}

/** Spot prices for up to 30 mints. */
export async function price(q: { addresses?: string }) {
  const list = (q.addresses ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!list.length || list.length > 30) throw new ToolError(400, "BAD_ADDRESS", "addresses takes 1 to 30 Solana mint addresses, comma separated.");
  list.forEach((m) => needMint(m, "each address"));
  const t = new Trace();
  const { body, src } = await t.cg("/onchain/simple/networks/{network}/token_price/{addresses}", `/onchain/simple/networks/${NET}/token_price/${list.join(",")}`, { include_market_cap: "true", include_24hr_vol: "true", include_24hr_price_change: "true" });
  const a = body.data.attributes;
  return wrap("price", t, {
    prices: list.map((m) => ({ address: m, priceUsd: num(a.token_prices?.[m]), marketCapUsd: round(num(a.market_cap_usd?.[m])), volume24hUsd: round(num(a.h24_volume_usd?.[m])), change24hPct: round(num(a.h24_price_change_percentage?.[m])), src })),
  });
}

/**
 * Checks a swap quote against CoinGecko's on-chain price before an agent signs it. Pass `outAmount` (the quote the agent
 * already holds, in the output token's smallest unit) or leave it out and the tool asks Jupiter for one.
 */
export async function priceGuard(q: { inputMint?: string; outputMint?: string; amount?: string; outAmount?: string; maxGapPct?: string }, ext?: { trace: Trace; quoteSrc: number }) {
  const inputMint = needMint(q.inputMint, "inputMint"), outputMint = needMint(q.outputMint, "outputMint");
  if (inputMint === outputMint) throw new ToolError(400, "BAD_PAIR", "inputMint and outputMint are the same token.");
  if (!q.amount || !/^\d{1,30}$/.test(q.amount) || /^0+$/.test(q.amount)) throw new ToolError(400, "BAD_AMOUNT", "amount is the input amount in the token's smallest unit, digits only.");
  if (q.outAmount !== undefined && !/^\d{1,30}$/.test(q.outAmount)) throw new ToolError(400, "BAD_AMOUNT", "outAmount is the quoted output in the token's smallest unit, digits only.");
  const maxGap = Math.min(50, Math.max(0.1, num(q.maxGapPct) ?? 2));
  const t = ext?.trace ?? new Trace();
  const { body, src } = await t.cg("/onchain/networks/{network}/tokens/multi/{addresses}", `/onchain/networks/${NET}/tokens/multi/${inputMint},${outputMint}`);
  const byMint = new Map<string, any>((body.data ?? []).map((x: any) => [x.attributes.address, x.attributes]));
  const tin = byMint.get(inputMint), tout = byMint.get(outputMint);
  const missing = [!tin && inputMint, !tout && outputMint].filter(Boolean);
  if (missing.length) {
    return wrap("price-guard", t, { verdict: "block", reason: `CoinGecko has no on-chain price for ${missing.join(" and ")}, so the quote cannot be checked.`, facts: [] });
  }
  const pin = num(tin.price_usd), pout = num(tout.price_usd);
  let outAmount = q.outAmount, quoteSrc: number, route: string | null = null, impact: number | null = null;
  if (outAmount === undefined) {
    const url = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${q.amount}&slippageBps=50`;
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) }).catch(() => null);
    const j: any = res?.ok ? await res.json().catch(() => null) : null;
    if (!j?.outAmount) throw new ToolError(502, "NO_QUOTE", "Jupiter returned no route for this pair and amount.");
    outAmount = String(j.outAmount);
    route = (j.routePlan ?? []).map((r: any) => r.swapInfo?.label).filter(Boolean).join(" > ") || null;
    impact = round(num(j.priceImpactPct) === null ? null : num(j.priceImpactPct)! * 100, 3);
    quoteSrc = t.cite("Jupiter", "GET /swap/v1/quote", url);
  } else quoteSrc = ext?.quoteSrc ?? t.cite("Caller", "quote passed in by the agent", "about:caller-quote");

  const inUi = Number(q.amount) / 10 ** tin.decimals, outUi = Number(outAmount) / 10 ** tout.decimals;
  const fairOut = pin !== null && pout ? (inUi * pin) / pout : null;
  const gap = fairOut ? round(((outUi - fairOut) / fairOut) * 100, 3) : null;
  const liq = Math.min(num(tin.total_reserve_in_usd) ?? 0, num(tout.total_reserve_in_usd) ?? 0);
  const sizeUsd = pin !== null ? inUi * pin : null;
  let verdict: "pass" | "flag" | "block", reason: string;
  if (gap === null) { verdict = "block"; reason = "CoinGecko has no usable price for one side, so the quote cannot be checked."; }
  else if (gap < -maxGap) { verdict = "block"; reason = `The quote pays ${Math.abs(gap)}% less than CoinGecko's on-chain price. The limit is ${maxGap}%.`; }
  else if (gap > maxGap * 5) { verdict = "flag"; reason = `The quote pays ${gap}% more than the market price. One of the two prices is stale or wrong.`; }
  else if (gap < -maxGap / 2) { verdict = "flag"; reason = `The quote is ${Math.abs(gap)}% under the market price, inside the ${maxGap}% limit but past half of it.`; }
  else if (sizeUsd !== null && liq > 0 && sizeUsd > liq * 0.05) { verdict = "flag"; reason = `The trade is ${round((sizeUsd / liq) * 100, 1)}% of the thinner side's pool liquidity.`; }
  else { verdict = "pass"; reason = `The quote is within ${maxGap}% of CoinGecko's on-chain price.`; }
  return wrap("price-guard", t, {
    verdict, reason, maxGapPct: maxGap,
    input: { mint: inputMint, symbol: tin.symbol, amount: inUi }, output: { mint: outputMint, symbol: tout.symbol, quoted: outUi, fair: fairOut === null ? null : Number(fairOut.toPrecision(8)) },
    route,
    facts: [
      fact("input_price_usd", `${tin.symbol} price`, pin, src, "USD"),
      fact("output_price_usd", `${tout.symbol} price`, pout, src, "USD"),
      fact("trade_size_usd", "Trade size", round(sizeUsd), src, "USD"),
      fact("fair_out", `Output at the market price (${tout.symbol})`, fairOut === null ? null : Number(fairOut.toPrecision(8)), src),
      fact("quoted_out", `Output the quote pays (${tout.symbol})`, outUi, quoteSrc),
      fact("gap_pct", "Quote against market", gap, quoteSrc, "%"),
      ...(impact !== null ? [fact("price_impact_pct", "Price impact reported by the route", impact, quoteSrc, "%")] : []),
      fact("thinner_liquidity_usd", "Pool liquidity of the thinner side", round(liq), src, "USD"),
    ],
  });
}

/** New Solana pools, screened: thin, mintable, freezable, honeypot and whale-heavy tokens are dropped, each with its reason. */
export async function poolScout(q: { minLiquidityUsd?: string; minAgeHours?: string; maxAgeHours?: string; maxTop10Pct?: string; minBuyers?: string; limit?: string }) {
  const minLiq = Math.max(1_000, num(q.minLiquidityUsd) ?? 20_000), maxAge = Math.round(Math.min(168, Math.max(1, num(q.maxAgeHours) ?? 24)));
  const minAge = Math.round(Math.min(maxAge - 1, Math.max(0, num(q.minAgeHours) ?? 1))), minBuyers = Math.round(Math.max(0, num(q.minBuyers) ?? 50));
  const maxTop10 = Math.min(100, Math.max(10, num(q.maxTop10Pct) ?? 60)), limit = Math.min(10, Math.max(1, num(q.limit) ?? 5));
  const t = new Trace();
  const { body, src } = await t.cg("/onchain/pools/megafilter", "/onchain/pools/megafilter", {
    networks: NET, sort: "h24_volume_usd_desc", reserve_in_usd_min: minLiq, pool_created_hour_min: minAge, pool_created_hour_max: maxAge,
    buyers_min: minBuyers || undefined, buyers_duration: minBuyers ? "24h" : undefined, include: "base_token",
  });
  const tokens = new Map<string, any>((body.included ?? []).filter((x: any) => x.type === "token").map((x: any) => [x.id, x.attributes]));
  const seen = new Set<string>();
  const fresh = (body.data ?? []).filter((p: any) => {
    const age = hoursSince(p.attributes.pool_created_at), id = p.relationships?.base_token?.data?.id as string | undefined;
    if (age === null || !id || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).slice(0, 12);
  const kept: unknown[] = [], dropped: unknown[] = [];
  await Promise.all(fresh.map(async (p: any) => {
    const a = p.attributes, id = p.relationships.base_token.data.id as string, mint = id.replace(/^solana_/, ""), tk = tokens.get(id);
    const row = {
      pool: a.address, name: a.name, token: mint, symbol: tk?.symbol ?? a.name.split(" / ")[0], ageHours: hoursSince(a.pool_created_at),
      liquidityUsd: round(num(a.reserve_in_usd)), volume24hUsd: round(num(a.volume_usd?.h24)), buyers24h: a.transactions?.h24?.buyers ?? null,
      sellers24h: a.transactions?.h24?.sellers ?? null, change1hPct: round(num(a.price_change_percentage?.h1)), fdvUsd: round(num(a.fdv_usd)),
      url: `https://www.geckoterminal.com/solana/pools/${a.address}`, src,
    };
    const info = await t.cg("/onchain/networks/{network}/tokens/{address}/info", `/onchain/networks/${NET}/tokens/${mint}/info`).catch(() => null);
    if (!info) { dropped.push({ ...row, reasons: [{ text: "No token record yet, so its authorities cannot be checked.", src }] }); return; }
    const i = info.body.data.attributes, top10 = num(i.holders?.distribution_percentage?.top_10), reasons: { text: string; src: number }[] = [];
    if (i.mint_authority === "yes") reasons.push({ text: "Mint authority is live.", src: info.src });
    if (i.freeze_authority === "yes") reasons.push({ text: "Freeze authority is live.", src: info.src });
    if (i.is_honeypot === "yes") reasons.push({ text: "Flagged as a honeypot.", src: info.src });
    if (i.mint_authority == null || i.freeze_authority == null) reasons.push({ text: "Mint and freeze authority are not reported yet, so it cannot be cleared.", src: info.src });
    const hc = num(i.holders?.count);
    if (hc !== null && hc < 100) reasons.push({ text: `Only ${hc} holders on record.`, src: info.src });
    if (top10 !== null && top10 > maxTop10) reasons.push({ text: `Top 10 wallets hold ${top10}%, over the ${maxTop10}% limit.`, src: info.src });
    const full = { ...row, holders: num(i.holders?.count), top10Pct: top10, mintAuthority: i.mint_authority ?? null, freezeAuthority: i.freeze_authority ?? null, gtScore: round(num(i.gt_score), 1), infoSrc: info.src };
    if (reasons.length) dropped.push({ ...full, reasons }); else kept.push(full);
  }));
  const byAge = (x: any, y: any) => (y.volume24hUsd ?? 0) - (x.volume24hUsd ?? 0);
  return wrap("pool-scout", t, {
    rules: { minLiquidityUsd: minLiq, minAgeHours: minAge, maxAgeHours: maxAge, minBuyers24h: minBuyers, maxTop10Pct: maxTop10, drop: ["mint authority live", "freeze authority live", "authorities unknown", "under 100 holders", "honeypot", "top 10 over the limit"] },
    screened: fresh.length, kept: (kept as any[]).sort(byAge).slice(0, limit), dropped: (dropped as any[]).sort(byAge),
  });
}

/** Why a token moved: the size of the move, whether volume and buyers back it, and the trades that carried it. */
export async function whyMoved(q: { address?: string }) {
  const address = needMint(q.address);
  const t = new Trace();
  const tok = await tokenWithPools(t, address);
  const p = tok.pools[0];
  if (!p) throw new ToolError(404, "NO_POOL", "This token has no pool on Solana that CoinGecko tracks.");
  const a = p.attributes, pool = poolBrief(p);
  const [o, tr, sol] = await Promise.all([
    t.cg("/onchain/networks/{network}/pools/{pool_address}/ohlcv/{timeframe}", `/onchain/networks/${NET}/pools/${pool.address}/ohlcv/hour`, { limit: 72 }),
    t.cg("/onchain/networks/{network}/pools/{pool_address}/trades", `/onchain/networks/${NET}/pools/${pool.address}/trades`).catch(() => null),
    address === SOL ? null : t.cg("/onchain/simple/networks/{network}/token_price/{addresses}", `/onchain/simple/networks/${NET}/token_price/${SOL}`, { include_24hr_price_change: "true" }).catch(() => null),
  ]);
  const rows: number[][] = o.body.data.attributes.ohlcv_list ?? [];
  const vols = rows.map((r) => r[5]!), last = vols[0] ?? null, prior = vols.slice(1);
  const avg = prior.length ? prior.reduce((s, v) => s + v, 0) / prior.length : null;
  const ch = a.price_change_percentage ?? {}, tx = a.transactions ?? {};
  const facts: Fact[] = [
    fact("change_1h_pct", "Price, last hour", round(num(ch.h1)), tok.src, "%"),
    fact("change_6h_pct", "Price, last 6 hours", round(num(ch.h6)), tok.src, "%"),
    fact("change_24h_pct", "Price, last 24 hours", round(num(ch.h24)), tok.src, "%"),
    fact("volume_last_hour_usd", "Volume in the latest hourly bar", round(last), o.src, "USD"),
    fact("volume_hourly_avg_usd", `Average hourly volume over the ${prior.length} bars before`, round(avg), o.src, "USD"),
    fact("volume_multiple", "Latest hour against that average", last !== null && avg ? round(last / avg, 1) : null, o.src, "x"),
    fact("buyers_24h", "Buyers, 24 hours", tx.h24?.buyers ?? null, tok.src),
    fact("sellers_24h", "Sellers, 24 hours", tx.h24?.sellers ?? null, tok.src),
    fact("buys_1h", "Buys, last hour", tx.h1?.buys ?? null, tok.src),
    fact("sells_1h", "Sells, last hour", tx.h1?.sells ?? null, tok.src),
    fact("liquidity_usd", `Liquidity in ${pool.name}`, pool.liquidityUsd, tok.src, "USD"),
  ];
  const drivers: { text: string; src: number }[] = [];
  const mult = last !== null && avg ? last / avg : null;
  if (mult !== null && mult >= 3) drivers.push({ text: `Volume in the latest hour is ${round(mult, 1)} times the recent hourly average.`, src: o.src });
  const b = tx.h24?.buyers, s = tx.h24?.sellers;
  if (b && s && (b / s >= 1.5 || s / b >= 1.5)) drivers.push({ text: b > s ? `${b} wallets bought against ${s} that sold in 24 hours.` : `${s} wallets sold against ${b} that bought in 24 hours.`, src: tok.src });
  if (pool.ageHours !== null && pool.ageHours < 48) drivers.push({ text: `Its deepest pool opened ${pool.ageHours} hours ago: this is launch price discovery.`, src: tok.src });
  if (pool.liquidityUsd !== null && pool.liquidityUsd < 50_000) drivers.push({ text: `Liquidity is $${Math.round(pool.liquidityUsd).toLocaleString("en-US")}, so small trades move the price.`, src: tok.src });
  if (sol) {
    const sc = round(num(sol.body.data.attributes.h24_price_change_percentage?.[SOL]));
    facts.push(fact("sol_change_24h_pct", "SOL, last 24 hours", sc, sol.src, "%"));
    const own = num(ch.h24);
    if (sc !== null && own !== null && Math.abs(sc) >= 3 && Math.sign(sc) === Math.sign(own) && Math.abs(own) <= Math.abs(sc) * 2) drivers.push({ text: `SOL itself moved ${sc}% in 24 hours, and this token moved with it.`, src: sol.src });
  }
  let bigTrades: unknown[] = [];
  if (tr) {
    const all = (tr.body.data ?? []).map((x: any) => x.attributes);
    bigTrades = all.map((x: any) => ({ kind: x.kind, usd: round(num(x.volume_in_usd)), at: x.block_timestamp, wallet: x.tx_from_address, tx: x.tx_hash, url: `https://solscan.io/tx/${x.tx_hash}`, src: tr.src }))
      .sort((x: any, y: any) => (y.usd ?? 0) - (x.usd ?? 0)).slice(0, 5);
    const total = all.reduce((sum: number, x: any) => sum + (num(x.volume_in_usd) ?? 0), 0), big: any = bigTrades[0];
    if (big?.usd && total > 0 && big.usd / total >= 0.25 && all.length >= 10) drivers.push({ text: `One ${big.kind} of $${Math.round(big.usd).toLocaleString("en-US")} is ${round((big.usd / total) * 100, 0)}% of the last ${all.length} trades' volume.`, src: tr.src });
  }
  return wrap("why-moved", t, {
    token: { address, name: tok.a.name, symbol: tok.a.symbol, priceUsd: num(tok.a.price_usd) }, pool: { ...pool, src: tok.src }, facts,
    drivers: drivers.length ? drivers : [{ text: "Nothing in price, volume, traders or pool age stands out: the data shows no clear cause.", src: tok.src }],
    bigTrades,
  });
}

const MAJORS = new Set([SOL, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
const clampInt = (v: unknown, def: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, num(v) ?? def)));
const mintOf = (p: any) => String(p.relationships?.base_token?.data?.id ?? "").replace(/^solana_/, "");

function boardRow(p: any, tokens: Map<string, any>, src: number) {
  const a = p.attributes, tk = tokens.get(p.relationships?.base_token?.data?.id), tx = a.transactions?.h24 ?? {};
  return {
    name: a.name, symbol: tk?.symbol ?? String(a.name).split(" / ")[0], token: mintOf(p), pool: a.address, priceUsd: num(a.base_token_price_usd),
    change1hPct: round(num(a.price_change_percentage?.h1)), change24hPct: round(num(a.price_change_percentage?.h24)), volume24hUsd: round(num(a.volume_usd?.h24)),
    liquidityUsd: round(num(a.reserve_in_usd)), fdvUsd: round(num(a.fdv_usd)), buyers24h: tx.buyers ?? null, sellers24h: tx.sellers ?? null,
    ageHours: hoursSince(a.pool_created_at), url: `https://www.geckoterminal.com/solana/pools/${a.address}`, src,
  };
}
const tokenMap = (body: any) => new Map<string, any>((body.included ?? []).filter((x: any) => x.type === "token").map((x: any) => [x.id, x.attributes]));

/** What is trending on Solana right now. */
export async function trending(q: { duration?: string; limit?: string }) {
  const duration = ["5m", "1h", "6h", "24h"].includes(q.duration ?? "") ? q.duration! : "1h", limit = clampInt(q.limit, 10, 1, 20);
  const t = new Trace();
  const { body, src } = await t.cg("/onchain/networks/{network}/trending_pools", `/onchain/networks/${NET}/trending_pools`, { duration, include: "base_token" });
  const tokens = tokenMap(body), seen = new Set<string>();
  const rows = (body.data ?? []).filter((p: any) => { const m = mintOf(p); if (!m || MAJORS.has(m) || seen.has(m)) return false; seen.add(m); return true; }).slice(0, limit).map((p: any, i: number) => ({ rank: i + 1, ...boardRow(p, tokens, src) }));
  return wrap("trending", t, { duration, rows });
}

/** The 24 hour board with the noise taken out: thin pools, pools with few traders, and volume carried by a handful of wallets. */
export async function board(q: { minLiquidityUsd?: string; minBuyers?: string; maxAgeHours?: string; limit?: string }) {
  const minLiq = Math.max(5_000, num(q.minLiquidityUsd) ?? 50_000), minBuyers = clampInt(q.minBuyers, 200, 0, 100_000), limit = clampInt(q.limit, 10, 1, 20);
  const maxAge = q.maxAgeHours ? clampInt(q.maxAgeHours, 72, 1, 8760) : undefined;
  const t = new Trace();
  const { body, src } = await t.cg("/onchain/pools/megafilter", "/onchain/pools/megafilter", { networks: NET, sort: "h24_volume_usd_desc", reserve_in_usd_min: minLiq, buyers_min: minBuyers || undefined, buyers_duration: minBuyers ? "24h" : undefined, pool_created_hour_max: maxAge, include: "base_token" });
  const tokens = tokenMap(body), seen = new Set<string>(), rows: any[] = [], removed: any[] = [];
  for (const p of body.data ?? []) {
    const m = mintOf(p);
    if (!m || MAJORS.has(m) || seen.has(m)) continue;
    seen.add(m);
    const r = boardRow(p, tokens, src), traders = (r.buyers24h ?? 0) + (r.sellers24h ?? 0), per = traders && r.volume24hUsd ? Math.round(r.volume24hUsd / traders) : null;
    const turn = r.volume24hUsd && r.liquidityUsd ? round(r.volume24hUsd / r.liquidityUsd, 1) : null;
    const why: string[] = [];
    if (per !== null && per > 25_000) why.push(`$${per.toLocaleString("en-US")} of volume per trader: a few wallets carry it.`);
    if (turn !== null && turn > 200) why.push(`Volume is ${turn} times the pool's liquidity in a day.`);
    const full = { ...r, volumePerTraderUsd: per, turnover: turn };
    if (why.length) removed.push({ ...full, reasons: why.map((text) => ({ text, src })) }); else rows.push(full);
  }
  return wrap("board", t, { rules: { minLiquidityUsd: minLiq, minBuyers24h: minBuyers, maxAgeHours: maxAge ?? null, removed: ["over $25,000 of volume per trader", "volume over 200 times liquidity"] }, rows: rows.slice(0, limit).map((r, i) => ({ rank: i + 1, ...r })), removed });
}

const FRAMES: Record<string, [string, number]> = { "1m": ["minute", 1], "5m": ["minute", 5], "15m": ["minute", 15], "1h": ["hour", 1], "4h": ["hour", 4], "12h": ["hour", 12], "1d": ["day", 1] };

/** Candles of a token's deepest pool. */
export async function candles(q: { address?: string; timeframe?: string; limit?: string }) {
  const address = needMint(q.address), tf = FRAMES[q.timeframe ?? ""] ? q.timeframe! : "1h", limit = clampInt(q.limit, 48, 2, 300);
  const t = new Trace(), tok = await tokenWithPools(t, address), p = tok.pools[0];
  if (!p) throw new ToolError(404, "NO_POOL", "This token has no pool on Solana that CoinGecko tracks.");
  const pool = poolBrief(p), [unit, aggregate] = FRAMES[tf]!;
  const o = await t.cg("/onchain/networks/{network}/pools/{pool_address}/ohlcv/{timeframe}", `/onchain/networks/${NET}/pools/${pool.address}/ohlcv/${unit}`, { aggregate, limit });
  const list = ((o.body.data.attributes.ohlcv_list ?? []) as number[][]).map((r) => ({ t: new Date(r[0]! * 1000).toISOString(), o: r[1]!, h: r[2]!, l: r[3]!, c: r[4]!, v: round(r[5]!) })).reverse();
  if (!list.length) throw new ToolError(404, "NO_CANDLES", "No candles for this pool and timeframe.");
  const hi = list.reduce((a, b) => (b.h > a.h ? b : a)), lo = list.reduce((a, b) => (b.l < a.l ? b : a));
  return wrap("candles", t, {
    token: { address, name: tok.a.name, symbol: tok.a.symbol }, pool: { ...pool, src: tok.src }, timeframe: tf,
    facts: [
      fact("candles", `Candles (${tf})`, list.length, o.src), fact("from", "From", list[0]!.t, o.src), fact("to", "To", list.at(-1)!.t, o.src),
      fact("open", "Open of the first candle", list[0]!.o, o.src, "USD"), fact("close", "Close of the last candle", list.at(-1)!.c, o.src, "USD"),
      fact("change_pct", "Change over the window", pct(list.at(-1)!.c, list[0]!.o), o.src, "%"),
      fact("high", `High (${hi.t})`, hi.h, o.src, "USD"), fact("low", `Low (${lo.t})`, lo.l, o.src, "USD"),
      fact("volume_usd", "Volume over the window", round(list.reduce((s, c) => s + (c.v ?? 0), 0)), o.src, "USD"),
    ],
    candles: list, candlesSrc: o.src,
  });
}

async function poolTrades(t: Trace, pool: string) {
  const { body, src } = await t.cg("/onchain/networks/{network}/pools/{pool_address}/trades", `/onchain/networks/${NET}/pools/${pool}/trades`);
  return { src, list: ((body.data ?? []) as any[]).map((x) => x.attributes).map((x) => ({ kind: x.kind as "buy" | "sell", usd: num(x.volume_in_usd) ?? 0, at: x.block_timestamp as string, wallet: x.tx_from_address as string, tx: x.tx_hash as string })) };
}

/** The latest trades of a token's deepest pool. */
export async function trades(q: { address?: string; minUsd?: string; limit?: string }) {
  const address = needMint(q.address), minUsd = Math.max(0, num(q.minUsd) ?? 0), limit = clampInt(q.limit, 20, 1, 100);
  const t = new Trace(), tok = await tokenWithPools(t, address), p = tok.pools[0];
  if (!p) throw new ToolError(404, "NO_POOL", "This token has no pool on Solana that CoinGecko tracks.");
  const pool = poolBrief(p), tr = await poolTrades(t, pool.address);
  const rows = tr.list.filter((x) => x.usd >= minUsd).slice(0, limit).map((x) => ({ ...x, usd: round(x.usd), url: `https://solscan.io/tx/${x.tx}`, src: tr.src }));
  const buys = tr.list.filter((x) => x.kind === "buy"), sells = tr.list.filter((x) => x.kind === "sell"), sum = (l: typeof tr.list) => round(l.reduce((s, x) => s + x.usd, 0));
  return wrap("trades", t, {
    token: { address, name: tok.a.name, symbol: tok.a.symbol }, pool: { ...pool, src: tok.src },
    facts: [
      fact("trades_read", "Trades read", tr.list.length, tr.src), fact("from", "Oldest of them", tr.list.at(-1)?.at ?? null, tr.src), fact("to", "Newest", tr.list[0]?.at ?? null, tr.src),
      fact("buys", "Buys", buys.length, tr.src), fact("buy_volume_usd", "Buy volume", sum(buys), tr.src, "USD"),
      fact("sells", "Sells", sells.length, tr.src), fact("sell_volume_usd", "Sell volume", sum(sells), tr.src, "USD"),
    ],
    trades: rows,
  });
}

/** Who is buying and who is selling, wallet by wallet, across the latest trades of a token's deepest pool. */
export async function flow(q: { address?: string }) {
  const address = needMint(q.address);
  const t = new Trace(), tok = await tokenWithPools(t, address), p = tok.pools[0];
  if (!p) throw new ToolError(404, "NO_POOL", "This token has no pool on Solana that CoinGecko tracks.");
  const pool = poolBrief(p), tr = await poolTrades(t, pool.address);
  const by = new Map<string, { wallet: string; boughtUsd: number; soldUsd: number; trades: number }>();
  for (const x of tr.list) {
    const w = by.get(x.wallet) ?? { wallet: x.wallet, boughtUsd: 0, soldUsd: 0, trades: 0 };
    if (x.kind === "buy") w.boughtUsd += x.usd; else w.soldUsd += x.usd;
    w.trades++;
    by.set(x.wallet, w);
  }
  const all = [...by.values()].map((w) => ({ wallet: w.wallet, boughtUsd: round(w.boughtUsd)!, soldUsd: round(w.soldUsd)!, netUsd: round(w.boughtUsd - w.soldUsd)!, trades: w.trades, url: `https://solscan.io/account/${w.wallet}`, src: tr.src }));
  const bought = all.reduce((s, w) => s + w.boughtUsd, 0), sold = all.reduce((s, w) => s + w.soldUsd, 0);
  const topBuy = [...all].sort((a, b) => b.netUsd - a.netUsd).filter((w) => w.netUsd > 0).slice(0, 5), topSell = [...all].sort((a, b) => a.netUsd - b.netUsd).filter((w) => w.netUsd < 0).slice(0, 5);
  return wrap("flow", t, {
    token: { address, name: tok.a.name, symbol: tok.a.symbol }, pool: { ...pool, src: tok.src },
    facts: [
      fact("trades_read", "Trades read", tr.list.length, tr.src), fact("from", "Oldest of them", tr.list.at(-1)?.at ?? null, tr.src), fact("to", "Newest", tr.list[0]?.at ?? null, tr.src),
      fact("wallets", "Wallets trading", all.length, tr.src), fact("bought_usd", "Bought", round(bought), tr.src, "USD"), fact("sold_usd", "Sold", round(sold), tr.src, "USD"),
      fact("net_usd", "Net (bought minus sold)", round(bought - sold), tr.src, "USD"),
      fact("top_buyer_share_pct", "Largest net buyer's share of buying", topBuy[0] && bought ? round((topBuy[0].boughtUsd / bought) * 100, 1) : null, tr.src, "%"),
    ],
    netBuyers: topBuy, netSellers: topSell,
  });
}

/** One token by the numbers, window by window: price change, buys and sells, buyers and sellers, volume. */
export async function tokenStats(q: { address?: string }) {
  const address = needMint(q.address);
  const t = new Trace(), tok = await tokenWithPools(t, address), p = tok.pools[0];
  if (!p) throw new ToolError(404, "NO_POOL", "This token has no pool on Solana that CoinGecko tracks.");
  const a = p.attributes, pool = poolBrief(p);
  const windows = ["m5", "m15", "m30", "h1", "h6", "h24"].map((w) => ({
    window: w.replace(/^m(\d+)$/, "$1 min").replace(/^h(\d+)$/, "$1 h"), changePct: round(num(a.price_change_percentage?.[w])), volumeUsd: round(num(a.volume_usd?.[w])),
    buys: a.transactions?.[w]?.buys ?? null, sells: a.transactions?.[w]?.sells ?? null, buyers: a.transactions?.[w]?.buyers ?? null, sellers: a.transactions?.[w]?.sellers ?? null, src: tok.src,
  }));
  return wrap("token-stats", t, {
    token: { address, name: tok.a.name, symbol: tok.a.symbol }, pool: { ...pool, src: tok.src },
    facts: [
      fact("price_usd", "Price", num(tok.a.price_usd), tok.src, "USD"), fact("market_cap_usd", "Market cap", round(num(tok.a.market_cap_usd)), tok.src, "USD"),
      fact("fdv_usd", "Fully diluted value", round(num(tok.a.fdv_usd)), tok.src, "USD"), fact("volume_24h_usd", "24h volume, all pools", round(num(tok.a.volume_usd?.h24)), tok.src, "USD"),
      fact("liquidity_usd", "Liquidity, all pools", round(num(tok.a.total_reserve_in_usd)), tok.src, "USD"),
    ],
    windows, windowsNote: `Windows are for the deepest pool, ${pool.name}.`,
  });
}

/** Where a token's liquidity sits: every pool, its share, its age, and how much of the deepest ones is locked. */
export async function liquidity(q: { address?: string }) {
  const address = needMint(q.address);
  const t = new Trace();
  const { body, src } = await t.cg("/onchain/networks/{network}/tokens/{address}/pools", `/onchain/networks/${NET}/tokens/${address}/pools`);
  const list = ((body.data ?? []) as any[]).map(poolBrief).sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
  if (!list.length) throw new ToolError(404, "NO_POOL", "This token has no pool on Solana that CoinGecko tracks.");
  const total = list.reduce((s, p) => s + (p.liquidityUsd ?? 0), 0);
  const deep = await Promise.all(list.slice(0, 3).map((p) => t.cg("/onchain/networks/{network}/pools/{address}", `/onchain/networks/${NET}/pools/${p.address}`).catch(() => null)));
  const pools = list.slice(0, 15).map((p, i) => {
    const d = deep[i]?.body.data.attributes;
    return { ...p, sharePct: total ? round(((p.liquidityUsd ?? 0) / total) * 100, 1) : null, lockedPct: d ? round(num(d.locked_liquidity_percentage), 1) : null, feePct: d ? num(d.pool_fee_percentage) : null, src, detailSrc: deep[i]?.src ?? null };
  });
  const newest = [...list].sort((a, b) => (a.ageHours ?? 1e9) - (b.ageHours ?? 1e9))[0]!;
  return wrap("liquidity", t, {
    token: { address },
    facts: [
      fact("pools", "Pools on the first page", list.length, src), fact("liquidity_usd", "Liquidity across them", round(total), src, "USD"),
      fact("top_pool_share_pct", `Share in the deepest pool (${pools[0]!.name} on ${pools[0]!.dex})`, pools[0]!.sharePct, src, "%"),
      fact("top_pool_locked_pct", "Locked liquidity in the deepest pool", pools[0]!.lockedPct, pools[0]!.detailSrc ?? src, "%"),
      fact("newest_pool_age_hours", `Age of the newest pool (${newest.name} on ${newest.dex})`, newest.ageHours, src, "hours"),
    ],
    pools,
  });
}

/** How a token's holder count changed. */
export async function holderTrend(q: { address?: string; days?: string }) {
  const address = needMint(q.address), days = ["7", "30", "max"].includes(q.days ?? "") ? q.days! : "7";
  const t = new Trace();
  const { body, src } = await t.cg("/onchain/networks/{network}/tokens/{address}/holders_chart", `/onchain/networks/${NET}/tokens/${address}/holders_chart`, { days });
  const list = (body.data.attributes.token_holders_list ?? []) as [string, number][];
  if (list.length < 2) throw new ToolError(404, "NO_HISTORY", "CoinGecko has no holder history for this token.");
  const first = list[0]!, last = list.at(-1)!, step = Math.max(1, Math.floor(list.length / 24));
  const peak = list.reduce((a, b) => (b[1] > a[1] ? b : a)), low = list.reduce((a, b) => (b[1] < a[1] ? b : a));
  return wrap("holder-trend", t, {
    token: { address }, days,
    facts: [
      fact("holders_now", `Holders (${last[0]})`, last[1], src), fact("holders_then", `Holders (${first[0]})`, first[1], src),
      fact("change", "Change", last[1] - first[1], src), fact("change_pct", "Change", pct(last[1], first[1]), src, "%"),
      fact("peak", `Most in the window (${peak[0]})`, peak[1], src), fact("low", `Fewest in the window (${low[0]})`, low[1], src),
    ],
    series: list.filter((_, i) => i % step === 0 || i === list.length - 1).map(([at, holders]) => ({ at, holders, src })),
  });
}

async function rpc(method: string, params: unknown[]) {
  try { return await solRpc<any>(method, params); } catch { throw new ToolError(502, "RPC", "The Solana RPC did not answer. Try again in a moment."); }
}

/** What a wallet holds, valued at CoinGecko's on-chain prices. Balances come from Solana itself. */
export async function walletXray(q: { wallet?: string }) {
  const wallet = needMint(q.wallet, "wallet");
  const t = new Trace();
  const rpcSrc = t.cite("Solana RPC", "getBalance, getTokenAccountsByOwner", `https://solscan.io/account/${wallet}`);
  const [lamports, spl, spl22] = await Promise.all([
    rpc("getBalance", [wallet]),
    rpc("getTokenAccountsByOwner", [wallet, { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }, { encoding: "jsonParsed" }]),
    rpc("getTokenAccountsByOwner", [wallet, { programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }, { encoding: "jsonParsed" }]).catch(() => ({ value: [] })),
  ]);
  const amounts = new Map<string, number>([[SOL, lamports.value / 1e9]]);
  for (const acc of [...spl.value, ...spl22.value]) {
    const i = acc.account.data.parsed.info, ui = Number(i.tokenAmount.uiAmountString);
    if (ui > 0 && i.tokenAmount.decimals > 0) amounts.set(i.mint, (amounts.get(i.mint) ?? 0) + ui);
  }
  const mints = [...amounts.keys()], checked = mints.slice(0, 90), holdings: any[] = [];
  for (let i = 0; i < checked.length; i += 30) {
    const chunk = checked.slice(i, i + 30);
    const r = await t.cg("/onchain/networks/{network}/tokens/multi/{addresses}", `/onchain/networks/${NET}/tokens/multi/${chunk.join(",")}`).catch(() => null);
    const by = new Map<string, any>(((r?.body.data ?? []) as any[]).map((x) => [x.attributes.address, x.attributes]));
    for (const m of chunk) {
      const a = by.get(m), price = a ? num(a.price_usd) : null, amount = amounts.get(m)!;
      holdings.push({ token: m, symbol: a?.symbol ?? null, name: a?.name ?? null, amount, priceUsd: price, valueUsd: price === null ? null : round(amount * price), liquidityUsd: a ? round(num(a.total_reserve_in_usd)) : null, amountSrc: rpcSrc, src: r?.src ?? rpcSrc });
    }
  }
  holdings.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));
  const priced = holdings.filter((h) => h.valueUsd !== null), total = priced.reduce((s, h) => s + h.valueUsd, 0), top = priced[0];
  const cgSrc = priced[0]?.src ?? rpcSrc;
  return wrap("wallet-xray", t, {
    wallet, url: `https://solscan.io/account/${wallet}`,
    facts: [
      fact("tokens_held", "Tokens held, SOL included", mints.length, rpcSrc), fact("tokens_priced", "Of them, priced by CoinGecko", priced.length, cgSrc),
      fact("value_usd", "Value of the priced holdings", round(total), cgSrc, "USD"), fact("sol", "SOL", round(amounts.get(SOL)!, 4), rpcSrc),
      fact("largest_share_pct", `Largest holding${top ? ` (${top.symbol})` : ""} as a share of value`, top && total ? round((top.valueUsd / total) * 100, 1) : null, cgSrc, "%"),
      ...(mints.length > checked.length ? [fact("not_checked", "Tokens past the first 90, not priced", mints.length - checked.length, rpcSrc)] : []),
    ],
    holdings: priced.slice(0, 25), unpriced: holdings.filter((h) => h.valueUsd === null).length,
  });
}

/** A swap, checked then built: quote from Jupiter, Price Guard on it, and only if it is not blocked, the unsigned transaction. */
export async function swapPlan(q: { inputMint?: string; outputMint?: string; amount?: string; wallet?: string; slippageBps?: string; maxGapPct?: string }) {
  const inputMint = needMint(q.inputMint, "inputMint"), outputMint = needMint(q.outputMint, "outputMint"), wallet = needMint(q.wallet, "wallet");
  if (!q.amount || !/^\d{1,30}$/.test(q.amount) || /^0+$/.test(q.amount)) throw new ToolError(400, "BAD_AMOUNT", "amount is the input amount in the token's smallest unit, digits only.");
  const slippageBps = clampInt(q.slippageBps, 50, 1, 1000);
  const t = new Trace();
  const url = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${q.amount}&slippageBps=${slippageBps}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(12_000) }).catch(() => null);
  const quote: any = res?.ok ? await res.json().catch(() => null) : null;
  if (!quote?.outAmount) throw new ToolError(502, "NO_QUOTE", "Jupiter returned no route for this pair and amount.");
  const quoteSrc = t.cite("Jupiter", "GET /swap/v1/quote", url);
  const guard: any = await priceGuard({ inputMint, outputMint, amount: q.amount, outAmount: String(quote.outAmount), maxGapPct: q.maxGapPct }, { trace: t, quoteSrc });
  const route = (quote.routePlan ?? []).map((r: any) => r.swapInfo?.label).filter(Boolean).join(" > ") || null;
  const outDec = guard.output && guard.output.quoted ? Math.round(Math.log10(Number(quote.outAmount) / guard.output.quoted)) : null;
  const plan = {
    wallet, slippageBps, route, minimumReceived: outDec === null ? null : Number(quote.otherAmountThreshold) / 10 ** outDec, minimumReceivedRaw: String(quote.otherAmountThreshold),
    guard: { verdict: guard.verdict, reason: guard.reason, maxGapPct: guard.maxGapPct }, input: guard.input ?? null, output: guard.output ?? null, facts: guard.facts,
  };
  if (guard.verdict === "block") return wrap("swap", t, { ...plan, transaction: null, note: "Price Guard blocked this quote, so no transaction was built." });
  const sw = await fetch("https://lite-api.jup.ag/swap/v1/swap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: quote, userPublicKey: wallet, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true }), signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const built: any = sw?.ok ? await sw.json().catch(() => null) : null;
  if (!built?.swapTransaction) throw new ToolError(502, "NO_TRANSACTION", "Jupiter did not build the transaction. The wallet may not hold the input token.");
  t.cite("Jupiter", "POST /swap/v1/swap", "https://lite-api.jup.ag/swap/v1/swap");
  return wrap("swap", t, { ...plan, transaction: built.swapTransaction, lastValidBlockHeight: built.lastValidBlockHeight ?? null, note: "Unsigned. The wallet's owner signs and sends it. Nothing here holds a key." });
}

/** Two to six tokens side by side. */
export async function compare(q: { addresses?: string }) {
  const list = [...new Set((q.addresses ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
  if (list.length < 2 || list.length > 6) throw new ToolError(400, "BAD_ADDRESS", "addresses takes 2 to 6 Solana mint addresses, comma separated.");
  list.forEach((m) => needMint(m, "each address"));
  const t = new Trace();
  const { body, src } = await t.cg("/onchain/networks/{network}/tokens/multi/{addresses}", `/onchain/networks/${NET}/tokens/multi/${list.join(",")}`);
  const by = new Map<string, any>(((body.data ?? []) as any[]).map((x) => [x.attributes.address, x.attributes]));
  const rows = list.map((m) => {
    const a = by.get(m);
    if (!a) return { token: m, symbol: null, name: null, priceUsd: null, marketCapUsd: null, fdvUsd: null, liquidityUsd: null, volume24hUsd: null, liquidityToFdvPct: null, turnoverPct: null, src };
    const fdv = num(a.fdv_usd), liq = num(a.total_reserve_in_usd), vol = num(a.volume_usd?.h24);
    return { token: m, symbol: a.symbol as string, name: a.name as string, priceUsd: num(a.price_usd), marketCapUsd: round(num(a.market_cap_usd)), fdvUsd: round(fdv), liquidityUsd: round(liq), volume24hUsd: round(vol), liquidityToFdvPct: liq !== null && fdv ? round((liq / fdv) * 100) : null, turnoverPct: vol !== null && liq ? round((vol / liq) * 100, 1) : null, src };
  });
  const known = rows.filter((r) => r.symbol), best = (k: "liquidityUsd" | "volume24hUsd" | "liquidityToFdvPct") => [...known].sort((x, y) => (y[k] ?? -1) - (x[k] ?? -1))[0];
  return wrap("compare", t, {
    facts: known.length ? [
      fact("deepest", "Deepest liquidity", `${best("liquidityUsd")!.symbol} ($${Math.round(best("liquidityUsd")!.liquidityUsd ?? 0).toLocaleString("en-US")})`, src),
      fact("busiest", "Most 24h volume", `${best("volume24hUsd")!.symbol} ($${Math.round(best("volume24hUsd")!.volume24hUsd ?? 0).toLocaleString("en-US")})`, src),
      fact("best_backed", "Most liquidity per dollar of FDV", `${best("liquidityToFdvPct")!.symbol} (${best("liquidityToFdvPct")!.liquidityToFdvPct}%)`, src),
      fact("not_found", "Not found on CoinGecko", rows.length - known.length, src),
    ] : [],
    compare: rows,
  });
}

/** Where a token trades: its volume and liquidity venue by venue. */
export async function venues(q: { address?: string }) {
  const address = needMint(q.address);
  const t = new Trace();
  const { body, src } = await t.cg("/onchain/networks/{network}/tokens/{address}/pools", `/onchain/networks/${NET}/tokens/${address}/pools`, { include: "dex", sort: "h24_volume_usd_desc" });
  const names = new Map<string, string>(((body.included ?? []) as any[]).filter((x) => x.type === "dex").map((x) => [x.id, x.attributes.name]));
  const pools = ((body.data ?? []) as any[]).map(poolBrief);
  if (!pools.length) throw new ToolError(404, "NO_POOL", "This token has no pool on Solana that CoinGecko tracks.");
  const by = new Map<string, { venue: string; pools: number; volume24hUsd: number; liquidityUsd: number }>();
  for (const p of pools) {
    const v = by.get(p.dex) ?? { venue: names.get(p.dex) ?? p.dex, pools: 0, volume24hUsd: 0, liquidityUsd: 0 };
    v.pools++; v.volume24hUsd += p.volume24hUsd ?? 0; v.liquidityUsd += p.liquidityUsd ?? 0;
    by.set(p.dex, v);
  }
  const vol = pools.reduce((s, p) => s + (p.volume24hUsd ?? 0), 0), liq = pools.reduce((s, p) => s + (p.liquidityUsd ?? 0), 0);
  const rows = [...by.values()].sort((a, b) => b.volume24hUsd - a.volume24hUsd).map((v) => ({ venue: v.venue, pools: v.pools, volume24hUsd: round(v.volume24hUsd), volumeSharePct: vol ? round((v.volume24hUsd / vol) * 100, 1) : null, liquidityUsd: round(v.liquidityUsd), liquiditySharePct: liq ? round((v.liquidityUsd / liq) * 100, 1) : null, src }));
  return wrap("venues", t, {
    token: { address },
    facts: [
      fact("pools", "Pools read (the 20 busiest)", pools.length, src), fact("venues", "Venues", rows.length, src),
      fact("volume_24h_usd", "24h volume across them", round(vol), src, "USD"), fact("liquidity_usd", "Liquidity across them", round(liq), src, "USD"),
      fact("top_venue_share_pct", `Share of volume on ${rows[0]!.venue}`, rows[0]!.volumeSharePct, src, "%"),
    ],
    venues: rows, pools: pools.slice(0, 5).map((p) => ({ ...p, dex: names.get(p.dex) ?? p.dex, src })),
  });
}

/** Solana's market right now: SOL, the busiest pools, the venues carrying the volume, and what is trending. */
export async function pulse(_q: Record<string, string>) {
  const t = new Trace();
  const [sol, top, trend] = await Promise.all([
    t.cg("/onchain/simple/networks/{network}/token_price/{addresses}", `/onchain/simple/networks/${NET}/token_price/${SOL}`, { include_24hr_price_change: "true", include_24hr_vol: "true" }),
    // Pools under 50,000 USD of liquidity are left out: on Solana the raw volume board is mostly wash trading in empty pools.
    t.cg("/onchain/pools/megafilter", "/onchain/pools/megafilter", { networks: NET, sort: "h24_volume_usd_desc", reserve_in_usd_min: 50_000, buyers_min: 200, buyers_duration: "24h", include: "dex,base_token" }),
    t.cg("/onchain/networks/{network}/trending_pools", `/onchain/networks/${NET}/trending_pools`, { duration: "24h", include: "base_token" }),
  ]);
  const sa = sol.body.data.attributes, names = new Map<string, string>(((top.body.included ?? []) as any[]).filter((x) => x.type === "dex").map((x) => [x.id, x.attributes.name]));
  const tokens = tokenMap(top.body);
  // The same test Clean Board uses: volume a handful of wallets carry is not the market.
  const pools = ((top.body.data ?? []) as any[]).filter((p) => {
    const tx = p.attributes.transactions?.h24 ?? {}, traders = (tx.buyers ?? 0) + (tx.sellers ?? 0), v = num(p.attributes.volume_usd?.h24) ?? 0, l = num(p.attributes.reserve_in_usd) ?? 0;
    return traders > 0 && v / traders <= 25_000 && (l === 0 || v / l <= 200);
  });
  const by = new Map<string, number>();
  let total = 0;
  for (const p of pools) { const v = num(p.attributes.volume_usd?.h24) ?? 0, d = names.get(p.relationships?.dex?.data?.id) ?? p.relationships?.dex?.data?.id ?? "unknown"; by.set(d, (by.get(d) ?? 0) + v); total += v; }
  const venueRows = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([venue, v]) => ({ venue, volume24hUsd: round(v), volumeSharePct: total ? round((v / total) * 100, 1) : null, src: top.src }));
  const seen = new Set<string>(), tt = tokenMap(trend.body);
  const trending = ((trend.body.data ?? []) as any[]).filter((p) => { const m = mintOf(p); if (!m || MAJORS.has(m) || seen.has(m)) return false; seen.add(m); return true; }).slice(0, 5).map((p, i) => ({ rank: i + 1, ...boardRow(p, tt, trend.src) }));
  const movers = pools.filter((p) => !MAJORS.has(mintOf(p))).slice(0, 5).map((p, i) => ({ rank: i + 1, ...boardRow(p, tokens, top.src) }));
  const up = pools.filter((p) => (num(p.attributes.price_change_percentage?.h24) ?? 0) > 0).length;
  return wrap("pulse", t, {
    facts: [
      fact("sol_price_usd", "SOL", num(sa.token_prices?.[SOL]), sol.src, "USD"), fact("sol_change_24h_pct", "SOL, 24 hours", round(num(sa.h24_price_change_percentage?.[SOL])), sol.src, "%"),
      fact("top_pools_volume_usd", `24h volume of the ${pools.length} busiest pools after wash trading is removed`, round(total), top.src, "USD"),
      fact("top_pools_up", `Of those ${pools.length} pools, up on the day`, up, top.src),
      fact("top_venue", "Venue carrying the most of it", venueRows[0] ? `${venueRows[0].venue} (${venueRows[0].volumeSharePct}%)` : null, top.src),
    ],
    venues: venueRows, busiest: movers, trending,
  });
}
