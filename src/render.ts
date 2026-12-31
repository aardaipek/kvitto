import type { Line, Receipt, Warning } from "./receipt.js";
import { STRINGS as s } from "./strings.js";
import { clean } from "./text.js";

/** Rounds `values` to whole units that add up to `total` (largest remainder). */
export function apportion(values: number[], total: number): number[] {
  const out = values.map((v) => Math.floor(v));
  const order = values.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0]);
  let left = total - out.reduce((a, b) => a + b, 0);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i]!++;
    left--;
  }
  return out;
}

export const money = (cents: number, usd: number) =>
  cents === 0 && usd > 0 ? `<${s.money(0.01)}` : s.money(cents / 100);

/** A shown amount as a minimum. "At least $0.00" would say nothing and look like zero. */
export const atLeast = (shown: string) =>
  shown === money(0, 0) || shown === money(0, 1) ? s.unreadable : s.atLeast(shown);

export function warningText(w: Warning): string {
  switch (w.kind) {
    case "unreadableLines":
    case "unreadableFiles":
    case "unreadableCalls":
    case "sharedCalls":
      return s[w.kind](w.count);
    case "unpriced":
      return s.unpriced(w.models.join(", "));
    case "providerLower":
      return s.providerLower(s.money(w.usd));
    case "missingSource":
    case "writeDuration":
    case "noCalls":
    case "keptFromEarlier":
      return s[w.kind];
  }
}

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return s.seconds(seconds);
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? s.minutes(minutes) : s.hours(Math.floor(minutes / 60), minutes % 60);
}

const cost = (usd: number | null, cents: number | undefined) =>
  usd === null ? s.unreadable : money(cents ?? Math.round(usd * 100), usd);

/** Right-aligns every column but the first. */
export function columns(table: string[][]): string[] {
  const width = table[0]!.map((_, c) => Math.max(...table.map((r) => r[c]!.length)));
  return table.map((r) => r.map((v, c) => (c ? v.padStart(width[c]!) : v.padEnd(width[c]!))).join("  "));
}

/** Where the total comes from. null: there is no total to speak of. */
export function sourceText(receipt: Receipt): string | null {
  if (totalText(receipt) === s.unreadable) return null;
  if (receipt.totalFrom === "provider") return s.totalFromProvider;
  if (receipt.totalFrom === "log") return s.totalFromLog;
  return s.totalFromRecord(money(Math.round(receipt.gap! * 100), receipt.gap!));
}

/** "≈ $1.00", "at least $1.00" when the session was not read whole, or "Could not read". */
export function totalText(receipt: Receipt): string {
  const total = receipt.totals.costUsd;
  if (total === null) return s.unreadable;
  const shown = money(Math.round(total * 100), total);
  return receipt.partial ? atLeast(shown) : `≈ ${shown}`;
}

export interface Row {
  key: "first" | "later" | "reread" | "gap";
  label: string;
  line: Line;
  /** The cents to show. Absent: this line's own, rounded. */
  cents: number | undefined;
  /** "65%", "<1%", or null when the total or a line is not known in full. */
  share: string | null;
  /** Nothing was used and nothing was paid. */
  empty: boolean;
}

/** The lines and model rows of a receipt, rounded so that what is shown adds up. */
export function figures(receipt: Receipt) {
  const { lines, totals, messages } = receipt;

  const found: Pick<Row, "key" | "label" | "line">[] = [
    { key: "first", label: s.first, line: lines.first },
    ...(messages > 1 ? [{ key: "later" as const, label: s.later(messages - 1), line: lines.later }] : []),
    { key: "reread", label: s.reread, line: lines.reread },
    ...(receipt.gap === undefined ? [] : [{ key: "gap" as const, label: s.gap, line: { tokens: null, costUsd: receipt.gap } }]),
  ];

  // Shown line costs add up to the shown total, and shown shares add up to 100.
  const known = found.map((r) => r.line.costUsd);
  const total = totals.costUsd;
  let cents: number[] | null = null;
  let shares: number[] | null = null;
  if (total !== null && known.every((v) => v !== null)) {
    cents = apportion((known as number[]).map((v) => v * 100), Math.round(total * 100));
    const sum = (known as number[]).reduce((a, b) => a + b, 0);
    // A minimum has no shares: what is missing belongs to some line.
    if (sum > 0 && !receipt.partial) shares = apportion((known as number[]).map((v) => (v / sum) * 100), 100);
  }

  const rows: Row[] = found.map((row, i) => ({
    ...row,
    cents: cents?.[i],
    share: shares ? (shares[i] === 0 ? `<${s.percent("1")}` : s.percent(String(shares[i]))) : null,
    // A fee can come without tokens (web searches), so only a line that cost nothing is left empty.
    empty: row.line.tokens === 0 && row.line.costUsd === 0,
  }));

  // Model rows and the line for what the log does not detail add up to the shown total.
  const perModel = receipt.modelCosts.map((m) => m.costUsd);
  let modelCents: number[] | null = null;
  const gapCents =
    receipt.gap === undefined || receipt.gap === null ? undefined : cents ? cents.at(-1)! : Math.round(receipt.gap * 100);
  if (total !== null && receipt.gap !== null && perModel.every((v) => v !== null))
    modelCents = apportion((perModel as number[]).map((v) => v * 100), Math.round(total * 100) - (gapCents ?? 0));

  return { rows, modelCents, gapCents };
}

export function renderReceipt(receipt: Receipt): string {
  const { totals, messages } = receipt;
  const { rows, modelCents } = figures(receipt);

  const table = rows.map(({ label, line, cents, share, empty }) =>
    empty ? [label, "—", "—"] : [label, cost(line.costUsd, cents), share ?? "—"],
  );
  table.unshift([s.question, s.cost, s.share]);

  const models = receipt.modelCosts.length
    ? columns([[s.perModel, s.cost], ...receipt.modelCosts.map((m, i) => [m.model, cost(m.costUsd, modelCents?.[i])])])
    : [];

  const totalTokens = totals.tokens === null ? s.unreadable : s.integer(totals.tokens);
  const source = sourceText(receipt);

  return [
    `${(receipt.title && clean(receipt.title)) || s.untitled} · ${s.states[receipt.state]}`,
    `${s.total} ${totalText(receipt)} · ${s.tokens(totalTokens)}`,
    "",
    ...columns(table),
    "",
    ...(models.length ? [...models, ""] : []),
    ...(messages ? [`${receipt.models.join(", ")} · ${s.messages(messages)}`] : []),
    s.workTime(receipt.durationMs === null ? s.unreadable : duration(receipt.durationMs)),
    ...(source === null ? [] : [source]),
    s.priceNote,
    ...receipt.warnings.map((w) => `! ${warningText(w)}`),
  ].join("\n");
}
