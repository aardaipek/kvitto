// What the dashboard fetches and shares, without a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { latestOnly, loadScreen, nothingFetched, shareGate, type Get, type Wanted } from "../src/screen.js";

const want = (change: Partial<Wanted>): Wanted => ({ view: "home", open: "", n: "", period: "week", timeZone: "UTC", narrow: false, ...change });

const answers: Record<string, unknown> = {
  "/v1/status": {},
  "/v1/settings": { hideOnShare: true },
  "/v1/list": { count: 1, rows: [{ provider: "claude-code", sessionId: "a" }] },
  "/v1/receipt": {},
  "/v1/stats": { periods: [] },
};
const answer = (path: string) => answers[path.split("?")[0]!];

/** A getter whose answers to `held` wait until released. */
function server(held: string) {
  let release!: () => void;
  const gate = new Promise<void>((ok) => (release = ok));
  const get: Get = async (path) => {
    if (path.startsWith(held)) await gate;
    return answer(path);
  };
  return { get, release };
}

test("a fetch that outlives its screen fills only what it was given and is not the latest", async () => {
  const turn = latestOnly();
  const { get, release } = server("/v1/list");
  const old = nothingFetched();
  const first = turn();
  const late = loadScreen(get, old, want({}));

  // Statistics is opened while the list is still on its way: a new store, a newer turn.
  const now = nothingFetched();
  const second = turn();
  const newer = loadScreen(get, now, want({ view: "stats" }));
  release();
  assert.deepEqual(await late, { statsFailed: false });
  assert.deepEqual(await newer, { statsFailed: false });
  assert.equal(first(), false);
  assert.equal(second(), true);
  assert.equal(old.stats.size, 0);
  assert.deepEqual([...now.stats.keys()].sort(), ["day", "week"]);
});

test("a late, shorter list does not replace a longer one", async () => {
  const into = nothingFetched();
  const short = server("/v1/list?limit=50");
  const first = loadScreen(short.get, into, want({ view: "settings" }));
  await loadScreen(async (path) => (path === "/v1/list?limit=100" ? { count: 90, rows: [] } : answer(path)), into, want({ view: "settings", n: "100" }));
  short.release();
  await first;
  assert.equal(into.limit, 100);
  assert.equal(into.list.count, 90);
});

test("statistics that fail are reported; an expired session is thrown", async () => {
  const failing = (status: number): Get => async (path) => {
    if (path.startsWith("/v1/stats")) throw Object.assign(new Error("no"), { status });
    return answer(path);
  };
  assert.deepEqual(await loadScreen(failing(500), nothingFetched(), want({ view: "stats" })), { statsFailed: true });
  await assert.rejects(loadScreen(failing(401), nothingFetched(), want({ view: "stats" })), { status: 401 });
});

test("sharing hides the title until the setting is read, and when it cannot be", async () => {
  let setting: () => Promise<{ hideOnShare?: unknown }> = async () => ({ hideOnShare: false });
  const gate = shareGate(() => setting());
  const opened = () => new Promise<void>((done) => void gate.open(done));

  await opened();
  assert.deepEqual(gate.state, { hide: false, canShow: false });

  // Turned on elsewhere: the next opening reads it, and shows nothing until it has.
  gate.close();
  setting = async () => ({ hideOnShare: true });
  const reading = opened();
  assert.equal(gate.state, null);
  await reading;
  assert.deepEqual(gate.state, { hide: true, canShow: true });

  for (const unreadable of [async () => Promise.reject(new Error("500")), async () => ({})]) {
    gate.close();
    setting = unreadable;
    await opened();
    assert.deepEqual(gate.state, { hide: true, canShow: false });
  }
});

test("an answer for a window already closed does not count for the next one", async () => {
  const waiting: ((value: { hideOnShare: boolean }) => void)[] = [];
  const gate = shareGate(() => new Promise((ok) => waiting.push(ok)));
  let drawn = 0;
  const first = gate.open(() => drawn++);
  gate.close();
  const second = gate.open(() => drawn++);
  waiting[0]!({ hideOnShare: false });
  await first;
  assert.equal(gate.state, null);
  waiting[1]!({ hideOnShare: true });
  await second;
  assert.deepEqual([gate.state, drawn], [{ hide: true, canShow: true }, 1]);
});
