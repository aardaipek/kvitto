import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeAdapter } from "../src/providers/claude.js";
import { buildReceipt, undetailedUsd, type Receipt } from "../src/receipt.js";
import { renderReceipt } from "../src/render.js";
import { renderStats } from "../src/report.js";
import { computeStats } from "../src/stats.js";
import { payload } from "./app/fixtures.js";
import { assistant, at, human, makeRoot, toolResult, type Line } from "./helpers.js";

function sessionOf(files: Record<string, Line[]>, id = "s1") {
  const root = makeRoot(files);
  return claudeAdapter.readSession(claudeAdapter.listSessions(root).find((r) => r.id === id)!, root);
}
const receiptOf = (files: Record<string, Line[]>, id = "s1"): Receipt =>
  buildReceipt(sessionOf(files, id), { now: new Date(at(10_000)), idleHours: 24 });
const figure = (usd: number) => ({ type: "cost-state", totalCostUSD: usd });
const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
// Opus 5.6 input: 4 USD per MTok, so this is 4 USD, and `more` is 1 USD.
const first = assistant(1, "a", { fresh: 1_000_000 });
const more = (minute = 2, id = "b") => assistant(minute, id, { fresh: 250_000 });

const statsOf = (files: Record<string, Line[]>) =>
  renderStats(computeStats([{ ...payload(files), undetailedUsd: undetailedUsd(payload(files)) }], "day", "UTC"), 10);

test("R2: statistics never show an unknown cost as zero", () => {
  const unknown = assistant(1, "a", { fresh: 5 }, { model: "claude-future-9" });
  const none = statsOf({ "s1.jsonl": [human(0), unknown] });
  assert.doesNotMatch(none, /\$0\.00/);
  assert.match(none, /claude-future-9\s+5\s+Could not read/);
  assert.match(none, /Estimated total \(USD\).*Could not read/);
  const some = statsOf({ "s1.jsonl": [human(0), unknown, more()] });
  assert.match(some, /Estimated total \(USD\).*at least \$1\.00/);
  assert.match(some, /claude-future-9\s+5\s+Could not read/);
});

test("R2: a cost record followed by an unreadable line is not current", () => {
  const r = receiptOf({ "s1.jsonl": [human(0), first, figure(9), "{broken"] });
  assert.notEqual(r.totalFrom, "provider");
  assert.doesNotMatch(renderReceipt(r), /Claude Code reported this cost estimate/);
});

test("R6: waiting for an answer is not excluded while a command runs beside it", () => {
  const use = (id: string, name: string) => ({ type: "tool_use", id, name });
  const call = assistant(1, "a", { out: 1 });
  const result = (minute: number, id: string) => ({
    ...toolResult(minute),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id }] },
  });
  const beside = { ...call, message: { ...call.message, content: [use("q", "AskUserQuestion"), use("b", "Bash")] } };
  assert.equal(sessionOf({ "s1.jsonl": [human(0), beside, result(5, "q"), result(8, "b")] }).durationMs, 480_000);
});

test("R7: a session that continues keeps the recorded gap and adds the later calls", () => {
  const before = receiptOf({ "s1.jsonl": [human(0), first, figure(9)] });
  const after = receiptOf({ "s1.jsonl": [human(0), first, figure(9), more()] });
  near(before.totals.costUsd, 9);
  near(after.totals.costUsd, 10);
  near(after.gap!, 5);
  assert.equal(after.totalFrom, "record");
  assert.match(renderReceipt(after), /plus \$5\.00 that an earlier Claude Code estimate included without a breakdown/);
  assert.match(renderReceipt(after), /an earlier Claude Code estimate included/);
});

test("R7: the record is left out when the calls before and after it cannot be told apart", () => {
  const sub = { "s1/subagents/agent-x.jsonl": [assistant(3, "x", { fresh: 250_000 })] };
  const untimed = { "s1/subagents/agent-x.jsonl": [{ ...assistant(3, "x", { fresh: 250_000 }), timestamp: undefined }] };
  const updated = assistant(3, "a", { fresh: 1_250_000 });
  const fork = { type: "derived-from", sessions: [{ type: "claude_code_session", id: "s0", via: "fork" }] };
  const cases: Record<string, Record<string, Line[]>> = {
    "an untimed subagent call": { "s1.jsonl": [human(0), first, figure(9), more()], ...untimed },
    "a later row for a covered call": { "s1.jsonl": [human(0), first, figure(9), updated] },
    "copied calls": {
      "s0.jsonl": [human(0), assistant(1, "z", { out: 1 })],
      "s1.jsonl": [fork, human(0), assistant(1, "z", { out: 1 }), first, figure(9), more()],
    },
    "a gap that is not positive": { "s1.jsonl": [human(0), first, figure(3), more()] },
    "an unreadable subagent line": {
      "s1.jsonl": [human(0), first, figure(9), more()],
      "s1/subagents/agent-x.jsonl": ["{broken"],
    },
  };
  for (const [name, files] of Object.entries(cases))
    assert.equal(receiptOf(files).totalFrom, "log", name);
  // The same subagent with its time is separable.
  assert.equal(receiptOf({ "s1.jsonl": [human(0), first, figure(9), more()], ...sub }).totalFrom, "record");
});

