/**
 * Random stories of sessions derived from one another: calls without counts, damaged lines, lost files, deleted
 * source logs and a collector upgrade. Each story's readings are saved in several orders. Fixed seeds.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Store, type StoredReceipt } from "../../src/app/store.js";
import type { Receipted } from "../../src/contract.js";
import { buildReceipt } from "../../src/receipt.js";
import { renderStats } from "../../src/report.js";
import { computeStats, PERIODS } from "../../src/stats.js";
import { assistant, human, type Line } from "../helpers.js";
import { figure, payload } from "./fixtures.js";

const STORIES = Number(process.env.KVITTO_STORIES ?? 300);
const ORDERS = 5;

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    shuffle: <T>(items: T[]) => {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j]!, out[i]!];
      }
      return out;
    },
  };
}

interface Made {
  id: string;
  minute: number;
  tokens: number;
  priced: boolean;
  sub: boolean;
}

interface Story {
  readings: Receipted[];
  /** What the next scan sends: each session as it is now, read by the newest collector, last of all. */
  scan: Receipted[];
  /**
   * Calls a damaged session's newer collector no longer counts. A scan cannot read such a session whole, so whether
   * an older reading's count of them stays can depend on what arrived first.
   */
  unsettled: Set<string>;
  /** Calls with readable counts in some reading, which a newer collector did not take back. */
  mustCount: Set<string>;
}

const DAY = 24 * 60;

function story(seed: number): Story {
  const r = random(seed);
  let serial = 0;
  let clock = 0;
  const make = (prefix: string): Made => ({
    id: `${prefix}${++serial}`,
    minute: (clock += r.chance(0.3) ? DAY : 2),
    tokens: r.int(1, 9) * 100_000,
    priced: !r.chance(0.15),
    sub: r.chance(0.2),
  });
  const own = (prefix: string) => Array.from({ length: r.int(1, 3) }, () => make(prefix));
  const some = (calls: Made[]) => calls.slice(0, r.int(1, calls.length));
  const o = own("o");
  const f = [...some(o), ...own("f")];
  const g = [...some(r.chance(0.5) ? f : o), ...own("g")];
  const sessions: [string, string[], Made[]][] = [
    ["o", [], o],
    ["f", ["o"], f],
    // A chain lists only the session it was derived from, or all of them.
    ["g", r.chance(0.5) ? ["f"] : ["f", "o"], g],
  ];
  // The source of g is f or o; without f's receipt nothing would link g to o.
  const upgradeAt = r.int(1, 4);
  const readings: Receipted[] = [];
  const mustCount = new Set<string>();
  const recounted = new Set<string>();
  const scan: Receipted[] = [];
  const unsettled = new Set<string>();

  for (const [id, sources, calls] of sessions) {
    const bare = new Set(calls.filter(() => r.chance(0.15)).map((c) => c.id));
    const times = [1, 2, 3].filter(() => r.chance(0.6));
    if (!times.length) times.push(r.int(1, 3));
    const last = times.at(-1)!;
    let length = r.int(1, calls.length);
    let lost = false;
    // The newer collector no longer takes this one call for usage.
    const takenBack = r.chance(0.2) ? calls[0]!.id : null;
    const broken = new Set<string>();
    // The log only grows: a cost record, once written, stays where it is and the next one is not lower.
    const records = new Map<number, number>();
    let spent = 0;
    for (const time of times) {
      if (time === last) length = calls.length;
      else length = r.int(length, calls.length);
      lost ||= r.chance(0.15);
      const upgraded = time >= upgradeAt;
      const recount = upgraded ? takenBack : null;
      const line = (c: Made): Line => {
        const made = assistant(c.minute, c.id, { fresh: c.tokens }, c.priced ? {} : { model: "claude-future-9" });
        return bare.has(c.id) ? { ...made, message: { ...made.message, usage: undefined } } : made;
      };
      const present = calls.slice(0, length);
      if (r.chance(0.15)) broken.add(present[0]?.id ?? "");
      const main: Line[] = [];
      if (sources.length)
        main.push({ type: "derived-from", sessions: sources.map((s) => ({ type: "claude_code_session", id: s, via: "fork" })) });
      main.push(human(0));
      if (r.chance(0.2)) records.set(length, (spent += r.int(1, 20)));
      for (const [i, c] of calls.slice(0, length).entries()) {
        if (!c.sub) main.push(broken.has(c.id) ? "{broken" : line(c));
        if (records.has(i + 1)) main.push(figure(records.get(i + 1)!));
      }
      const files: Record<string, Line[]> = { [`${id}.jsonl`]: main };
      const sub = present.filter((c) => c.sub);
      if (sub.length && !lost) files[`${id}/subagents/agent-a.jsonl`] = sub.map(line);
      // Whether a source's log is still there when this one is read.
      for (const s of sources) if (r.chance(0.5)) files[`${s}.jsonl`] = [human(0)];
      const reading = payload(files, id);
      readings.push({
        ...reading,
        calls: reading.calls.filter((c) => c.id !== recount),
        collectorVersion: reading.collectorVersion + (upgraded ? 1 : 0),
        readStartedMs: time * 1000 + readings.length,
      });
      for (const c of present)
        if (c.id !== recount && !bare.has(c.id) && !broken.has(c.id) && !(c.sub && lost)) mustCount.add(c.id);
      if (recount) recounted.add(recount);
      if (time === last) {
        scan.push({
          ...reading,
          calls: reading.calls.filter((c) => c.id !== takenBack),
          collectorVersion: reading.collectorVersion + 1,
          readStartedMs: 10_000 + scan.length,
        });
        if (takenBack && (lost || broken.size)) unsettled.add(takenBack);
        if (takenBack) recounted.add(takenBack);
      }
    }
  }
  for (const id of recounted) mustCount.delete(id);
  return { readings, scan, unsettled, mustCount };
}

