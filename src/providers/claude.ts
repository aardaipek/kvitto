import { APP_NAMES } from "../apps.js";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { LIMITS, logFiles, Reader, validSessionId, type FileStat, type Limits } from "../collector/boundary.js";
import { hasRegionalPrice } from "../pricing.js";
import { clean } from "../text.js";
import { workedMs } from "./duration.js";
import type { Call, ProviderAdapter, SessionData, SessionRef, TokenCounts } from "../types.js";

/** Claude Code session logs: <root>/projects/<project>/<session>.jsonl plus <session>/subagents/**. Read only. */

type Json = Record<string, any>;

const UNREADABLE = "unreadable-line";

interface LogFile {
  records: Json[];
  unreadable: number;
  /** A read limit was passed before its end. */
  cut: boolean;
}

function readLog(reader: Reader, path: string, own: boolean): LogFile {
  const records: Json[] = [];
  let unreadable = 0;
  // Its place in the log is kept: what follows the last cost record decides whether that is current.
  const bad = () => {
    unreadable++;
    records.push({ type: UNREADABLE });
  };
  const whole = reader.lines(path, own, (line) => {
    if (line === null) return bad();
    if (!line.trim()) return;
    try {
      const value: unknown = JSON.parse(line);
      if (value && typeof value === "object") records.push(value as Json);
      else bad();
    } catch {
      bad();
    }
  });
  return { records, unreadable, cut: !whole };
}

const subagentFiles = (sessionPath: string) => logFiles(join(sessionPath.slice(0, -".jsonl".length), "subagents"));

const projectsDir = (root: string) => join(root, "projects");

function listSessions(root: string): SessionRef[] {
  const projects = projectsDir(root);
  if (!existsSync(projects)) return [];
  const refs: SessionRef[] = [];
  // Only for live tests, so a test install reads no one's sessions but its own.
  const only = process.env.KVITTO_TEST_PROJECT ?? "";
  for (const project of readdirSync(projects, { withFileTypes: true })) {
    if (!project.isDirectory() || !project.name.includes(only)) continue;
    const dir = join(projects, project.name);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const id = basename(name, ".jsonl");
      if (!name.endsWith(".jsonl") || !validSessionId(id)) continue;
      const path = join(dir, name);
      const times = [path, ...subagentFiles(path).files].map((p) => {
        try {
          return statSync(p).mtimeMs;
        } catch {
          return 0;
        }
      });
      refs.push({ id, path, modifiedMs: Math.max(...times) });
    }
  }
  return refs.sort((a, b) => b.modifiedMs - a.modifiedMs);
}

/** Files that may be read, as they are now; the others are left out. */
function stats(root: string, paths: string[]): FileStat[] {
  const reader = new Reader(projectsDir(root));
  const out: FileStat[] = [];
  for (const path of paths) {
    try {
      const { id, size, mtimeMs } = reader.stat(path);
      out.push({ id, size, mtimeMs });
    } catch {
      // Refused or gone: not part of what can be read.
    }
  }
  return out;
}

const ownFiles = (ref: SessionRef, root: string) => stats(root, [ref.path, ...subagentFiles(ref.path).files]);

const fileIndex = (root: string) =>
  new Map(
    stats(
      root,
      listSessions(root).flatMap((ref) => [ref.path, ...subagentFiles(ref.path).files]),
    ).map((file) => [file.id, file]),
  );

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

const time = (record: Json): number | null => {
  const ms = Date.parse(record.timestamp);
  return Number.isNaN(ms) ? null : ms;
};

/** A model call as logged, before repeated lines of the same message are merged. */
interface RawCall {
  input: number | null;
  write: number | null;
  write5m: number | null;
  write1h: number | null;
  read: number | null;
  output: number | null;
  searches: number;
  model: string;
  speed: string | null;
  region: string | null;
  timeMs: number | null;
  turn: number;
}

const larger = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));

const USAGE = ["input", "write", "write5m", "write1h", "read", "output", "searches"] as const;

