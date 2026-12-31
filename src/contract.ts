/** What the collector sends and the app stores: numbers, model names, times, ids, a title. No paths, no messages. */
import { validSessionId, type FileMark } from "./collector/boundary.js";
import { PRICES_CHECKED_ON, priceCall } from "./pricing.js";
import { clean } from "./text.js";
import type { Call, SessionData, TitleSource } from "./types.js";
import { COLLECTOR_VERSION } from "./version.js";

export interface Receipted extends Omit<SessionData, "stable" | "calls"> {
  provider: string;
  calls: Call[];
  /** No unreadable line or file and no limit reached. */
  complete: boolean;
  collectorVersion: number;
  priceVersion: string;
  /** This computer's clock when the reading began. */
  readStartedMs: number;
}

/** Prices every call once; a stored call is never priced again. */
export function toPayload(session: SessionData, provider: string, readStartedMs: number): Receipted {
  const { stable: _, ...data } = session;
  return {
    ...data,
    provider,
    calls: session.calls.map((call) => ({
      ...call,
      speed: null,
      region: null,
      webSearches: 0,
      cost: priceCall(call),
    })),
    complete: !session.unreadableLines && !session.unreadableFiles && !session.limitHit,
    collectorVersion: COLLECTOR_VERSION,
    priceVersion: PRICES_CHECKED_ON,
    readStartedMs,
  };
}

export class Invalid extends Error {}

type Json = Record<string, unknown>;

const fail = (what: string): never => {
  throw new Invalid(what);
};
const object = (v: unknown, what: string): Json =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : fail(what);
const list = (v: unknown, what: string, max: number): unknown[] =>
  Array.isArray(v) && v.length <= max ? v : fail(what);
const text = (v: unknown, what: string, max = 200): string =>
  typeof v === "string" && v.length <= max ? v : fail(what);
const number = (v: unknown, what: string): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fail(what);
const orNull = <T>(v: unknown, read: (v: unknown) => T): T | null => (v === null ? null : read(v));
const flag = (v: unknown, what: string): boolean => (typeof v === "boolean" ? v : fail(what));
const sessionId = (v: unknown): string => {
  const id = text(v, "session id", 128);
  return validSessionId(id) ? id : fail("session id");
};
const sessionIds = (v: unknown): string[] => list(v, "sources", 1000).map(sessionId);

function call(v: unknown): Call {
  const c = object(v, "call");
  const n = (name: string, from: Json) => number(from[name], name);
  const tokens = orNull(c.tokens, (t) => {
    const from = object(t, "tokens");
    return {
      fresh: n("fresh", from),
      write5m: n("write5m", from),
      write1h: n("write1h", from),
      read: n("read", from),
      output: n("output", from),
    };
  });
  const cost = orNull(c.cost, (t) => {
    const from = object(t, "cost");
    return { read: n("read", from), rest: n("rest", from) };
  });
  return {
    id: text(c.id, "call id"),
    model: clean(text(c.model, "model")),
    tokens,
    writeDurationUnknown: n("writeDurationUnknown", c),
    speed: null,
    region: null,
    webSearches: 0,
    timeMs: orNull(c.timeMs, (t) => number(t, "time")),
    turn: n("turn", c),
    cost,
  };
}

function file(v: unknown): FileMark {
  const f = object(v, "file");
  return {
    id: text(f.id, "file id", 64),
    own: flag(f.own, "own"),
    size: number(f.size, "size"),
    mtimeMs: number(f.mtimeMs, "mtime"),
    hash: text(f.hash, "hash", 64),
  };
}

/** Checks a payload from the outside and keeps only the known fields. */
export function readPayload(value: unknown): Receipted {
  const p = object(value, "payload");
  const titleSource = orNull(p.titleSource, (s) =>
    s === "custom" || s === "ai" || s === "prompt" ? (s as TitleSource) : fail("title source"),
  );
  const calls = list(p.calls, "calls", 500_000).map(call);
  if (new Set(calls.map((c) => c.id)).size !== calls.length) fail("repeated call id");
  return {
    provider: text(p.provider, "provider", 32),
    sessionId: sessionId(p.sessionId),
    title: orNull(p.title, (t) => clean(text(t, "title", 500))),
    titleSource,
    calls,
    lastActivityMs: orNull(p.lastActivityMs, (t) => number(t, "last activity")),
    answered: flag(p.answered, "answered"),
    unreadableLines: number(p.unreadableLines, "unreadable lines"),
    unreadableFiles: number(p.unreadableFiles, "unreadable files"),
    sharedCalls: number(p.sharedCalls, "shared calls"),
    missingSource: flag(p.missingSource, "missing source"),
    copied: p.copied === undefined ? [] : list(p.copied, "copied calls", 500_000).map((id) => text(id, "call id")),
    providerCostUsd: orNull(p.providerCostUsd, (n) => number(n, "provider cost")),
    providerRecord:
      p.providerRecord === undefined
        ? null
        : orNull(p.providerRecord, (v) => {
            const r = object(v, "cost record");
            return {
              usd: number(r.usd, "cost record"),
              later: list(r.later, "later calls", 500_000).map((id) => text(id, "call id")),
            };
          }),
    durationMs: orNull(p.durationMs, (n) => number(n, "duration")),
    sources: sessionIds(p.sources),
    neededSources: sessionIds(p.neededSources),
    files: list(p.files, "files", 2000).map(file),
    limitHit: flag(p.limitHit, "limit"),
    complete: flag(p.complete, "complete"),
    keptFromEarlier: p.keptFromEarlier === undefined ? false : flag(p.keptFromEarlier, "kept"),
    collectorVersion: number(p.collectorVersion, "collector version"),
    priceVersion: text(p.priceVersion, "price version", 32),
    readStartedMs: number(p.readStartedMs, "read start"),
  };
}
