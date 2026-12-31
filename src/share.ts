/**
 * What a shared receipt holds: the one list behind the copied text, `share` in the terminal and, in the browser, the
 * preview and the image. Imports nothing that needs Node. The session id and the time of day are never in it.
 */
import { duration, figures, money, sourceText, totalText, warningText } from "./render.js";
import type { Receipt, State } from "./receipt.js";
import { STRINGS as s } from "./strings.js";
import { clean } from "./text.js";

/** A receipt as `GET /v1/receipt` gives it. */
export interface ReceiptView extends Receipt {
  provider: string;
  /** The app's name as its users know it. */
  app: string;
  lastActivityMs: number | null;
}

export interface ShareOptions {
  /** The `hideOnShare` setting, unless the person asked for the title this once. */
  hideTitle: boolean;
  /** For the date. Default: this computer's. */
  timeZone?: string;
}

export interface ShareLine {
  key: "first" | "later" | "reread" | "gap";
  label: string;
  value: string;
  /** null: no share is written. */
  share: string | null;
}

export interface Share {
  total: { label: string; value: string };
  tokens: string;
  title: string;
  status: { label: string; value: string; state: State };
  lines: ShareLine[];
  facts: { label: string; value: string }[];
  warnings: string[];
  note: string;
}

export function shareFields(receipt: ReceiptView, options: ShareOptions): Share {
  const { rows, modelCents, gapCents } = figures(receipt);
  const amount = (usd: number | null, cents: number | undefined) =>
    usd === null ? s.unreadable : money(cents ?? Math.round(usd * 100), usd);

  const models = receipt.modelCosts.length
    ? [
        ...receipt.modelCosts.map((m, i) => ({ label: m.model, value: amount(m.costUsd, modelCents?.[i]) })),
        ...(receipt.gap === undefined ? [] : [{ label: s.gap, value: amount(receipt.gap, gapCents) }]),
      ]
    : [{ label: s.model, value: receipt.models[0] ?? s.unreadable }];

  const source = sourceText(receipt);
  return {
    total: { label: s.total, value: totalText(receipt) },
    tokens: s.tokens(receipt.totals.tokens === null ? s.unreadable : s.integer(receipt.totals.tokens)),
    title: options.hideTitle ? s.sessionOf(receipt.app) : (receipt.title && clean(receipt.title)) || s.untitled,
    status: { label: s.state, value: s.states[receipt.state], state: receipt.state },
    lines: rows.map((row) => ({
      key: row.key,
      label: row.label,
      value: row.empty ? "—" : amount(row.line.costUsd, row.cents),
      share: row.empty ? null : row.share,
    })),
    facts: [
      ...models,
      { label: s.messagesLabel, value: s.integer(receipt.messages) },
      { label: s.durationLabel, value: receipt.durationMs === null ? s.unreadable : duration(receipt.durationMs) },
      { label: s.app, value: receipt.app },
      {
        label: s.date,
        value:
          receipt.lastActivityMs === null
            ? s.unreadable
            : new Intl.DateTimeFormat("en-US", {
                year: "numeric",
                month: "long",
                day: "numeric",
                timeZone: options.timeZone,
              }).format(receipt.lastActivityMs),
      },
    ],
    warnings: receipt.warnings.map(warningText),
    note: source === null ? s.priceNote : `${source} ${s.priceNote}`,
  };
}

export function shareText(receipt: ReceiptView, options: ShareOptions): string {
  const share = shareFields(receipt, options);
  return [
    `${share.total.label}: ${share.total.value}`,
    share.tokens,
    share.title,
    `${share.status.label}: ${share.status.value}`,
    "",
    ...share.lines.map((line) => `${line.label}: ${line.value}${line.share === null ? "" : ` (${line.share})`}`),
    "",
    ...share.facts.map((fact) => `${fact.label}: ${fact.value}`),
    "",
    ...share.warnings,
    share.note,
  ].join("\n");
}
