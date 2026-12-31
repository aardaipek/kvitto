import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReceipt, type Receipt } from "../src/receipt.js";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { claudeAdapter } from "../src/providers/claude.js";
import { priceAt } from "../src/pricing.js";
import { renderReceipt } from "../src/render.js";
import { assistant, at, human, makeRoot, toolResult, usage, user, type Line } from "./helpers.js";

const LATER = new Date(at(10_000));

function receiptOf(files: Record<string, Line[]>, id = "s1", now = LATER): Receipt {
  const root = makeRoot(files);
  const ref = claudeAdapter.listSessions(root).find((r) => r.id === id);
  assert.ok(ref);
  return buildReceipt(claudeAdapter.readSession(ref, root), { now, idleHours: 24 });
}

const sum = (r: Receipt) =>
  (r.lines.first.tokens ?? NaN) + (r.lines.later.tokens ?? NaN) + (r.lines.reread.tokens ?? NaN);

test("splits tokens into three lines, each token exactly once", () => {
  const r = receiptOf({
    "s1.jsonl": [
      human(0),
      assistant(1, "a", { fresh: 1000, w1: 2000, read: 0, out: 500 }),
      human(2),
      assistant(3, "b", { fresh: 100, w5: 200, read: 3000, out: 50 }),
    ],
  });
  assert.equal(r.messages, 2);
  assert.equal(r.lines.first.tokens, 3500);
  assert.equal(r.lines.later.tokens, 350);
  assert.equal(r.lines.reread.tokens, 3000);
  assert.equal(r.totals.tokens, sum(r));
  // Opus 5.6: input 4, write5m 5, write1h 8, read 0.20, output 20 USD per MTok
  assert.ok(Math.abs(r.lines.first.costUsd! - (1000 * 4 + 2000 * 8 + 500 * 20) / 1e6) < 1e-12);
  assert.ok(Math.abs(r.lines.later.costUsd! - (100 * 4 + 200 * 5 + 50 * 20) / 1e6) < 1e-12);
  assert.ok(Math.abs(r.lines.reread.costUsd! - (3000 * 0.2) / 1e6) < 1e-12);
});

test("merges repeated lines of one message.id, largest value per field", () => {
  const r = receiptOf({
    "s1.jsonl": [
      human(0),
      assistant(1, "a", { fresh: 10, out: 1 }, { stop: null }),
      assistant(1, "a", { fresh: 10, out: 40 }),
      assistant(1, "a", { fresh: 10, out: 40 }),
    ],
  });
  assert.equal(r.totals.tokens, 50);
});

test("adds subagent files and assigns them to the message that started them", () => {
  const r = receiptOf({
    "s1.jsonl": [human(0), assistant(1, "a", { out: 10 }), human(5), assistant(6, "b", { out: 20 })],
    "s1/subagents/agent-x.jsonl": [assistant(2, "c", { out: 100 }), assistant(8, "d", { out: 1000 })],
  });
  assert.equal(r.lines.first.tokens, 1110);
  assert.equal(r.lines.later.tokens, 20);
});

test("a call copied into a forked session is counted only in the original", () => {
  const files = {
    "s1.jsonl": [human(0), assistant(1, "a", { out: 10 })],
    "s2.jsonl": [
      { type: "derived-from", sessions: [{ type: "claude_code_session", id: "s1", via: "fork" }] },
      human(0),
      assistant(1, "a", { out: 10 }),
      human(2),
      assistant(3, "b", { out: 7 }),
    ],
  };
  assert.equal(receiptOf(files, "s1").totals.tokens, 10);
  const fork = receiptOf(files, "s2");
  assert.equal(fork.totals.tokens, 7);
  assert.equal(fork.messages, 1);
  assert.ok(fork.warnings.some((w) => w.kind === "sharedCalls"));
});

test("5 minute and 1 hour cache writes are priced differently", () => {
  const r = receiptOf({ "s1.jsonl": [human(0), assistant(1, "a", { w5: 1_000_000, w1: 1_000_000 })] });
  assert.equal(r.totals.costUsd, 5 + 8);
});

