/**
 * How a new reading of a session meets the stored one. No reading ever loses a call or tokens already stored, and new
 * usage always gets in.
 *
 * The later of the two readings (by the time it was started) says what is current. A complete later reading that holds
 * everything the earlier one holds simply replaces it. Otherwise the receipt is a merge: calls the later one does not
 * have are kept, a call in both takes the higher counts, and the receipt is marked incomplete. In a merge nothing is
 * added up or guessed:
 * - duration: unknown, when anything was kept from the earlier reading, because the later one did not see all of it;
 * - Claude Code's own figure: used only when it cannot be older than any call, else dropped;
 * - title: the later one, unless the earlier one has a better source (set by hand, then by the model, then the prompt);
 * - state: the reading with the later activity says whether the last request was answered.
 */
import type { Receipted } from "../contract.js";
import type { Call, TitleSource, TokenCounts } from "../types.js";

const PARTS = ["fresh", "write5m", "write1h", "read", "output"] as const;

/** A cache write is one amount: how it splits by duration may only become known on a later line. */
const amounts = (t: TokenCounts) => [t.fresh, t.write5m + t.write1h, t.read, t.output];
const atLeast = (a: TokenCounts, b: TokenCounts) => amounts(a).every((n, i) => n >= amounts(b)[i]!);
const dollars = (call: Call) => (call.cost ? call.cost.read + call.cost.rest : -1);
const sameTokens = (a: Call, b: Call) =>
  a.writeDurationUnknown === b.writeDurationUnknown && PARTS.every((part) => a.tokens?.[part] === b.tokens?.[part]);

/** One call seen twice (by two readings, or by two sessions): the fuller counts, with the price that goes with them. */
export function fuller(earlier: Call, later: Call): Call {
  if (!earlier.tokens) return later;
  if (!later.tokens) return { ...earlier, turn: later.turn };
  const [more, less] = [atLeast(later.tokens, earlier.tokens), atLeast(earlier.tokens, later.tokens)];
  if (more && less) {
    // Same counts: the one that knows more about how long the writes last, then a price that could be worked out,
    // and of two the higher (US inference stated on a lost line).
    const unknown = earlier.writeDurationUnknown - later.writeDurationUnknown;
    return unknown < 0 || (!unknown && dollars(earlier) > dollars(later)) ? { ...earlier, turn: later.turn } : later;
  }
  if (more) return later;
  if (less) return { ...earlier, turn: later.turn };
  // Each has more of something. A log that only grows does not do this; no price is made up for the mixture.
  const [e, l] = [earlier.tokens, later.tokens];
  const writes = e.write5m + e.write1h > l.write5m + l.write1h ? earlier : later;
  return {
    ...later,
    tokens: {
      fresh: Math.max(e.fresh, l.fresh),
      write5m: writes.tokens!.write5m,
      write1h: writes.tokens!.write1h,
      read: Math.max(e.read, l.read),
      output: Math.max(e.output, l.output),
    },
    writeDurationUnknown: writes.writeDurationUnknown,
    cost: null,
  };
}

const RANK: Record<TitleSource, number> = { custom: 3, ai: 2, prompt: 1 };
const rank = (p: Receipted) => (p.titleSource ? RANK[p.titleSource] : 0);
const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

/** Whether the later reading still has every file of the session that the earlier one used, none of them smaller. */
export function covers(later: Receipted, earlier: Receipted): boolean {
  const now = new Map(later.files.map((f) => [f.id, f.size]));
  return earlier.files.every((f) => !f.own || (now.get(f.id) ?? -1) >= f.size);
}

/** Whether the earlier reading has a call, or tokens, that the later one does not. */
export function holdsMore(earlier: Receipted, later: Receipted): boolean {
  const now = new Map(later.calls.map((c) => [c.id, c]));
  return earlier.calls.some((before) => {
    const after = now.get(before.id);
    return !after || !sameTokens(fuller(before, after), after);
  });
}

export function merge(earlier: Receipted, later: Receipted): Receipted {
  const before = new Map(earlier.calls.map((c) => [c.id, c]));
  const after = new Map(later.calls.map((c) => [c.id, c]));
  const calls = [...new Set([...before.keys(), ...after.keys()])].map((id) => {
    const [a, b] = [before.get(id), after.get(id)];
    return a && b ? fuller(a, b) : (a ?? b)!;
  });
  const retained = holdsMore(earlier, later) || !covers(later, earlier);

  // Calls that only the earlier reading vouches for: the later figure must not be older than one of them.
  const kept = calls.filter((c) => !after.has(c.id) || !sameTokens(c, after.get(c.id)!));
  const newest = Math.max(-Infinity, ...later.calls.map((c) => c.timeMs ?? -Infinity));
  const figureCoversKept = kept.every((c) => c.timeMs !== null && c.timeMs <= newest);
  // The earlier figure still stands when nothing was added to what it was read with.
  const added = calls.some((c) => !before.has(c.id) || !sameTokens(c, before.get(c.id)!));
  const figures = [
    figureCoversKept ? later.providerCostUsd : null,
    !added && !later.unreadableFiles && !later.unreadableLines ? earlier.providerCostUsd : null,
  ].filter((usd): usd is number => usd !== null);

  // The mark of a file that is gone or shrank stays, so no later reading passes for one that covers it.
  const files = new Map(later.files.map((f) => [f.id, f]));
  for (const f of earlier.files) if ((files.get(f.id)?.size ?? -1) < f.size) files.set(f.id, f);

  const better = rank(earlier) > rank(later) ? earlier : later;
  const lastLater = (later.lastActivityMs ?? -1) >= (earlier.lastActivityMs ?? -1) ? later : earlier;
  return {
    ...later,
    calls,
    // A receipt that kept something from an older collector or price table stays at that version: the next scan reads
    // the session again, and a whole reading by the current one can correct it.
    collectorVersion: retained ? Math.min(earlier.collectorVersion, later.collectorVersion) : later.collectorVersion,
    priceVersion: retained && earlier.priceVersion < later.priceVersion ? earlier.priceVersion : later.priceVersion,
    title: better.title,
    titleSource: better.titleSource,
    lastActivityMs: lastLater.lastActivityMs,
    answered: lastLater.answered,
    durationMs: retained ? null : later.durationMs,
    providerCostUsd: figures.length ? Math.max(...figures) : null,
    // Calls cannot be told apart for certain once something is missing from the reading.
    providerRecord: retained || figures.length ? null : later.providerRecord,
    sharedCalls: Math.max(earlier.sharedCalls, later.sharedCalls),
    missingSource: later.missingSource || (retained && earlier.missingSource),
    sources: union(earlier.sources, later.sources),
    neededSources: union(earlier.neededSources, later.neededSources),
    files: [...files.values()],
    complete: later.complete && !retained,
    keptFromEarlier: retained || later.keptFromEarlier,
  };
}
