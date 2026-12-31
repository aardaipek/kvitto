import assert from "node:assert/strict";
import { test } from "node:test";
import { SILENCE_LIMIT_MS } from "../src/providers/duration.js";
import { claudeAdapter } from "../src/providers/claude.js";
import { buildReceipt, type Receipt } from "../src/receipt.js";
import { renderReceipt } from "../src/render.js";
import { renderList, renderStats } from "../src/report.js";
import { assistant, at, human, makeRoot, toolResult, user, type Line } from "./helpers.js";

function receiptOf(files: Record<string, Line[]>, id = "s1"): Receipt {
  const root = makeRoot(files);
  const ref = claudeAdapter.listSessions(root).find((r) => r.id === id)!;
  return buildReceipt(claudeAdapter.readSession(ref, root), { now: new Date(at(10_000)), idleHours: 24 });
}

const near = (a: number | null | undefined, b: number) =>
  assert.ok(typeof a === "number" && Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const figure = (usd: number) => ({ type: "cost-state", totalCostUSD: usd });
// Opus 5.6 input: 4 USD per MTok, so this is 4 USD.
const body = [human(0), assistant(1, "a", { fresh: 1_000_000 })];
const money = (out: string) => [...out.matchAll(/\$(\d+\.\d\d)/g)].map((m) => Number(m[1]));

test("a current figure above ours is the total, and the gap has its own line", () => {
  const r = receiptOf({ "s1.jsonl": [...body, figure(5)] });
  assert.equal(r.totalFrom, "provider");
  near(r.totals.costUsd, 5);
  near(r.gap, 1);
  near(r.lines.first.costUsd, 4);
  assert.equal(r.totals.tokens, 1_000_000);
  const out = renderReceipt(r);
  assert.match(out, /Estimated total \(USD\) ≈ \$5\.00/);
  assert.match(out, /Cost without a breakdown\s+\$1\.00\s+20%/);
  assert.match(out, /Claude Code reported this cost estimate/);
});

test("shown lines still add up to the shown total with a gap line", () => {
  const r = receiptOf({
    "s1.jsonl": [human(0), assistant(1, "a", { fresh: 1_000_001 }), human(2), assistant(3, "b", { read: 3_333_333 }), figure(5.5555)],
  });
  const [total, ...lines] = money(renderReceipt(r)).map((v) => Math.round(v * 100));
  assert.equal(lines.reduce((a, b) => a + b, 0), total);
});

test("a figure equal to ours is the total without a gap line", () => {
  const r = receiptOf({ "s1.jsonl": [...body, figure(4.001)] });
  assert.equal(r.totalFrom, "provider");
  assert.ok(!("gap" in r));
  assert.doesNotMatch(renderReceipt(r), /without a breakdown/);
});

test("a lower figure is shown beside our total, never as a negative line", () => {
  const r = receiptOf({ "s1.jsonl": [...body, figure(3)] });
  assert.equal(r.totalFrom, "log");
  near(r.totals.costUsd, 4);
  assert.ok(!("gap" in r));
  const out = renderReceipt(r);
  assert.match(out, /Estimated total \(USD\) ≈ \$4\.00/);
  assert.match(out, /record says \$3\.00/);
  assert.match(out, /This estimate uses the session log and standard API prices/);
});

test("a missing figure leaves our total", () => {
  const r = receiptOf({ "s1.jsonl": body });
  assert.equal(r.totalFrom, "log");
  assert.ok(!("gap" in r));
  assert.doesNotMatch(renderReceipt(r), /record says|without a breakdown/);
});

test("when our cost cannot be read the figure is the total and the gap is unknown", () => {
  const r = receiptOf({
    "s1.jsonl": [human(0), assistant(1, "a", { fresh: 5 }, { model: "claude-future-9" }), figure(2)],
  });
  near(r.totals.costUsd, 2);
  assert.equal(r.gap, null);
  assert.match(renderReceipt(r), /Cost without a breakdown\s+Could not read/);
});

test("cost per model: only with more than one, subagent calls under their own, adding up with the gap", () => {
  const files = {
    "s1.jsonl": [human(0), assistant(1, "a", { fresh: 1_000_000 }), figure(9)],
  };
  assert.deepEqual(receiptOf(files).modelCosts, []);
  assert.doesNotMatch(renderReceipt(receiptOf(files)), /Cost per model/);

  const two = receiptOf({
    "s1.jsonl": [human(0), assistant(1, "a", { fresh: 1_000_001 }), assistant(2, "b", { fresh: 333_333 }, { model: "claude-haiku-4-5" }), figure(9)],
    // The subagent ran before the figure was written.
    "s1/subagents/agent-x.jsonl": [assistant(1, "c", { fresh: 2_000_000 }, { model: "claude-haiku-4-5" })],
  });
  assert.deepEqual(two.modelCosts.map((m) => m.model), ["Claude Opus 5.6", "Claude Haiku 4.5"]);
  near(two.modelCosts[0]!.costUsd, 4.000004);
  near(two.modelCosts[1]!.costUsd, 2.333333);
  near(two.modelCosts[0]!.costUsd! + two.modelCosts[1]!.costUsd! + two.gap!, 9);
  const out = renderReceipt(two);
  const gap = Math.round(Number(/Cost without a breakdown\s+\$([\d.]+)/.exec(out)![1]) * 100);
  const rows = [...out.split("Cost per model")[1]!.matchAll(/Claude [^\n]*?\$([\d.]+)/g)].map((m) => Math.round(Number(m[1]) * 100));
  assert.equal(rows.length, 2);
  assert.equal(rows[0]! + rows[1]! + gap, 900);
});

const duration = (files: Record<string, Line[]>) => receiptOf(files).durationMs;
const minute = 60_000;

test("duration counts the agent's work, not the time before a prompt or a question to the person", () => {
  const asks = {
    type: "assistant",
    timestamp: at(22),
    message: { id: "c", model: "claude-opus-5-6", content: [{ type: "tool_use", id: "t1", name: "AskUserQuestion" }] },
  };
  const answered = {
    type: "user",
    timestamp: at(500),
    toolUseResult: {},
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1" }] },
  };
  const rejected = { ...toolResult(900), toolUseResult: "User rejected tool use" };
  // 0→2 reply, 2→5 tool; idle to 20; 20→22 reply; the question waits to 500; 500→501 reply; the rejection is not work.
  assert.equal(
    duration({
      "s1.jsonl": [
        human(0),
        assistant(2, "a", { out: 1 }),
        toolResult(5),
        human(20),
        asks,
        answered,
        assistant(501, "d", { out: 1 }),
        rejected,
      ],
    }),
    (2 + 3 + 2 + 1) * minute,
  );
});

test("duration: parallel subagents are not counted twice, and they cover the main log's silence", () => {
  const sub = (from: number) =>
    [user(from, "task"), ...[1, 2, 3, 4].map((i) => assistant(from + i * 8, `s${from}-${i}`, { out: 1 }))];
  const r = duration({
    "s1.jsonl": [human(0), assistant(1, "a", { out: 1 }), toolResult(35), assistant(36, "b", { out: 1 })],
    "s1/subagents/agent-x.jsonl": sub(1),
    "s1/subagents/agent-y.jsonl": sub(2),
  });
  assert.equal(r, 36 * minute);
});

test("duration is unknown after a silence that could be either, and without timed work", () => {
  const silent = SILENCE_LIMIT_MS / minute + 1;
  const r = receiptOf({ "s1.jsonl": [human(0), assistant(1, "a", { out: 1 }), toolResult(1 + silent)] });
  assert.equal(r.durationMs, null);
  assert.match(renderReceipt(r), /Working time: Could not read/);
  assert.equal(duration({ "s1.jsonl": [assistant(1, "a", { out: 1 })] }), null);
  assert.equal(duration({ "s1.jsonl": [human(0), assistant(1, "a", { out: 1 })] }), minute);
  const long = receiptOf({
    "s1.jsonl": [human(0), ...Array.from({ length: 26 }, (_, i) => assistant((i + 1) * 5, `m${i}`, { out: 1 }))],
  });
  assert.match(renderReceipt(long), /Working time: 2 h 10 min/);
});

const note = (minute: number, attachment: object = { type: "deferred_tools_record" }) => ({
  type: "attachment",
  timestamp: at(minute),
  attachment,
});
const queued = (minute: number) => note(minute, { type: "queued_command", commandMode: "prompt", prompt: "more" });
const system = (minute: number, subtype: string, extra: object = {}) => ({
  type: "system",
  subtype,
  timestamp: at(minute),
  ...extra,
});

test("duration: notes written inside an open turn do not cut the time they fall in", () => {
  // 0→8 up to the reply; 8→30 one tool, with a note and a queued message while it runs.
  const call = {
    type: "assistant",
    timestamp: at(8),
    message: { id: "a", model: "claude-opus-5-6", content: [{ type: "tool_use", id: "t1", name: "Bash" }] },
  };
  assert.equal(duration({ "s1.jsonl": [human(0), note(3), system(5, "api_error"), call, note(11), toolResult(12)] }), 12 * minute);
  assert.equal(duration({ "s1.jsonl": [human(0), call, queued(13), toolResult(17)] }), 17 * minute);
});

test("duration: a note after a finished turn starts the next one, and a compaction counts its own length", () => {
  const reply = (at_: number, id: string) => ({
    ...assistant(at_, id, { out: 1 }),
    message: { ...assistant(at_, id, { out: 1 }).message, content: [{ type: "text", text: "x" }] },
  });
  // The message queued at 300 is where the second turn starts.
  assert.equal(duration({ "s1.jsonl": [human(0), reply(2, "a"), queued(300), reply(303, "b")] }), 5 * minute);
  // A reply with text ends the turn even when the log gives no stop reason.
  const unmarked = { ...reply(2, "a"), message: { ...reply(2, "a").message, stop_reason: null } };
  assert.equal(duration({ "s1.jsonl": [human(0), unmarked, queued(300), reply(303, "b")] }), 5 * minute);
  const compaction = system(302, "compact_boundary", { compactMetadata: { durationMs: 2 * minute } });
  assert.equal(duration({ "s1.jsonl": [human(0), reply(2, "a"), compaction] }), 4 * minute);
});

test("statistics name the app as its users know it", () => {
  const sum = { tokens: 10, costUsd: 1 };
  const period = {
    period: "2026",
    sessions: 1,
    unreadableCost: 0,
    unreadableTotal: 0,
    unreadableTokens: 0,
    ...sum,
    models: { "Claude Opus 5.6": sum },
    providers: { "claude-code": sum },
    lines: { first: sum, later: { tokens: 0, costUsd: 0 }, reread: { tokens: 0, costUsd: 0 }, gap: { tokens: 0, costUsd: 0 } },
  };
  const out = renderStats({ periods: [period], across: [] }, 10);
  assert.match(out, /By app +Tokens/);
  assert.match(out, /Claude Code +10/);
  assert.doesNotMatch(out, /claude-code/);
});

test("a title and messages in any language are shown and counted as written", () => {
  const title = "Şifre sıfırlama ekranı — パスワード";
  const r = receiptOf({
    "s1.jsonl": [human(0, title), assistant(1, "a", { out: 10 }), human(2, "Teşekkürler 🙏"), assistant(3, "b", { out: 5 })],
  });
  assert.equal(r.messages, 2);
  assert.equal(r.totals.tokens, 15);
  assert.equal(r.title, title);
  assert.ok(renderReceipt(r).includes(title));
  const row = { sessionId: "s1", title: r.title, lastActivityMs: r.messages, state: r.state, totalUsd: r.totals.costUsd };
  assert.ok(renderList([row], 1).includes(title));
});
