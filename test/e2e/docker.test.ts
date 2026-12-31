// Against a real container, with its own folder, port, containers and volume. Removed afterwards.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { findDocker, runDocker } from "../../src/client/docker.js";
import { projectName } from "../../src/client/project.js";
import { assistant, human, makeRoot } from "../helpers.js";

const cli = fileURLToPath(new URL("../../src/cli.js", import.meta.url));
const docker = findDocker()!;
const home = mkdtempSync(join(tmpdir(), "kvitto-e2e-"));
const project = projectName(home);
const root = makeRoot({
  "s1.jsonl": [human(0, "first"), assistant(1, "a", { fresh: 1_000_000 }), { type: "cost-state", totalCostUSD: 5 }],
  "s2.jsonl": [human(10, "second"), assistant(11, "b", { fresh: 500_000 })],
  "s2/subagents/agent-x.jsonl": [assistant(12, "c", { out: 10 }, { model: "claude-haiku-4-5" })],
});
const env = { ...process.env, KVITTO_HOME: home, CLAUDE_CONFIG_DIR: root, TZ: "UTC" };
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { env, encoding: "utf8" });
const ok = (...args: string[]) => {
  const result = run(...args);
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}${result.stdout}`);
  return result.stdout;
};
const compose = (...args: string[]) =>
  assert.ok(runDocker(docker, ["compose", "-p", project, "-f", join(home, "compose.yaml"), ...args]).ok, args.join(" "));
const totals = () => [ok("list", "--all"), ok("stats", "year")];

after(() => {
  run("uninstall");
  runDocker(docker, ["volume", "rm", "-f", `${project}-data`]);
  runDocker(docker, ["image", "rm", "-f", `${project}:local`]);
  rmSync(home, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

test("receipts survive log deletion, a new container, and backup, wipe and restore", async () => {
  const port = await new Promise<number>((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });
  ok("install", `--port=${port}`);
  assert.equal(statSync(join(home, "key")).mode & 0o777, 0o600);

  // The running container, as Docker reports it.
  const id = runDocker(docker, ["ps", "-q", "--filter", `label=com.docker.compose.project=${project}`]).out;
  const [info] = JSON.parse(runDocker(docker, ["inspect", id]).out);
  assert.deepEqual(info.NetworkSettings.Ports["4317/tcp"], [{ HostIp: "127.0.0.1", HostPort: String(port) }]);
  assert.equal(info.Config.User, "node");
  assert.equal(info.HostConfig.ReadonlyRootfs, true);
  assert.deepEqual(info.HostConfig.CapDrop, ["ALL"]);
  assert.ok(info.HostConfig.SecurityOpt.includes("no-new-privileges:true"));
  assert.deepEqual(info.Mounts.map((m: any) => [m.Type, m.Destination]), [["volume", "/data"]]);
  assert.equal(runDocker(docker, ["exec", id, "id", "-u"]).out, "1000");

  const key = readFileSync(join(home, "key"), "utf8");
  const statusOf = (headers: Record<string, string>) =>
    new Promise<number>((done, fail) => {
      request({ host: "127.0.0.1", port, path: "/v1/status", headers }, (r) => {
        r.resume();
        done(r.statusCode!);
      })
        .on("error", fail)
        .end();
    });
  const auth = { authorization: `Bearer ${key}` };
  assert.equal(await statusOf(auth), 200);
  assert.equal(await statusOf({}), 401);
  assert.equal(await statusOf({ ...auth, host: "example.test" }), 403);
  assert.equal(await statusOf({ ...auth, origin: "https://example.test" }), 403);

  assert.match(ok("scan"), /Sessions found: 2\. Saved: 2\. Unchanged: 0\./);
  assert.match(ok("scan"), /Saved: 0\. Unchanged: 2\./);
  const before = totals();
  assert.match(before[0]!, /first/);
  assert.match(before[1]!, /Cost without a breakdown/);

  rmSync(join(root, "projects", "-demo", "s1.jsonl"));
  assert.deepEqual(totals(), before);
  const gone = ok("show", "s1");
  assert.match(gone, /Estimated total \(USD\) ≈ \$5\.00/);
  assert.match(gone, /this is the saved receipt/);

  compose("up", "-d", "--force-recreate");
  await new Promise((done) => setTimeout(done, 2000));
  assert.deepEqual(totals(), before);

  const file = join(home, "backup.db");
  ok("backup", file);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(run("backup", file).status, 1);
  ok("uninstall");
  assert.ok(runDocker(docker, ["volume", "rm", `${project}-data`]).ok);
  ok("install");
  assert.match(ok("list"), /No receipt is stored yet/);
  assert.match(ok("restore", file), /Restored 2 receipts/);
  assert.deepEqual(totals(), before);
  writeFileSync(join(home, "junk"), "junk");
  assert.equal(run("restore", join(home, "junk")).status, 1);
  assert.deepEqual(totals(), before);

  assert.match(ok("config", "set", "idle-hours", "720"), /idle-hours: 720/);
  assert.equal(run("config", "set", "idle-hours", "721").status, 1);
  assert.match(ok("doctor"), /✓ Port bound to 127\.0\.0\.1 only/);

  // Stopped: the scan fails at once, and the next one brings what was missed.
  compose("stop");
  writeFileSync(
    join(root, "projects", "-demo", "s3.jsonl"),
    [human(20, "third"), assistant(21, "d", { out: 5 })].map((l) => JSON.stringify(l)).join("\n"),
  );
  const down = run("scan");
  assert.equal(down.status, 1);
  assert.match(down.stderr, /Could not reach the app/);
  assert.match(ok("show", "s3"), /was not saved/);
  assert.equal(run("doctor").status, 1);
  compose("up", "-d");
  await new Promise((done) => setTimeout(done, 2000));
  assert.match(ok("scan"), /Saved: 1\./);
});

test("open gives the default browser a code that works once; share prints the saved receipt", async () => {
  ok("install");
  const seen = join(home, "address");
  const browser = join(home, "browser.sh");
  writeFileSync(browser, `#!/bin/sh\nprintf '%s' "$1" > '${seen}'\n`, { mode: 0o700 });
  const opened = spawnSync(process.execPath, [cli, "open"], { env: { ...env, KVITTO_BROWSER: browser }, encoding: "utf8" });
  assert.equal(opened.status, 0, opened.stderr);
  const address = new URL(readFileSync(seen, "utf8"));
  const code = address.searchParams.get("code")!;
  assert.equal(opened.stdout, `Opened ${address.origin} in your browser.\n`);

  const first = await fetch(address, { redirect: "manual" });
  assert.equal(first.status, 303);
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!;
  assert.equal((await fetch(address, { redirect: "manual" })).headers.get("set-cookie"), null);
  const page = await fetch(`${address.origin}/`);
  assert.match(await page.text(), /<title>kvitto<\/title>/);
  assert.equal((await fetch(`${address.origin}/lib/share.js`)).status, 200);
  const list = await fetch(`${address.origin}/v1/list`, { headers: { cookie, "sec-fetch-site": "same-origin" } });
  assert.equal(list.status, 200);
  assert.equal((await fetch(`${address.origin}/v1/backup`, { headers: { cookie, "sec-fetch-site": "same-origin" } })).status, 401);
  const logged = runDocker(docker, ["compose", "-p", project, "-f", join(home, "compose.yaml"), "logs", "--no-color"]);
  for (const secret of [code, cookie.split("=")[1]!]) assert.ok(!(logged.out + logged.error).includes(secret));

  const failed = spawnSync(process.execPath, [cli, "open"], {
    env: { ...env, KVITTO_BROWSER: join(home, "no-such-program") },
    encoding: "utf8",
  });
  assert.equal(failed.status, 1);
  assert.equal(failed.stderr, "Could not open a browser. Set KVITTO_BROWSER to your browser program, then run: kvitto open\n");

  const shared = ok("share", "s2");
  assert.match(shared, /^Estimated total \(USD\): /);
  assert.match(shared, /^Claude Code session$/m);
  assert.doesNotMatch(shared, /second/);
  ok("uninstall");
});