test("long prompt tier, fast mode, US region and web search are applied per call", () => {
  const cost = (u: Parameters<typeof assistant>[2], model: string) =>
    receiptOf({ "s1.jsonl": [human(0), assistant(1, "a", u, { model })] }).totals.costUsd!;
  assert.ok(Math.abs(cost({ fresh: 100_000 }, "claude-haiku-5-5") - 0.01) < 1e-12);
  assert.ok(Math.abs(cost({ fresh: 100_001 }, "claude-haiku-5-5") - 0.0500005) < 1e-12);
  assert.equal(cost({ fresh: 1_000_000, speed: "fast" }, "claude-opus-5-6"), 8);
  assert.ok(Math.abs(cost({ fresh: 1_000_000, geo: "us" }, "claude-opus-5-6") - 4.4) < 1e-12);
  assert.equal(cost({ searches: 3 }, "claude-opus-5-6"), 0.03);
});

test("model names match exactly; only a date suffix is dropped", () => {
  const of = (model: string) =>
    receiptOf({ "s1.jsonl": [human(0), assistant(1, "a", { fresh: 1_000_000 }, { model })] });
  assert.equal(of("claude-haiku-4-5-20260101").totals.costUsd, 1);
  assert.equal(of("claude-opus-5-6-preview").totals.costUsd, null);
});

test("an unknown model shows tokens and says the cost could not be read, never zero", () => {
  const r = receiptOf({
    "s1.jsonl": [human(0), assistant(1, "a", { fresh: 5, out: 5 }, { model: "claude-future-9" })],
  });
  assert.equal(r.totals.tokens, 10);
  assert.equal(r.totals.costUsd, null);
  assert.equal(r.lines.first.costUsd, null);
  const en = renderReceipt(r);
  assert.match(en, /Could not read/);
  assert.doesNotMatch(en, /\$0\.00/);
});

test("a corrupt last line gives a receipt with a warning", () => {
  const r = receiptOf({ "s1.jsonl": [human(0), assistant(1, "a", { out: 5 }), '{"type":"assist'] });
  assert.equal(r.totals.tokens, 5);
  assert.ok(r.warnings.some((w) => w.kind === "unreadableLines"));
  assert.match(renderReceipt(r), /1 line .* could not be read/);
});

test("a file with nothing readable never prints zero", () => {
  const r = receiptOf({ "s1.jsonl": ["{{{"] });
  assert.equal(r.totals.tokens, null);
  assert.equal(r.totals.costUsd, null);
  const out = renderReceipt(r);
  assert.match(out, /Could not read/);
  assert.doesNotMatch(out, /\b0 tokens|\$0/);
});

test("a call without usage makes totals unreadable instead of counting zero", () => {
  const broken = { type: "assistant", timestamp: at(2), message: { id: "b", model: "claude-opus-5-6" } };
  const r = receiptOf({ "s1.jsonl": [human(0), assistant(1, "a", { out: 5 }), broken] });
  assert.equal(r.totals.tokens, null);
  assert.equal(r.totals.costUsd, null);
});

test("machine messages do not count as new messages", () => {
  const r = receiptOf({
    "s1.jsonl": [
      human(0),
      assistant(1, "a", { out: 1 }),
      user(2, "<task-notification>x</task-notification>", { origin: { kind: "task-notification" }, promptSource: "system" }),
      assistant(3, "b", { out: 1 }),
      user(4, "x", { origin: { kind: "peer" }, promptSource: "system", isMeta: true }),
      user(5, "[T3 Code: the agent in T3 thread \"x\" sent this message, not the user.]\n\ny", { promptSource: "sdk" }),
      user(6, "x", { isMeta: true }),
      user(7, "This session is being continued", { isCompactSummary: true }),
      user(8, "<local-command-stdout>x</local-command-stdout>"),
      user(9, "<system-reminder>x</system-reminder>", { promptSource: "sdk" }),
      toolResult(10),
      assistant(11, "c", { out: 1 }),
    ],
  });
  assert.equal(r.messages, 1);
  assert.equal(r.lines.later.tokens, 0);
});

test("a queued human prompt counts; a session opened by an agent still has a first request", () => {
  const queued = (minute: number, prompt: string) => ({
    type: "attachment",
    timestamp: at(minute),
    attachment: { type: "queued_command", commandMode: "prompt", prompt },
  });
  const r = receiptOf({
    "s1.jsonl": [
      user(0, "[T3 Code: the agent in T3 thread \"x\" sent this message, not the user.]\n\ny", { promptSource: "sdk" }),
      assistant(1, "a", { out: 3 }),
      queued(2, "placeholder follow up"),
      assistant(3, "b", { out: 4 }),
    ],
  });
  assert.equal(r.messages, 2);
  assert.equal(r.lines.first.tokens, 3);
  assert.equal(r.lines.later.tokens, 4);
});

