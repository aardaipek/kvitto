import { modelName, priceCall } from "./pricing.js";
import type { SessionData } from "./types.js";

export interface Line {
  /** null: could not be read. */
  tokens: number | null;
  costUsd: number | null;
}

export type State = "open" | "done" | "interrupted";

export type Warning =
  | { kind: "unreadableLines" | "sharedCalls" | "unreadableCalls"; count: number }
  | { kind: "unpriced"; models: string[] }
  | { kind: "providerLower"; usd: number }
  | { kind: "unreadableFiles"; count: number }
  | { kind: "writeDuration" | "noCalls" | "missingSource" | "keptFromEarlier" };

export interface Receipt {
  sessionId: string;
  title: string | null;
  state: State;
  /** Messages that received at least one model call. */
  messages: number;
  models: string[];
  lines: { first: Line; later: Line; reread: Line };
  totals: Line;
  /** Whose figure the total cost is. */
  totalFrom: "provider" | "log" | "record";
  /** The session was not read whole and the total is not the provider's figure: it is a minimum. */
  partial?: true;
  /** Cost in the provider's figure that the log does not detail. Absent: no such line. null: cannot be worked out. */
  gap?: number | null;
  /** One row per model, only when more than one was used. */
  modelCosts: { model: string; costUsd: number | null }[];
  durationMs: number | null;
  warnings: Warning[];
}

const add = (line: Line, tokens: number | null, costUsd: number | null) => {
  line.tokens = line.tokens === null || tokens === null ? null : line.tokens + tokens;
  line.costUsd = line.costUsd === null || costUsd === null ? null : line.costUsd + costUsd;
};

/** The session without the calls it only holds a copy of. */
export function counted<S extends Omit<SessionData, "stable">>(session: S): S {
  if (!session.copied.length) return session;
  const copied = new Set(session.copied);
  const calls = session.calls.filter((call) => !copied.has(call.id));
  return { ...session, calls, copied: [], sharedCalls: session.sharedCalls + session.calls.length - calls.length };
}

const pricedUsd = (calls: SessionData["calls"]) =>
  calls.reduce((sum, call) => {
    const cost = !call.tokens ? null : call.cost === undefined ? priceCall(call) : call.cost;
    return cost ? sum + cost.read + cost.rest : sum;
  }, 0);

/** The part of the total that no call accounts for (0 when the total is from the log or cannot be read). */
export function undetailedUsd(reading: Omit<SessionData, "stable">): number {
  const session = counted(reading);
  const total = buildReceipt(session, { now: new Date(0), idleHours: 0 }).totals.costUsd;
  if (total === null) return 0;
  const known = pricedUsd(session.calls);
  return total - known > 1e-9 ? total - known : 0;
}

