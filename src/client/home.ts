/** The tool's own folder: port and names, the key (owner only) and a copy of the settings. */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { PRODUCT_NAME } from "../product.js";
import { DEFAULTS, parseSetting, settingText, type Settings } from "../settings.js";

export interface Config {
  port: number;
  /** Docker Compose project; the data volume is named after it. */
  project: string;
}

export const homeDir = (): string => resolve(process.env.KVITTO_HOME || join(homedir(), `.${PRODUCT_NAME}`));

export const paths = (home = homeDir()) => ({
  home,
  config: join(home, "config.json"),
  key: join(home, "key"),
  compose: join(home, "compose.yaml"),
  settings: join(home, "settings-copy.json"),
});

/** Written whole or not at all, readable by the owner only. */
export function writePrivate(path: string, text: string) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  renameSync(temporary, path);
}

export function makeHome(home = homeDir()) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
}

const readJson = (path: string): any => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

/** null: not installed. */
export function loadConfig(): (Config & { key: string }) | null {
  const at = paths();
  const config = readJson(at.config);
  if (!config || !Number.isInteger(config.port) || typeof config.project !== "string") return null;
  try {
    return { port: config.port, project: config.project, key: readFileSync(at.key, "utf8").trim() };
  } catch {
    return null;
  }
}

export function saveSettingsCopy(settings: Settings) {
  writePrivate(paths().settings, JSON.stringify({ savedAt: new Date().toISOString(), settings }));
}

/** The last synced copy, for when the app cannot be reached. null: there is none. */
export function settingsCopy(): { savedAt: string; settings: Settings } | null {
  const copy = readJson(paths().settings);
  if (!copy || typeof copy.savedAt !== "string") return null;
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    const value = parseSetting(key, settingText(copy.settings?.[key]));
    if (value !== null) Object.assign(settings, { [key]: value });
  }
  return { savedAt: copy.savedAt, settings };
}
