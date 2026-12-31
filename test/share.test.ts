// What leaves the computer as pasted text: the field list, its order, and what it must never hold.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { claudeAdapter } from "../src/providers/claude.js";
import { buildReceipt } from "../src/receipt.js";
import { renderReceipt } from "../src/render.js";
import { shareFields, shareText, type ReceiptView } from "../src/share.js";
import { APP_VERSION, CONTRACT } from "../src/version.js";
import { assistant, human, makeRoot, type Line } from "./helpers.js";

const view = (files: Record<string, Line[]>, complete?: boolean): ReceiptView => {
  const root = makeRoot(files);
  const session = claudeAdapter.readSession(claudeAdapter.listSessions(root)[0]!, root);
  return {
    ...buildReceipt({ ...session, complete }, { now: new Date("2026-03-01"), idleHours: 24 }),
    provider: "claude-code",
    app: "Claude Code",
    lastActivityMs: session.lastActivityMs,
  };
};
const SECRET = "Zebra-launch-plan";
const titled = [
  { type: "custom-title", customTitle: SECRET },
  human(0, SECRET),
  assistant(1, "a", { fresh: 1_000_000, read: 1_000_000 }),
  human(2),
  assistant(3, "b", { fresh: 500_000 }),
];

test("the shared text holds the fields in order, and a hidden title nowhere", () => {
  const receipt = view({ "s1.jsonl": titled });
  const hidden = shareText(receipt, { hideTitle: true, timeZone: "UTC" });
  assert.equal(
    hidden,
    [
      "Estimated total (USD): ≈ $6.20",
      "2,500,000 tokens",
      "Claude Code session",
      "Status: completed",
      "",
      "First message: $4.00 (65%)",
      "1 later message: $2.00 (32%)",
      "Re-reading earlier text: $0.20 (3%)",
      "",
      "Model: Claude Opus 5.6",
      "Messages: 2",
      "Working time: 2 min",
      "App: Claude Code",
      "Last activity: January 1, 2026",
      "",
      "This estimate uses the session log and standard API prices. Your actual charges may differ. Your subscription may cover this usage.",
    ].join("\n"),
  );
  assert.doesNotMatch(JSON.stringify(shareFields(receipt, { hideTitle: true })), new RegExp(SECRET));
  assert.equal(shareText(receipt, { hideTitle: false }).split("\n")[2], SECRET);
  // Neither the id nor a time of day.
  assert.doesNotMatch(hidden, /s1|\d:\d\d/);
});

test("without a title: the app when hidden, Untitled session when not", () => {
  const receipt = { ...view({ "s1.jsonl": titled }), title: null };
  assert.equal(shareText(receipt, { hideTitle: true }).split("\n")[2], "Claude Code session");
  assert.equal(shareText(receipt, { hideTitle: false }).split("\n")[2], "Untitled session");
});

test("a session that was not read whole: a minimum, and no shares anywhere", () => {
  const receipt = view({ "s1.jsonl": [...titled, "{"] }, false);
  const text = shareText(receipt, { hideTitle: true });
  assert.match(text, /^Estimated total \(USD\): at least \$6\.20$/m);
  assert.doesNotMatch(text, /%/);
  assert.match(text, /This estimate uses the session log/);
  const terminal = renderReceipt(receipt);
  assert.match(terminal, /Estimated total \(USD\) at least \$6\.20/);
  assert.match(terminal, /First message\s+\$4\.00\s+—$/m);
  assert.doesNotMatch(terminal, /%/);
});

test("a minimum that would show as nothing is Could not read, with no source sentence", () => {
  for (const usage of [{ out: 100 }, {}]) {
    const receipt = view({ "s1.jsonl": [human(0), assistant(1, "a", usage), "{"] }, false);
    const text = shareText(receipt, { hideTitle: true });
    assert.match(text, /^Estimated total \(USD\): Could not read$/m);
    assert.doesNotMatch(text, /at least|This estimate|Claude Code reported/);
    assert.match(renderReceipt(receipt), /Estimated total \(USD\) Could not read/);
    assert.doesNotMatch(renderReceipt(receipt), /at least|This estimate/);
  }
});

test("unknown amounts say so, and more models and the amount without a breakdown are listed", () => {
  const text = shareText(
    view({
      "s1.jsonl": [
        human(0),
        assistant(1, "a", { fresh: 1_000_000 }),
        assistant(2, "b", { fresh: 5 }, { model: "claude-future-9" }),
        { type: "cost-state", totalCostUSD: 10 },
      ],
    }),
    { hideTitle: true },
  );
  assert.match(text, /^Estimated total \(USD\): ≈ \$10\.00$/m);
  assert.match(text, /^Claude Opus 5\.6: \$4\.00\nclaude-future-9: Could not read\nCost without a breakdown: Could not read\nMessages: 1$/m);
  assert.match(text, /^Claude Code reported this cost estimate\./m);
  assert.match(text, /^No price is known for claude-future-9\.$/m);
});

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