export function buildReceipt(reading: Omit<SessionData, "stable"> & { complete?: boolean }, options: { now: Date; idleHours: number }): Receipt {
  const session = counted(reading);
  const { calls } = session;
  const turns = [...new Set(calls.map((c) => c.turn))].sort((a, b) => a - b);
  const empty = (): Line => (calls.length ? { tokens: 0, costUsd: 0 } : { tokens: null, costUsd: null });
  const lines = { first: empty(), later: empty(), reread: empty() };
  const unpriced = new Set<string>();
  let unreadableCalls = 0;
  let unknownDuration = false;

  for (const call of calls) {
    const message = call.turn === turns[0] ? lines.first : lines.later;
    const t = call.tokens;
    if (!t) {
      unreadableCalls++;
      add(message, null, null);
      add(lines.reread, null, null);
      continue;
    }
    const cost = call.cost === undefined ? priceCall(call) : call.cost;
    if (call.writeDurationUnknown > 0) unknownDuration = true;
    else if (!cost) unpriced.add(call.model);
    add(message, t.fresh + t.write5m + t.write1h + t.output, cost ? cost.rest : null);
    // A call that read nothing adds nothing to the re-reading line, whether or not it has a price.
    add(lines.reread, t.read, cost ? cost.read : t.read === 0 ? 0 : null);
  }

  const totals = empty();
  for (const line of Object.values(lines)) add(totals, line.tokens, line.costUsd);

  const byModel = new Map<string, number | null>();
  for (const call of calls) {
    const name = modelName(call.model);
    const cost = !call.tokens ? null : call.cost === undefined ? priceCall(call) : call.cost;
    const sum = byModel.has(name) ? byModel.get(name)! : 0;
    byModel.set(name, sum === null || !cost ? null : sum + cost.read + cost.rest);
  }

  // Claude Code's figure covers the calls a session was copied with, which are counted elsewhere: not used then.
  const copies = session.sharedCalls > 0;
  // The provider's figure is the total when it is there, current (the adapter drops a stale one) and not lower.
  const ours = totals.costUsd;
  const theirs = copies ? null : session.providerCostUsd;
  // With a call that cannot be priced, what the other calls certainly cost is the floor.
  const floor = ours ?? pricedUsd(calls);
  const useTheirs = theirs !== null && theirs >= floor - 1e-9;
  let gap: number | null | undefined;
  if (useTheirs) {
    totals.costUsd = theirs;
    // Less than half a cent would not be seen.
    if (ours === null) gap = null;
    else if (theirs - ours >= 0.005) gap = theirs - ours;
  }

  // A figure that is no longer current: what it had beyond the calls it covered is kept, and later calls are added.
  let fromRecord = false;
  const record = copies ? null : session.providerRecord;
  if (theirs === null && record && ours !== null) {
    const later = new Set(record.later);
    let covered: number | null = 0;
    for (const call of calls) {
      if (later.has(call.id)) continue;
      const cost = !call.tokens ? null : call.cost === undefined ? priceCall(call) : call.cost;
      covered = covered === null || !cost ? null : covered + cost.read + cost.rest;
    }
    if (covered !== null && record.usd - covered > 1e-9) {
      gap = record.usd - covered;
      totals.costUsd = ours + gap;
      fromRecord = true;
    }
  }

  const warnings: Warning[] = [];
  if (!calls.length) warnings.push({ kind: "noCalls" });
  if (session.unreadableLines) warnings.push({ kind: "unreadableLines", count: session.unreadableLines });
  if (unreadableCalls) warnings.push({ kind: "unreadableCalls", count: unreadableCalls });
  if (unpriced.size) warnings.push({ kind: "unpriced", models: [...unpriced] });
  if (unknownDuration) warnings.push({ kind: "writeDuration" });
  if (session.sharedCalls) warnings.push({ kind: "sharedCalls", count: session.sharedCalls });
  if (session.missingSource) warnings.push({ kind: "missingSource" });
  if (session.unreadableFiles) warnings.push({ kind: "unreadableFiles", count: session.unreadableFiles });
  if (session.keptFromEarlier) warnings.push({ kind: "keptFromEarlier" });
  if (theirs !== null && !useTheirs && ours !== null) warnings.push({ kind: "providerLower", usd: theirs });

  const idle = session.lastActivityMs === null || options.now.getTime() - session.lastActivityMs >= options.idleHours * 3_600_000;

  return {
    sessionId: session.sessionId,
    title: session.title,
    state: !idle ? "open" : session.answered ? "done" : "interrupted",
    messages: turns.length,
    models: [...byModel.keys()],
    lines,
    totals,
    totalFrom: useTheirs ? "provider" : fromRecord ? "record" : "log",
    ...(reading.complete === false && !useTheirs && totals.costUsd !== null ? { partial: true as const } : {}),
    ...(gap === undefined ? {} : { gap }),
    modelCosts:
      byModel.size > 1
        ? [...byModel].map(([model, costUsd]) => ({ model, costUsd })).sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0))
        : [],
    durationMs: calls.length ? session.durationMs : null,
    warnings,
  };
}