test("state: open, done, interrupted", () => {
  const done = [human(0), assistant(1, "a", { out: 1 })];
  assert.equal(receiptOf({ "s1.jsonl": done }, "s1", new Date(at(60))).state, "open");
  assert.equal(receiptOf({ "s1.jsonl": done }).state, "done");
  const cases: Line[][] = [
    [...done, human(2)],
    [...done, user(2, "[Request interrupted by user]")],
    [human(0), assistant(1, "a", { out: 1 }, { stop: "tool_use" })],
    [
      ...done,
      { type: "assistant", timestamp: at(3), isApiErrorMessage: true, message: { id: "e", model: "<synthetic>" } },
    ],
  ];
  for (const lines of cases) assert.equal(receiptOf({ "s1.jsonl": lines }).state, "interrupted");
});

test("title: custom title, then AI title, then first message; control characters removed", () => {
  const body = [human(0, "first placeholder request"), assistant(1, "a", { out: 1 })];
  assert.equal(receiptOf({ "s1.jsonl": body }).title, "first placeholder request");
  assert.equal(receiptOf({ "s1.jsonl": [...body, { type: "ai-title", aiTitle: "Ai" }] }).title, "Ai");
  const custom = [...body, { type: "custom-title", customTitle: "Mine\u001b[31m\n" }, { type: "ai-title", aiTitle: "Ai" }];
  assert.equal(receiptOf({ "s1.jsonl": custom }).title, "Mine [31m");
});

/** Whether Claude Code's figure reached the receipt, as the total or beside it. */
const compared = (r: Receipt) => r.totalFrom === "provider" || r.warnings.some((w) => w.kind === "providerLower");

test("shown shares add up to 100 and shown line costs add up to the shown total", () => {
  const r = receiptOf({
    "s1.jsonl": [
      human(0),
      assistant(1, "a", { fresh: 1_000_001 }),
      human(2),
      assistant(3, "b", { fresh: 1_000_001, read: 20_000_020 }),
    ],
  });
  const out = renderReceipt(r);
  const shares = [...out.matchAll(/(\d+)%/g)].map((m) => Number(m[1]));
  assert.equal(shares.reduce((a, b) => a + b, 0), 100);
  const money = [...out.matchAll(/\$(\d+\.\d\d)/g)].map((m) => Math.round(Number(m[1]) * 100));
  assert.equal(money.slice(1).reduce((a, b) => a + b, 0), money[0]);
});

test("a single message hides the later line", () => {
  const one = receiptOf({ "s1.jsonl": [human(0), assistant(1, "a", { out: 1 })] });
  assert.doesNotMatch(renderReceipt(one), /later message/);
});

const call = (minute: number, id: string, raw: object) => ({
  type: "assistant",
  timestamp: at(minute),
  message: { id, model: "claude-opus-5-6", stop_reason: "end_turn", usage: raw },
});

test("cache writes that are not logged stay unknown, never zero", () => {
  const base = { input_tokens: 1, cache_read_input_tokens: 0, output_tokens: 1 };
  const of = (extra: object) => receiptOf({ "s1.jsonl": [human(0), call(1, "a", { ...base, ...extra })] });
  for (const extra of [{}, { cache_creation: { ephemeral_5m_input_tokens: 5 } }]) {
    const r = of(extra);
    assert.equal(r.totals.tokens, null);
    assert.equal(r.totals.costUsd, null);
    assert.ok(r.warnings.some((w) => w.kind === "unreadableCalls"));
  }
  assert.equal(of({ cache_creation_input_tokens: 5 }).totals.tokens, 7);
  const split = of({ cache_creation: { ephemeral_5m_input_tokens: 2, ephemeral_1h_input_tokens: 3 } });
  assert.equal(split.totals.tokens, 7);
  assert.ok(split.totals.costUsd! > 0);
});

const queued = (minute: number, prompt: string, extra: object = {}) => ({
  type: "attachment",
  timestamp: at(minute),
  attachment: { type: "queued_command", commandMode: "prompt", prompt, ...extra },
});

