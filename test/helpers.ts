// Synthetic Claude Code logs. No real text, names or paths.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const at = (minute: number): string =>
  new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

export interface Use {
  fresh?: number;
  w5?: number;
  w1?: number;
  read?: number;
  out?: number;
  speed?: string;
  geo?: string;
  searches?: number;
}

export const usage = (u: Use) => ({
  input_tokens: u.fresh ?? 0,
  cache_creation_input_tokens: (u.w5 ?? 0) + (u.w1 ?? 0),
  cache_creation: { ephemeral_5m_input_tokens: u.w5 ?? 0, ephemeral_1h_input_tokens: u.w1 ?? 0 },
  cache_read_input_tokens: u.read ?? 0,
  output_tokens: u.out ?? 0,
  speed: u.speed ?? "standard",
  inference_geo: u.geo ?? "global",
  server_tool_use: { web_search_requests: u.searches ?? 0 },
});

export const assistant = (
  minute: number,
  id: string,
  u: Use,
  extra: { model?: string; stop?: string | null } = {},
) => ({
  type: "assistant",
  timestamp: at(minute),
  message: {
    id,
    model: extra.model ?? "claude-opus-5-6",
    stop_reason: extra.stop === undefined ? "end_turn" : extra.stop,
    usage: usage(u),
  },
});

export const human = (minute: number, text = "placeholder request") => ({
  type: "user",
  timestamp: at(minute),
  origin: { kind: "human" },
  promptSource: "sdk",
  message: { role: "user", content: text },
});

export const user = (minute: number, text: string, extra: object = {}) => ({
  type: "user",
  timestamp: at(minute),
  message: { role: "user", content: text },
  ...extra,
});

export const toolResult = (minute: number) => ({
  type: "user",
  timestamp: at(minute),
  toolUseResult: {},
  message: { role: "user", content: [{ type: "tool_result", content: "x" }] },
});

export type Line = object | string;

export function makeRoot(files: Record<string, Line[]>): string {
  const root = mkdtempSync(join(tmpdir(), "kvitto-test-"));
  for (const [rel, lines] of Object.entries(files)) {
    const path = join(root, "projects", "-demo", rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n"));
  }
  return root;
}
