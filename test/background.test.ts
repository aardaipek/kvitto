import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { APP_VERSION } from "../src/version.js";
import { assistant, human, makeRoot } from "./helpers.js";

const script = fileURLToPath(new URL("../src/collect-now.js", import.meta.url));

function run(port: number) {
  const home = mkdtempSync(join(tmpdir(), "kvitto-home-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ port, project: "x" }));
  writeFileSync(join(home, "key"), "k".repeat(43));
  const root = makeRoot({ "s1.jsonl": [human(0), assistant(1, "a", { out: 1 })] });
  return {
    home,
    start: () =>
      new Promise<{ status: number | null; out: string }>((done) => {
        const child = spawn(process.execPath, [script], {
          env: { ...process.env, KVITTO_HOME: home, CLAUDE_CONFIG_DIR: root },
        });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        child.on("close", (status) => done({ status, out }));
      }),
  };
}

test("many ends at once make one collector, which goes round once more for those it was busy for", async () => {
  let scans = 0;
  let running = 0;
  let together = 0;
  const app = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const path = request.url!;
      if (path === "/v1/fingerprints") {
        scans++;
        together = Math.max(together, ++running);
      }
      if (path === "/v1/collected") running--;
      const answer =
        path === "/v1/status"
          ? { contract: 1, version: APP_VERSION, receipts: 0, lastCollectedMs: null }
          : path === "/v1/fingerprints"
            ? []
            : path === "/v1/receipts"
              ? { outcome: "stored" }
              : { idleHours: 24, hideOnShare: true };
      response.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
  const at = run((app.address() as AddressInfo).port);
  try {
    const first = at.start();
    while (!scans) await new Promise((done) => setTimeout(done, 50));
    const rest = await Promise.all(Array.from({ length: 8 }, at.start));
    for (const result of [...rest, await first]) assert.deepEqual(result, { status: 0, out: "" });
    // Two passes, then one more round of two for what arrived meanwhile.
    assert.equal(scans, 4);
    assert.equal(together, 1);
    assert.equal(existsSync(join(at.home, "collect.lock")), false);
    assert.equal(existsSync(join(at.home, "collect-wanted")), false);
  } finally {
    app.closeAllConnections();
    app.close();
  }
});

test("with the app unreachable, the collector leaves quietly and holds nothing", async () => {
  const at = run(1);
  const started = Date.now();
  assert.deepEqual(await at.start(), { status: 0, out: "" });
  assert.ok(Date.now() - started < 5000);
  assert.equal(existsSync(join(at.home, "collect.lock")), false);
});