const statsBy = (period: "day" | "week" | "month", files: Record<string, Line[]>, limit = 10) =>
  renderStats(computeStats([{ ...payload(files), undetailedUsd: undetailedUsd(payload(files)) }], period, "UTC"), limit);
const DAY = 24 * 60;
/** 2 USD and an unpriced call on the first day, 1 USD on a later one, and a figure of 10 USD. */
const spread = (later: number) => ({
  "s1.jsonl": [
    human(0),
    assistant(1, "a", { fresh: 500_000 }),
    assistant(2, "u", { fresh: 5 }, { model: "claude-future-9" }),
    assistant(later, "b", { fresh: 250_000 }),
    figure(10),
  ],
});

test("S4: with a known total, a day holding an unpriced call is still only a minimum", () => {
  const out = statsBy("day", spread(DAY));
  assert.match(out, /2026-01-01\s+1\s+500,005\s+at least \$2\.00/);
  assert.match(out, /2026-01-02\s+1\s+250,000\s+at least \$1\.00/);
  assert.match(out, /Included in the total without a daily breakdown\s+—\s+\$7\.00/);
  assert.match(out, /Estimated total \(USD\)\s+750,005\s+\$10\.00/);
  assert.match(out, /claude-future-9\s+5\s+Could not read/);
  // Only one of the two days shown: what is not assigned may belong to the other.
  assert.match(statsBy("day", spread(DAY), 1), /Estimated total \(USD\)\s+250,000\s+at least \$1\.00/);
});

test("S4: weeks and months that hold the whole session are exact, and split ones are not", () => {
  for (const period of ["week", "month"] as const) {
    const out = statsBy(period, spread(DAY));
    assert.match(out, /Estimated total \(USD\)\s+750,005\s+\$10\.00/);
    assert.doesNotMatch(out, /\d{4}-\d\d(-\d\d)?\s+1\s+750,005\s+at least|Not assigned/);
  }
  const split = statsBy("month", spread(40 * DAY));
  assert.match(split, /2026-01\s+1\s+500,005\s+at least \$2\.00/);
  assert.match(split, /2026-02\s+1\s+250,000\s+at least \$1\.00/);
});

test("S3: a damaged line after the cost record keeps the recorded gap, with a warning", () => {
  const r = receiptOf({
    "s1.jsonl": [human(0), assistant(1, "a", { fresh: 750_000 }), figure(11), "{broken", assistant(3, "b", { fresh: 500_000 })],
  });
  near(r.totals.costUsd, 13);
  assert.equal(r.totalFrom, "record");
  assert.match(renderReceipt(r), /! 1 (log )?line/i);
});

const derived = { type: "derived-from", sessions: [{ type: "claude_code_session", id: "s0", via: "fork" }] };

test("without the app, a call the source's log holds counts in the source, whatever it holds of it", () => {
  const bare = assistant(1, "x", {});
  const files = {
    "s0.jsonl": [human(0), { ...bare, message: { ...bare.message, usage: undefined } }],
    "s1.jsonl": [derived, human(0), assistant(1, "x", { out: 13 }), human(2), assistant(3, "y", { out: 16 })],
  };
  assert.equal(receiptOf(files).totals.tokens, 16);
});

const unreadable = (() => {
  const made = assistant(2, "n", {});
  return { ...made, message: { ...made.message, usage: undefined } };
})();

test("a figure below what the priced calls cost is not the total when a call cannot be priced", () => {
  const r = receiptOf({ "s1.jsonl": [human(0), first, unreadable, figure(3)] });
  assert.equal(r.totals.costUsd, null);
});

test("an unknown amount with nothing known beside it is not shown as at least zero", () => {
  const out = statsOf({ "s1.jsonl": [human(0), first, unreadable] });
  assert.match(out, /Re-reading earlier text\s+—\s+Could not read/);
});
