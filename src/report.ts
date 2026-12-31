/** The text of `list` and `stats`. */
import { claudeAdapter } from "./providers/claude.js";
import { apportion, columns, money, atLeast } from "./render.js";
import type { State } from "./receipt.js";
import { UNDETAILED, type PeriodStats, type Stats, type Sum } from "./stats.js";
import { STRINGS as s } from "./strings.js";
import { clean } from "./text.js";

export interface ListRow {
  sessionId: string;
  title: string | null;
  lastActivityMs: number | null;
  state: State;
  totalUsd: number | null;
  /** The total is a minimum, or missing. */
  unknown?: boolean;
}

const two = (n: number) => String(n).padStart(2, "0");
export const local = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

const usd = (value: number) => money(Math.round(value * 100), value);

export function renderList(rows: ListRow[], count: number): string {
  if (!rows.length) return s.nothingStored;
  const table = [
    [s.session, s.date, s.state, s.cost, s.titleColumn],
    ...rows.map((r) => {
      const title = Array.from((r.title && clean(r.title)) || s.untitled);
      return [
        r.sessionId.slice(0, 8),
        r.lastActivityMs === null ? s.unreadable : local(r.lastActivityMs),
        s.states[r.state],
        r.totalUsd === null ? s.unreadable : r.unknown ? atLeast(usd(r.totalUsd)) : `≈ ${usd(r.totalUsd)}`,
        title.length > 50 ? `${title.slice(0, 49).join("")}…` : title.join(""),
      ];
    }),
  ];
  // The title is last and left-aligned.
  const lines = columns(table.map((r) => r.slice(0, 4))).map((line, i) => `${line}  ${table[i]![4]}`);
  return [...lines, ...(count > rows.length ? ["", s.moreSessions(count - rows.length)] : [])].join("\n");
}

/** Nothing known is not zero. */
const costText = (sum: Pick<Sum, "known" | "unknown">, value: string) =>
  !sum.unknown ? value : !sum.known ? s.unreadable : atLeast(value);

/** Rows of one breakdown; their shown costs add up to the shown total. */
function breakdown(heading: string, entries: [string, Sum][], total: number): string[] {
  const shown = entries.filter(([, v]) => v.tokens > 0 || v.costUsd > 0 || v.unknown).sort((a, b) => b[1].costUsd - a[1].costUsd);
  const exact = shown.map(([, v]) => v.costUsd * 100);
  const sum = exact.reduce((a, b) => a + b, 0);
  const parts = Math.abs(sum - total * 100) < 0.5 ? apportion(exact, Math.round(total * 100)) : exact.map(Math.round);
  return columns([
    [heading, s.tokenColumn, s.cost],
    ...shown.map(([name, v], i) => [
      name,
      v.tokens ? s.integer(v.tokens) : "—",
      costText(v, money(parts[i]!, v.costUsd)),
    ]),
  ]);
}

/** A provider's own name; an unknown one (from a newer backup) shows as stored. */
const appName = (id: string) => (id === claudeAdapter.id ? claudeAdapter.name : id);

const merge = (into: Record<string, Sum>, from: Record<string, Sum>) => {
  for (const [name, v] of Object.entries(from)) {
    const sum = (into[name] ??= { tokens: 0, costUsd: 0 });
    sum.tokens += v.tokens;
    sum.costUsd += v.costUsd;
    sum.known ||= v.known;
    sum.unknown ||= v.unknown;
  }
};

export function renderStats(stats: Stats, limit: number): string {
  if (!stats.periods.length) return s.nothingStored;
  const shown = stats.periods.slice(0, limit);
  const models: Record<string, Sum> = {};
  const providers: Record<string, Sum> = {};
  const lines: Record<string, Sum> = {};
  for (const p of shown) {
    merge(models, p.models);
    // A split session's share is unknown in each of its periods, but not in all of them together (see `across`
    // below). Only a session without a total stays unknown.
    for (const [id, v] of Object.entries(p.providers))
      merge(providers, { [id]: { ...v, unknown: v.unknown && p.unreadableTotal > 0 } });
    merge(lines, { [s.first]: p.lines.first, [s.laterAll]: p.lines.later });
    merge(lines, { [s.reread]: p.lines.reread, [s.gap]: p.lines.gap });
  }
  // What a session has beyond its priced calls counts in the total once all its periods are in it.
  const listed = new Set(shown.map((p) => p.period));
  let floating = 0;
  let cut = false;
  for (const session of stats.across) {
    if (session.periods.every((period) => listed.has(period))) {
      floating += session.costUsd;
      if (!session.costUsd) continue;
      const gap = { tokens: 0, costUsd: session.costUsd, known: true };
      merge(models, { [UNDETAILED]: gap });
      merge(providers, { [session.provider]: gap });
      merge(lines, { [s.gap]: gap });
    } else if (session.periods.some((period) => listed.has(period))) {
      cut = true;
      merge(providers, { [session.provider]: { tokens: 0, costUsd: 0, unknown: true } });
    }
  }
  const total = shown.reduce((a, p) => a + p.costUsd, floating);
  const tokens = shown.reduce((a, p) => a + p.tokens, 0);
  const unreadable = cut || shown.some((p) => p.unreadableTotal);
  const parts = apportion(
    [...shown.map((p) => p.costUsd * 100), floating * 100],
    Math.round(total * 100),
  );
  const tokenText = (p: PeriodStats) => (p.unreadableTokens ? s.atLeast(s.integer(p.tokens)) : s.integer(p.tokens));
  const table = columns([
    [s.period, s.sessions, s.tokenColumn, s.cost],
    ...shown.map((p, i) => [
      p.period ?? s.unreadable,
      s.integer(p.sessions),
      tokenText(p),
      costText(p, money(parts[i]!, p.costUsd)),
    ]),
    ...(floating ? [[s.acrossPeriods, "", "—", money(parts.at(-1)!, floating)]] : []),
    [
      s.total,
      "",
      shown.some((p) => p.unreadableTokens) ? s.atLeast(s.integer(tokens)) : s.integer(tokens),
      costText({ known: floating > 0 || shown.some((p) => p.known), unknown: unreadable }, usd(total)),
    ],
  ]);
  const named = Object.entries(models).map(([name, v]): [string, Sum] => [name === UNDETAILED ? s.gap : name, v]);
  const sessionsUnread = shown.reduce((a, p) => a + p.unreadableCost, 0);
  return [
    ...table,
    "",
    ...breakdown(s.byModel, named, total),
    "",
    ...breakdown(s.byProvider, Object.entries(providers).map(([id, v]): [string, Sum] => [appName(id), v]), total),
    "",
    ...breakdown(s.byLine, Object.entries(lines), total),
    "",
    ...(sessionsUnread ? [`! ${s.unreadableSessions(sessionsUnread)}`] : []),
    ...(stats.periods.length > shown.length ? [s.morePeriods(stats.periods.length - shown.length)] : []),
    s.priceNote,
  ].join("\n");
}