/** The counts that must not depend on the order; without them, nothing of the unsettled calls. */
const receipts = (all: StoredReceipt[], unsettled: Set<string>) =>
  [...all]
    .sort((a, b) => (a.sessionId < b.sessionId ? -1 : 1))
    .map((p) => {
      const made = buildReceipt(p, { now: new Date(0), idleHours: 0 });
      return {
        session: p.sessionId,
        calls: p.calls
          .filter((c) => !unsettled.has(c.id))
          .map((c) => `${c.id}:${c.tokens?.fresh ?? "?"}`)
          .sort(),
        ...(unsettled.size
          ? {}
          : { cost: made.totals.costUsd === null ? null : Math.round(made.totals.costUsd * 1e6) }),
      };
    });

function checkCounts(all: StoredReceipt[], mustCount: Set<string>, seed: number) {
  const counted = all.flatMap((p) => p.calls.map((c) => c.id));
  assert.equal(counted.length, new Set(counted).size, `story ${seed}: a call counts twice`);
  const readable = new Set(all.flatMap((p) => p.calls.filter((c) => c.tokens).map((c) => c.id)));
  for (const id of mustCount) assert.ok(readable.has(id), `story ${seed}: ${id} is lost`);
}

function checkStats(all: StoredReceipt[], seed: number) {
  const known = all.reduce((sum, p) => {
    const made = buildReceipt(p, { now: new Date(0), idleHours: 0 });
    if (made.totals.costUsd !== null) return sum + made.totals.costUsd;
    return sum + p.calls.reduce((s, c) => s + (c.tokens && c.cost ? c.cost.read + c.cost.rest : 0), 0);
  }, 0);
  const unknown = all.some((p) => buildReceipt(p, { now: new Date(0), idleHours: 0 }).totals.costUsd === null && p.calls.length);
  for (const period of PERIODS) {
    const stats = computeStats(all, period, "UTC");
    const sum =
      stats.periods.reduce((s, p) => s + p.costUsd, 0) + ((stats as { across?: { costUsd: number }[] }).across ?? []).reduce((s, a) => s + a.costUsd, 0);
    assert.ok(Math.abs(sum - known) < 1e-6, `story ${seed}: ${period} periods add up to ${sum}, receipts to ${known}`);
    const out = renderStats(stats, 1000);
    assert.doesNotMatch(out, /\$0\.00/, `story ${seed}: ${period}\n${out}`);
    const total = out.split("\n").find((line) => line.startsWith("Estimated total (USD)"));
    if (total && unknown) assert.match(total, /at least|Could not read/, `story ${seed}: ${period}\n${out}`);
    for (const p of stats.periods) {
      const keys = (session: StoredReceipt, calls: StoredReceipt["calls"]) =>
        computeStats([{ ...session, calls, undetailedUsd: 0 }], period, "UTC").periods.map((q) => q.period);
      const holders = all.filter((session) =>
        session.calls.some((c) => (!c.cost || !c.tokens) && keys(session, [c])[0] === p.period),
      );
      if (!holders.length) continue;
      const row = out.split("\n").find((line) => line.startsWith(p.period ?? "Could not read"))!;
      // Exact only when the period holds the whole of every session it has such a call from.
      const whole = holders.every(
        (session) =>
          buildReceipt(session, { now: new Date(0), idleHours: 0 }).totals.costUsd !== null &&
          keys(session, session.calls).length === 1,
      );
      if (!whole) assert.match(row, /at least|Could not read/, `story ${seed}: ${period} ${p.period}\n${out}`);
    }
  }
}

test("saved in any order the totals are the same, each call counts once and unknown costs stay unknown", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kvitto-inv-"));
  const failures: string[] = [];
  for (let seed = 1; seed <= STORIES; seed++) {
    const { readings, scan, unsettled, mustCount } = story(seed);
    const orders = random(seed * 7919);
    let first: ReturnType<typeof receipts> | undefined;
    try {
      for (let i = 0; i < ORDERS; i++) {
        const path = join(dir, `${seed}-${i}`, "receipts.db");
        const store = await Store.open(path);
        for (const reading of i ? orders.shuffle(readings) : readings) store.put(reading);
        checkCounts(store.all(), mustCount, seed);
        for (const reading of scan) store.put(reading);
        const all = store.all();
        const made = receipts(all, unsettled);
        if (first) assert.deepEqual(made, first, `story ${seed}: order ${i} ends differently`);
        else {
          first = made;
          checkCounts(all, mustCount, seed);
          checkStats(all, seed);
        }
        store.close();
        rmSync(join(dir, `${seed}-${i}`), { recursive: true, force: true });
      }
    } catch (error) {
      failures.push((error as Error).message.slice(0, 2000));
    }
  }
  rmSync(dir, { recursive: true, force: true });
  assert.equal(failures.length, 0, `${failures.length} stories fail:\n${failures.slice(0, 3).join("\n---\n")}`);
});