/** null: the line is not a model call (not a reply, an API error notice, or written by the program itself). */
function callId(record: Json): string | null {
  if (record.type !== "assistant" || record.isApiErrorMessage || record.message?.model === "<synthetic>") return null;
  const id = record.message?.id ?? record.uuid;
  return id === undefined ? "" : String(id);
}

/**
 * One API call is written on several lines. Merge them by message.id, taking the largest value of each field.
 * Returns true when the line adds usage, or changes the price, compared with what was seen before.
 */
function addCall(calls: Map<string, RawCall>, record: Json, turn: number): boolean {
  const message: Json = record.message ?? {};
  const known = callId(record);
  if (known === null) return false;
  const id = known || `line-${calls.size}`;
  const usage: Json = message.usage ?? {};
  const next: RawCall = {
    input: count(usage.input_tokens),
    write: count(usage.cache_creation_input_tokens),
    write5m: count(usage.cache_creation?.ephemeral_5m_input_tokens),
    write1h: count(usage.cache_creation?.ephemeral_1h_input_tokens),
    read: count(usage.cache_read_input_tokens),
    output: count(usage.output_tokens),
    searches: count(usage.server_tool_use?.web_search_requests) ?? 0,
    model: String(message.model ?? "unknown"),
    speed: usage.speed ?? null,
    region: usage.inference_geo ?? null,
    timeMs: time(record),
    turn,
  };
  const seen = calls.get(id);
  if (!seen) {
    calls.set(id, next);
    return true;
  }
  const before = USAGE.map((field) => seen[field]);
  seen.input = larger(seen.input, next.input);
  seen.write = larger(seen.write, next.write);
  seen.write5m = larger(seen.write5m, next.write5m);
  seen.write1h = larger(seen.write1h, next.write1h);
  seen.read = larger(seen.read, next.read);
  seen.output = larger(seen.output, next.output);
  seen.searches = Math.max(seen.searches, next.searches);
  // A speed other than standard, or US inference, changes the price whichever line states it.
  const faster = next.speed !== null && next.speed !== "standard" && next.speed !== seen.speed;
  const moved = next.region === "us" && seen.region !== "us" && hasRegionalPrice(seen.model);
  seen.speed = faster ? next.speed : (seen.speed ?? next.speed);
  seen.region = next.region === "us" ? next.region : (seen.region ?? next.region);
  return faster || moved || USAGE.some((field, i) => seen[field] !== before[i]);
}

function toCall(id: string, raw: RawCall): Call {
  const { input, read, output, write5m, write1h } = raw;
  const split = (write5m ?? 0) + (write1h ?? 0);
  // The write count is known from the aggregate, or from both durations. One duration alone is not the whole.
  const write = raw.write !== null || (write5m !== null && write1h !== null) ? larger(raw.write, split)! : null;
  const unknown = write === null ? 0 : write - split;
  const tokens: TokenCounts | null =
    input === null || write === null || read === null || output === null
      ? null
      : { fresh: input, write5m: (write5m ?? 0) + unknown, write1h: write1h ?? 0, read, output };
  return {
    id,
    model: raw.model,
    tokens,
    writeDurationUnknown: unknown,
    speed: raw.speed,
    region: raw.region,
    webSearches: raw.searches,
    timeMs: raw.timeMs,
    turn: raw.turn,
  };
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part?.type === "text" ? part.text : "")).join("\n")
      : "";

const stripReminders = (text: string) => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();

