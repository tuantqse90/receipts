// CoinGecko market layer: the ticker strip under the top bar and the Trending panel on the Agents home.
// Both read this server (/v1/market/*), which reads CoinGecko with the API key kept server-side.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null; };
const SUB = "₀₁₂₃₄₅₆₇₈₉";
function price(x) {
  const n = num(x); if (n == null) return "";
  if (n >= 1000) return `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  const z = Math.max(0, -Math.floor(Math.log10(n)) - 1), d = Math.round(n * 10 ** (z + 4)).toString().slice(0, 4);
  return z >= 3 ? `$0.0${String(z).split("").map((c) => SUB[c]).join("")}${d}` : `$${n.toFixed(z + 3)}`;
}
const pct = (x) => { const n = num(x); if (n == null) return ""; const a = Math.abs(n); return `${n > 0 ? "+" : n < 0 ? "−" : ""}${a >= 1000 ? Math.round(a).toLocaleString("en-US") : a.toFixed(a >= 100 ? 0 : 1)}%`; };
const usd = (x) => { const n = num(x); if (n == null) return ""; return n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(0)}K` : `$${n.toFixed(0)}`; };
const dir = (x) => ((num(x) ?? 0) > 0 ? "up" : (num(x) ?? 0) < 0 ? "down" : "");
function spark(a, w = 72, h = 24) {
  const p = (a ?? []).map(num).filter((v) => v != null); if (p.length < 2) return "";
  const lo = Math.min(...p), hi = Math.max(...p), r = hi - lo || 1, step = Math.max(1, Math.floor(p.length / 40));
  const pts = p.filter((_, i) => i % step === 0 || i === p.length - 1);
  const d = pts.map((v, i) => `${i ? "L" : "M"}${((i / (pts.length - 1)) * w).toFixed(1)},${(h - 2 - ((v - lo) / r) * (h - 4)).toFixed(1)}`).join("");
  return `<svg class="cg-sp ${p.at(-1) >= p[0] ? "up" : "down"}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><path d="${d}"/></svg>`;
}
async function get(u) {
  const r = await fetch(u, { headers: { accept: "application/json" } });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new Error(j?.message || "Market data is unavailable");
  return j;
}

