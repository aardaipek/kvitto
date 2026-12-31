import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, Store } from "../../src/app/store.js";
import { buildReceipt } from "../../src/receipt.js";
import { computeStats, UNDETAILED } from "../../src/stats.js";
import { assistant, figure, human, payload, simple } from "./fixtures.js";

const temp = () => mkdtempSync(join(tmpdir(), "kvitto-db-"));
const open = async (dir = temp()) => Store.open(join(dir, "receipts.db"));
const totals = (store: Store) =>
  store.all().map((p) => {
    const r = buildReceipt(p, { now: new Date(), idleHours: 24 });
    return [r.sessionId, r.totals.tokens, r.totals.costUsd, r.durationMs, p.undetailedUsd];
  });
const rows = (path: string, table: string) => {
  const db = new DatabaseSync(path);
  const n = Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
  db.close();
  return n;
};

test("a stored receipt reads back the same, with working time and the undetailed amount", async () => {
  const dir = temp();
  const store = await open(dir);
  const sent = simple();
  assert.equal(store.put(sent), "stored");
  const fresh = buildReceipt(sent, { now: new Date(), idleHours: 24 });
  assert.deepEqual(buildReceipt(store.get("claude-code", "s1")!, { now: new Date(), idleHours: 24 }), fresh);
  const [row] = store.all();
  assert.equal(row!.durationMs, 60_000);
  assert.ok(Math.abs(row!.undetailedUsd - 1) < 1e-9);
  store.close();
  const db = new DatabaseSync(join(dir, "receipts.db"));
  const columns = db.prepare("SELECT duration_ms, undetailed_usd FROM receipts").get()!;
  db.close();
  assert.equal(columns.duration_ms, 60_000);
  assert.ok(Math.abs((columns.undetailed_usd as number) - 1) < 1e-9);
});

test("sending the same reading again adds no rows and changes nothing", async () => {
  const dir = temp();
  const store = await open(dir);
  store.put(simple());
  const before = store.get("claude-code", "s1");
  assert.equal(store.put({ ...simple(), readStartedMs: Date.now() + 1000, files: before!.files }), "unchanged");
  store.close();
  assert.equal(rows(join(dir, "receipts.db"), "receipts"), 1);
  assert.equal(rows(join(dir, "receipts.db"), "calls"), 1);
});

const receiptOf = (store: Store, id = "s1") =>
  buildReceipt(store.get("claude-code", id)!, { now: new Date(), idleHours: 24 });
const kinds = (store: Store) => receiptOf(store).warnings.map((w) => w.kind);
/** A reading started `at` that many seconds after the helpers' clock began. */
const read = (files: Parameters<typeof payload>[0], at: number): ReturnType<typeof payload> => ({
  ...payload(files),
  readStartedMs: at * 1000,
});
const one = assistant(1, "a", { out: 10 });
const two = assistant(2, "b", { out: 20 });
const three = assistant(3, "c", { out: 40 });

test("a damaged line does not freeze the receipt: growth gets in and nothing stored is lost", async () => {
  const store = await open();
  store.put(read({ "s1.jsonl": [human(0), one, two, figure(9)] }, 1));
  assert.equal(receiptOf(store).totalFrom, "provider");
  // The line with "b" is now unreadable, and a new call was written after it.
  const grown = { "s1.jsonl": [human(0), one, "{".repeat(400), three] };
  assert.equal(store.put(read(grown, 2)), "merged");
  const r = receiptOf(store);
  assert.equal(r.totals.tokens, 70);
  assert.equal(r.durationMs, null);
  assert.equal(r.totalFrom, "log", "the stored figure is older than the newest call");
  assert.deepEqual(kinds(store), ["unreadableLines", "keptFromEarlier"]);
  assert.equal(store.get("claude-code", "s1")!.complete, false);

  // It keeps growing, and reading it again changes nothing.
  const more = { "s1.jsonl": [...grown["s1.jsonl"], assistant(4, "d", { out: 5 })] };
  const latest = read(more, 3);
  assert.equal(store.put(latest), "merged");
  assert.equal(receiptOf(store).totals.tokens, 75);
  const before = store.get("claude-code", "s1");
  assert.equal(store.put({ ...latest, readStartedMs: 4000 }), "unchanged");
  assert.deepEqual(store.get("claude-code", "s1"), { ...before, readStartedMs: 4000 });
});