test("the same text sent twice is two messages", () => {
  const r = receiptOf({
    "s1.jsonl": [
      human(0, "go on"),
      assistant(1, "a", { out: 3 }),
      queued(2, "go on", { source_uuid: "q1" }),
      assistant(3, "b", { out: 4 }),
    ],
  });
  assert.equal(r.messages, 2);
  assert.equal(r.lines.first.tokens, 3);
  assert.equal(r.lines.later.tokens, 4);
});

test("a queued prompt and its own delivery are one message", () => {
  const start = [human(0), assistant(1, "a", { out: 3 })];
  const byId = receiptOf({
    "s1.jsonl": [
      ...start,
      queued(2, "go on", { source_uuid: "q1" }),
      assistant(3, "b", { out: 4 }),
      { ...human(4, "go on"), uuid: "q1" },
      assistant(5, "c", { out: 5 }),
    ],
  });
  assert.equal(byId.messages, 2);
  assert.equal(byId.lines.later.tokens, 5);
  const next = receiptOf({
    "s1.jsonl": [...start, queued(2, "go on"), human(3, "go on"), assistant(4, "b", { out: 4 })],
  });
  assert.equal(next.messages, 2);
  assert.equal(next.lines.later.tokens, 4);
});

test("a fork or resume whose source log is gone says calls may be counted again", () => {
  const derived = (via: string) => [
    { type: "derived-from", sessions: [{ type: "claude_code_session", id: "gone", via }] },
    human(0),
    assistant(1, "a", { out: 10 }),
  ];
  const warns = (via: string) =>
    receiptOf({ "s1.jsonl": derived(via) }).warnings.some((w) => w.kind === "missingSource");
  for (const via of ["fork", "resume"]) assert.ok(warns(via), via);
  for (const via of ["compact", "subprocess", "launch"]) assert.ok(!warns(via), via);
  assert.match(renderReceipt(receiptOf({ "s1.jsonl": derived("fork") })), /may be counted in both receipts/);
});

test("a model id that is an object property name has no price and does not throw", () => {
  for (const model of ["constructor", "toString", "__proto__"]) {
    const r = receiptOf({ "s1.jsonl": [human(0), assistant(1, "a", { fresh: 5 }, { model })] });
    assert.equal(r.totals.costUsd, null);
    assert.deepEqual(r.models, [model]);
  }
});

test("Claude Code's figure is dropped when usage grows after it was written", () => {
  const stale = (files: Record<string, Line[]>) => !compared(receiptOf(files));
  const body = [human(0), assistant(1, "a", { fresh: 1_000_000 })];
  const figure = { type: "cost-state", totalCostUSD: 9 };
  assert.ok(!stale({ "s1.jsonl": [...body, figure, assistant(1, "a", { fresh: 1_000_000 })] }));
  assert.ok(stale({ "s1.jsonl": [...body, figure, assistant(2, "a", { fresh: 1_000_000, out: 9 })] }));
  assert.ok(stale({ "s1.jsonl": [...body, figure], "s1/subagents/agent-x.jsonl": [assistant(3, "c", { out: 1 })] }));
});

test("a fee without tokens is shown, so the lines add up to the total", () => {
  const r = receiptOf({ "s1.jsonl": [human(0), assistant(1, "a", { searches: 3 })] });
  const out = renderReceipt(r);
  assert.match(out, /Estimated total \(USD\) ≈ \$0\.03/);
  assert.match(out, /First message\s+\$0\.03\s+100%/);
});

test("a dated price change applies from its first day, in UTC", () => {
  const prices = [{ input: 1 }, { input: 2, from: "2027-01-12" }];
  const of = (iso: string) => priceAt(prices, Date.parse(iso))!.input;
  assert.equal(of("2027-01-11T23:59:59Z"), 1);
  assert.equal(of("2027-01-12T00:00:00Z"), 2);
  assert.equal(priceAt(prices, null)!.input, 2);
});

