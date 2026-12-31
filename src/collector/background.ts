/**
 * The collection no one waits for: started by the Claude Code hook and by read commands. It never prints and never
 * fails loudly. One runs at a time; whoever arrives meanwhile leaves a note, and the running one goes round again.
 */
import { existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Api } from "../client/api.js";
import { homeDir, loadConfig, saveSettingsCopy } from "../client/home.js";
import { claudeAdapter as adapter } from "../providers/claude.js";
import type { Settings } from "../settings.js";
import { scan } from "./collect.js";

/** The log is written asynchronously: a first pass soon, a second one for what was late. */
const SETTLE_MS = 1_000;
const LATE_MS = 10_000;
/** A lock not touched for this long belongs to a collector that hangs or is gone. */
const STALE_MS = 15 * 60_000;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export function lock(path: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx", mode: 0o600 });
      return true;
    } catch {
      try {
        const pid = Number(readFileSync(path, "utf8"));
        // An empty file is a lock being written right now.
        if (Date.now() - statSync(path).mtimeMs < STALE_MS && (!pid || alive(pid))) return false;
        rmSync(path, { force: true });
      } catch {
        // Released meanwhile: try again.
      }
    }
  }
  return false;
}

async function pass(api: Api) {
  await wait(SETTLE_MS);
  await api.status();
  saveSettingsCopy(await api.json<Settings>("GET", "/v1/settings"));
  await scan(api, adapter, adapter.defaultRoot());
  await wait(LATE_MS);
  await scan(api, adapter, adapter.defaultRoot());
}

export async function collect(): Promise<void> {
  const installed = loadConfig();
  if (!installed) return;
  const wanted = join(homeDir(), "collect-wanted");
  const held = join(homeDir(), "collect.lock");
  writeFileSync(wanted, "", { mode: 0o600 });
  // Looked at again after the release: a note may have been left just before it.
  while (existsSync(wanted) && lock(held)) {
    try {
      while (existsSync(wanted)) {
        rmSync(wanted, { force: true });
        utimesSync(held, new Date(), new Date());
        await pass(new Api(installed));
      }
    } finally {
      rmSync(held, { force: true });
    }
  }
}
