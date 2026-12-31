/**
 * What the dashboard's statistics show, worked out from the answers of GET /v1/stats: whole cents that add up, the
 * columns of a period and the amounts no column holds. Also the calendar it needs, and the amount of a list row.
 * Used by the page; imports nothing that needs Node. Dates are "2026-12-30" in the person's own time zone.
 */
import { apportion, atLeast, money } from "./render.js";
import { STRINGS as s } from "./strings.js";
import type { Period, PeriodStats, Stats, Sum } from "./stats.js";

export interface Amount {
  /** The whole cents that are shown. */
  cents: number;
  /** The known part, unrounded. */
  usd: number;
  tokens: number;
  /** Not all of it is known: a minimum, or nothing when no part is. */
  unknown: boolean;
}

/** As dots count it: a cost that rounds to no cent still gets one. */
export const dotCents = (a: { cents: number; usd: number }): number => a.cents || (a.usd > 0 ? 0.4 : 0);

export const amountText = (a: Amount): string => {
  const shown = money(a.cents, a.usd);
  return a.unknown ? atLeast(shown) : shown;
};

/** Nothing was used and nothing was paid. */
export const isEmpty = (a: Amount): boolean => !a.usd && !a.tokens && !a.unknown;

export const LINE_KEYS = ["first", "later", "reread", "gap"] as const;
export type LineKey = (typeof LINE_KEYS)[number];

export interface Board {
  total: Amount;
  sessions: number;
  /** Sessions whose cost here is not all known. */
  unreadable: number;
  /** Some tokens could not be read: the count is a minimum. */
  fewerTokens: boolean;
  lines: Record<LineKey, Amount>;
  /** By cost, the line for what no call accounts for last; its key is "". */
  models: [string, Amount][];
  providers: [string, Amount][];
}

const amount = (sum: Sum | undefined, cents?: number): Amount => {
  const usd = sum?.costUsd ?? 0;
  return { usd, tokens: sum?.tokens ?? 0, unknown: !!sum?.unknown, cents: cents ?? Math.round(usd * 100) };
};

/** `total` cents shared among the sums, so that they add up to it. */
const shared = (sums: Sum[], total: number) =>
  apportion(
    sums.map((x) => x.costUsd * 100),
    total,
  );

const byCost = (rows: [string, Amount][]) =>
  rows.sort((a, b) => Number(a[0] === "") - Number(b[0] === "") || b[1].usd - a[1].usd);

/** One period as shown. The headline is rounded first; lines, models and apps add up to it. */
export function board(row: PeriodStats | undefined): Board {
  const total = amount(row);
  const lineSums = LINE_KEYS.map((key) => row?.lines[key]);
  const lineCents = shared(
    lineSums.map((x) => x ?? { tokens: 0, costUsd: 0 }),
    total.cents,
  );
  const lines = Object.fromEntries(LINE_KEYS.map((key, i) => [key, amount(lineSums[i], lineCents[i])])) as Board["lines"];

  // What no call accounts for is no model's: it keeps the value of its line, and the models share the rest.
  const gap = row?.models[""];
  const named = Object.entries(row?.models ?? {}).filter(([key]) => key !== "");
  const modelCents = shared(
    named.map(([, x]) => x),
    total.cents - (gap ? lines.gap.cents : 0),
  );
  const models: [string, Amount][] = named.map(([key, x], i) => [key, amount(x, modelCents[i])]);
  if (gap) models.push(["", amount(gap, lines.gap.cents)]);

  const apps = Object.entries(row?.providers ?? {});
  const appCents = shared(
    apps.map(([, x]) => x),
    total.cents,
  );
  return {
    total,
    sessions: row?.sessions ?? 0,
    unreadable: row?.unreadableCost ?? 0,
    fewerTokens: !!row?.unreadableTokens,
    lines,
    models: byCost(models),
    providers: byCost(apps.map(([key, x], i) => [key, amount(x, appCents[i])])),
  };
}