test("a lost subagent file does not freeze the receipt, and it stays counted", async () => {
  const store = await open();
  const sub = [assistant(2, "x", { out: 100 })];
  store.put(read({ "s1.jsonl": [human(0), one], "s1/subagents/agent-x.jsonl": sub }, 1));
  const grown = { "s1.jsonl": [human(0), one, three] };
  assert.equal(store.put(read(grown, 2)), "merged");
  assert.equal(receiptOf(store).totals.tokens, 150);
  assert.equal(receiptOf(store).durationMs, null);
  assert.ok(kinds(store).includes("keptFromEarlier"));
  // A later, complete reading must not count as covering the lost file.
  const latest = read({ "s1.jsonl": [human(0), one, three, two] }, 3);
  assert.equal(store.put(latest), "merged");
  assert.equal(receiptOf(store).totals.tokens, 170);
  assert.equal(store.put({ ...latest, readStartedMs: 4000 }), "unchanged");
});

test("Claude Code's figure is used in a merge only when nothing kept can be newer than it", async () => {
  const store = await open();
  const sub = [assistant(2, "x", { out: 100 })];
  store.put(read({ "s1.jsonl": [human(0), one], "s1/subagents/agent-x.jsonl": sub }, 1));
  // Written after a later call: it covers the kept one.
  store.put(read({ "s1.jsonl": [human(0), one, three, figure(9)] }, 2));
  assert.equal(receiptOf(store).totals.costUsd, 9);
  assert.equal(receiptOf(store).totalFrom, "provider");

  const newest = await open();
  newest.put(read({ "s1.jsonl": [human(0), one], "s1/subagents/agent-x.jsonl": [assistant(9, "x", { out: 100 })] }, 1));
  const latest = read({ "s1.jsonl": [human(0), one, two, figure(9)] }, 2);
  newest.put(latest);
  assert.equal(receiptOf(newest).totalFrom, "log", "the kept call is newer than the figure's last known call");
  assert.equal(newest.put({ ...latest, readStartedMs: 3000 }), "unchanged");
});

test("an older reading that arrives late does not undo a newer one", async () => {
  const older = read({ "s1.jsonl": [human(0), one], "s1/subagents/agent-x.jsonl": [assistant(2, "x", { out: 100 })] }, 1);
  const newer = read({ "s1.jsonl": [human(0), one, three, { type: "custom-title", customTitle: "newer" }] }, 2);
  const late = await open();
  late.put(newer);
  assert.equal(late.put(older), "merged");
  assert.equal(late.get("claude-code", "s1")!.title, "newer");
  assert.equal(receiptOf(late).totals.tokens, 150);
  assert.equal(late.put(older), "rejected-older");
  // The other order ends the same.
  const inOrder = await open();
  inOrder.put(older);
  inOrder.put(newer);
  assert.deepEqual(receiptOf(inOrder), receiptOf(late));

  // An older reading with nothing new changes nothing.
  const full = await open();
  full.put(read({ "s1.jsonl": [human(0), one, two] }, 5));
  const before = full.get("claude-code", "s1");
  assert.equal(full.put(read({ "s1.jsonl": [human(0), one] }, 4)), "rejected-older");
  assert.deepEqual(full.get("claude-code", "s1"), before);
});

test("a complete reading that has everything replaces the stored one; a newer collector may count differently", async () => {
  const store = await open();
  store.put(read({ "s1.jsonl": [human(0), one, "{"] }, 1));
  const whole = read({ "s1.jsonl": [human(0), one, two] }, 2);
  assert.equal(store.put(whole), "stored");
  assert.equal(store.get("claude-code", "s1")!.complete, true);
  assert.deepEqual(kinds(store), []);
  // Fewer calls from the same version: kept. From a newer version: its count stands.
  const fewer = { ...whole, calls: whole.calls.slice(0, 1), readStartedMs: 3000 };
  assert.equal(store.put(fewer), "merged");
  assert.equal(receiptOf(store).totals.tokens, 30);
  const reset = await open();
  reset.put(whole);
  assert.equal(reset.put({ ...fewer, collectorVersion: whole.collectorVersion + 1 }), "stored");
  assert.equal(receiptOf(reset).totals.tokens, 10);
});

