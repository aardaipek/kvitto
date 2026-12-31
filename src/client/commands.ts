import { readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { read, scan, send, worthKeeping, type Reading } from "../collector/collect.js";
import type { Receipted } from "../contract.js";
import { PRODUCT_NAME } from "../product.js";
import { claudeAdapter as adapter } from "../providers/claude.js";
import { appName } from "../apps.js";
import { buildReceipt } from "../receipt.js";
import { renderReceipt } from "../render.js";
import { renderList, renderStats, type ListRow } from "../report.js";
import { DEFAULTS, parseSetting, SETTING_NAMES, settingText, type Settings } from "../settings.js";
import { PERIODS, type Period, type Stats } from "../stats.js";
import { shareText, type ReceiptView } from "../share.js";
import { STRINGS as s } from "../strings.js";
import type { SessionRef } from "../types.js";
import { Api, ApiError, Outdated, Unreachable } from "./api.js";
import { openBrowser } from "./browser.js";
import { Failure } from "./failure.js";
import { loadConfig, saveSettingsCopy, settingsCopy } from "./home.js";

export interface Flags {
  idleHours: number | undefined;
  all: boolean;
}

/** The app, checked to be there. Fails quickly when it is not. */
async function connect(): Promise<Api> {
  const installed = loadConfig();
  if (!installed) throw new Failure(s.notInstalled(PRODUCT_NAME));
  const api = new Api(installed);
  await api.status();
  return api;
}

/** The app's settings, also kept in the local copy for when it cannot be reached. */
async function syncSettings(api: Api): Promise<Settings> {
  const settings = await api.json<Settings>("GET", "/v1/settings");
  saveSettingsCopy(settings);
  return settings;
}

export async function config(args: string[]): Promise<number> {
  const api = await connect();
  const [action, name, value, ...extra] = args;
  let settings: Settings;
  if (action === undefined) settings = await api.json<Settings>("GET", "/v1/settings");
  else {
    if (action !== "set" || value === undefined || extra.length) throw new Failure(s.usage(PRODUCT_NAME));
    if (!Object.hasOwn(SETTING_NAMES, name!)) throw new Failure(s.unknownSetting(name!));
    const key = SETTING_NAMES[name as keyof typeof SETTING_NAMES];
    const parsed = parseSetting(key, value);
    if (parsed === null) throw new Failure(s.idleRange);
    settings = await api.json<Settings>("PUT", "/v1/settings", { [key]: parsed });
  }
  saveSettingsCopy(settings);
  for (const [shown, key] of Object.entries(SETTING_NAMES)) console.log(`${shown}: ${settingText(settings[key])}`);
  return 0;
}

export async function scanCommand(): Promise<number> {
  const api = await connect();
  await syncSettings(api);
  const root = adapter.defaultRoot();
  if (!adapter.listSessions(root).length) throw new Failure(s.noLogs(root));
  const r = await scan(api, adapter, root);
  console.log(s.scanned(r.found, r.stored, r.unchanged));
  if (r.empty) console.log(s.scanEmpty(r.empty));
  if (r.unstable) console.log(s.scanUnstable(r.unstable));
  if (r.merged) console.log(s.scanMerged(r.merged));
  if (r.failed) console.log(s.scanFailed(r.failed));
  return 0;
}

export async function list(flags: Flags): Promise<number> {
  const api = await connect();
  await syncSettings(api);
  const query = new URLSearchParams({ limit: flags.all ? "0" : "20" });
  if (flags.idleHours !== undefined) query.set("idle", String(flags.idleHours));
  const { rows, count } = await api.json<{ rows: ListRow[]; count: number }>("GET", `/v1/list?${query}`);
  console.log(renderList(rows, count));
  return 0;
}

const SHOWN: Record<Period, number> = { day: 14, week: 8, month: 12, year: 100 };

export async function stats(args: string[], flags: Flags): Promise<number> {
  const [wanted = "day", ...extra] = args;
  const period = wanted as Period;
  if (!PERIODS.includes(period) || extra.length) throw new Failure(s.usage(PRODUCT_NAME));
  const api = await connect();
  await syncSettings(api);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = await api.json<Stats>("GET", `/v1/stats?${new URLSearchParams({ period, tz })}`);
  console.log(renderStats(result, flags.all ? Infinity : SHOWN[period], period));
  return 0;
}

/** The largest file restore takes: the app accepts half a gigabyte a request, and the file is sent as base64. */
const RESTORE_LIMIT = 350 * (1 << 20);

export async function backup(file: string, limit = RESTORE_LIMIT): Promise<number> {
  const api = await connect();
  const path = resolve(file);
  const bytes = await api.send("GET", "/v1/backup", undefined, 300_000);
  try {
    writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Failure(s.fileExists(path));
    throw new Failure(`${(error as Error).message}`);
  }
  console.log(s.backedUp(path));
  // Said now: the database it came from may be deleted next.
  if (bytes.length > limit) console.log(s.backupTooLarge);
  return 0;
}

export async function restore(file: string, limit = RESTORE_LIMIT): Promise<number> {
  const path = resolve(file);
  let database: string;
  try {
    if (statSync(path).size > limit) throw new Failure(s.restoreTooLarge(path));
    database = readFileSync(path).toString("base64");
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure(s.fileUnreadable(path));
  }
  const api = await connect();
  const { receipts } = await api.json<{ receipts: number }>("POST", "/v1/restore", { database }, 300_000);
  saveSettingsCopy(await api.json<Settings>("GET", "/v1/settings"));
  console.log(s.restored(receipts));
  return 0;
}

/**
 * The session `wanted` names, among the logs on this computer and the stored receipts together: an exact id wins, a
 * start that fits more than one is refused. `ref` is its log, when there is one.
 */
function choose(
  refs: SessionRef[],
  wanted: string,
  stored: string[],
): { id: string; ref: SessionRef | undefined } | null {
  const ids = [...new Set([...refs.map((r) => r.id), ...stored].filter((id) => id.startsWith(wanted)))];
  if (ids.length > 1 && !ids.includes(wanted)) throw new Failure(s.manySessions(wanted, ids.join(", ")));
  const id = ids.includes(wanted) ? wanted : ids[0];
  return id === undefined ? null : { id, ref: refs.find((r) => r.id === id) };
}

/** The most recent session on this computer with something to bill. */
function newestLog(root: string, refs: SessionRef[]): { ref: SessionRef; reading: Reading } | null {
  // A damaged session is shown, not skipped.
  let newest: { ref: SessionRef; reading: Reading } | null = null;
  for (const ref of refs) {
    const reading = read(adapter, ref, root);
    if (reading.payload.calls.length || reading.payload.unreadableLines) return { ref, reading };
    newest ??= { ref, reading };
  }
  return newest;
}

/**
 * Saves the sessions this one was derived from, so the calls it copied from them are counted there, as they are
 * without the app.
 */
async function saveSources(api: Api, root: string, refs: SessionRef[], from: Receipted): Promise<void> {
  const seen = new Set([from.sessionId]);
  const queue = [...from.sources];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const ref = seen.has(id) ? undefined : refs.find((r) => r.id === id);
    seen.add(id);
    if (!ref) continue;
    try {
      const { payload, stable } = read(adapter, ref, root);
      queue.push(...payload.sources);
      if (stable && worthKeeping(payload)) await send(api, payload);
    } catch {
      // The session asked for is shown all the same; a scan reports the damaged one.
    }
  }
}

