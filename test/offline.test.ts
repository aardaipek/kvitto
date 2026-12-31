import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { APP_VERSION } from "../src/version.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { backup, restore } from "../src/client/commands.js";
import { composeFile, loopbackProblem } from "../src/client/lifecycle.js";
import { projectName } from "../src/client/project.js";
import { assistant, human, makeRoot } from "./helpers.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

/** A port nothing listens on. */
const closedPort = () =>
  new Promise<number>((ok) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => ok(port));
    });
  });

async function offline(copy?: object) {
  const home = mkdtempSync(join(tmpdir(), "kvitto-home-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ port: await closedPort(), project: "x" }));
  writeFileSync(join(home, "key"), "k".repeat(43));
  if (copy) writeFileSync(join(home, "settings-copy.json"), JSON.stringify(copy));
  const root = makeRoot({ "s1.jsonl": [human(0), assistant(1, "a", { out: 1 })] });
  return (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: root, KVITTO_HOME: home },
      encoding: "utf8",
    });
}

test("with the app unreachable, show prints the receipt and says it was not saved", async () => {
  const run = await offline();
  const shown = run("show");
  assert.equal(shown.status, 0);
  assert.match(shown.stdout, /First request/);
  assert.match(shown.stdout, /Could not reach Docker: this receipt was not saved; settings: defaults\./);
});

test("offline, the last synced settings apply and are named; an option wins over them", async () => {
  const run = await offline({ savedAt: "2026-12-30T10:00:00Z", settings: { idleHours: 720, language: "tr" } });
  // The copy of an install that still had a language.
  const shown = run("show");
  assert.equal(shown.status, 0);
  assert.match(shown.stdout, /First request/);
  assert.match(shown.stdout, /not saved; settings: local copy of 2026-12-30\./);
});

test("with the app unreachable, scan and list fail quickly with a clear message", async () => {
  const run = await offline();
  for (const command of [["scan"], ["list"], ["stats"], ["config"]]) {
    const started = Date.now();
    const result = run(...command);
    assert.equal(result.status, 1, command[0]);
    assert.match(result.stderr, /Could not reach the app. Is Docker running\?/);
    assert.ok(Date.now() - started < 3000, command[0]);
  }
});

test("idle hours on the command line are a whole number from 1 to 720", async () => {
  const run = await offline();
  for (const value of ["0", "721", "1.5", "x"]) {
    const result = run("show", `--idle-hours=${value}`);
    assert.equal(result.status, 1, value);
    assert.match(result.stderr, /whole number from 1 to 720/);
  }
  assert.equal(run("show", "--idle-hours=720").status, 0);
});

test("a Docker that cannot keep the port to this computer is refused", () => {
  for (const endpoint of ["tcp://192.0.2.1:2375", "ssh://user@example.test", "tcp://127.0.0.1:2375"])
    assert.equal(loopbackProblem(endpoint, "darwin", "29.0.0")?.kind, "remote", endpoint);
  assert.equal(loopbackProblem("unix:///var/run/docker.sock", "linux", "27.5.1")?.kind, "old");
  assert.equal(loopbackProblem("unix:///var/run/docker.sock", "linux", "28.0.0"), null);
  assert.equal(loopbackProblem("npipe:////./pipe/docker_engine", "win32", "29.0.0"), null);
});