const MACHINE_ORIGINS = ["task-notification", "task_notification", "peer", "auto-continuation", "auto_continuation"];
const MACHINE_TURNS = [...MACHINE_ORIGINS, "host_synthetic", "scheduled"];
const MACHINE_TEXT = /^\s*(<task-notification|<scheduled-task|\[T3 Code: the agent in T3 thread)/;
const COMMAND_OUTPUT = /^\s*<(local-command-|bash-stdout|bash-stderr)/;

type Kind = "human" | "machine" | "interrupt" | "result" | "ignore";

/** Who wrote a "user" record. Most of them are not the person. */
function classify(record: Json): Kind {
  const content = record.message?.content;
  if ("toolUseResult" in record || (Array.isArray(content) && content.every((p) => p?.type === "tool_result")))
    return "result";
  const text = textOf(content);
  if (text.startsWith("[Request interrupted by user")) return "interrupt";
  const origin = record.origin?.kind;
  if (MACHINE_ORIGINS.includes(origin)) return "machine";
  if (record.isSidechain || record.isMeta || record.isCompactSummary || COMMAND_OUTPUT.test(text)) return "ignore";
  if (record.promptSource === "system" || MACHINE_TURNS.includes(record.turnOrigin) || MACHINE_TEXT.test(text))
    return "machine";
  if (typeof content === "string" && content.trim() && !stripReminders(content)) return "machine";
  return "human";
}

/**
 * Queued prompts that are also logged as a normal record: that record is the message. A delivery is the record
 * with the prompt's own id, or else the very next request or reply, with the same text. Equal text anywhere else
 * is the person saying it again. A record only stands in for the prompt when it counts as the same kind of
 * message; records that are ignored count for nothing here either.
 */
function deliveredTwice(records: Json[]): Set<Json> {
  const counted = new Map<Json, Kind>();
  for (const record of records) if (record.type === "user") counted.set(record, classify(record));
  // A record replaces a queued prompt only when both count as the same kind of message.
  const standsIn = (delivery: Kind | undefined, prompt: Kind) => delivery === prompt;
  const byId = new Map<unknown, Kind>();
  for (const [record, kind] of counted) if (record.uuid) byId.set(record.uuid, kind);
  const twice = new Set<Json>();
  let waiting: { record: Json; kind: Kind; text: string }[] = [];
  for (const record of records) {
    const queued = queuedPrompt(record);
    if (queued) {
      if (standsIn(byId.get(record.attachment.source_uuid), queued.kind)) twice.add(record);
      else waiting.push({ record, kind: queued.kind, text: queued.text.trim() });
    } else if (record.type === "assistant" || (record.type === "user" && counted.get(record) !== "ignore")) {
      const kind = counted.get(record);
      const text = textOf(record.message?.content).trim();
      const own = waiting.find((w) => standsIn(kind, w.kind) && w.text === text);
      if (own) twice.add(own.record);
      waiting = [];
    }
  }
  return twice;
}

function queuedPrompt(record: Json): { kind: Kind; text: string } | null {
  const queued = record.attachment;
  if (record.type !== "attachment" || queued?.type !== "queued_command") return null;
  if (queued.commandMode !== "prompt" || queued.isMeta) return null;
  const text = textOf(queued.prompt);
  const machine = MACHINE_ORIGINS.includes(queued.origin?.kind) || MACHINE_TEXT.test(text);
  return { kind: machine ? "machine" : "human", text };
}

function titleFromPrompt(text: string): string | null {
  const plain = clean(
    stripReminders(text)
      .replace(/^\[T3 Code:[^\]]*\]/, "")
      .replace(/<[^>]*>/g, " "),
  );
  return plain ? Array.from(plain).slice(0, 60).join("") : null;
}

/** Links that start a new session without copying calls into it. */
const COPIES_NOTHING = ["compact", "subprocess", "launch"];

function copiedCalls(
  records: Json[],
  selfId: string,
  root: string,
  reader: Reader,
): { held: Set<string>; missingSource: boolean; sources: string[]; needed: string[] } {
  const sources = new Set<string>();
  /** Sources that calls were copied from. Each must be found and read in full. */
  const needed = new Set<string>();
  for (const record of records) {
    if (record.type !== "derived-from" || !Array.isArray(record.sessions)) continue;
    for (const source of record.sessions) {
      // A subprocess session is started by another one; it does not copy its calls.
      if (!source?.id || source.id === selfId || source.via === "subprocess") continue;
      sources.add(String(source.id));
      if (!COPIES_NOTHING.includes(source.via)) needed.add(String(source.id));
    }
  }
  /** Ids of the calls in the sources' logs. */
  const held = new Set<string>();
  const found = { held, sources: [...sources], needed: [...needed] };
  if (!sources.size) return { ...found, missingSource: false };
  const notFound = new Set(needed);
  let incomplete = false;
  for (const ref of listSessions(root)) {
    if (!sources.has(ref.id)) continue;
    notFound.delete(ref.id);
    const subagents = subagentFiles(ref.path);
    if (subagents.blocked && needed.has(ref.id)) incomplete = true;
    for (const path of [ref.path, ...subagents.files]) {
      let log: LogFile | null = null;
      try {
        log = readLog(reader, path, false);
      } catch {
        // The session asked for can still be shown; the receipt says its source could not be read.
      }
      if ((!log || log.unreadable || log.cut) && needed.has(ref.id)) incomplete = true;
      for (const record of log?.records ?? []) {
        // A line without an id cannot be told to be the same call as one here.
        if (callId(record)) held.add(callId(record)!);
      }
    }
  }
  return { ...found, missingSource: incomplete || notFound.size > 0 };
}

