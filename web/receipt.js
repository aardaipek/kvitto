// One receipt: on the page, in the share window and, through `receiptModel`, in the image. What it says comes from
// shareFields; how many dots it draws from figures. Both are the terminal's own.
import { brand } from "./brand.js";
import { h, scaled } from "./dom.js";
import { dotCents } from "/lib/board.js";
import { coin, layout, lineCount, pile, PILE } from "/lib/dots.js";
import { figures } from "/lib/render.js";
import { shareFields } from "/lib/share.js";
import { STRINGS as s } from "/lib/strings.js";

const CLASS = { first: "d1", later: "d2", reread: "d3", gap: "d4" };

/** `options`: hideTitle and timeZone, as shareFields takes them. */
export function receiptModel(receipt, options) {
  const share = shareFields(receipt, options);
  const { rows } = figures(receipt);
  const piles = share.lines.map((line, i) => {
    const usd = rows[i].line.costUsd;
    const cents = usd === null ? 0 : dotCents({ usd, cents: rows[i].cents ?? Math.round(usd * 100) });
    return {
      cls: CLASS[line.key],
      label: line.label,
      value: line.value,
      note: line.share,
      cents,
      unknown: usd === null,
    };
  });
  const total = receipt.totals.costUsd;
  const prefix = s.atLeast("");
  const least = share.total.value.startsWith(prefix);
  return {
    share,
    least,
    big: least ? share.total.value.slice(prefix.length) : share.total.value,
    total:
      total === null
        ? piles.reduce((sum, p) => sum + p.cents, 0)
        : dotCents({ usd: total, cents: Math.round(total * 100) }),
    piles,
  };
}

/** The dots of one line of a pile: what cannot be read is six dashed rings. */
export function pileDots(item, total) {
  if (item.unknown && !item.cents) return layout(Array(6).fill("d0"), 6, 24);
  const p = pile(total);
  const classes = Array(lineCount(item.cents, p.value)).fill(item.cls);
  if (item.unknown) classes.push("d0");
  return layout(classes, p.cols, p.pitch);
}

export const unitLine = (total) => s.unitKey(coin(pile(total).value));

/** items: {cls, label, value, note, cents, unknown, sub} */
export const piles = (items, total) => [
  total > 0 && h("p", { class: "keys" }, unitLine(total)),
  h(
    "ul",
    { class: "piles" },
    items.map((item) =>
      h(
        "li",
        {},
        scaled(pileDots(item, total), PILE.width),
        h(
          "span",
          { class: "tx" },
          h("span", { class: item.unknown ? "n words" : "n" }, item.value, item.note && h("small", {}, item.note)),
          item.label,
          item.sub && h("small", {}, item.sub),
        ),
      ),
    ),
  ),
];

export function hero(label, big, least, tokens) {
  return h(
    "div",
    { class: "hero" },
    h("span", { class: "lbl" }, label),
    least && h("span", { class: "least" }, s.atLeastWord),
    h("span", { class: "big", vars: { "--c": String(big.length) } }, big),
    h("span", { class: "tok" }, tokens),
  );
}

export const status = (state) => h("span", { class: `st ${state}` }, h("i"), s.states[state]);

/** The article. `copy`: the one in the share window, which has the mark and no controls. */
export function article(receipt, { hideTitle, timeZone, copy = false }) {
  const model = receiptModel(receipt, { hideTitle, timeZone });
  const { share } = model;
  const time =
    receipt.lastActivityMs === null
      ? null
      : new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(receipt.lastActivityMs);
  return h(
    "article",
    { class: "receipt", "aria-label": share.title },
    hero(share.total.label, model.big, model.least, share.tokens),
    h("h1", { class: "any", dir: "auto", tabindex: "-1" }, share.title),
    h("p", { class: "sub" }, h("span", { class: "sr" }, `${share.status.label}: `), status(share.status.state)),
    h("h2", { class: "sr" }, s.question),
    piles(model.piles, model.total),
    h(
      "dl",
      { class: "facts" },
      share.facts.map((fact) => {
        // The page also says the time of day; a shared receipt never does.
        const last = fact.label === s.date;
        const value = last && !copy && time ? `${fact.value}, ${time}` : fact.value;
        return h("div", { class: last && "wide" }, h("dt", {}, fact.label), h("dd", {}, value));
      }),
    ),
    share.warnings.length > 0 &&
      h(
        "ul",
        { class: "warns" },
        share.warnings.map((text) => h("li", {}, text)),
      ),
    h("p", { class: "note" }, share.note),
    !copy && [
      h(
        "details",
        { "data-k": "help" },
        h("summary", { "data-k": "help-s" }, s.helpTitle),
        h("p", {}, s.helpTokens),
        h("p", {}, s.helpReread),
      ),
      h("div", { class: "acts" }, h("button", { type: "button", class: "btn", "data-k": "share", "data-act": "share" }, s.shareButton)),
    ],
    copy && h("div", { class: "sig" }, brand(true)),
  );
}
