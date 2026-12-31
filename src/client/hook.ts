/**
 * The Claude Code hook: one line per event in the user's settings file. Only that line is ever added or removed, the
 * file is written whole or not at all, and a file that cannot be read as settings is left alone.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { PRODUCT_NAME } from "../product.js";
import { claudeAdapter } from "../providers/claude.js";
import { STRINGS as s } from "../strings.js";
import { makeHome, paths, writePrivate } from "./home.js";
import { projectName } from "./project.js";

/** The agent stopped, the person interrupted it, or the API failed. */
export const EVENTS = ["Stop", "Interrupt", "StopFailure"] as const;

const script = fileURLToPath(new URL("../collect-now.js", import.meta.url));

/** Ends the line, so the entry is found again wherever node or this package moved. One per tool folder. */
const marker = () => `# ${PRODUCT_NAME} hook (${projectName(paths().home)})`;

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * The shell puts the collector in its own process group and leaves at once: Claude Code ends the group of a hook it
 * does not wait for (a failed `claude -p`) before Node has started.
 */
export const hookCommand = (node = process.execPath) =>
  `set -m 2>/dev/null; n=${quote(node)}; [ -x "$n" ] || n=node; ` +
  `KVITTO_HOME=${quote(paths().home)} "$n" ${quote(script)} </dev/null >/dev/null 2>&1 & ${marker()}`;

/** Which node runs it may differ (another version is active): the line still works, so it counts as the same. */
const anyNode = (command: string) => command.replace(/ n='.*?'; \[/, " [");

const allows = (path: string, mode: number) => {
  try {
    accessSync(path, mode);
    return true;
  } catch {
    return false;
  }
};

/** Whether the node a line names, or else any `node`, is there to run it. */
function runs(command: string): boolean {
  const named = / n='(.*?)'; \[/.exec(command)?.[1]?.replaceAll("'\\''", "'");
  const found = (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir, "node"));
  return [named ?? "", ...found].some((node) => allows(node, constants.X_OK));
}

const group = () => ({ hooks: [{ type: "command", command: hookCommand(), timeout: 10 }] });

export const snippet = () => JSON.stringify({ hooks: Object.fromEntries(EVENTS.map((e) => [e, [group()]])) }, null, 2);

type Json = Record<string, any>;

const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** null: not a settings file this can edit without guessing. */
function parse(text: string): Json | null {
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (!isObject(value)) return null;
    if (value.hooks === undefined) return value;
    if (!isObject(value.hooks)) return null;
    return EVENTS.every((e) => value.hooks[e] === undefined || Array.isArray(value.hooks[e])) ? value : null;
  } catch {
    return null;
  }
}

const ours = (hook: unknown) => isObject(hook) && typeof hook.command === "string" && hook.command.endsWith(marker());

/** Takes this tool's lines out, and whatever held nothing else. */
function strip(settings: Json) {
  for (const event of EVENTS) {
    const groups: unknown[] | undefined = settings.hooks?.[event];
    if (!groups) continue;
    let removed = false;
    const left = groups.flatMap((g) => {
      if (!isObject(g) || !Array.isArray(g.hooks) || !g.hooks.some(ours)) return [g];
      removed = true;
      const hooks = g.hooks.filter((h) => !ours(h));
      return hooks.length ? [{ ...g, hooks }] : [];
    });
    if (!removed) continue;
    if (left.length) settings.hooks[event] = left;
    else delete settings.hooks[event];
    if (!Object.keys(settings.hooks).length) delete settings.hooks;
  }
}

/** The file's own indent and last newline are kept. */
function format(settings: Json, before: string): string {
  const indent = /\n([ \t]+)\S/.exec(before)?.[1] ?? 2;
  return JSON.stringify(settings, null, indent) + (!before || before.endsWith("\n") ? "\n" : "");
}

/** The text with the hook in it: the same text when it is already there. null: cannot be edited. */
export function withHook(text: string): string | null {
  const settings = parse(text);
  if (!settings) return null;
  const command = anyNode(hookCommand());
  const present = (event: string) => {
    const mine = (settings.hooks?.[event] ?? []).flatMap((g: Json) => (Array.isArray(g?.hooks) ? g.hooks : [])).filter(ours);
    return mine.length === 1 && anyNode(mine[0].command) === command && runs(mine[0].command);
  };
  if (EVENTS.every(present)) return text;
  strip(settings);
  settings.hooks ??= {};
  for (const event of EVENTS) (settings.hooks[event] ??= []).push(group());
  return format(settings, text);
}

export function withoutHook(text: string): string | null {
  const settings = parse(text);
  if (!settings) return null;
  const before = JSON.stringify(settings);
  strip(settings);
  return JSON.stringify(settings) === before ? text : format(settings, text);
}

const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

const recordFile = () => join(paths().home, "hook.json");
const backupFile = () => join(paths().home, "settings-before-hook.json");

/** What the last install changed. `after`: set only while removing the hook may put the backup back byte for byte. */
interface Record_ {
  file: string;
  existed: boolean;
  after: string | null;
}

const record = (): Record_ | null => {
  try {
    return JSON.parse(readFileSync(recordFile(), "utf8"));
  } catch {
    return null;
  }
};