const utc = (date: string) => new Date(`${date.slice(0, 10)}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}

/** The first day of the month `months` away. */
export function addMonths(date: string, months: number): string {
  const d = utc(date);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  return iso(d);
}

export const daysBetween = (from: string, to: string): number => Math.round((+utc(to) - +utc(from)) / 86_400_000);

/** The day of a time in a zone; without a zone, this computer's. */
export const dayOf = (ms: number, timeZone?: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

/** [first day, first day after] of the period that holds `on`. A week starts on Monday. */
export function range(period: Period, on: string): [string, string] {
  if (period === "day") return [on, addDays(on, 1)];
  if (period === "week") {
    const start = addDays(on, -((utc(on).getUTCDay() + 6) % 7));
    return [start, addDays(start, 7)];
  }
  if (period === "month") {
    const start = `${on.slice(0, 7)}-01`;
    return [start, addMonths(start, 1)];
  }
  const year = Number(on.slice(0, 4));
  return [`${year}-01-01`, `${year + 1}-01-01`];
}

/** The key GET /v1/stats gives the period that starts on this day. */
export const periodKey = (period: Period, start: string): string =>
  period === "month" ? start.slice(0, 7) : period === "year" ? start.slice(0, 4) : start;

/** The period before or after. `on` stays today while the new one holds today. */
export function step(period: Period, on: string, by: 1 | -1, today: string): string {
  const [start] = range(period, on);
  const next =
    period === "month"
      ? addMonths(start, by)
      : period === "year"
        ? addMonths(start, 12 * by)
        : addDays(start, by * (period === "week" ? 7 : 1));
  const [from, to] = range(period, next);
  return today >= from && today < to ? today : next;
}

const format = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(utc(date));

export const longDate = (date: string): string => format(date, { day: "numeric", month: "long", year: "numeric" });
export const dayName = (date: string): string => format(date, { weekday: "long", month: "long", day: "numeric" });
export const shortDay = (date: string): string => format(date, { weekday: "short" });
export const shortMonth = (date: string, narrow = false): string => format(date, { month: narrow ? "narrow" : "short" });
export const weekdayName = (date: string): string => format(date, { weekday: "long" });

export function periodName(period: Period, on: string): string {
  const [start, end] = range(period, on);
  if (period === "day") return format(start, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  if (period === "week")
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).formatRange(
      utc(start),
      utc(addDays(end, -1)),
    );
  return period === "month" ? format(start, { month: "long", year: "numeric" }) : start.slice(0, 4);
}

/** The columns of a period: the days of a week or a month, the months of a year. A day has none. */
export function columnsOf(period: Period, on: string): { key: string; start: string; end: string }[] {
  if (period === "day") return [];
  const [start, end] = range(period, on);
  const out = [];
  for (let from = start; from < end; ) {
    const to = period === "year" ? addMonths(from, 1) : addDays(from, 1);
    out.push({ key: periodKey(period === "year" ? "month" : "day", from), start: from, end: to });
    from = to;
  }
  return out;
}

export interface Column {
  start: string;
  /** The first day after it. */
  end: string;
  board: Board;
  /** No records: before the tool was used, or after the last collection. */
  none: boolean;
  future: boolean;
}

/** The answer's row for one period. */
export const rowOf = (stats: Stats, key: string): PeriodStats | undefined => stats.periods.find((p) => p.period === key);

/** The first day anything was recorded on, from the answer by day. */
export const firstDay = (byDay: Stats): string | null =>
  byDay.periods.reduce<string | null>((first, p) => (p.period && (!first || p.period < first) ? p.period : first), null);

export function columns(period: Period, on: string, fine: Stats, known: { first: string | null; collected: string | null; today: string }): Column[] {
  return columnsOf(period, on).map(({ key, start, end }) => ({
    start,
    end,
    board: board(rowOf(fine, key)),
    none: (known.first !== null && end <= known.first) || (known.collected !== null && start > known.collected),
    future: start > known.today,
  }));
}

/**
 * The cents of the opened period that no single column holds: added first, rounded once, never more than the line they
 * are part of. null: there is none.
 */
export function across(period: Period, on: string, fine: Stats, gap: Amount): number | null {
  if (period === "day") return null;
  const [start, end] = range(period, on);
  const inside = (key: string | null) => {
    if (key === null) return false;
    const day = key.length === 7 ? `${key}-01` : key;
    return day >= start && day < end;
  };
  const usd = fine.across.filter((a) => a.periods.every(inside)).reduce((sum, a) => sum + a.costUsd, 0);
  if (usd <= 0) return null;
  const cents = Math.min(Math.round(usd * 100), gap.cents);
  return cents || 0.4;
}

export const acrossText = (cents: number): string => money(Math.round(cents), cents / 100);

/** "Highest" when every column is whole, else the largest known amount, else the first that could not be read. */
export function peak(cols: Column[], name: (column: Column) => string): { text: string; column: Column } | null {
  const shown = cols.filter((c) => !c.future && !c.none);
  const top = shown.reduce<Column | null>((best, c) => (c.board.total.cents > (best?.board.total.cents ?? 0) ? c : best), null);
  if (top) {
    const line = shown.some((c) => c.board.total.unknown) ? s.peakKnown : s.peak;
    return { text: line(name(top), money(top.board.total.cents, top.board.total.usd)), column: top };
  }
  const missing = shown.find((c) => c.board.total.unknown);
  return missing ? { text: `${name(missing)}: ${s.unreadable}`, column: missing } : null;
}

/** A row of GET /v1/list as far as its amount goes. */
export function rowAmount(row: { totalUsd: number | null; unknown: boolean }): Amount {
  const usd = row.totalUsd ?? 0;
  return { usd, cents: Math.round(usd * 100), tokens: 0, unknown: row.unknown || row.totalUsd === null };
}
