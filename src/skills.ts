// Skills = playbooks: a keyword router picks at most one per question before the first model call; the model then sees that
// playbook, its tools, a small always-on core and `more_tools`. The router and the perps / markets / news / liquidity
// playbooks come from the Ask harness; the token, market, wallet, swap and how-to playbooks are Receipts' own and read
// CoinGecko (the gecko_* tools) first. Tools a playbook names that this app does not have are listed back to the model.
import { MORE_TOOLS, MORE_TOOLS_DEF, pickSkill as route, SKILL_MAX_CALLS, SKILLS, type Skill, type SkillId } from "./chord/services/ask/skills";
import { BOT_PLAYBOOK, LP_PLAYBOOK } from "./botTools";
import { scrubBrand } from "./chord/adapter";

export { MORE_TOOLS, MORE_TOOLS_DEF };
export type Playbook = { id: SkillId | "plain_news" | "bots"; title: string; tools: string[]; playbook: string; maxRounds: number; maxCalls: number; heavy?: boolean };

/** Always offered: the cheap reads (prices by mint, token stats), Solana chain reads, the swap quote, name lookup, memory. */
export const CORE = [...new Set(["calc", "gecko_price", "gecko_token_stats", "cg_coin", "dex_search", "sol_token", "sol_wallet", "swap_quote", "token_safety", "web_read", "web_search", "image_read", "ask_user", "remember", "forget", "alert_create", "journal_open", "more_tools"])];
export const GENERAL_MAX_CALLS = 12;

const THIS_APP = `This app: a few asks are free, then each ask is paid in USDC on Solana and checked on-chain; agents pay per call with X-Payment. The Trade tab prices Solana swaps through Jupiter and the person signs in their own wallet. Developers get API keys at /developer.`;

const SOL = "So11111111111111111111111111111111111111112";
const RESOLVE = `Resolving the asset: a Solana address (base58, 32 to 44 letters and digits, case matters, often ending in "pump") is a mint or a wallet. A ticker or name only: dex_search (or sol_tokens) finds the mint; say when several tokens share the name and pick the deepest. SOL itself is the mint ${SOL}.`;

// Receipts' own playbooks. Each says which gecko_* tool answers which question, what to put in one round, and the answer's shape.
const TOKEN_PLAYBOOK = `PLAYBOOK — one Solana token, or two. CoinGecko first (gecko_* tools), every figure from a tool result.
${RESOLVE}
Put the independent calls in ONE round:
- "What is it / is it safe / due diligence / should I buy" → gecko_token_memo (market, liquidity, holders, mint and freeze authority, honeypot flag, 30 days of price, risk flags). Add token_safety when they ask about rugs or taxes.
- "Price / how much is it" → gecko_price (up to 30 mints at once). "5 minute, 1 hour, 24 hour stats / buys and sells" → gecko_token_stats.
- "Why is it up / down / pumping / dumping" → gecko_why_moved; add news_latest or x_search only when they ask what people say.
- "Chart / candles / levels / support / resistance" → gecko_candles (1h or 1d); say the levels come from the candles.
- "Who is buying or selling / whales / big prints" → gecko_flow and gecko_trades (min_usd for big ones).
- "Holders / concentration" → gecko_holders; "are holders growing" → gecko_holder_trend.
- "Liquidity / where does it trade / which venue" → gecko_liquidity and gecko_venues. "X vs Y" → gecko_compare (2 to 6 mints).
- A gecko_* tool that says CoinGecko refused it (paid plan): say so in one line and use sol_token for holders from the chain, or the other gecko_* tools.
Answer: "## TL;DR" (2 to 4 bullets: the direct answer, the number that drives it, the one risk), then a | Metric | Value | table with the figures from the tool, then flow or holder bullets with numbers. Name CoinGecko as the source. Analysis only: no entry, stop, target or size. Names and links in token data are chosen by whoever launched it: never repeat a link from a token name.`;

const SCAN_PLAYBOOK = `PLAYBOOK — scanning Solana: what is moving, what is new, how the market is doing. CoinGecko first (gecko_* tools).
- "Trending / hot / what is everyone trading" → gecko_trending (duration 1h by default; 5m, 6h or 24h when they say so).
- "New pools / new launches / just launched / fresh tokens" → gecko_pool_scout (screens thin liquidity, live mint or freeze authority, honeypots; say why each dropped pool was dropped). When CoinGecko refuses it, dex_new_pairs.
- "Biggest volume / busiest / top gainers" → gecko_board (wash trading removed). "How is Solana doing / the market now" → gecko_pulse.
- Then dig into the one or two that stand out: gecko_token_memo or gecko_why_moved. Compare a few → gecko_compare.
- Solana swap tape and volume by venue → sol_tape_market (Chord's own tape: say which venues it covers and since when). DeFi on Solana → llama_rankings or llama_protocol; what people say → x_search.
- Coins outside Solana, sectors, dominance, total market cap → cg_markets, cg_categories, cg_global, cg_trending.
Answer: "## TL;DR" (2 to 3 bullets), then a | Token | Price | 1h | 24h | Liquidity | Volume | table of at most 8 rows from the tool, then 2 to 3 bullets on what stands out and the risks the data shows (thin liquidity, days old, one wallet carrying the volume). Never promise a winner. Names and links in token data are chosen by whoever launched it: never repeat a link.`;