/** Nothing to read there: no file, or a link whose target is gone. */
function absent(file: string): boolean {
  try {
    statSync(file);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** The file the last install wrote; once that is gone (a renamed folder), the one in use now. */
export function settingsFile(): string {
  const written = record()?.file;
  return written && !absent(written) ? written : join(claudeAdapter.defaultRoot(), "settings.json");
}

/** A missing file is empty. It throws for a file that may not be read, and for a link that leads nowhere. */
function readText(file: string): string {
  if (existsSync(file)) return readFileSync(file, "utf8");
  if (lstatSync(file, { throwIfNoEntry: false })) throw new Error("a link without a target");
  return "";
}

/** A linked settings file is written where it is, so it stays a link. */
const target = (file: string) => (existsSync(file) ? realpathSync(file) : file);

/** A file its owner made read only is not to be changed, though the folder would let it be replaced. */
function writable(file: string): boolean {
  const at = target(file);
  if (existsSync(at) && !(statSync(at).mode & 0o200)) return false;
  return allows(dirname(at), constants.W_OK);
}

function writeSettings(file: string, data: string | Buffer) {
  if (!writable(file)) throw new Error("read only");
  const at = target(file);
  const mode = existsSync(at) ? statSync(at).mode & 0o777 : 0o600;
  const temporary = `${at}.${PRODUCT_NAME}-${process.pid}.tmp`;
  try {
    writeFileSync(temporary, data, { mode });
    chmodSync(temporary, mode);
    renameSync(temporary, at);
  } finally {
    // Gone after the rename; after a failure it would be a copy of the settings left behind.
    rmSync(temporary, { force: true });
  }
}

/** Yes only when it is typed: no answer, or no one to ask, is no. */
function ask(question: string): Promise<boolean> {
  return new Promise((done) => {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    lines.on("close", () => done(false));
    lines.question(question, (answer) => {
      done(/^y(es)?$/i.test(answer.trim()));
      lines.close();
    });
  });
}

export async function installHook(): Promise<void> {
  if (process.platform === "win32") return console.log(s.hookWindows);
  const file = join(claudeAdapter.defaultRoot(), "settings.json");
  const manual = () => console.log(s.hookManual(file, snippet()));
  const last = record();
  // One settings file at a time: a second one would leave the first one's entries and backup behind.
  if (last && last.file !== file && mayHold(last.file)) return console.log(s.hookElsewhere(last.file, PRODUCT_NAME));
  let before: string;
  try {
    before = readText(file);
  } catch {
    return manual();
  }
  const next = withHook(before);
  if (next === null) return manual();
  if (next === before) return console.log(s.hookPresent(file));
  if (!writable(file)) return manual();
  console.log(s.hookOffer(file, PRODUCT_NAME, snippet()));
  if (!(await ask(s.hookQuestion))) return console.log(s.hookDeclined);
  // It may have changed while the question was open.
  if (readText(file) !== before) return console.log(s.hookChanged(file));

  makeHome();
  const existed = existsSync(file);
  // A reinstall over what the last one wrote keeps that install's backup: it is the file without the hook.
  const replaces = last?.file === file && last.after === digest(before);
  const clean = withoutHook(before) === before;
  if (!replaces) writePrivate(backupFile(), before);
  try {
    writeSettings(file, next);
  } catch {
    return manual();
  }
  writePrivate(
    recordFile(),
    JSON.stringify({ file, existed: replaces ? last.existed : existed, after: replaces || clean ? digest(next) : null }),
  );
  console.log(s.hookAdded(file, existed && !replaces ? backupFile() : null));
}

/** Whether this tool's entries are, or for all that can be told may be, in that file. */
function mayHold(file: string): boolean {
  if (absent(file)) return false;
  try {
    return readText(file).includes(marker());
  } catch {
    return true;
  }
}

/** false: it has to be done by hand. */
function takeOut(file: string): boolean {
  // No entries to remove, and a link without a target stays as it is.
  if (absent(file)) return true;
  const last = record();
  const before = readText(file);
  if (last?.after === digest(before)) {
    if (!writable(file)) return false;
    if (last.existed) writeSettings(file, readFileSync(backupFile()));
    else rmSync(file);
  } else {
    const next = withoutHook(before);
    if (next === null) return false;
    if (next === before) return true;
    if (!writable(file)) return false;
    writePrivate(backupFile(), before);
    writeSettings(file, next);
  }
  console.log(s.hookRemoved(file));
  return true;
}

/** Never throws: the app is stopped whatever happens to the settings file. */
export function removeHook(): void {
  const file = settingsFile();
  let done = false;
  try {
    done = takeOut(file);
  } catch {
    // Not readable, or not writable after all.
  }
  if (done) rmSync(recordFile(), { force: true });
  else console.log(s.hookRemoveByHand(file, marker()));
}

export type HookState = "added" | "missing" | "outdated" | "disabled";

export function hookState(): HookState {
  let text: string;
  try {
    text = readText(settingsFile());
  } catch {
    return "missing";
  }
  const settings = parse(text);
  if (!settings || withoutHook(text) === text) return "missing";
  if (settings.disableAllHooks === true) return "disabled";
  return withHook(text) === text ? "added" : "outdated";
}

/** The same collection the hook starts, for commands: what Docker missed comes in once it is back. */
export function startCollector() {
  spawn(process.execPath, [script], { detached: true, stdio: "ignore" }).unref();
}