test("of two readings of the same files the later start wins, whatever order they arrive in", async () => {
  const store = await open();
  const older = { ...simple(), readStartedMs: 1000 };
  const newer = { ...older, readStartedMs: 2000, title: "newer" };
  assert.equal(store.put(newer), "stored");
  assert.equal(store.put({ ...older, title: "older" }), "rejected-older");
  assert.equal(store.get("claude-code", "s1")!.title, "newer");
  // A lower collector or price version loses even when it started later.
  assert.equal(store.put({ ...newer, title: "v0", collectorVersion: 0, readStartedMs: 3000 }), "rejected-older");
  assert.equal(store.put({ ...newer, title: "old prices", priceVersion: "2000-01-01", readStartedMs: 3000 }), "rejected-older");
  assert.equal(store.put({ ...newer, title: "latest", readStartedMs: 3000 }), "stored");
});

test("a copy of a stored call is not counted again when its source log is gone", async () => {
  const store = await open();
  store.put(payload({ "s1.jsonl": [human(0), assistant(1, "a", { out: 10 })] }));
  const fork = payload(
    {
      "s2.jsonl": [
        { type: "derived-from", sessions: [{ type: "claude_code_session", id: "s1", via: "fork" }] },
        human(0),
        assistant(1, "a", { out: 10 }),
        assistant(3, "c", { out: 7 }),
      ],
    },
    "s2",
  );
  assert.equal(fork.missingSource, true);
  store.put(fork);
  const stored = store.get("claude-code", "s2")!;
  assert.deepEqual(stored.calls.map((c) => c.id), ["c"]);
  assert.equal(stored.sharedCalls, 1);
  assert.equal(stored.missingSource, false);
});

test("data survives a schema change, with a copy of the database as it was", async () => {
  const dir = temp();
  let store = await open(dir);
  store.put(simple());
  const before = totals(store);
  store.close();
  store = await Store.open(join(dir, "receipts.db"), [...MIGRATIONS, "ALTER TABLE receipts ADD COLUMN note TEXT"]);
  assert.deepEqual(totals(store), before);
  store.close();
  assert.ok(existsSync(join(dir, "backups", `before-schema-${MIGRATIONS.length + 1}.db`)));
  await assert.rejects(Store.open(join(dir, "receipts.db")), /newer than this app/);
});

test("backup, wipe and restore give the same totals; a file that is not a backup changes nothing", async () => {
  const dir = temp();
  const store = await open(dir);
  store.put(simple());
  store.setSetting("idleHours", 48);
  const before = totals(store);
  const copy = join(temp(), "copy.db");
  await store.backupTo(copy);
  store.close();

  const empty = await open();
  assert.equal(await empty.restoreFrom(copy), 1);
  assert.deepEqual(totals(empty), before);
  assert.equal(empty.settings().idleHours, 48);

  const junk = join(temp(), "junk.db");
  writeFileSync(junk, "not a database");
  await assert.rejects(empty.restoreFrom(junk), /not a backup/);
  const other = join(temp(), "other.db");
  const db = new DatabaseSync(other);
  db.exec(`CREATE TABLE x (a); PRAGMA user_version = ${MIGRATIONS.length}`);
  db.close();
  await assert.rejects(empty.restoreFrom(other), /not a backup of this app/);
  // A row the app cannot read undoes the whole restore.
  const bad = new DatabaseSync(copy);
  bad.exec("UPDATE receipts SET session_id = '../x'");
  bad.close();
  await assert.rejects(empty.restoreFrom(copy), /session id/);
  assert.deepEqual(totals(empty), before);
});