test("a queued prompt is kept when the record that matches it is not counted as a message", () => {
  const start = [human(0), assistant(1, "a", { out: 3 })];
  const end = [assistant(4, "b", { out: 4 })];
  const same = "go on";
  const cases: Record<string, Line[]> = {
    "meta record right after": [queued(2, same), user(3, same, { isMeta: true })],
    "meta record with the prompt's id": [queued(2, same, { source_uuid: "q1" }), user(3, same, { isMeta: true, uuid: "q1" })],
    "machine record right after": [queued(2, same), user(3, same, { promptSource: "system" })],
  };
  for (const [name, middle] of Object.entries(cases)) {
    const r = receiptOf({ "s1.jsonl": [...start, ...middle, ...end] });
    assert.equal(r.messages, 2, name);
    assert.equal(r.lines.first.tokens, 3, name);
    assert.equal(r.lines.later.tokens, 4, name);
  }
  // An ignored record in between does not hide the real delivery.
  const r = receiptOf({
    "s1.jsonl": [...start, queued(2, same), user(3, "x", { isMeta: true }), human(3, same), ...end],
  });
  assert.equal(r.messages, 2);
});

const forkOf = (source: string, ...body: Line[]): Line[] => [
  { type: "derived-from", sessions: [{ type: "claude_code_session", id: source, via: "fork" }] },
  human(0),
  ...body,
];
const warnsSource = (r: Receipt) => r.warnings.some((w) => w.kind === "missingSource");

test("a source log that cannot be read in full is named", () => {
  const source = [human(0), assistant(1, "a", { out: 10 })];
  const fork = forkOf("s1", assistant(1, "a", { out: 10 }), assistant(3, "c", { out: 7 }));
  assert.ok(!warnsSource(receiptOf({ "s1.jsonl": source, "s2.jsonl": fork }, "s2")));
  const cut = { "s1.jsonl": [...source, '{"type":"assist'], "s2.jsonl": fork };
  assert.ok(warnsSource(receiptOf(cut, "s2")));
  const cutSubagent = { "s1.jsonl": source, "s1/subagents/agent-x.jsonl": ['{"type":'], "s2.jsonl": fork };
  assert.ok(warnsSource(receiptOf(cutSubagent, "s2")));
  assert.match(renderReceipt(receiptOf(cut, "s2")), /full log of the earlier session could not be read/);
});

test("a source that cannot be opened gives a receipt with the warning", () => {
  const root = makeRoot({
    "s1.jsonl": [human(0), assistant(1, "a", { out: 10 })],
    "s2.jsonl": forkOf("s1", assistant(3, "c", { out: 7 })),
  });
  const source = join(root, "projects", "-demo", "s1.jsonl");
  chmodSync(source, 0);
  try {
    const ref = claudeAdapter.listSessions(root).find((r) => r.id === "s2")!;
    assert.equal(claudeAdapter.readSession(ref, root).missingSource, true);
  } finally {
    chmodSync(source, 0o600);
  }
});

test("copied calls are recognised by the same identity that counts them", () => {
  const noId = {
    type: "assistant",
    uuid: "u1",
    timestamp: at(1),
    message: { model: "claude-opus-5-6", stop_reason: "end_turn", usage: usage({ out: 10 }) },
  };
  const copied = receiptOf(
    { "s1.jsonl": [human(0), noId], "s2.jsonl": forkOf("s1", noId, assistant(3, "c", { out: 7 })) },
    "s2",
  );
  assert.equal(copied.totals.tokens, 7);
  // A row the source does not count must not remove the call from the fork.
  const error = { ...assistant(1, "e", { out: 10 }), isApiErrorMessage: true };
  const kept = receiptOf(
    { "s1.jsonl": [human(0), error], "s2.jsonl": forkOf("s1", assistant(1, "e", { out: 10 })) },
    "s2",
  );
  assert.equal(kept.totals.tokens, 10);
});

test("Claude Code's figure is dropped when a later row changes the price", () => {
  const figure = { type: "cost-state", totalCostUSD: 4 };
  const first = call(1, "a", {
    input_tokens: 1_000_000,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    output_tokens: 0,
  });
  const later = (extra: object) => call(2, "a", { ...first.message.usage, ...extra });
  const of = (extra: object) => receiptOf({ "s1.jsonl": [human(0), first, figure, later(extra)] });
  for (const [extra, cost] of [[{ speed: "fast" }, 8], [{ inference_geo: "us" }, 4.4]] as const) {
    const r = of(extra);
    assert.ok(Math.abs(r.totals.costUsd! - cost) < 1e-12);
    assert.ok(!compared(r));
  }
  // Values that do not change the price keep the comparison.
  const same = receiptOf({
    "s1.jsonl": [human(0), first, { ...figure, totalCostUSD: 5 }, later({ speed: "standard", inference_geo: "global" })],
  });
  assert.ok(compared(same));
});