test("share in the terminal hides the title by default and keeps its notes out of the text", () => {
  const root = makeRoot({ "s1.jsonl": titled });
  const home = mkdtempSync(join(tmpdir(), "kvitto-home-"));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: root, KVITTO_HOME: home },
      encoding: "utf8",
    });
  const shared = run("share", "s1");
  assert.equal(shared.status, 0, shared.stderr);
  assert.match(shared.stdout, /^Estimated total \(USD\): ≈ \$6\.20\n/);
  assert.doesNotMatch(shared.stdout + shared.stderr, new RegExp(SECRET));
  assert.doesNotMatch(shared.stdout, /not saved/);
  assert.match(shared.stderr, /^! The app is not installed: this receipt was not saved/);
  assert.match(run("show", "s1").stdout, new RegExp(SECRET));
  assert.equal(run("share", "zzz").status, 1);
  assert.match(run("open").stderr, /not installed/);
});

/** An installed home whose saved copy says to show titles, and an app that answers as told. null: nothing listens. */
async function installed(answer: RequestListener | null) {
  const app = createServer(answer ?? undefined);
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  const { port } = app.address() as AddressInfo;
  if (!answer) await new Promise((ok) => app.close(ok));
  const home = mkdtempSync(join(tmpdir(), "kvitto-home-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ port, project: "x" }));
  writeFileSync(join(home, "key"), "k".repeat(43));
  const copy = { savedAt: "2026-12-30T10:00:00Z", settings: { idleHours: 24, hideOnShare: false } };
  writeFileSync(join(home, "settings-copy.json"), JSON.stringify(copy));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: makeRoot({ "s1.jsonl": titled }), KVITTO_HOME: home };
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((ok) => {
      const child = spawn(process.execPath, [cli, ...args], { env: { ...env, ...extra } });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (status) => ok({ status, stdout, stderr }));
    });
  const close = () => {
    app.closeAllConnections();
    app.close();
  };
  return { run, close };
}

const status = (version: string) => JSON.stringify({ contract: CONTRACT, version });

test("share hides the title whenever the app cannot give the setting, whatever the saved copy says", async () => {
  const cases: [string, RequestListener | null, RegExp][] = [
    ["no connection", null, /Could not reach Docker/],
    ["another version", (_, response) => response.end(status("0.8.0")), /different versions/],
    [
      "refused",
      (request, response) => {
        if (request.url === "/v1/status") return response.end(status(APP_VERSION));
        response.writeHead(500);
        response.end(JSON.stringify({ error: "internal error" }));
      },
      /This receipt was not saved: internal error/,
    ],
  ];
  for (const [name, answer, note] of cases) {
    const { run, close } = await installed(answer);
    try {
      const shared = await run(["share", "s1"]);
      assert.equal(shared.status, 0, `${name}: ${shared.stderr}`);
      assert.match(shared.stdout, /^Claude Code session$/m, name);
      assert.doesNotMatch(shared.stdout + shared.stderr, new RegExp(SECRET), name);
      assert.match(shared.stderr, note, name);
    } finally {
      close();
    }
  }
});

test("open says when collecting failed and opens the page all the same", { skip: process.platform === "win32" }, async () => {
  for (const failing of ["/v1/fingerprints", "/v1/receipts"]) {
    const answers: Record<string, unknown> = {
      "/v1/status": JSON.parse(status(APP_VERSION)),
      "/v1/settings": { idleHours: 24, hideOnShare: true },
      "/v1/fingerprints": [],
      "/v1/receipts": { outcome: "stored" },
      "/v1/collected": {},
      "/v1/open-code": { code: "made-up" },
    };
    const { run, close } = await installed((request, response) => {
      request.resume();
      if (request.url === failing) response.writeHead(500);
      response.end(JSON.stringify(request.url === failing ? { error: "internal error" } : answers[request.url!]));
    });
    try {
      const opened = await run(["open"], { KVITTO_BROWSER: "true" });
      assert.equal(opened.status, 0, `${failing}: ${opened.stderr}`);
      assert.equal(opened.stderr, "Could not collect some sessions; showing what is already saved. To try again, run: kvitto scan\n", failing);
      assert.match(opened.stdout, /^Opened http:\/\/127\.0\.0\.1:\d+ in your browser\.\n$/, failing);
    } finally {
      close();
    }
  }
});

test("the modules the page loads import only each other", () => {
  const dir = fileURLToPath(new URL("../src/", import.meta.url));
  const shared = ["apps", "render", "share", "strings", "text"];
  assert.ok(readdirSync(dir).includes("share.js"));
  for (const name of shared) {
    for (const [, from] of readFileSync(join(dir, `${name}.js`), "utf8").matchAll(/^(?:import|export)[^;]*?from\s+"([^"]+)"/gm))
      assert.ok(shared.some((other) => from === `./${other}.js`), `${name} imports ${from}`);
  }
});