/**
 * The receipt of one session as `show` and `share` print it: from the app when it can be reached, which saves the
 * session first, else from the log. `notes` say what the person should know about it.
 */
async function receiptOf(
  wanted: string | undefined,
  flags: Flags,
): Promise<{ view: ReceiptView; hideTitle: boolean; notes: string[] }> {
  const installed = loadConfig();
  const copy = settingsCopy();
  let api: Api | null = null;
  let settings = copy?.settings ?? DEFAULTS;
  let notSaved: ((from: string) => string) | null = null;
  if (!installed) notSaved = s.notSavedNotInstalled;
  else {
    try {
      api = new Api(installed);
      await api.status();
      settings = await api.json<Settings>("GET", "/v1/settings");
      saveSettingsCopy(settings);
    } catch (error) {
      api = null;
      if (error instanceof Unreachable) notSaved = s.offline;
      else if (error instanceof Outdated) notSaved = () => s.notSavedError(s.outdatedReason(PRODUCT_NAME));
      else if (error instanceof ApiError) notSaved = () => s.notSavedError(error.message);
      else throw error;
    }
  }
  const idleHours = flags.idleHours ?? settings.idleHours;
  const root = adapter.defaultRoot();
  const notes: string[] = [];
  const stored = (provider: string, id: string) =>
    api!.json<ReceiptView>("GET", `/v1/receipt?${new URLSearchParams({ provider, id, idle: String(idleHours) })}`).catch((error) => {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    });

  const find = (id: string) =>
    api!.json<{ provider: string; sessionId: string }[]>("GET", `/v1/find?${new URLSearchParams({ id })}`);

  const refs = adapter.listSessions(root);
  let picked: { ref: SessionRef; reading: Reading } | null = null;
  /** A session with a receipt but no log. */
  let gone: { provider: string; sessionId: string } | undefined;
  if (wanted === undefined) {
    picked = newestLog(root, refs);
    if (!picked && api) gone = (await find(""))[0];
  } else {
    const found = api ? await find(wanted) : [];
    const named = choose(refs, wanted, found.map((f) => f.sessionId));
    if (named?.ref) picked = { ref: named.ref, reading: read(adapter, named.ref, root) };
    else if (named) gone = found.find((f) => f.sessionId === named.id);
  }

  let saved: ReceiptView | null = null;
  if (picked && api) {
    const { payload, stable } = picked.reading;
    if (!stable) notes.push(s.stillWriting);
    else {
      await saveSources(api, root, refs, payload);
      const worth = worthKeeping(payload) || (await stored(payload.provider, payload.sessionId)) !== null;
      const outcome = worth ? await send(api, payload) : null;
      saved = await stored(payload.provider, payload.sessionId);
      if (outcome === "rejected-older") notes.push(s.keptStored);
    }
  } else if (gone) {
    saved = await stored(gone.provider, gone.sessionId);
    notes.push(s.logGone);
  }
  const unsaved = picked?.reading.payload;
  const view =
    saved ??
    (unsaved && {
      ...buildReceipt(unsaved, { now: new Date(), idleHours }),
      provider: unsaved.provider,
      app: appName(unsaved.provider),
      lastActivityMs: unsaved.lastActivityMs,
    });
  if (!view) throw new Failure(wanted === undefined ? s.noLogs(root) : s.noSession(wanted));

  if (notSaved) notes.push(notSaved(copy ? s.settingsFrom(copy.savedAt.slice(0, 10)) : s.settingsDefault));
  // The local copy may be older than a choice to hide: without the app's own answer the title stays hidden.
  return { view, hideTitle: api ? settings.hideOnShare : true, notes };
}

