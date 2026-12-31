/**
 * The dot rules of the dashboard: a dot is an amount, and how many are drawn follows from the cents that are shown.
 * Used by the page and by the image it makes; imports nothing that needs Node. All amounts are cents. A cost that
 * rounds to no cent is passed as a fraction (0.4), so that it still gets its dot.
 */
import { apportion } from "./render.js";
import { STRINGS as s } from "./strings.js";

/** A list row: a dot is always one dollar, two rows of ten, then an arrow. */
export const LIST = { value: 100, row: 10, most: 20 };
export const listCount = (cents: number): number => Math.round(Math.round(cents) / LIST.value);

/** A receipt and a day: 1 cent, 10 cents, $1 …, the first that keeps the total within 400 dots. */
export const PILE = { most: 400, width: 275, cols: [25, 20, 16, 13, 10] };
export function pile(cents: number) {
  let i = 0;
  while (Math.round(cents) / 10 ** i > PILE.most) i++;
  const cols = PILE.cols[Math.min(i, PILE.cols.length - 1)]!;
  return { value: 10 ** i, cols, pitch: PILE.width / cols };
}

export const lineCount = (cents: number, value: number): number =>
  cents > 0 ? Math.max(1, Math.round(cents / value)) : 0;

/** Charts and bars: 1, 2, 5, 10, 20, 50 …, the first that fits the highest amount in `most` dots. */
export function unit(cents: number, most: number): number {
  for (let base = 1; ; base *= 10) for (const k of [1, 2, 5]) if (Math.round(cents) / (k * base) <= most) return k * base;
}

/** The `n` dots of one column, shared by its lines; a line that cost something keeps one while there is one to give. */
export function split(lines: number[], n: number): number[] {
  const sum = lines.reduce((a, b) => a + b, 0);
  if (!n || !sum) return lines.map(() => 0);
  const out = apportion(
    lines.map((v) => (v / sum) * n),
    n,
  );
  lines.forEach((v, i) => {
    if (v <= 0 || out[i]) return;
    const most = out.indexOf(Math.max(...out));
    if (out[most]! > 1) {
      out[most]!--;
      out[i]!++;
    }
  });
  return out;
}

/** d1, d2: first and later messages. d3: re-reading. d4: no breakdown. d5: one colour. d0: could not be read. */
export type DotClass = "d0" | "d1" | "d2" | "d3" | "d4" | "d5";

const RADIUS: Record<DotClass, number> = { d0: 0.36, d1: 0.43, d2: 0.43, d3: 0.2, d4: 0.33, d5: 0.4 };

export interface Dot {
  cls: DotClass;
  x: number;
  y: number;
  r: number;
  /** A ring: the width of its line. */
  stroke?: number;
  /** A dashed ring: dash and gap. */
  dash?: [number, number];
}

const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

export function dot(cls: DotClass, x: number, y: number, pitch: number): Dot {
  const d: Dot = { cls, x: round(x), y: round(y), r: round(RADIUS[cls] * pitch, 2) };
  if (cls === "d4") d.stroke = round(pitch * 0.17);
  if (cls === "d0") {
    d.stroke = round(pitch * 0.15);
    d.dash = [round(pitch * 0.28), round(pitch * 0.2)];
  }
  return d;
}

/** Dots in reading order. `up`: stacked from the floor. A single short row is as wide as its dots. */
export function layout(classes: DotClass[], cols: number, pitch: number, up = false) {
  const rows = Math.max(1, Math.ceil(classes.length / cols));
  return {
    width: Math.min(cols, Math.max(classes.length, 1)) * pitch,
    height: round(rows * pitch),
    dots: classes.map((cls, i) => {
      const row = Math.floor(i / cols);
      return dot(cls, ((i % cols) + 0.5) * pitch, ((up ? rows - 1 - row : row) + 0.5) * pitch, pitch);
    }),
  };
}

const compact = (cents: number) =>
  `$${new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(cents / 100)}`;

/** What a dot is worth, as written under a chart. */
export const coin = (cents: number): string =>
  cents < 100 ? s.money(cents / 100) : cents < 1e6 ? `$${s.integer(cents / 100)}` : compact(cents);

const full = (cents: number) => s.money(cents / 100);
const whole = (cents: number) => (cents >= 1000 ? `$${s.integer(Math.round(cents / 100))}` : full(cents));
const short = (cents: number) => (cents >= 100_000 ? compact(cents) : whole(cents));

/** The width of a label of `px` high figures, roughly. */
const width = (text: string, px: number) =>
  [...text].reduce((sum, c) => sum + (/[.,]/.test(c) ? 0.37 : c === "M" ? 0.8 : 0.62), 0) * px;

/** One format for the whole chart: the first in which every label fits its column. null: no labels. */
export function fitLabels(amounts: { cents: number; plus: boolean }[], column: number, px: number): string[] | null {
  if (column < px * 2.8) return null;
  for (const format of [full, whole, short]) {
    const labels = amounts.map((a) => format(a.cents) + (a.plus ? "+" : ""));
    if (labels.every((label) => width(label, px) <= column)) return labels;
  }
  return null;
}
