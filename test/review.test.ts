// The three non-blocking notes of the third review. They use only what the reader already returned then.
import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { claudeAdapter } from "../src/providers/claude.js";
import { assistant, at, human, makeRoot, type Line } from "./helpers.js";

const read = (root: string, id: string) =>
  claudeAdapter.readSession(claudeAdapter.listSessions(root).find((r) => r.id === id)!, root);

test("a source session whose subagents folder cannot be listed does not stop the receipt", () => {
  const root = makeRoot({
    "s1.jsonl": [human(0), assistant(1, "a", { out: 10 })],
    "s1/subagents/agent-x.jsonl": [assistant(2, "x", { out: 1 })],
    "s2.jsonl": [
      { type: "derived-from", sessions: [{ type: "claude_code_session", id: "s1", via: "fork" }] },
      human(0),
      assistant(3, "c", { out: 7 }),
    ],
  });
  const dir = join(root, "projects", "-demo", "s1", "subagents");
  chmodSync(dir, 0);
  try {
    const session = read(root, "s2");
    assert.equal(session.calls.length, 1);
    assert.equal(session.missingSource, true);
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("a counted human record does not replace a machine-type queued prompt", () => {
  const root = makeRoot({
    "s1.jsonl": [
      {
        type: "attachment",
        timestamp: at(0),
        attachment: { type: "queued_command", commandMode: "prompt", prompt: "go on", origin: { kind: "peer" } },
      },
      human(1, "go on"),
      assistant(2, "a", { out: 4 }),
    ],
  });
  // The queued prompt opens message 1; the person's own record is message 2.
  assert.equal(read(root, "s1").calls[0]!.turn, 2);
});

test("a late US region keeps Claude Code's figure for a model without a regional price", () => {
  const row = (minute: number, geo: string): Line => assistant(minute, "a", { fresh: 10, geo }, { model: "claude-opus-4-5" });
  const root = makeRoot({
    "s1.jsonl": [human(0), row(1, "global"), { type: "cost-state", totalCostUSD: 1 }, row(2, "us")],
  });
  assert.equal(read(root, "s1").providerCostUsd, 1);
});
