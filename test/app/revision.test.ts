import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "../../src/app/server.js";
import { MIGRATIONS, Store } from "../../src/app/store.js";
import { buildReceipt } from "../../src/receipt.js";
import { renderReceipt } from "../../src/render.js";
import { renderList, renderStats } from "../../src/report.js";
import { computeStats } from "../../src/stats.js";
import { assistant, human, makeRoot } from "../helpers.js";
import { payload, simple } from "./fixtures.js";

const temp = () => mkdtempSync(join(tmpdir(), "kvitto-rev-"));
const open = (dir = temp()) => Store.open(join(dir, "receipts.db"));
const total = (store: Store) =>
  store
    .all()
    .reduce((sum, p) => sum + (buildReceipt(p, { now: new Date(), idleHours: 24 }).totals.tokens ?? 0), 0);

const from = (id: string) => ({ type: "derived-from", sessions: [{ type: "claude_code_session", id, via: "fork" }] });
const a = assistant(1, "a", { out: 10 });
const b = assistant(2, "b", { out: 20 });
const c = assistant(3, "c", { out: 40 });
// Each fork is read while its source's log is missing, so it holds the copied calls.
const s1 = () => payload({ "s1.jsonl": [human(0), a] }, "s1");
const s2 = () => payload({ "s2.jsonl": [from("s1"), human(0), a, b] }, "s2");
const s3 = () => payload({ "s3.jsonl": [from("s2"), human(0), a, b, c] }, "s3");

test("R1: a copied call counts once whatever order a chain of forks is saved in", async () => {
  const all = [s1, s2, s3];
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2], [2, 0, 1], [1, 2, 0], [0, 2, 1]]) {
    const store = await open();
    for (const i of order) store.put(all[i]!());
    assert.equal(total(store), 70, order.join());
    // Reading them again changes nothing.
    for (const i of order) store.put({ ...all[i]!(), readStartedMs: Date.now() + 1000 });
    assert.equal(total(store), 70, order.join());
    store.close();
  }
});

test("R1: a fork keeps the usage its source receipt does not hold", async () => {
  const store = await open();
  store.put(s2());
  // The source lost its call before it was ever saved.
  store.put(payload({ "s1.jsonl": [human(0)] }, "s1"));
  assert.equal(total(store), 30);
  store.close();
});

test("R3: a newer collector may lower counts, after one copy of the data, and only from a whole reading", async () => {
  const dir = temp();
  const store = await open(dir);
  const whole = payload({ "s1.jsonl": [human(0), a, b] });
  const fewer = { ...whole, calls: whole.calls.slice(0, 1) };
  const copies = () => {
    try {
      return readdirSync(join(dir, "backups")).filter((name) => name.startsWith("before-collector-"));
    } catch {
      return [];
    }
  };
  store.put(whole);
  // A newer price table alone lowers nothing.
  store.put({ ...fewer, priceVersion: "9999-01-01", readStartedMs: whole.readStartedMs + 1 });
  assert.equal(total(store), 30);
  const version = whole.collectorVersion + 1;
  const price = { priceVersion: "9999-01-01" };
  store.put({ ...fewer, ...price, collectorVersion: version, complete: false, readStartedMs: whole.readStartedMs + 2 });
  assert.equal(total(store), 30, "an incomplete reading does not replace");
  assert.equal(copies().length, 1);
  const copy = new DatabaseSync(join(dir, "backups", copies()[0]!));
  assert.equal(Number(copy.prepare("SELECT count(*) AS n FROM calls").get()!.n), 2);
  copy.close();
  store.put({ ...fewer, ...price, collectorVersion: version, readStartedMs: whole.readStartedMs + 3 });
  assert.equal(total(store), 10);
  assert.equal(copies().length, 1);
  store.close();
});

test("R4: a SQLite file with the same tables that is not this app's backup changes nothing", async () => {
  const store = await open();
  store.put(simple());
  const foreign = join(temp(), "foreign.db");
  const db = new DatabaseSync(foreign);
  db.exec(MIGRATIONS.join(";"));
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  db.close();
  await assert.rejects(store.restoreFrom(foreign), /not a backup of this app/);
  assert.equal(store.count(), 1);
  store.close();
});