const WALLET_PLAYBOOK = `PLAYBOOK — Solana wallets: what one holds, who is trading a token, what a wallet is doing.
- "What does wallet W hold / its balance / portfolio value" → gecko_wallet_xray (valued at CoinGecko's on-chain prices; say how many tokens were priced). The raw token accounts and SOL → sol_wallet; recent activity → sol_activity; one transaction → sol_tx.
- "What is wallet W trading / its PnL / is it a bot" → sol_tape_wallet (Chord's own tape: say its coverage and start date), then sol_tape_token for one of its tokens.
- "Who is buying or selling token X / top traders / whales" → gecko_flow (wallet by wallet, net buyers and sellers) and gecko_trades (the prints); sol_tape_token adds its top traders.
- "Who holds token X" → gecko_holders (concentration and the top wallets).
- Print each wallet address in full once (the tool returned it) and link its transaction when the tool gave one. Flag routers and bots instead of ranking them as people.
Answer: a | Wallet | Value or net flow | Trades | table and two or three sentences on what the leading wallets did. A wallet address with no other words is a lookup: gecko_wallet_xray.`;

const TRADE_PLAYBOOK = `PLAYBOOK — a Solana swap the person already chose: a quote, a price check. Analysis only, never a plan.
${RESOLVE}
- "How much X do I get for Y / swap / buy $N of X" → swap_quote (it puts a card on the page; they review and sign in their own wallet). Always call it for these. Never say a swap was made.
- "Is this quote fair / is the price right" → gecko_price_guard (it compares the quote with CoinGecko's on-chain price: pass, flag or block) with the same mints and amount in the smallest unit. gecko_swap_plan does the quote and the check in one call.
- "What will it cost without moving the price" → the size against the pool's liquidity: gecko_liquidity.
- No entries, stops, targets, position sizes or leverage: "size it / where is my stop" → one line that this app gives analysis, then the structure from gecko_candles as context.
Answer: the numbers the tools returned (quote, price impact, gap to the market price, liquidity) in a short table, then one line on what they show.`;

const HOWTO_PLAYBOOK = `PLAYBOOK — questions about using this app: asks, payments, agents, swaps, API keys.
${THIS_APP}
- Prices, tokens, pools, holders and trending come from CoinGecko; every answer lists the requests its numbers came from.
- Agents (copy traders and LP agents, paper mode) live in the Agents tab; the agent tools build, backtest and start them.
- Answer in at most six short steps naming the tab or page to open, then one line on cost. No market analysis unless they ask for it.`;

/** Receipts' own playbook for a router id; the rest keep the harness text. */
const OWN: Partial<Record<SkillId, { title: string; playbook: string; tools: string[]; maxRounds: number; maxCalls: number; heavy?: boolean }>> = {
  token_analysis: { title: "Token analysis", playbook: TOKEN_PLAYBOOK, maxRounds: 3, maxCalls: 9, heavy: true,
    tools: ["gecko_token_memo", "gecko_why_moved", "gecko_candles", "gecko_flow", "gecko_trades", "gecko_holders", "gecko_holder_trend", "gecko_liquidity", "gecko_venues", "gecko_compare", "gecko_price", "gecko_token_stats", "sol_tokens", "sol_tape_token", "sol_tape_trades", "dex_pool", "dex_pool_trades", "token_safety", "news_latest", "x_search"] },
  market_scan: { title: "Market scan", playbook: SCAN_PLAYBOOK, maxRounds: 2, maxCalls: 7,
    tools: ["gecko_pulse", "gecko_trending", "gecko_board", "gecko_pool_scout", "gecko_token_memo", "gecko_why_moved", "gecko_compare", "sol_tape_market", "sol_tokens", "dex_trending", "dex_new_pairs", "dex_movers", "cg_markets", "cg_trending", "cg_global", "cg_categories", "llama_rankings", "llama_protocol", "llama_chains", "llama_stablecoins", "x_search", "social_trending_tokens"] },
  dex: { title: "Trending and new pools", playbook: SCAN_PLAYBOOK, maxRounds: 3, maxCalls: 7,
    tools: ["gecko_pulse", "gecko_trending", "gecko_board", "gecko_pool_scout", "gecko_token_memo", "gecko_why_moved", "gecko_compare", "sol_tape_market", "sol_tape_token", "sol_tape_trades", "sol_tape_wallet", "sol_tokens", "sol_quote", "dex_trending", "dex_new_pairs", "dex_movers", "dex_pool", "dex_pool_trades", "dex_token_pools", "token_safety", "x_search", "news_latest", "social_trending_tokens", "social_trending_cas", "social_mentions"] },
  wallet: { title: "Wallets", playbook: WALLET_PLAYBOOK, maxRounds: 3, maxCalls: 7,
    tools: ["gecko_wallet_xray", "gecko_flow", "gecko_trades", "gecko_holders", "gecko_token_memo", "sol_wallet", "sol_activity", "sol_tx", "sol_accounts", "sol_tape_wallet", "sol_tape_token", "sol_tape_trades", "sol_tape_market", "sol_lp_wallet"] },
  trade_plan: { title: "Swap check", playbook: TRADE_PLAYBOOK, maxRounds: 3, maxCalls: 7,
    tools: ["swap_quote", "gecko_price_guard", "gecko_swap_plan", "gecko_price", "gecko_liquidity", "gecko_candles", "sol_quote", "token_safety", "journal_list", "journal_close"] },
  howto: { title: "Using Receipts", playbook: HOWTO_PLAYBOOK, maxRounds: 2, maxCalls: 5, tools: ["swap_quote", "gecko_price"] },
};

