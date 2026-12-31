/** Totals by day, week, month or year. A call counts on its own day, so a session can span two periods. */
import { modelName } from "./pricing.js";
import { buildReceipt } from "./receipt.js";
import type { StoredReceipt } from "./app/store.js";

export const PERIODS = ["day", "week", "month", "year"] as const;
export type Period = (typeof PERIODS)[number];

/** The model breakdown's key for cost that no call accounts for. */
export const UNDETAILED = "";

/**
 * costUsd is exact unless `unknown`. Then it is a minimum when some of it is `known`, and nothing to show otherwise.
 */
export interface Sum {
  tokens: number;
  costUsd: number;
  /** Some of the cost here is a known amount. */
  known?: boolean;
  /** Some of the cost here could not be worked out: the amount is a minimum, or nothing when none is known. */
  unknown?: boolean;
}

export interface PeriodStats extends Sum {
  /** "2026-12-30", a Monday for a week, "2026-12", "2026"; null: the time could not be read. */
  period: string | null;
  sessions: number;
  /** Sessions whose cost here is not all known. */
  unreadableCost: number;
  /** Those of them whose whole cost is not known either. */
  unreadableTotal: number;
  /** Sessions with calls here whose tokens could not be read. */
  unreadableTokens: number;
  models: Record<string, Sum>;
  providers: Record<string, Sum>;
  lines: { first: Sum; later: Sum; reread: Sum; gap: Sum };
}

/**
 * A session with a known total and a call without a price, over more than one period: what its total has beyond the
 * priced calls cannot be put in any one of them.
 */
export interface Across {
  periods: (string | null)[];
  provider: string;
  costUsd: number;
}

export interface Stats {
  periods: PeriodStats[];
  across: Across[];
}

function periodOf(period: Period, timeZone: string) {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  // Formatting a date is slow, and every zone's offset is a whole number of quarter hours.
  const days = new Map<number, string>();
  return (ms: number): string => {
    const quarter = Math.floor(ms / 900_000);
    let day = days.get(quarter);
    if (day === undefined) days.set(quarter, (day = format.format(ms)));
    if (period === "day") return day;
    if (period === "month") return day.slice(0, 7);
    if (period === "year") return day.slice(0, 4);
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    return date.toISOString().slice(0, 10);
  };
}

const sum = (): Sum => ({ tokens: 0, costUsd: 0 });
/** costUsd null: this cost could not be worked out. Absent: only tokens are added. */
const add = (to: Sum, tokens: number, costUsd?: number | null) => {
  to.tokens += tokens;
  if (costUsd === null) to.unknown = true;
  else if (costUsd !== undefined) {
    to.costUsd += costUsd;
    to.known = true;
  }
};

export function computeStats(sessions: StoredReceipt[], period: Period, timeZone: string): Stats {
  const keyOf = periodOf(period, timeZone);
  const periods = new Map<string | null, PeriodStats>();
  const seen = new Map<PeriodStats, { all: Set<object>; cost: Set<object>; total: Set<object>; tokens: Set<object> }>();
  const across: Across[] = [];
  const at = (ms: number | null) => {
    const key = ms === null ? null : keyOf(ms);
    let stats = periods.get(key);
    if (!stats) {
      stats = {
        period: key,
        ...sum(),
        sessions: 0,
        unreadableCost: 0,
        unreadableTotal: 0,
        unreadableTokens: 0,
        models: {},
        providers: {},
        lines: { first: sum(), later: sum(), reread: sum(), gap: sum() },
      };
      periods.set(key, stats);
      seen.set(stats, { all: new Set(), cost: new Set(), total: new Set(), tokens: new Set() });
    }
    return stats;
  };

  for (const session of sessions) {
    const receipt = buildReceipt(session, { now: new Date(), idleHours: 0 });
    const total = receipt.totals.costUsd;
    // What a cost record had beyond the calls belongs to the calls it covered, not to later ones.
    const later = new Set(receipt.totalFrom === "record" ? session.providerRecord!.later : []);
    const provider = session.provider;
    const firstTurn = Math.min(...session.calls.map((c) => c.turn));
    let latest: number | null = null;
    const periodKey = (ms: number | null) => (ms === null ? null : keyOf(ms));
    const spanned = [...new Set(session.calls.map((c) => periodKey(c.timeMs ?? session.lastActivityMs)))];
    const split = total !== null && spanned.length > 1 && session.calls.some((c) => !c.cost);
    // Not read whole: the total is a minimum, so every period and app with a call of it is too. The model and line
    // rows are not marked, because nothing says where the missing part belongs.
    const partial = !!receipt.partial;
    for (const call of session.calls) {
      const stats = at(call.timeMs ?? session.lastActivityMs);
      const marks = seen.get(stats)!;
      marks.all.add(session);
      if (call.timeMs !== null && !later.has(call.id)) latest = latest === null ? call.timeMs : Math.max(latest, call.timeMs);
      const t = call.tokens;
      if (!t) marks.tokens.add(session);
      if (partial || (!call.cost && total === null)) marks.total.add(session);
      if (partial || split || (!call.cost && total === null)) marks.cost.add(session);
      const tokens = t ? t.fresh + t.write5m + t.write1h + t.read + t.output : 0;
      const cost = call.cost ? call.cost.read + call.cost.rest : null;
      // With a total for the whole session, what a call's price is missing is in the amount beyond the calls: it is in
      // this period and this app when the whole session is, and in no one of them when the session is split.
      const amount = cost === null && total !== null ? undefined : cost;
      const byApp = (stats.providers[provider] ??= sum());
      add(stats, tokens, amount);
      add(byApp, tokens, amount);
      if (split || partial) stats.unknown = byApp.unknown = true;
      if (!split && total !== null) stats.known = byApp.known = true;
      add((stats.models[modelName(call.model)] ??= sum()), tokens, cost);
      const line = call.turn === firstTurn ? stats.lines.first : stats.lines.later;
      add(line, tokens - (t?.read ?? 0), call.cost ? call.cost.rest : null);
      // A call that read nothing adds nothing to the re-reading line, priced or not.
      add(stats.lines.reread, t?.read ?? 0, call.cost ? call.cost.read : t?.read === 0 ? 0 : null);
    }
    // What the provider's figure has beyond the calls: no tokens, no model, on the last call's day.
    const gap = session.undetailedUsd;
    if (split) across.push({ periods: spanned, provider, costUsd: Math.max(gap, 0) });
    else if (gap > 0) {
      const stats = at(latest ?? session.lastActivityMs);
      seen.get(stats)!.all.add(session);
      add(stats, 0, gap);
      add((stats.models[UNDETAILED] ??= sum()), 0, gap);
      add((stats.providers[provider] ??= sum()), 0, gap);
      add(stats.lines.gap, 0, gap);
    }
  }

  for (const [stats, marks] of seen) {
    stats.sessions = marks.all.size;
    stats.unreadableCost = marks.cost.size;
    stats.unreadableTotal = marks.total.size;
    stats.unreadableTokens = marks.tokens.size;
  }
  return { periods: [...periods.values()].sort((a, b) => (b.period ?? "").localeCompare(a.period ?? "")), across };
}