const cli = fileURLToPath(new URL("../../src/cli.js", import.meta.url));

/** The CLI against a real app on this computer, reading the logs under `root`. */
async function cliWith(store: Store, root: string) {
  const listener = createServer();
  await new Promise<void>((ok) => listener.listen(0, "127.0.0.1", ok));
  const port = (listener.address() as AddressInfo).port;
  await new Promise((ok) => listener.close(ok));
  const key = "k".repeat(43);
  const app = createApp({
    store,
    publicPort: port,
    keyHash: createHash("sha256").update(key).digest("hex"),
    workDir: temp(),
  });
  await new Promise<void>((ok) => app.listen(port, "127.0.0.1", ok));
  const home = temp();
  writeFileSync(join(home, "config.json"), JSON.stringify({ port, project: "x" }));
  writeFileSync(join(home, "key"), key);
  const show = (id: string) =>
    new Promise<string>((ok) => {
      const child = spawn(process.execPath, [cli, "show", id], {
        env: { ...process.env, CLAUDE_CONFIG_DIR: root, KVITTO_HOME: home },
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", () => ok(out));
    });
  const close = () => {
    app.closeAllConnections();
    app.close();
    store.close();
  };
  return { show, close };
}

test("R5: show takes an exact id from storage over a longer one in the logs, and refuses an ambiguous start", async () => {
  const store = await open();
  store.put(payload({ "abc.jsonl": [human(0), a] }, "abc"));
  store.put(payload({ "xy1.jsonl": [human(0), a] }, "xy1"));
  const root = makeRoot({ "abcd.jsonl": [human(0), b], "xy2.jsonl": [human(0), c] });
  const { show, close } = await cliWith(store, root);
  try {
    const exact = await show("abc");
    assert.match(exact, /· 10 tokens/);
    assert.match(exact, /no longer on this computer|log/i);
    assert.match(await show("xy"), /xy1.*xy2|xy2.*xy1/);
  } finally {
    close();
  }
});

const x = assistant(1, "x", { out: 13 });
const y = assistant(2, "y", { out: 16 });
const fork = () => payload({ "f.jsonl": [from("o"), human(0), x, y] }, "f");

test("S1: what a source later turns out not to hold counts in the fork again, in either order", async () => {
  const original = payload({ "o.jsonl": [human(0), x] }, "o");
  const newer = {
    ...payload({ "o.jsonl": [human(0), assistant(1, "w", { out: 13 })] }, "o"),
    collectorVersion: original.collectorVersion + 1,
    readStartedMs: original.readStartedMs + 10,
  };
  for (const first of [() => original, fork]) {
    const store = await open();
    store.put(first());
    store.put(first === fork ? original : fork());
    assert.equal(total(store), 29);
    store.put(newer);
    assert.equal(total(store), 42);
    store.close();
  }
});

test("S2: stored, a copy with counts counts when its source has the call without them", async () => {
  const bare = assistant(1, "x", {});
  const source = () =>
    payload({ "o.jsonl": [human(0), { ...bare, message: { ...bare.message, usage: undefined } }, assistant(2, "w", { out: 13 })] }, "o");
  for (const order of [[source, fork], [fork, source]]) {
    const store = await open();
    for (const reading of order) store.put(reading());
    assert.equal(total(store), 42);
    store.close();
  }
});

test("S2: show saves the session a fork was derived from, so copied calls count there", async () => {
  const store = await open();
  const root = makeRoot({ "o.jsonl": [human(0), x], "f.jsonl": [from("o"), human(0), x, y] });
  const { show, close } = await cliWith(store, root);
  try {
    assert.match(await show("f"), /· 16 tokens/);
    assert.equal(store.count(), 2);
    assert.equal(total(store), 29);
  } finally {
    close();
  }
});

/** The source's x, and a fork that read 100 more output tokens of it and has a call of its own. */
const source = () => payload({ "o.jsonl": [human(0), x] }, "o");
const fuller = () => payload({ "f.jsonl": [from("o"), human(0), assistant(1, "x", { out: 113 }), assistant(2, "y", { out: 29 })] }, "f");

test("a copied call counts once, with the fullest counts any copy holds", async () => {
  for (const order of [[source, fuller], [fuller, source]]) {
    const store = await open();
    for (const reading of order) store.put(reading());
    assert.equal(total(store), 142);
    const owner = store.all().find((p) => p.sessionId === "o")!;
    assert.equal(owner.calls[0]!.tokens!.output, 113);
    store.close();
  }
});

test("only sessions linked by their sources are copies of each other", async () => {
  const store = await open();
  store.put(source());
  store.put(fork());
  // The same call id in a session nothing was derived from.
  store.put(payload({ "i.jsonl": [human(0), assistant(1, "x", { out: 113 })] }, "i"));
  assert.equal(total(store), 29 + 113);
  store.close();
});

test("a reading that arrives late never lowers a count, and the mixed receipt is read again", async () => {
  const early = payload({ "s1.jsonl": [human(0), assistant(1, "p", { out: 100 })] });
  const newer = { ...early, collectorVersion: early.collectorVersion + 1 };
  const grown = {
    ...payload({ "s1.jsonl": [human(0), assistant(1, "q", { out: 13 }), assistant(2, "r", { out: 29 }), human(3)] }),
    readStartedMs: early.readStartedMs + 5,
  };
  for (const order of [[grown, newer], [newer, grown]]) {
    const store = await open();
    for (const reading of order) store.put(reading);
    assert.equal(total(store), 142);
    // Below the collector that is installed, so the next scan reads the session again.
    assert.equal(store.fingerprints()[0]!.collectorVersion, early.collectorVersion);
    store.close();
  }
});

/** A call whose cache write is logged without saying how long it lasts. */
const unsplit = (minute: number, id: string, write: number) => {
  const line = assistant(minute, id, {});
  return { ...line, message: { ...line.message, usage: { ...line.message.usage, cache_creation_input_tokens: write, cache_creation: undefined } } };
};
const cents = (usd: number | null) => (usd === null ? null : Math.round(usd * 100));
const made = (p: Parameters<typeof buildReceipt>[0]) => buildReceipt(p, { now: new Date(), idleHours: 24 });

test("a cache write whose duration becomes known is not written twice", async () => {
  const unknown = { "s1.jsonl": [human(0), unsplit(1, "w", 100_000)] };
  const known = assistant(1, "w", { w1: 100_000 });
  const pairs = {
    growing: [payload(unknown), payload({ "s1.jsonl": [human(0), known, human(2)] })],
    forked: [payload(unknown), payload({ "f.jsonl": [from("s1"), human(0), known] }, "f")],
  };
  for (const [name, pair] of Object.entries(pairs))
    for (const order of [pair, [...pair].reverse()]) {
      const store = await open();
      for (const [i, reading] of order.entries())
        store.put({ ...reading, readStartedMs: reading === pair[0] ? 1 : 2 });
      const receipts = store.all().map(made).filter((r) => r.messages);
      assert.deepEqual(receipts.map((r) => [r.totals.tokens, cents(r.totals.costUsd)]), [[100_000, 80]], name);
      store.close();
    }
});

test("a reading with the stored content still says how current the receipt is", async () => {
  const main = [human(0), assistant(1, "a", { fresh: 1_000_000 }), { type: "cost-state", totalCostUSD: 6.2 }];
  const without = payload({ "s1.jsonl": main });
  const withFile = payload({ "s1.jsonl": main, "s1/subagents/agent-x.jsonl": [assistant(2, "x", { fresh: 1_800_000 })] });
  const [a, b, c] = [without, withFile, without].map((p, i) => ({ ...p, readStartedMs: i + 1 }));
  const results = [];
  for (const order of [[a!, b!, c!], [a!, c!, b!]]) {
    const store = await open();
    for (const reading of order) store.put(reading);
    results.push(made(store.all()[0]!));
    store.close();
  }
  assert.deepEqual(results[0], results[1]);
});

test("a session that was not read whole is a minimum everywhere but per model and line", async () => {
  const store = await open();
  store.put(payload({ "s1.jsonl": [human(0), assistant(1, "a", { fresh: 1_000_000 }), "{"] }));
  const [session] = store.all();
  assert.equal(made(session!).partial, true);
  assert.match(renderReceipt(made(session!)), /Estimated total \(USD\) at least \$4\.00/);
  const [month] = computeStats(store.all(), "month", "UTC").periods;
  for (const sum of [month!, month!.providers["claude-code"]!])
    assert.deepEqual([!!sum.known, !!sum.unknown], [true, true]);
  assert.deepEqual([month!.unreadableCost, month!.unreadableTotal], [1, 1]);
  assert.equal(month!.models["Claude Opus 5.6"]!.unknown, undefined);
  assert.equal(month!.lines.first.unknown, undefined);
  assert.match(renderStats(computeStats(store.all(), "month", "UTC"), 10), /Estimated total \(USD\) .*at least \$4\.00/);
  assert.match(renderStats(computeStats(store.all(), "month", "UTC"), 10), /Claude Code .*at least \$4\.00/);
  const listed = await listRows(store);
  assert.deepEqual([listed[0]!.known, listed[0]!.unknown], [true, true]);
  assert.match(renderList(listed, 1), /at least \$4\.00/);
  // Claude Code's own figure is the whole of it.
  store.put(payload({ "s2.jsonl": [human(0), "{", assistant(1, "b", { fresh: 1_000_000 }), { type: "cost-state", totalCostUSD: 9 }] }, "s2"));
  const figured = store.all().find((p) => p.sessionId === "s2")!;
  assert.deepEqual([made(figured).totalFrom, made(figured).partial], ["provider", undefined]);
  store.close();
});

/** The app's answer to `list`. */
async function listRows(store: Store) {
  const key = "k".repeat(43);
  const app = createApp({ store, publicPort: 1, keyHash: createHash("sha256").update(key).digest("hex"), workDir: temp() });
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  const { port } = app.address() as AddressInfo;
  try {
    const body = await new Promise<string>((ok, fail) =>
      request(
        { host: "127.0.0.1", port, path: "/v1/list", headers: { host: "127.0.0.1:1", authorization: `Bearer ${key}` } },
        (response) => {
          let out = "";
          response.on("data", (d) => (out += d));
          response.on("end", () => ok(out));
        },
      )
        .on("error", fail)
        .end(),
    );
    return (JSON.parse(body) as { rows: Parameters<typeof renderList>[0] }).rows as (Parameters<typeof renderList>[0][number] & {
      known: boolean;
      unknown: boolean;
    })[];
  } finally {
    app.closeAllConnections();
    app.close();
  }
}

test("a model name from a restored backup cannot drive the terminal", async () => {
  const dir = temp();
  const store = await open(dir);
  store.put(payload({ "s1.jsonl": [human(0), a] }));
  const backup = join(dir, "backup.db");
  await store.backupTo(backup);
  const edited = new DatabaseSync(backup);
  edited.prepare("UPDATE calls SET model = ?").run("x\u001b]0;owned\u0007y");
  edited.close();
  await store.restoreFrom(backup);
  assert.doesNotMatch(store.get("claude-code", "s1")!.calls[0]!.model, /[\u0000-\u001f]/);
  assert.doesNotMatch(renderStats(computeStats(store.all(), "month", "UTC"), 10), /\u001b|\u0007/);
  store.close();
});

test("a minimum that would show as nothing says it could not be read", () => {
  const sum = { tokens: 10, costUsd: 0.001, known: true, unknown: true };
  const exact = { tokens: 0, costUsd: 0 };
  const period = {
    period: "2026",
    sessions: 1,
    unreadableCost: 1,
    unreadableTotal: 1,
    unreadableTokens: 0,
    ...sum,
    models: { m: sum },
    providers: { "claude-code": sum },
    lines: { first: sum, later: exact, reread: exact, gap: exact },
  };
  assert.doesNotMatch(renderStats({ periods: [period], across: [] }, 10), /at least <|at least \$0\.00/);
});
