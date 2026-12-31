// What the dashboard's statistics work out: cents that add up, columns, and amounts no column holds.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  across,
  amountText,
  board,
  columns,
  columnsOf,
  dotCents,
  peak,
  periodName,
  range,
  rowAmount,
  step,
} from "../src/board.js";
import type { PeriodStats, Stats, Sum } from "../src/stats.js";

const sum = (costUsd: number, extra: Partial<Sum> = {}): Sum => ({ tokens: 100, costUsd, known: true, ...extra });
const none = (): Sum => ({ tokens: 0, costUsd: 0 });

function row(period: string, lines: Partial<Record<"first" | "later" | "reread" | "gap", Sum>>, extra: Partial<PeriodStats> = {}): PeriodStats {
  const all = { first: none(), later: none(), reread: none(), gap: none(), ...lines };
  const total = Object.values(all).reduce((a, b) => a + b.costUsd, 0);
  return {
    period,
    tokens: 300,
    costUsd: total,
    known: true,
    sessions: 1,
    unreadableCost: 0,
    unreadableTotal: 0,
    unreadableTokens: 0,
    models: {},
    providers: { "claude-code": sum(total) },
    lines: all,
    ...extra,
  };
}

test("the headline is rounded first, and lines, models and apps add up to it", () => {
  const made = board(
    row(
      "2026-12-30",
      { first: sum(0.004), later: sum(0.004), reread: sum(0.004) },
      { models: { a: sum(0.006), b: sum(0.006) }, providers: { "claude-code": sum(0.006), other: sum(0.006) } },
    ),
  );
  assert.equal(made.total.cents, 1);
  const cents = (list: { cents: number }[]) => list.reduce((a, x) => a + x.cents, 0);
  assert.equal(cents(Object.values(made.lines)), 1);
  assert.equal(cents(made.models.map(([, a]) => a)), 1);
  assert.equal(cents(made.providers.map(([, a]) => a)), 1);
  // A line that rounds to nothing but cost something is not shown as zero, and keeps a dot.
  const small = Object.values(made.lines).find((a) => a.usd > 0 && a.cents === 0)!;
  assert.equal(amountText(small), "<$0.01");
  assert.equal(dotCents(small), 0.4);
});

test("what no call accounts for keeps its line's value, and comes last among the models", () => {
  const made = board(
    row("2026-12", { first: sum(1), gap: sum(2.006) }, { models: { m: sum(1), "": sum(2.006) } }),
  );
  assert.equal(made.total.cents, 301);
  assert.deepEqual(
    made.models.map(([k, a]) => [k, a.cents]),
    [
      ["m", 100],
      ["", 201],
    ],
  );
});

test("a minimum reads 'at least', and nothing known reads 'Could not read'", () => {
  assert.equal(amountText({ cents: 1064, usd: 10.64, tokens: 1, unknown: true }), "at least $10.64");
  assert.equal(amountText({ cents: 0, usd: 0.004, tokens: 1, unknown: true }), "Could not read");
  assert.equal(amountText({ cents: 0, usd: 0, tokens: 1, unknown: true }), "Could not read");
  assert.equal(amountText(rowAmount({ totalUsd: null, unknown: true })), "Could not read");
  assert.equal(amountText(rowAmount({ totalUsd: 0.46, unknown: true })), "at least $0.46");
  assert.equal(amountText(rowAmount({ totalUsd: 0.46, unknown: false })), "$0.46");
});

