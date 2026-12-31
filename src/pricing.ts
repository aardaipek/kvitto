import type { Call, CallCost } from "./types.js";

/**
 * API list prices in USD per million tokens.
 * Checked on 2026-12-30 against the official pages:
 *   https://platform.claude.com/docs/en/about-claude/pricing
 * A price change is a new row with a `from` date, so older calls keep their price.
 */
export const PRICES_CHECKED_ON = "2026-12-30";

interface Rates {
  input: number;
  write5m: number;
  write1h: number;
  read: number;
  output: number;
}

interface Price extends Rates {
  /** First day (UTC) this row applies to. Without it: every earlier date. */
  from?: string;
  /** Higher rates when one request's prompt is longer than `above` tokens. */
  long?: Rates & { above: number };
  fast?: { input: number; output: number };
  /** US-only inference costs 1.1x on 4.6 and later models. */
  usPremium?: boolean;
}

const rates = (input: number, write5m: number, write1h: number, read: number, output: number): Rates => ({
  input,
  write5m,
  write1h,
  read,
  output,
});

const model = (name: string, price: Price) => ({ name, prices: [price] });

const current = (name: string, r: Rates, extra: Partial<Price> = {}) =>
  model(name, { ...r, usPremium: true, ...extra });

const MODELS: Record<string, { name: string; prices: Price[] }> = {
  "claude-fable-5-2": current("Claude Fable 5.2", rates(8, 10, 16, 0.2, 40), { fast: { input: 16, output: 80 } }),
  "claude-mythos-5-2": current("Claude Mythos 5.2", rates(8, 10, 16, 0.2, 40), { fast: { input: 16, output: 80 } }),
  "claude-fable-5-1": current("Claude Fable 5.1", rates(10, 12.5, 20, 0.25, 50)),
  "claude-mythos-5-1": current("Claude Mythos 5.1", rates(10, 12.5, 20, 0.25, 50)),
  "claude-fable-5": current("Claude Fable 5", rates(10, 12.5, 20, 1, 50)),
  "claude-mythos-5": current("Claude Mythos 5", rates(10, 12.5, 20, 1, 50)),
  "claude-opus-5-6": current("Claude Opus 5.6", rates(4, 5, 8, 0.2, 20), { fast: { input: 8, output: 40 } }),
  "claude-opus-5-5": current("Claude Opus 5.5", rates(4, 5, 8, 0.2, 20), { fast: { input: 8, output: 40 } }),
  "claude-opus-5": current("Claude Opus 5", rates(5, 6.25, 10, 0.5, 25), { fast: { input: 10, output: 50 } }),
  "claude-opus-4-8": current("Claude Opus 4.8", rates(5, 6.25, 10, 0.5, 25)),
  "claude-opus-4-7": current("Claude Opus 4.7", rates(5, 6.25, 10, 0.5, 25)),
  "claude-opus-4-6": current("Claude Opus 4.6", rates(5, 6.25, 10, 0.5, 25)),
  "claude-opus-4-5": model("Claude Opus 4.5", rates(5, 6.25, 10, 0.5, 25)),
  "claude-opus-4-1": model("Claude Opus 4.1", rates(15, 18.75, 30, 1.5, 75)),
  "claude-opus-4": model("Claude Opus 4", rates(15, 18.75, 30, 1.5, 75)),
  "claude-sonnet-5-6": current("Claude Sonnet 5.6", rates(2, 2.5, 4, 0.1, 10)),
  "claude-sonnet-5-5": current("Claude Sonnet 5.5", rates(2, 2.5, 4, 0.1, 10)),
  "claude-sonnet-5": current("Claude Sonnet 5", rates(2, 2.5, 4, 0.2, 10)),
  "claude-sonnet-4-6": current("Claude Sonnet 4.6", rates(3, 3.75, 6, 0.3, 15)),
  "claude-sonnet-4-5": model("Claude Sonnet 4.5", rates(3, 3.75, 6, 0.3, 15)),
  "claude-sonnet-4": model("Claude Sonnet 4", rates(3, 3.75, 6, 0.3, 15)),
  "claude-haiku-5-5": current("Claude Haiku 5.5", rates(0.1, 0.125, 0.2, 0.01, 0.5), {
    long: { above: 100_000, ...rates(0.5, 0.625, 1, 0.05, 2.5) },
  }),
  "claude-haiku-4-5": model("Claude Haiku 4.5", rates(1, 1.25, 2, 0.1, 5)),
};

const WEB_SEARCH_USD = 10 / 1000;

/** Exact model id; only a trailing release date is dropped. A prefix match could give a new model an old price. */
const lookup = (id: string) => {
  const name = id.replace(/-\d{8}$/, "");
  return Object.hasOwn(MODELS, name) ? MODELS[name] : undefined;
};

/** The row that applies on the call's day (UTC). Rows are in date order. A call without a time gets the latest. */
export function priceAt<P extends { from?: string }>(prices: P[], timeMs: number | null): P | undefined {
  const day = timeMs === null ? "9999" : new Date(timeMs).toISOString().slice(0, 10);
  return prices.filter((p) => !p.from || p.from <= day).at(-1);
}

export const modelName = (id: string): string => lookup(id)?.name ?? id;

/** Whether US inference can change this model's price. An unknown model may: it is not known to be free of it. */
export const hasRegionalPrice = (id: string): boolean => lookup(id)?.prices.some((p) => p.usPremium) ?? true;

/** null: the price cannot be known from the log and the table. */
export function priceCall(call: Call): CallCost | null {
  const tokens = call.tokens;
  const entry = lookup(call.model);
  if (!tokens || !entry || call.writeDurationUnknown > 0) return null;
  const price = priceAt(entry.prices, call.timeMs);
  if (!price) return null;

  const prompt = tokens.fresh + tokens.write5m + tokens.write1h + tokens.read;
  let r: Rates = price.long && prompt > price.long.above ? price.long : price;
  if (call.speed === "fast") {
    if (!price.fast) return null;
    const { input, output } = price.fast;
    r = rates(input, input * 1.25, input * 2, input * (price.read / price.input), output);
  } else if (call.speed !== null && call.speed !== "standard") return null;

  const factor = call.region === "us" && price.usPremium ? 1.1 : 1;
  return {
    read: (tokens.read * r.read * factor) / 1e6,
    rest:
      ((tokens.fresh * r.input + tokens.write5m * r.write5m + tokens.write1h * r.write1h + tokens.output * r.output) *
        factor) /
        1e6 +
      call.webSearches * WEB_SEARCH_USD,
  };
}
