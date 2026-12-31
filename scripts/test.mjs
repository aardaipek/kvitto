// Runs every test. The app's tests need node:sqlite (Node 22.16 or later); on an older Node they run in the same
// Node image the app uses, without a network.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const tests = (dir) =>
  readdirSync(join(repo, dir))
    .filter((name) => name.endsWith(".test.js"))
    .map((name) => `${dir}/${name}`);

// No test may reach an installed app or the person's logs, whatever a test forgets to set.
const scratch = mkdtempSync(join(tmpdir(), "kvitto-run-"));
process.env.KVITTO_HOME = join(scratch, "home");
process.env.CLAUDE_CONFIG_DIR = join(scratch, "claude");
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const run = (command, args, env) => spawnSync(command, args, { cwd: repo, stdio: "inherit", env }).status ?? 1;

let status = run(process.execPath, ["--test", ...tests("dist/test")]);
const app = tests("dist/test/app");
const sqlite = await import("node:sqlite").then(
  (m) => typeof m.backup === "function",
  () => false,
);
if (sqlite) status ||= run(process.execPath, ["--test", ...app]);
else {
  const { findDocker, dockerEnv } = await import("../dist/src/client/docker.js");
  const docker = findDocker();
  if (!docker) {
    console.error("The app tests need Node 22.16 or later, or Docker.");
    process.exit(1);
  }
  console.log("# app tests, in node:24-slim");
  status ||= run(
    docker,
    ["run", "--rm", "--network", "none", "-v", `${repo}:/repo:ro`, "-w", "/repo", "node:24-slim", "node", "--test", ...app],
    dockerEnv(docker),
  );
}
process.exit(status);