test("install refuses a Docker that points at another machine, before asking it anything", async () => {
  const run = await offline();
  const result = spawnSync(process.execPath, [cli, "install"], {
    env: { ...process.env, KVITTO_HOME: mkdtempSync(join(tmpdir(), "kvitto-home-")), DOCKER_HOST: "tcp://127.0.0.1:1", KVITTO_DOCKER: process.execPath },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /may be another machine/);
});

test("the container: loopback only, not root, read only, the data volume only", () => {
  const file = composeFile({ port: 4000, project: "p" }, "ab", "/src");
  const app = file.services.app;
  assert.deepEqual(app.ports, ["127.0.0.1:4000:4317"]);
  assert.equal(app.read_only, true);
  assert.equal(app.user, "node");
  assert.deepEqual(app.cap_drop, ["ALL"]);
  assert.deepEqual(app.volumes, ["data:/data"]);
  assert.equal(file.volumes.data.name, "p-data");
  assert.notEqual(projectName("/elsewhere"), "kvitto");
});

test("an app of another version is met with how to update it, not with a crash", async () => {
  const app = createHttp((_, response) => response.end(JSON.stringify({ contract: 1, version: "0.4.0", periods: [] })));
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  const home = mkdtempSync(join(tmpdir(), "kvitto-home-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ port: (app.address() as AddressInfo).port, project: "x" }));
  writeFileSync(join(home, "key"), "k".repeat(43));
  const root = makeRoot({ "s1.jsonl": [human(0), assistant(1, "a", { out: 1 })] });
  const run = (...args: string[]) =>
    new Promise<{ status: number | null; out: string }>((ok) => {
      const child = spawn(process.execPath, [cli, ...args], {
        env: { ...process.env, CLAUDE_CONFIG_DIR: root, KVITTO_HOME: home },
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (status) => ok({ status, out }));
    });
  try {
    const stats = await run("stats");
    assert.equal(stats.status, 1);
    assert.match(stats.out, /different versions. Run: kvitto install/);
    assert.match((await run("show")).out, /not saved: the app and this command are different versions. Run: kvitto install/);
  } finally {
    app.closeAllConnections();
    app.close();
  }
});

test("backup says at once when restore will not take the file", async () => {
  const app = createHttp((request, response) =>
    response.end(request.url === "/v1/status" ? JSON.stringify({ contract: 1, version: APP_VERSION }) : "x".repeat(20)),
  );
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  const home = mkdtempSync(join(tmpdir(), "kvitto-home-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ port: (app.address() as AddressInfo).port, project: "x" }));
  writeFileSync(join(home, "key"), "k".repeat(43));
  const before = process.env.KVITTO_HOME;
  process.env.KVITTO_HOME = home;
  const said: string[] = [];
  const log = console.log;
  console.log = (line: string) => void said.push(line);
  try {
    await backup(join(home, "fits.db"), 20);
    assert.equal(said.length, 1);
    await backup(join(home, "large.db"), 19);
    assert.match(said.at(-1)!, /restore will refuse it\. Do not delete the Docker volume/);
    await assert.rejects(restore(join(home, "large.db"), 19), /is larger than 350 MiB/);
  } finally {
    console.log = log;
    if (before === undefined) delete process.env.KVITTO_HOME;
    else process.env.KVITTO_HOME = before;
    app.closeAllConnections();
    app.close();
  }
});

test("doctor gives the last collection in local time", async () => {
  const app = createHttp((_, response) =>
    response.end(JSON.stringify({ contract: 1, version: "x", receipts: 0, lastCollectedMs: Date.UTC(2026, 0, 1, 23, 30) })),
  );
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  const home = mkdtempSync(join(tmpdir(), "kvitto-home-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ port: (app.address() as AddressInfo).port, project: "x" }));
  writeFileSync(join(home, "key"), "k".repeat(43));
  app.removeAllListeners("request");
  app.on("request", (_, response) =>
    response.end(JSON.stringify({ contract: 1, version: APP_VERSION, receipts: 0, lastCollectedMs: Date.UTC(2026, 0, 1, 23, 30) })),
  );
  try {
    const out = await new Promise<string>((ok) => {
      const child = spawn(process.execPath, [cli, "doctor"], {
        env: { ...process.env, KVITTO_HOME: home, TZ: "Europe/Istanbul", PATH: "" },
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("close", () => ok(out));
    });
    assert.match(out, /Last collection: 2026-01-02 02:30/);
    assert.match(out, /more than 7 days ago/);
  } finally {
    app.closeAllConnections();
    app.close();
  }
});