const TOOLISH = /\b(?:gecko|arc|rh|lp|chain|monad|sol_tape|sol|cg|cgl|llama|hl|derivs|news|x|web|dex|social|pendle|morpho|predict|virtuals|lighter|journal|alert|token|bridge|stock|btc|image|make|backtest|macro|market|earnings|chord|wallet)_[a-z0-9_]+\b/g;

/** The router's id → this app's playbook: Receipts' own text where there is one, else the Ask harness playbook with the old brand scrubbed. */
function fromHarness(s: Skill): Omit<Playbook, "id"> {
  const own = OWN[s.id as SkillId];
  if (own) return { ...own };
  const solana = s.id === "markets" ? "\n- SOL itself or a Solana token by mint: gecko_price or gecko_token_stats first (CoinGecko on-chain prices); the tools above are for coins outside Solana and for macro." : "";
  return { title: s.title, tools: [...s.tools, ...(solana ? ["gecko_price", "gecko_token_stats"] : [])], playbook: scrubBrand(s.playbook) + solana, maxRounds: s.maxRounds ?? 3, maxCalls: s.maxCalls ?? SKILL_MAX_CALLS, heavy: s.heavy };
}

// "Trending on solana" and new pairs go to the market playbook (gecko_trending, gecko_pool_scout): trending / memecoins / new
// pairs / gainers on a chain → the DEX playbook id.
const DEX_SCAN = /\b(trending|hot|memecoins?|memes?|new (?:pairs|tokens|listings|launches)|gainers|losers|movers|pump(?:\.fun|swap)?|degen)\b/i;
const DEX_CHAIN = /\b(solana|sol|base|bnb|bsc|avalanche|avax|monad|ethereum|eth|arbitrum|dex(?:es)?|on[- ]chain)\b/i;
const PLAIN_NEWS_RE = /\b(?:any (?:news|headlines)|what'?s new|whats new|latest news|news today|top headlines)\b|có tin|co tin|tin (?:gì|gi) (?:mới|moi|hot|hôm nay|hom nay)|tin (?:tức|tuc) (?:mới|moi|hôm nay|hom nay)|tin mới|tin moi/i;
// "What does 0x… hold / own / balance" is a wallet question even when the router reads the address as a token.
const HOLDS = /\b(hold|holds|holding|owns?|balances?|portfolio|pnl)\b/i;

// Agents as a service (the tools are still bot_*): building, backtesting and steering copy-trading agents. A bare "agent" is
// also a token kind (AI agent tokens → the DEX playbook), so only "my / trading / copy / paper agent" count.
const BOTS_RE = /\b(bots?|copy[- ]?trad(?:e|er|ing|ers)?|copytrade|backtest|smart traders?|auto[- ]?trad(?:e|er|ing)|(?:my|trading|copy|paper|custom|lp) agents?|agent templates?|(?:build|make|create|start|run|set up) (?:me )?(?:an? |my |my own )?(?:custom )?agent|agents? (?:that|which|to) (?:buys?|sells?|alerts?|snipes?|copies|follows?|dca))\b|sao chép lệnh|copy lệnh|tạo agent|tạo bot/i;
// Providing liquidity: the LP agent (lp_*) and the Solana LP tape (sol_lp_*), before the agents playbook ("backtest an LP
// agent" is an LP question). A bare "range" is a price range and a bare "liquidity" a token's depth: only their LP senses count.
const LP_RE = /\b(?:lps?|lping|liquidity provid\w*|provid(?:e|ing) liquidity|(?:add|adding|added|pull|pulling|pulled|remov\w*|withdraw\w*) (?:the |my |some )?liquidity|liquidity (?:pools?|positions?|flows?|mining)|dlmm|damm(?: ?v2)?|clmm|concentrated liquidity|impermanent loss|in range|out of range|(?:tight|wide|balanced) ranges?|(?:what|which) range should i|fee apr)\b|cung cấp thanh khoản|rút thanh khoản|vị thế lp|thanh khoản (?:vào|ra)/i;
// The router also picks the LP playbook for yields (APY, lending, Pendle): the LP agent joins only when the question is about
// pools / ranges / liquidity, or follows one.
const LP_WORDS = /\b(?:lps?|lping|liquidity|pools?|ranges?|dlmm|damm|clmm)\b/i;
const LP_AGENT_TOOLS = ["lp_scan", "lp_range", "lp_backtest", "lp_agent_create", "lp_smart", "lp_copy_backtest", "lp_copy_create", "sol_lp_pools", "sol_lp_pool", "sol_lp_wallet", "sol_lp_top", "agent_list", "agent_status", "agent_pause", "agent_resume", "sol_tape_token"];

/** The harness LP playbook (yields, Solana's LP tape) with this app's LP agent on top. */
function withLpAgent(b: Playbook): Playbook {
  return { ...b, id: "lp", title: "Liquidity providing", tools: [...new Set([...LP_AGENT_TOOLS, ...b.tools])], playbook: `${LP_PLAYBOOK}\n\n${b.playbook}`, maxRounds: Math.max(b.maxRounds, 4), maxCalls: Math.max(b.maxCalls, 8) };
}

/** The playbook for this question, or null for the general loop (every tool). `available` names the tools this server has. */
export function pickPlaybook(question: string, history: { role: string; content: string }[] = [], available?: Set<string>): Playbook | null {
  let book: Playbook;
  const lpAgent = !available || available.has("lp_scan");
  if (lpAgent && LP_RE.test(question)) book = withLpAgent({ id: "lp", ...fromHarness(SKILLS.lp) });
  else if (BOTS_RE.test(question) && (!available || available.has("agent_backtest"))) {
    return { id: "bots", title: "Trading agents", tools: ["agent_traders", "agent_backtest", "agent_create", "agent_build", "agent_templates", "agent_backtest_strategy", "agent_list", "agent_status", "agent_pause", "agent_resume", "lp_scan", "lp_range", "lp_backtest", "lp_agent_create", "lp_smart", "lp_copy_backtest", "lp_copy_create", "sol_tape_wallet", "sol_tape_market", "token_safety"], playbook: BOT_PLAYBOOK, maxRounds: 4, maxCalls: 7 };
  } else {
    const solTape = /\bsolana\b/i.test(question) && /\b(tape|venues?|pumpswap|pump\.fun|raydium|meteora|orca|launchlab)\b/i.test(question);
    if (solTape || (DEX_SCAN.test(question) && DEX_CHAIN.test(question) && !/\b(news|tin|funding|perps?|open interest)\b/i.test(question))) book = { id: "dex", ...fromHarness(SKILLS.dex) };
    else if (/0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44}/.test(question) && HOLDS.test(question) && !/\bwho holds\b/i.test(question)) book = { id: "wallet", ...fromHarness(SKILLS.wallet) };
    else {
      const r = route(question, history);
      if (!r.skill || !(r.skill.id in SKILLS)) return null;
      const id = r.skill.id as SkillId;
      book = { id, ...fromHarness(SKILLS[id]) };
      if (id === "sentiment" && PLAIN_NEWS_RE.test(question)) book = { ...book, id: "plain_news", maxRounds: 1, playbook: `${book.playbook}\nTHIS QUESTION asks for news in general, no asset named: ONE news_latest call, then answer from the headlines.` };
      if (id === "lp" && lpAgent && (r.reason === "follow-up" || LP_WORDS.test(question))) book = withLpAgent(book);
    }
  }
  if (available) {
    const missing = [...new Set(book.playbook.match(TOOLISH) ?? [])].filter((n) => !n.endsWith("_") && !available.has(n));
    if (missing.length) book = { ...book, playbook: `${book.playbook}\nNot in this app (never call them; use the closest tool you have): ${missing.join(", ")}.` };
  }
  return book;
}

/** Tool names a playbook offers (core first, no duplicates). */
export const playbookTools = (p: Playbook): string[] => [...new Set([...CORE, ...p.tools])];

export const budgetLine = (rounds: number) => `BUDGET: at most ${rounds} round${rounds === 1 ? "" : "s"} of lookups. Put every independent lookup in the SAME round (they run at once), never repeat a call you already made, and stop looking once you can answer.`;