/** The collector runs on its own: look until the list shows it. */
async function listed(pattern: RegExp) {
  for (let i = 0; i < 60; i++) {
    const out = ok("list", "--all");
    if (pattern.test(out)) return out;
    await new Promise((done) => setTimeout(done, 1000));
  }
  assert.fail(`not listed: ${pattern}\n${ok("list", "--all")}`);
}

const write = (name: string, lines: object[]) =>
  writeFileSync(join(root, "projects", "-demo", name), lines.map((l) => JSON.stringify(l) + "\n").join(""), { flag: "a" });

test("after install and a yes, the hook line alone keeps receipts up to date", async () => {
  const settings = join(root, "settings.json");
  const original = '{\n  "model": "x"\n}';
  writeFileSync(settings, original);
  const installed = spawnSync(process.execPath, [cli, "install"], { env, input: "y\n", encoding: "utf8" });
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, /Hook entries added/);
  assert.match(ok("doctor"), /✓ Claude Code hook: added/);
  const line = JSON.parse(readFileSync(settings, "utf8")).hooks.Stop[0].hooks[0].command;
  const fire = () => {
    const started = Date.now();
    const result = spawnSync("bash", ["-c", line], { env, input: "{}", encoding: "utf8" });
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, "", ""]);
    return Date.now() - started;
  };

  write("s4.jsonl", [human(30, "fourth"), assistant(31, "e", { out: 1000 })]);
  fire();
  assert.match(await listed(/fourth/), /completed .*\$0\.02 +fourth/);

  // Resumed: open again, with the new call.
  const now = () => new Date().toISOString();
  write("s4.jsonl", [
    { ...human(0, "more"), timestamp: now() },
    { ...assistant(0, "f", { out: 1000 }), timestamp: now() },
  ]);
  fire();
  assert.match(await listed(/in progress .*fourth/), /\$0\.04 +fourth/);

  compose("stop");
  write("s5.jsonl", [human(40, "fifth"), assistant(41, "g", { out: 5 })]);
  console.log(`# the hook line with the app stopped: ${fire()} ms`);
  compose("up", "-d");
  await new Promise((done) => setTimeout(done, 2000));
  // The next command brings what the hook could not.
  await listed(/fifth/);

  assert.match(ok("uninstall"), /Hook entries removed/);
  assert.equal(readFileSync(settings, "utf8"), original);
});
