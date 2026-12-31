/**
 * Times `list` and `stats` on made-up data: node scripts/bench.mjs [receipts] [calls per receipt].
 * Every tenth session is a fork of the one before it. Run `npm run build` first. Not part of the tests.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error(`bench.mjs needs Node 24 or later (node:sqlite); this is ${process.versions.node}.`);
  process.exit(1);
}
const { Store } = await import("../dist/src/app/store.js");
const { worthKeeping } = await import("../dist/src/collector/collect.js");
const { computeStats } = await import("../dist/src/stats.js");
const { buildReceipt } = await import("../dist/src/receipt.js");

const receipts = Number(process.argv[2] ?? 2000);
const perReceipt = Number(process.argv[3] ?? 50);
const dir = mkdtempSync(join(tmpdir(), "kvitto-bench-"));
const store = await Store.open(join(dir, "receipts.db"));
const call = (session, i) => ({
  id: `msg-${session}-${i}`,
  model: "claude-opus-5-6",
  timeMs: Date.UTC(2026, 0, 1) + session * 3_600_000 + i * 60_000,
  turn: i,
  writeDurationUnknown: 0,
  speed: null,
  region: null,
  webSearches: 0,
  tokens: { fresh: 100, write5m: 200, write1h: 0, read: 3000, output: 400 },
  cost: { read: 0.01, rest: 0.02 },
});
for (let s = 0; s < receipts; s++) {
  const fork = s % 10 === 9;
  const own = Array.from({ length: perReceipt }, (_, i) => call(s, i));
  store.put({
    provider: "claude-code",
    sessionId: `s${s}`,
    title: "made up",
    titleSource: "prompt",
    calls: fork ? [...Array.from({ length: perReceipt }, (_, i) => call(s - 1, i)), ...own] : own,
    lastActivityMs: own.at(-1).timeMs,
    answered: true,
    durationMs: 60_000,
    providerCostUsd: null,
    providerRecord: null,
    unreadableLines: 0,
    unreadableFiles: 0,
    sharedCalls: 0,
    copied: [],
    missingSource: false,
    limitHit: false,
    keptFromEarlier: false,
    sources: fork ? [`s${s - 1}`] : [],
    neededSources: fork ? [`s${s - 1}`] : [],
    files: [{ id: `s${s}.jsonl`, size: 1, mtimeMs: 1, hash: "x", own: true }],
    complete: true,
    collectorVersion: 4,
    priceVersion: "2026-12-30",
    readStartedMs: 1,
  });
}

/** As the app does it, the answer's JSON included; the first time, nothing is cached. */
const timed = (name, work) => {
  store.shared = undefined;
  const start = performance.now();
  JSON.stringify(work());
  console.log(`${name}: ${((performance.now() - start) / 1000).toFixed(2)} s`);
};
console.log(`${receipts} receipts, ${store.all().reduce((n, p) => n + p.calls.length, 0)} counted calls`);
const receipt = (p) => buildReceipt(p, { now: new Date(), idleHours: 24 });
timed("list", () => store.all().filter(worthKeeping).slice(0, 20).map(receipt));
timed("list --all", () => store.all().filter(worthKeeping).map(receipt));
timed("stats", () => computeStats(store.all(), "month", "Europe/Istanbul"));
store.close();
rmSync(dir, { recursive: true, force: true });