test("periods: a week starts on Monday, a year has months, and stepping keeps today where it is", () => {
  assert.deepEqual(range("week", "2026-12-30"), ["2026-12-28", "2027-01-04"]);
  assert.deepEqual(range("month", "2026-12-30"), ["2026-12-01", "2027-01-01"]);
  assert.equal(columnsOf("month", "2026-12-30").length, 31);
  assert.deepEqual(columnsOf("year", "2026-12-30").at(-1), { key: "2026-12", start: "2026-12-01", end: "2027-01-01" });
  assert.equal(columnsOf("day", "2026-12-30").length, 0);
  assert.equal(step("week", "2026-12-30", -1, "2026-12-30"), "2026-12-21");
  assert.equal(step("week", "2026-12-21", 1, "2026-12-30"), "2026-12-30");
  assert.equal(step("month", "2026-12-30", -1, "2026-12-30"), "2026-11-01");
  assert.equal(periodName("week", "2026-12-30").replace(/\s/g, " "), "Dec 28, 2026 – Jan 3, 2027");
  assert.equal(periodName("day", "2026-12-30"), "Wednesday, December 30, 2026");
});

test("columns know the days without records and the days to come", () => {
  const stats: Stats = { periods: [row("2026-12-29", { first: sum(1) })], across: [] };
  const made = columns("week", "2026-12-30", stats, { first: "2026-12-29", collected: "2026-12-31", today: "2026-12-30" });
  assert.deepEqual(
    made.map((c) => [c.none, c.future]),
    [
      [true, false],
      [false, false],
      [false, false],
      [false, true],
      [true, true],
      [true, true],
      [true, true],
    ],
  );
});

test("an amount no column holds counts when all its periods are inside the opened one", () => {
  const stats: Stats = {
    periods: [],
    across: [
      { periods: ["2026-12-28", "2026-12-29"], provider: "claude-code", costUsd: 0.006 },
      { periods: ["2026-12-30", "2026-12-31"], provider: "claude-code", costUsd: 0.006 },
      { periods: ["2026-12-27", "2026-12-29"], provider: "claude-code", costUsd: 5 },
      { periods: [null, "2026-12-29"], provider: "claude-code", costUsd: 5 },
    ],
  };
  const gap = { cents: 901, usd: 9, tokens: 0, unknown: false };
  // Added first, rounded once.
  assert.equal(across("week", "2026-12-30", stats, gap), 1);
  assert.equal(across("month", "2026-12-30", stats, gap), 501);
  // Never more than the line it is part of; under half a cent it is still there.
  assert.equal(across("month", "2026-12-30", stats, { ...gap, cents: 2 }), 2);
  assert.equal(across("week", "2026-12-30", { periods: [], across: [{ ...stats.across[0]!, costUsd: 0.002 }] }, gap), 0.4);
  assert.equal(across("week", "2026-11-30", stats, gap), null);
  const months: Stats = { periods: [], across: [{ periods: ["2026-11", "2026-12"], provider: "claude-code", costUsd: 2 }] };
  assert.equal(across("year", "2026-12-30", months, gap), 200);
});

test("the peak says highest only when every column is whole", () => {
  const known = { first: null, collected: null, today: "2026-12-30" };
  const whole = columns("week", "2026-12-30", { periods: [row("2026-12-28", { first: sum(4.85) })], across: [] }, known);
  assert.equal(peak(whole, (c) => c.start)!.text, "Highest: 2026-12-28, $4.85");
  const partly = row("2026-12-29", {}, { unknown: true, known: false });
  const some = columns("week", "2026-12-30", { periods: [row("2026-12-28", { first: sum(4.85) }), partly], across: [] }, known);
  assert.equal(peak(some, (c) => c.start)!.text, "Largest known amount: 2026-12-28, $4.85");
  const only = columns("week", "2026-12-30", { periods: [partly], across: [] }, known);
  assert.equal(peak(only, (c) => c.start)!.text, "2026-12-29: Could not read");
});

test("columns carry their end, so a period can tell that records start within it", () => {
  const made = columns("year", "2026-12-30", { periods: [], across: [] }, { first: "2026-09-22", collected: "2026-12-31", today: "2026-12-30" });
  assert.deepEqual([made[0]!.start, made[0]!.end, made[11]!.end], ["2026-01-01", "2026-02-01", "2027-01-01"]);
  // What the page asks before it says "Records start on …".
  assert.ok(made.some((c) => c.end <= "2026-09-22"));
});
