import { claudeAdapter } from "../../src/providers/claude.js";
import { read } from "../../src/collector/collect.js";
import type { Receipted } from "../../src/contract.js";
import { assistant, at, human, makeRoot, type Line } from "../helpers.js";

export const figure = (usd: number) => ({ type: "cost-state", totalCostUSD: usd });

export function payload(files: Record<string, Line[]>, id = "s1"): Receipted {
  const root = makeRoot(files);
  return read(claudeAdapter, claudeAdapter.listSessions(root).find((r) => r.id === id)!, root).payload;
}

/** 4 USD of input on Opus 5.6, plus 1 USD the log does not detail. */
export const simple = () => payload({ "s1.jsonl": [human(0), assistant(1, "a", { fresh: 1_000_000 }), figure(5)] });

export { assistant, at, human };
