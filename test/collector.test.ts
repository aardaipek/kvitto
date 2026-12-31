import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LIMITS, Reader, validSessionId } from "../src/collector/boundary.js";
import { read, upToDate, worthKeeping, type Fingerprint } from "../src/collector/collect.js";
import { claudeAdapter } from "../src/providers/claude.js";
import { parseSetting } from "../src/settings.js";
import { assistant, human, makeRoot } from "./helpers.js";

const body = [human(0), assistant(1, "a", { out: 10 })];
const refOf = (root: string, id: string) => claudeAdapter.listSessions(root).find((r) => r.id === id)!;
const dir = (root: string) => join(root, "projects", "-demo");

test("a session id can hold no path", () => {
  for (const id of ["a/b", "../x", ".", "", "x".repeat(129)]) assert.ok(!validSessionId(id), id);
  assert.ok(validSessionId("1a2b-3c_4D"));
  const root = makeRoot({ "s1.jsonl": body });
  assert.throws(() => claudeAdapter.readSession({ id: "../s1", path: join(dir(root), "s1.jsonl"), modifiedMs: 0 }, root));
});

test("a path outside the log folder, or a link leading out of it, is refused", () => {
  const root = makeRoot({ "s1.jsonl": body });
  const outside = join(root, "secret.jsonl");
  writeFileSync(outside, JSON.stringify(assistant(5, "leak", { out: 1000 })));
  const reader = new Reader(join(root, "projects"));
  assert.throws(() => reader.lines(outside, true, () => assert.fail("read")), /outside/);
  assert.throws(() => reader.lines(join(dir(root), "..", "..", "secret.jsonl"), true, () => assert.fail("read")), /outside/);

  mkdirSync(join(dir(root), "s1", "subagents"), { recursive: true });
  symlinkSync(outside, join(dir(root), "s1", "subagents", "agent-link.jsonl"));
  const session = claudeAdapter.readSession(refOf(root, "s1"), root);
  assert.deepEqual(session.calls.map((c) => c.id), ["a"]);
  assert.equal(session.unreadableFiles, 1);

  symlinkSync(outside, join(dir(root), "s2.jsonl"));
  assert.throws(() => claudeAdapter.readSession(refOf(root, "s2"), root), /outside/);
});

test("passing a limit makes the reading incomplete", () => {
  const root = makeRoot({ "s1.jsonl": [...body, assistant(2, "b", { out: 5 })], "s1/subagents/agent-x.jsonl": body });
  const under = (limits: Partial<typeof LIMITS>) =>
    claudeAdapter.readSession(refOf(root, "s1"), root, { ...LIMITS, ...limits });
  assert.equal(under({}).limitHit, false);
  for (const limits of [{ fileBytes: 100 }, { lineBytes: 100 }, { files: 1 }, { totalBytes: 100 }, { millis: -1 }]) {
    const reading = under(limits);
    assert.equal(reading.limitHit, true, Object.keys(limits)[0]);
    // What was passed over is named, so the receipt says why it may be incomplete.
    assert.ok("lineBytes" in limits ? reading.unreadableLines : reading.unreadableFiles, Object.keys(limits)[0]);
  }
  assert.equal(read(claudeAdapter, refOf(root, "s1"), root).payload.complete, true);
});

test("the fingerprint changes when a subagent file does", () => {
  const root = makeRoot({ "s1.jsonl": body, "s1/subagents/agent-x.jsonl": [assistant(2, "x", { out: 1 })] });
  const first = read(claudeAdapter, refOf(root, "s1"), root).payload;
  const stored: Fingerprint = { ...first, files: first.files };
  const now = () => upToDate(stored, claudeAdapter.ownFiles(refOf(root, "s1"), root), () => claudeAdapter.fileIndex(root));
  assert.ok(now());
  appendFileSync(join(dir(root), "s1", "subagents", "agent-x.jsonl"), "\n" + JSON.stringify(assistant(3, "y", { out: 1 })));
  assert.ok(!now());
  const second = read(claudeAdapter, refOf(root, "s1"), root).payload;
  assert.notDeepEqual(second.files.map((f) => f.hash), first.files.map((f) => f.hash));
  assert.ok(first.files.every((f) => !f.id.includes("/") && f.own));
  rmSync(join(dir(root), "s1"), { recursive: true });
  assert.ok(!upToDate({ ...second }, claudeAdapter.ownFiles(refOf(root, "s1"), root), () => new Map()));
});

test("a session moved to another project folder keeps its file ids", () => {
  const root = makeRoot({ "s1.jsonl": body });
  const before = read(claudeAdapter, refOf(root, "s1"), root).payload;
  mkdirSync(join(root, "projects", "-other"));
  writeFileSync(join(root, "projects", "-other", "s1.jsonl"), body.map((l) => JSON.stringify(l)).join("\n"));
  rmSync(join(dir(root), "s1.jsonl"));
  assert.equal(read(claudeAdapter, refOf(root, "s1"), root).payload.files[0]!.id, before.files[0]!.id);
});

test("idle hours are a whole number from 1 to 720", () => {
  for (const [text, value] of [["1", 1], ["24", 24], ["720", 720]] as const) assert.equal(parseSetting("idleHours", text), value);
  for (const text of ["0", "721", "1.5", "-1", "", " 2", "1e2", "0x10", "abc"])
    assert.equal(parseSetting("idleHours", text), null, text);
});

test("a session with no call and no cost is not kept", () => {
  const empty = { calls: [], complete: true };
  for (const providerCostUsd of [null, 0]) assert.equal(worthKeeping({ ...empty, providerCostUsd }), false);
  assert.equal(worthKeeping({ ...empty, providerCostUsd: 1 }), true);
  assert.equal(worthKeeping({ ...empty, providerCostUsd: null, complete: false }), true);
});