function readSession(ref: SessionRef, root: string, limits: Limits = LIMITS): SessionData {
  if (!validSessionId(ref.id) || basename(ref.path) !== `${ref.id}.jsonl`) throw new Error("invalid session id");
  const reader = new Reader(projectsDir(root), limits);
  const main = readLog(reader, ref.path, true);
  let unreadable = main.unreadable;
  const calls = new Map<string, RawCall>();
  const starts: { turn: number; timeMs: number }[] = [];
  let turn = 0;
  let answered = false;
  let lastMs: number | null = null;
  let customTitle: string | null = null;
  let aiTitle: string | null = null;
  let firstPrompt: string | null = null;
  let providerCost: number | null = null;
  let providerCostAtMs: number | null = null;
  /**
   * Claude Code's last cost record and which calls it covers, for when usage came after it. A record has no time of
   * its own: it sits between the main log's line before it and the one after it. null: none, or calls cannot be told
   * apart for certain.
   */
  let costRecord: { usd: number; before: number | null; after: number | null; covered: Set<string> } | null = null;
  const seenAt = (ms: number | null) => {
    if (ms !== null) lastMs = lastMs === null ? ms : Math.max(lastMs, ms);
  };

  const skipped = deliveredTwice(main.records);

  const prompt = (record: Json, kind: "human" | "machine", text: string) => {
    seenAt(time(record));
    // The first prompt opens message 1 whoever wrote it; after that only the person starts a new one.
    if (turn === 0 || kind === "human") {
      turn++;
      const ms = time(record);
      if (ms !== null) starts.push({ turn, timeMs: ms });
    }
    firstPrompt ??= titleFromPrompt(text);
    // A slash command may need no answer, so it does not make the session unfinished by itself.
    if (!/^\s*<command-(name|message)>/.test(text)) answered = false;
  };

  for (const line of main.records) {
    if (costRecord && costRecord.after === null && line.type !== "cost-state") costRecord.after = time(line);
    if (line.type === UNREADABLE) {
      // It may have been usage.
      providerCost = null;
    } else if (line.type === "assistant") {
      seenAt(time(line));
      if (line.isApiErrorMessage) {
        answered = false;
        continue;
      }
      if (line.message?.model === "<synthetic>") continue;
      // A figure written before this usage does not include it.
      if (addCall(calls, line, Math.max(turn, 1))) {
        providerCost = null;
        // A later line that changes a call the record covers: its share of the record cannot be known.
        if (costRecord?.covered.has(callId(line)!)) costRecord = null;
      }
      const stop = line.message?.stop_reason;
      answered = stop === "end_turn" || stop === "stop_sequence";
    } else if (line.type === "user") {
      const kind = classify(line);
      if (kind === "human" || kind === "machine") prompt(line, kind, textOf(line.message?.content));
      else if (kind !== "ignore") {
        seenAt(time(line));
        answered = false;
      }
    } else if (line.type === "attachment") {
      const queued = queuedPrompt(line);
      if (queued && !skipped.has(line))
        prompt(line, queued.kind as "human" | "machine", queued.text);
    } else if (line.type === "custom-title" && typeof line.customTitle === "string") {
      customTitle = clean(line.customTitle) || customTitle;
    } else if (line.type === "ai-title" && typeof line.aiTitle === "string") {
      aiTitle = clean(line.aiTitle) || aiTitle;
    } else if (line.type === "cost-state") {
      providerCost = count(line.totalCostUSD);
      providerCostAtMs = lastMs;
      costRecord = providerCost === null ? null : { usd: providerCost, before: lastMs, after: null, covered: new Set(calls.keys()) };
    }
  }

  // Subagent calls belong to the message during which that subagent started.
  const subagents = subagentFiles(ref.path);
  let unreadableFiles = (subagents.blocked ? 1 : 0) + (main.cut ? 1 : 0);
  const logs = [main.records];
  for (const path of subagents.files) {
    let log: LogFile;
    try {
      log = readLog(reader, path, true);
    } catch {
      unreadableFiles++;
      continue;
    }
    logs.push(log.records);
    unreadable += log.unreadable;
    if (log.cut) unreadableFiles++;
    const first = log.records.map(time).find((ms) => ms !== null) ?? null;
    const owner = first === null ? turn : (starts.filter((s) => s.timeMs <= first).at(-1)?.turn ?? 1);
    /** An unreadable line with no earlier-than-the-record line after it may be usage the figure lacks. */
    let loose = false;
    for (const line of log.records) {
      if (line.type === UNREADABLE) loose = true;
      const ms = time(line);
      if (ms !== null && providerCostAtMs !== null && ms <= providerCostAtMs) loose = false;
      if (line.type !== "assistant" || line.isApiErrorMessage) continue;
      seenAt(ms);
      // The figure has no timestamp: subagent usage later than the last record before it may be missing from it.
      const after = ms === null || providerCostAtMs === null || ms > providerCostAtMs;
      const id = callId(line);
      const known = !!id && calls.has(id);
      const changed = addCall(calls, line, Math.max(owner, 1));
      if (changed && after) providerCost = null;
      if (!costRecord || id === null) continue;
      if (ms === null || costRecord.before === null) costRecord = null;
      else if (ms <= costRecord.before) {
        if (!known) costRecord.covered.add(id || [...calls.keys()].at(-1)!);
      } else if (changed) {
        // Changes a covered call, or was made while the record was being written.
        if (costRecord.covered.has(id) || costRecord.after === null || ms < costRecord.after) costRecord = null;
      }
    }
    // Where an unreadable subagent line belongs, before the record or after it, cannot be told.
    if (loose) providerCost = costRecord = null;
  }

  // Usage that could not be read may be newer than the figure.
  if (unreadableFiles) providerCost = null;

  const sources = copiedCalls(main.records, ref.id, root, reader);
  const all = [...calls].map(([id, raw]) => toCall(id, raw));
  const copied = all.filter((call) => sources.held.has(call.id)).map((call) => call.id);
  const separable = costRecord && !unreadableFiles && !reader.limitHit && !copied.length;

  return {
    sessionId: ref.id,
    title: customTitle ?? aiTitle ?? firstPrompt,
    titleSource: customTitle ? "custom" : aiTitle ? "ai" : firstPrompt ? "prompt" : null,
    calls: all,
    lastActivityMs: lastMs,
    answered,
    unreadableLines: unreadable,
    sharedCalls: 0,
    copied,
    missingSource: sources.missingSource,
    providerCostUsd: providerCost,
    providerRecord:
      providerCost === null && separable
        ? { usd: costRecord!.usd, later: all.map((c) => c.id).filter((id) => !costRecord!.covered.has(id)) }
        : null,
    durationMs: unreadableFiles ? null : workedMs(logs),
    unreadableFiles,
    sources: sources.sources,
    neededSources: sources.needed,
    files: [...reader.marks.values()].map(({ path: _, ...mark }) => mark),
    limitHit: reader.limitHit,
    stable: reader.unchanged() && subagentFiles(ref.path).files.join("\n") === subagents.files.join("\n"),
  };
}

export const claudeAdapter: ProviderAdapter = {
  id: "claude-code",
  name: APP_NAMES["claude-code"],
  defaultRoot: () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
  listSessions,
  readSession,
  ownFiles,
  fileIndex,
};
