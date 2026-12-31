import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assistant, human, makeRoot } from "./helpers.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
// An empty folder of its own: the tests must never reach an installed app.
const home = mkdtempSync(join(tmpdir(), "kvitto-home-"));
const run = (root: string, ...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: root, KVITTO_HOME: home },
    encoding: "utf8",
  });

test("show picks the most recent session with model calls, or one by id prefix", () => {
  const root = makeRoot({
    "aaa111.jsonl": [human(0, "older"), assistant(1, "a", { out: 1 })],
    "bbb222.jsonl": [human(0, "newer"), assistant(1, "b", { out: 1 })],
    "ccc333.jsonl": [human(0, "empty")],
  });
  const touch = (name: string, s: number) => utimesSync(join(root, "projects", "-demo", name), s, s);
  touch("aaa111.jsonl", 1000);
  touch("bbb222.jsonl", 2000);
  touch("ccc333.jsonl", 3000);
  assert.match(run(root, "show").stdout, /newer/);
  assert.match(run(root, "show", "aaa").stdout, /older/);
});

test("clear errors for a missing session, an unknown option and no logs", () => {
  const root = makeRoot({ "aaa111.jsonl": [human(0), assistant(1, "a", { out: 1 })] });
  const missing = run(root, "show", "zzz");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /No session/);
  assert.equal(run(root, "show", "--lang", "en").status, 1);
  assert.match(run(root, "show", "--lang", "en").stderr, /Usage:/);
  assert.match(run(root, "show", "--wrong").stderr, /Usage:/);
  assert.equal(run(join(root, "nowhere"), "show").status, 1);
});