export async function show(wanted: string | undefined, flags: Flags): Promise<number> {
  const { view, notes } = await receiptOf(wanted, flags);
  console.log(renderReceipt(view));
  for (const note of notes) console.log(`! ${note}`);
  return 0;
}

export async function share(wanted: string | undefined, flags: Flags): Promise<number> {
  const { view, hideTitle, notes } = await receiptOf(wanted, flags);
  console.log(shareText(view, { hideTitle }));
  // Not part of what is pasted.
  for (const note of notes) console.error(`! ${note}`);
  return 0;
}

/** Collects what is on this computer, then opens the dashboard with a code that works once. */
export async function open(): Promise<number> {
  const api = await connect();
  await syncSettings(api);
  if (process.platform !== "darwin" && process.platform !== "linux" && !process.env.KVITTO_BROWSER)
    throw new Failure(s.openUnsupported(PRODUCT_NAME));
  const root = adapter.defaultRoot();
  let missed = false;
  try {
    if (adapter.listSessions(root).length) missed = (await scan(api, adapter, root)).failed > 0;
  } catch (error) {
    // What is already saved is still worth showing.
    if (error instanceof Unreachable) throw error;
    missed = true;
  }
  if (missed) console.error(s.collectFailed(PRODUCT_NAME));
  const { code } = await api.json<{ code: string }>("POST", "/v1/open-code", {});
  const address = `http://127.0.0.1:${loadConfig()!.port}`;
  // The address with the code is never printed: a terminal keeps what it shows.
  if (!(await openBrowser(`${address}/open?code=${code}`))) throw new Failure(s.browserFailed(PRODUCT_NAME));
  console.log(s.opened(address));
  return 0;
}