test("statistics: each call on its own day in the given zone, weeks from Monday, the undetailed amount on its own row", async () => {
  const store = await open();
  // 2026-01-01T00:00Z is a Thursday; minute 1380 is 23:00 that day.
  store.put(
    payload({
      "s1.jsonl": [
        human(1379),
        assistant(1380, "a", { fresh: 1_000_000 }),
        assistant(1500, "b", { fresh: 500_000 }, { model: "claude-haiku-4-5" }),
        figure(6),
      ],
    }),
  );
  store.put(payload({ "s2.jsonl": [human(0), assistant(1, "u", { fresh: 7 }, { model: "claude-future-9" })] }, "s2"));
  const all = store.all();
  const days = computeStats(all, "day", "UTC").periods;
  assert.deepEqual(days.map((p) => p.period), ["2026-01-02", "2026-01-01"]);
  const [second, first] = days;
  assert.equal(first!.sessions, 2);
  assert.equal(first!.unreadableCost, 1);
  assert.equal(first!.tokens, 1_000_007);
  assert.equal(first!.costUsd, 4);
  assert.equal(second!.sessions, 1);
  assert.ok(Math.abs(second!.costUsd - 2) < 1e-9);
  assert.ok(Math.abs(second!.models[UNDETAILED]!.costUsd - 1.5) < 1e-9);
  assert.equal(second!.models[UNDETAILED]!.tokens, 0);
  assert.ok(Math.abs(second!.models["Claude Haiku 4.5"]!.costUsd - 0.5) < 1e-9);
  assert.ok(Math.abs(second!.providers["claude-code"]!.costUsd - 2) < 1e-9);
  assert.ok(Math.abs(second!.lines.gap.costUsd - 1.5) < 1e-9);
  // Istanbul is three hours ahead: both calls fall on 2 January.
  assert.deepEqual(computeStats(all, "day", "Europe/Istanbul").periods.map((p) => p.period), ["2026-01-02", "2026-01-01"]);
  assert.equal(computeStats(all, "day", "Europe/Istanbul").periods[0]!.tokens, 1_500_000);
  assert.deepEqual(computeStats(all, "week", "UTC").periods.map((p) => p.period), ["2025-12-29"]);
  assert.deepEqual(computeStats(all, "month", "UTC").periods.map((p) => p.period), ["2026-01"]);
  assert.deepEqual(computeStats(all, "year", "UTC").periods.map((p) => p.period), ["2026"]);
  const year = computeStats(all, "year", "UTC").periods[0]!;
  assert.ok(Math.abs(year.costUsd - 6) < 1e-9);
  const lines = year.lines;
  assert.equal(lines.first.tokens + lines.later.tokens + lines.reread.tokens, year.tokens);
});

test("a setting value the app does not accept reads as the default", async () => {
  const dir = temp();
  (await open(dir)).close();
  const db = new DatabaseSync(join(dir, "receipts.db"));
  db.exec(`INSERT INTO settings VALUES ('idleHours', '0'), ('hideOnShare', 'false')`);
  db.close();
  const store = await open(dir);
  assert.deepEqual(store.settings(), { idleHours: 24, hideOnShare: false });
});

test("a database that still holds a language setting keeps working, also through backup and restore", async () => {
  const dir = temp();
  let store = await open(dir);
  store.put(simple());
  store.close();
  const db = new DatabaseSync(join(dir, "receipts.db"));
  db.exec(`INSERT INTO settings VALUES ('language', '"tr"'), ('idleHours', '48')`);
  db.close();
  store = await open(dir);
  assert.deepEqual(store.settings(), { idleHours: 48, hideOnShare: true });
  store.setSetting("hideOnShare", false);
  const copy = join(temp(), "copy.db");
  await store.backupTo(copy);
  assert.equal(await store.restoreFrom(copy), 1);
  assert.deepEqual(store.settings(), { idleHours: 48, hideOnShare: false });
  assert.equal(totals(store).length, 1);
  store.close();
});

test("statistics mark a period and an app unknown only when their amount there is not the whole", async () => {
  // Minute 0 is Thursday 2026-01-01; 5760 is the Monday after, so 4320 is the week before.
  const week = async (first: number) => {
    const store = await open();
    store.put(
      payload({
        "s1.jsonl": [
          human(first - 1),
          assistant(first, "a", { fresh: 100_000 }),
          assistant(5761, "u", { fresh: 7 }, { model: "claude-future-9" }),
          figure(6),
        ],
      }),
    );
    const [monday, before] = computeStats(store.all(), "week", "UTC").periods;
    store.close();
    return { monday: monday!, before };
  };
  const split = await week(4320);
  for (const sum of [split.monday, split.monday.providers["claude-code"]!])
    assert.deepEqual([sum.costUsd, !!sum.known, !!sum.unknown], [0, false, true]);
  for (const sum of [split.before!, split.before!.providers["claude-code"]!])
    assert.deepEqual([!!sum.known, !!sum.unknown], [true, true]);

  const whole = (await week(5760)).monday;
  for (const sum of [whole, whole.providers["claude-code"]!])
    assert.deepEqual([Math.round(sum.costUsd * 100), !!sum.known, !!sum.unknown], [600, true, false]);
  // The model and the line with the unpriced call still say so.
  assert.equal(whole.models["claude-future-9"]!.unknown, true);
});