// ── ticker strip ─────────────────────────────────────────────────────────────────────────────────────────────────────
let strip = null;
async function loadStrip() {
  const top = document.querySelector(".topbar"); if (!top) return;
  if (!strip) { strip = document.createElement("div"); strip.className = "cg-strip"; strip.setAttribute("aria-label", "Solana market, data by CoinGecko"); top.after(strip); }
  try {
    const j = (await get("/v1/market/strip")).coins ?? [];
    if (!j.length) throw new Error("empty");
    strip.hidden = false;
    const chips = j.map((c) => `<a class="cg-chip" href="https://www.coingecko.com/en/coins/${encodeURIComponent(c.id)}" target="_blank" rel="noopener">${c.image ? `<img src="${esc(c.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}<b>${esc(c.symbol)}</b><span>${price(c.priceUsd)}</span><em class="${dir(c.change24hPct)}">${pct(c.change24hPct)}</em>${spark(c.spark)}</a>`).join("");
    strip.innerHTML = `<div class="cg-run"><div class="cg-track">${chips}${chips}</div></div><a class="cg-by" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener">Data by <b>CoinGecko</b></a>`;
  } catch { if (!strip.firstChild) strip.hidden = true; }
}

// ── Trending panel (Agents home) ─────────────────────────────────────────────────────────────────────────────────────
const T = { win: "h1", by: {}, err: null };
const WINS = [["m5", "5m"], ["h1", "1h"], ["h24", "24h"]];
async function loadTrend() {
  const win = T.win;
  try {
    const j = await get(`/v1/market/trending?window=${win}`);
    T.by[win] = (j.pools ?? []).slice(0, 12); T.err = null;
    // the Agents page launches an agent from a row: it reads the token back by mint
    window.__cgTrend = Object.values(T.by).flat();
  } catch (e) { T.err = e.message; }
  if (win === T.win) paintTrend();
}
const age = (ms) => { const m = (Date.now() - ms) / 60000; return !Number.isFinite(m) ? "" : m < 60 ? `${Math.max(1, Math.round(m))}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
function trendRow(r, i) {
  const c = num(r.change?.[T.win]), tx = r.tx?.[T.win] ?? {}, b = num(tx.buys) ?? 0, s = num(tx.sells) ?? 0, share = b + s ? Math.round((b / (b + s)) * 100) : 50;
  return `<div class="cg-tr">
    <span class="cg-rk">${i + 1}</span>
    <span class="tlogo b-tl ag-lg"><b>${esc(String(r.symbol).slice(0, 2).toUpperCase())}</b>${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}</span>
    <span class="cg-nm"><a href="https://www.geckoterminal.com/solana/pools/${encodeURIComponent(r.pool)}" target="_blank" rel="noopener" title="${esc(`${r.tokenName ?? r.symbol} · ${r.mint}`)}"><b>${esc(r.symbol)}</b></a><small title="${esc(`${r.dexName ?? ""}${r.createdAt ? `, pool opened ${age(r.createdAt)} ago` : ""}`)}">${esc(r.dexName ?? "")}</small></span>
    <span class="cg-px">${price(r.priceUsd)}<small>${usd(r.volumeUsd?.[T.win])} vol</small></span>
    <span class="cg-bs" title="${share}% of ${b + s} trades were buys"><i style="width:${share}%"></i></span>
    <span class="cg-ch ${dir(c)}">${pct(c)}</span>
    <button type="button" class="b-btn sm ag-launch" data-trend="${esc(r.mint)}" aria-label="Launch an agent on ${esc(r.symbol)}" title="Launch an agent on ${esc(r.symbol)}"><i class="b-i"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></i></button>
  </div>`;
}
function paintTrend() {
  const smart = document.querySelector(".ag-row > .ag-smartp"); if (!smart) return;
  let el = document.querySelector(".ag-row > .cg-trend");
  if (!el) {
    el = document.createElement("section"); el.className = "ag-panel cg-trend"; el.setAttribute("aria-labelledby", "cgTrendH");
    el.innerHTML = `<header class="ag-ph"><h2 id="cgTrendH">Trending</h2><a class="cg-src" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener" title="Trending Solana pools, data by CoinGecko">CoinGecko</a><div class="b-seg sm" role="tablist" aria-label="Window">${WINS.map(([v, l]) => `<button type="button" role="tab" data-cgwin="${v}">${l}</button>`).join("")}</div></header><div class="cg-th" aria-hidden="true"><span>Token</span><span>Price</span><span>Buys</span><span>Move</span></div><div class="cg-tl"></div>`;
    el.addEventListener("click", (e) => { const b = e.target.closest?.("[data-cgwin]"); if (b && b.dataset.cgwin !== T.win) { T.win = b.dataset.cgwin; paintTrend(); loadTrend(); } });
    smart.before(el); smart.parentElement.classList.add("cg-3");
  }
  el.querySelectorAll("[data-cgwin]").forEach((b) => { const on = b.dataset.cgwin === T.win; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
  const list = el.querySelector(".cg-tl");
  const rows = T.by[T.win];
  list.innerHTML = rows?.length ? rows.map(trendRow).join("") : T.err ? `<div class="ag-none">${esc(T.err)}</div>` : `<div class="ag-skr"><div class="b-skel"></div></div>`.repeat(6);
}

loadStrip(); loadTrend();
setInterval(loadStrip, 120_000); setInterval(loadTrend, 60_000);
// the Agents home is rebuilt on every visit: put the panel back as soon as its row exists again
new MutationObserver(() => { if (document.querySelector(".ag-row > .ag-smartp") && !document.querySelector(".ag-row > .cg-trend")) paintTrend(); }).observe(document.body, { childList: true, subtree: true });
