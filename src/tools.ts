// The tools offered to the model this turn: the CoinGecko Solana tools first (they answer prices, tokens, pools, holders,
// liquidity, trending and new pools), then Solana chain reads, the index tools when a database is connected, the swap quote,
// the agent tools, and the Ask harness's third-party families (each only when its key is set; Solana-relevant ones only).
import { geckoTools } from "./gecko";
import { dbTools } from "./db/tools";
import { solanaTools } from "./solana/tools";
import { swapTool } from "./trade/tool";
import { chordTools } from "./chord/adapter";
import { botTools } from "./botTools";
import type { Tool } from "./types";

export function activeTools(): Tool[] {
  return [...geckoTools(), ...solanaTools, ...dbTools(), swapTool, ...botTools, ...chordTools()];
}

export function schemasOf(tools: Tool[]) {
  return tools.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters } }));
}
