import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const built = (path: string) => new URL(`../src/${path}`, import.meta.url).href;

/** Its own tool folder and Claude folder; each step is a new process, as a command would be. */
function setup(settings?: string) {
  const home = mkdtempSync(join(tmpdir(), "kvitto-home-"));
  const claude = mkdtempSync(join(tmpdir(), "kvitto-claude-"));
  const file = join(claude, "settings.json");
  if (settings !== undefined) writeFileSync(file, settings);
  const env: NodeJS.ProcessEnv = { ...process.env, KVITTO_HOME: home, CLAUDE_CONFIG_DIR: claude };
  const run = (code: string, input = "") => {
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `const h = await import(${JSON.stringify(built("client/hook.js"))}); ${code}`],
      { env, input, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  return {
    home,
    claude,
    file,
    env,
    run,
    install: (answer = "y\n") => run("await h.installHook()", answer),
    remove: () => run("h.removeHook()"),
    text: () => readFileSync(file, "utf8"),
    state: () => run("process.stdout.write(h.hookState())"),
  };
}

const commands = (text: string, event: string): string[] =>
  (JSON.parse(text).hooks?.[event] ?? []).flatMap((g: any) => g.hooks.map((h: any) => h.command));

// Odd on purpose: four spaces, other hooks, no newline at the end, an inline list.
const OTHERS = `{
    "model": "x",
    "permissions": { "allow": ["Bash(ls)"] },
    "hooks": {
        "Stop": [{ "hooks": [{ "type": "command", "command": "say done" }] }],
        "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "true" }] }]
    }
}`;

test("nothing is written without a yes", () => {
  for (const answer of ["n\n", "\n", "", "nope\n"]) {
    const at = setup(OTHERS);
    const out = at.install(answer);
    assert.match(out, /Apply these changes to the hook entries\? \[y\/N\]/);
    assert.match(out, /"Interrupt"/);
    assert.match(out, /No hook entries were added/);
    assert.equal(at.text(), OTHERS, JSON.stringify(answer));
  }
});

test("install adds its own lines once; uninstall gives back the same bytes", () => {
  const at = setup(OTHERS);
  assert.equal(at.state(), "missing");
  assert.match(at.install(), /Hook entries added/);
  const added = at.text();
  assert.equal(at.state(), "added");
  for (const event of ["Stop", "Interrupt", "StopFailure"])
    assert.equal(commands(added, event).filter((c) => c.includes("collect-now.js")).length, 1, event);
  assert.equal(commands(added, "Stop")[0], "say done");
  assert.deepEqual(commands(added, "UserPromptSubmit"), ["true"]);
  assert.deepEqual(JSON.parse(added).permissions, { allow: ["Bash(ls)"] });
  assert.equal(readFileSync(join(at.home, "settings-before-hook.json"), "utf8"), OTHERS);
  assert.match(at.install(), /already in/);
  assert.equal(at.text(), added);
  assert.match(at.remove(), /Hook entries removed/);
  assert.equal(at.text(), OTHERS);
  assert.equal(at.state(), "missing");
});

test("another active node version is not a change", () => {
  const at = setup(OTHERS);
  at.install();
  const other = at.text().replaceAll(`n='${process.execPath}'`, "n='/elsewhere/bin/node'");
  writeFileSync(at.file, other);
  assert.equal(at.state(), "added");
  assert.match(at.install(), /already in/);
  assert.equal(at.text(), other);
});

test("what was changed after the install stays when the hook is removed", () => {
  const at = setup(OTHERS);
  at.install();
  const changed = JSON.parse(at.text());
  changed.model = "y";
  changed.hooks.Stop.push({ hooks: [{ type: "command", command: "say again" }] });
  writeFileSync(at.file, JSON.stringify(changed, null, 4));
  at.remove();
  const after = JSON.parse(at.text());
  assert.equal(after.model, "y");
  assert.deepEqual(commands(at.text(), "Stop"), ["say done", "say again"]);
  assert.deepEqual(Object.keys(after.hooks), ["Stop", "UserPromptSubmit"]);
});

test("a missing or empty settings file is as it was afterwards", () => {
  const none = setup();
  none.install();
  assert.equal(commands(none.text(), "Stop").length, 1);
  none.remove();
  assert.equal(existsSync(none.file), false);
  for (const text of ["", "{}\n"]) {
    const at = setup(text);
    at.install();
    at.remove();
    assert.equal(at.text(), text);
  }
});

test("a file that cannot be read as settings is left alone, with the lines to add by hand", () => {
  for (const text of ["{ // note\n}", "[]", '{"hooks": []}', '{"hooks": {"Stop": {}}}']) {
    const at = setup(text);
    const out = at.install();
    assert.match(out, /Could not update .* automatically/, text);
    assert.match(out, /collect-now\.js/);
    assert.equal(at.text(), text);
    assert.equal(at.state(), "missing");
  }
});

test("a linked settings file stays a link", () => {
  const at = setup();
  const real = join(mkdtempSync(join(tmpdir(), "kvitto-dots-")), "settings.json");
  writeFileSync(real, OTHERS);
  symlinkSync(real, at.file);
  at.install();
  assert.ok(lstatSync(at.file).isSymbolicLink());
  assert.match(readFileSync(real, "utf8"), /collect-now\.js/);
  at.remove();
  assert.equal(readFileSync(real, "utf8"), OTHERS);
});

test("the hook line is silent and leaves at once, even with node or the tool gone", () => {
  const at = setup();
  const command = at.run("process.stdout.write(h.hookCommand())");
  const script = fileURLToPath(built("collect-now.js"));
  const gone = join(mkdtempSync(join(tmpdir(), "kvitto-gone-")), "deleted");
  mkdirSync(gone);
  for (const line of [
    command,
    command.replace(script, join(gone, "collect-now.js")),
    command.replace(`n='${process.execPath}'`, `n='${join(gone, "node")}'`),
    command.replace(process.execPath, join(gone, "node")),
  ]) {
    const result = spawnSync("bash", ["-c", line], { env: { ...at.env, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, "", ""], line);
  }
});

test("a link whose target is missing is left as it is", () => {
  const at = setup();
  const target = join(mkdtempSync(join(tmpdir(), "kvitto-dots-")), "settings.json");
  symlinkSync(target, at.file);
  assert.match(at.install(), /Could not update .* automatically/);
  at.remove();
  assert.ok(lstatSync(at.file).isSymbolicLink());
  assert.equal(existsSync(target), false);
});

test("a settings file that may not be written is left alone, with the entries to add by hand", () => {
  for (const [what, mode] of [["file", 0o444], ["file", 0o000], ["folder", 0o500]] as const) {
    const at = setup(OTHERS);
    const path = what === "file" ? at.file : at.claude;
    chmodSync(path, mode);
    try {
      assert.match(at.install(), /Could not update .* automatically/, `${what} ${mode}`);
    } finally {
      chmodSync(path, what === "file" ? 0o600 : 0o700);
    }
    assert.equal(at.text(), OTHERS);
  }
});

test("uninstall stops the container even when the settings file cannot be read or written", () => {
  for (const [what, mode] of [["file", 0o444], ["file", 0o000], ["folder", 0o500]] as const) {
    const at = setup(OTHERS);
    at.install();
    const added = at.text();
    writeFileSync(join(at.home, "config.json"), JSON.stringify({ port: 1, project: "p" }));
    writeFileSync(join(at.home, "key"), "k");
    // A stand-in that records what Docker is asked to do.
    const docker = join(at.home, "docker");
    const asked = join(at.home, "asked");
    writeFileSync(
      docker,
      `#!/bin/sh\ncase "$1" in context) echo unix:///x;; version) echo 29.0.0;; *) echo "$@" >> '${asked}';; esac\n`,
      { mode: 0o700 },
    );
    const path = what === "file" ? at.file : at.claude;
    chmodSync(path, mode);
    let result;
    try {
      result = spawnSync(process.execPath, [fileURLToPath(built("cli.js")), "uninstall"], {
        env: { ...at.env, KVITTO_DOCKER: docker, DOCKER_HOST: "" },
        encoding: "utf8",
      });
    } finally {
      chmodSync(path, what === "file" ? 0o600 : 0o700);
    }
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Could not remove the hook entries from .* automatically/, `${what} ${mode}`);
    assert.match(readFileSync(asked, "utf8"), / down/);
    assert.equal(at.text(), added);
  }
});

test("while the entries are in one settings file, another one is not written", () => {
  const at = setup(OTHERS);
  at.install();
  const added = at.text();
  const backup = () => readFileSync(join(at.home, "settings-before-hook.json"), "utf8");
  const other = mkdtempSync(join(tmpdir(), "kvitto-claude-"));
  at.env.CLAUDE_CONFIG_DIR = other;
  const out = at.install();
  assert.ok(out.includes(at.file), out);
  assert.match(out, /uninstall using the same KVITTO_HOME/);
  assert.equal(existsSync(join(other, "settings.json")), false);
  assert.equal(backup(), OTHERS);
  at.remove();
  assert.equal(at.text(), OTHERS);
  assert.notEqual(at.text(), added);
  at.install();
  assert.match(readFileSync(join(other, "settings.json"), "utf8"), /collect-now\.js/);
});

test("entries that name a node that is gone, with no other node, are not reported as added", () => {
  const at = setup(OTHERS);
  at.install();
  writeFileSync(at.file, at.text().replaceAll(`n='${process.execPath}'`, "n='/elsewhere/bin/node'"));
  at.env.PATH = "/usr/bin:/bin";
  assert.equal(at.state(), "outdated");
  assert.match(at.install(), /Hook entries added/);
  assert.equal(at.state(), "added");
  at.remove();
  // The file had changed since the first install, so only the entries are taken out.
  assert.deepEqual(commands(at.text(), "Stop"), ["say done"]);
});

const newFolder = () => mkdtempSync(join(tmpdir(), "kvitto-claude-"));

test("when a linked settings file loses its target, uninstall forgets it and install can go on", () => {
  const at = setup();
  const target = join(newFolder(), "settings.json");
  writeFileSync(target, OTHERS);
  symlinkSync(target, at.file);
  at.install();
  rmSync(target);
  assert.doesNotMatch(at.remove(), /by hand|Could not remove/);
  assert.ok(lstatSync(at.file).isSymbolicLink());
  assert.equal(existsSync(join(at.home, "hook.json")), false);
  at.env.CLAUDE_CONFIG_DIR = newFolder();
  assert.match(at.install(), /Hook entries added/);
});

test("after the entries are taken out by hand, another settings file can have them", () => {
  const at = setup(OTHERS);
  at.install();
  chmodSync(at.file, 0o444);
  assert.match(at.remove(), /Could not remove the hook entries from/);
  chmodSync(at.file, 0o600);
  writeFileSync(at.file, OTHERS);
  chmodSync(at.file, 0o444);
  at.env.CLAUDE_CONFIG_DIR = newFolder();
  assert.match(at.install(), /Hook entries added/);
});

test("a write that fails leaves no copy of the settings behind", { skip: process.platform !== "darwin" }, () => {
  const at = setup(OTHERS);
  const lock = (flag: "uchg" | "nouchg") => assert.equal(spawnSync("chflags", [flag, at.file]).status, 0);
  const locked = (run: () => string) => {
    lock("uchg");
    try {
      return run();
    } finally {
      lock("nouchg");
    }
  };
  assert.match(locked(() => at.install()), /Could not update .* automatically/);
  assert.deepEqual(readdirSync(at.claude), ["settings.json"]);
  at.install();
  assert.match(locked(() => at.remove()), /Could not remove the hook entries from/);
  assert.deepEqual(readdirSync(at.claude), ["settings.json"]);
});

test("uninstall finds the entries in a configuration folder that was renamed", () => {
  const at = setup(OTHERS);
  at.install();
  const moved = `${at.claude}-moved`;
  renameSync(at.claude, moved);
  at.env.CLAUDE_CONFIG_DIR = moved;
  assert.equal(at.state(), "added");
  assert.match(at.remove(), /Hook entries removed/);
  assert.equal(readFileSync(join(moved, "settings.json"), "utf8"), OTHERS);
  assert.equal(existsSync(join(at.home, "hook.json")), false);
});
