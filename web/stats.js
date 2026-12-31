// Statistics: one period, its columns, and where the money went.
import { dots, h, scaled } from "./dom.js";
import { hero, piles } from "./receipt.js";
import { say } from "./states.js";
import { appName } from "/lib/apps.js";
import * as b from "/lib/board.js";
import { coin, fitLabels, layout, lineCount, split, unit } from "/lib/dots.js";
import { money } from "/lib/render.js";
import { STRINGS as s } from "/lib/strings.js";

const CLASS = { first: "d1", later: "d2", reread: "d3", gap: "d4" };
const NAME = { first: s.first, later: s.laterAll, reread: s.reread, gap: s.gap };
/** Dots wide, pitch, dots high; [desktop, phone]. */
const GRID = {
  week: [
    [8, 17, 16],
    [5, 8, 24],
  ],
  month: [
    [2, 15, 16],
    [1, 9, 20],
  ],
  year: [
    [5, 16, 16],
    [3, 8, 24],
  ],
};

const tokensOf = (amount, key) => (key === "gap" ? s.noTokenBreakdown : s.tokens(s.integer(amount.tokens)));
/** The lines a period has anything in, for a column's text. */
const parts = (board) =>
  b.LINE_KEYS.filter((key) => board.lines[key].usd > 0 || board.lines[key].unknown)
    .map((key) => `${NAME[key]}: ${b.amountText(board.lines[key])}`)
    .join(", ");
const shownLines = (board) => b.LINE_KEYS.filter((key) => key !== "gap" || board.lines.gap.usd > 0);

function controls(view) {
  const { period, on, today, href } = view;
  const [, end] = b.range(period, on);
  const button = (key, label, glyph, by, off) =>
    h(
      "button",
      {
        type: "button",
        class: "sq",
        "data-k": key,
        "aria-label": label,
        "data-go": href({ on: b.step(period, on, by, today) }),
        disabled: off,
      },
      glyph,
    );
  return h(
    "div",
    { class: "ctl" },
    h(
      "div",
      { class: "step" },
      button("prev", s.previousPeriod, "‹", -1, false),
      button("next", s.nextPeriod, "›", 1, end > today),
      h("h1", {}, b.periodName(period, on)),
    ),
    h(
      "div",
      { class: "per", role: "group", "aria-label": s.period },
      Object.entries(s.periodNames).map(([key, label]) =>
        h(
          "button",
          {
            type: "button",
            "data-k": `p-${key}`,
            "data-go": href({ period: key, on: today }),
            "aria-pressed": String(period === key),
          },
          label,
        ),
      ),
    ),
  );
}

/** What the column labels would be at this width, so that a resize can tell whether to draw again. */
export function labelsFor(cols, period, room, phone) {
  if (period === "month" || !cols.length) return null;
  const column = room / cols.length - (phone ? 1 : 6);
  // A column whose amount is not a whole cent says so in its own words, whatever the others do.
  const amounts = cols.map(({ board: { total } }) => total).filter((total) => total.cents > 0);
  return fitLabels(
    amounts.map((total) => ({ cents: total.cents, plus: total.unknown })),
    column,
    phone ? 12 : 14,
  );
}

function chart(view, cols, extra) {
  const { period, phone, room, first } = view;
  const [wide, pitch, high] = GRID[period][phone ? 1 : 0];
  const u = unit(Math.max(...cols.map((c) => b.dotCents(c.board.total)), 1), wide * high);
  const last = cols.findLastIndex((c) => !c.future);
  const labels = labelsFor(cols, period, room, phone);
  const gap = period === "month" ? 0 : phone ? 1 : 6;
  let next = 0;
  const plot = cols.map((c, i) => {
    if (c.future) return h("span", { class: "fut" });
    const { total } = c.board;
    const whole = total.cents > 0 ? labels?.[next++] : undefined;
    const name = period === "year" ? b.periodName("month", c.start) : b.dayName(c.start);
    const value = c.none ? s.noRecordsShort : b.amountText(total);
    const any = total.usd > 0 || total.unknown;
    const text = parts(c.board);
    let amount = null;
    if (c.none) amount = h("span", { class: "amt dim" }, "–");
    else if (labels) {
      const words = total.unknown && !total.cents;
      const label =
        whole ?? (words ? s.unreadable : total.usd > 0 ? money(0, total.usd) : c.board.sessions ? money(0, 0) : "");
      amount = h("span", { class: words ? "amt words" : "amt" }, label);
    }
    const classes = split(
      b.LINE_KEYS.map((key) => b.dotCents(c.board.lines[key])),
      lineCount(b.dotCents(total), u),
    ).flatMap((n, k) => Array(n).fill(CLASS[b.LINE_KEYS[k]]));
    if (total.unknown) classes.push("d0");
    return h(
      "button",
      {
        type: "button",
        "data-k": `b${i}`,
        tabindex: i === last ? "0" : "-1",
        "data-read": `${name}: ${value}`,
        "data-parts": text,
        "aria-label": `${name}: ${value}${any && text ? `. ${text}` : ""}`,
      },
      amount,
      any && scaled(layout(classes, wide, pitch, true), wide * pitch),
    );
  });
  const axis = (c, i) =>
    period === "week"
      ? b.shortDay(c.start)
      : period === "year"
        ? b.shortMonth(c.start, phone)
        : i % 7 === 0
          ? String(Number(c.start.slice(8)))
          : "";
  const key = [
    s.unitKey(coin(u)),
    cols.some((c) => !c.future && c.board.total.unknown) && (labels ? s.missingPlus : s.missingRing),
    first && cols.some((c) => c.end <= first) && s.recordsStart(b.longDate(first)),
  ];
  return [
    h("div", { class: "plot", vars: { "--gap": `${gap}px` } }, plot),
    h(
      "div",
      { class: "ax", vars: { "--gap": `${gap}px` }, "aria-hidden": "true" },
      cols.map((c, i) => h("span", {}, axis(c, i))),
    ),
    h("p", { class: "keys plotkey" }, key.filter(Boolean).join(" ")),
    extra !== null &&
      h("p", { class: "across" }, s.acrossPeriods(period === "year" ? "month" : "day"), " ", h("b", {}, b.acrossText(extra))),
  ];
}

function table(view, cols, extra, sessions) {
  const { period } = view;
  const name = (c) => (period === "year" ? b.periodName("month", c.start) : b.dayName(c.start));
  // A session active on several days is counted on each of them.
  const crosses = cols.reduce((sum, c) => sum + c.board.sessions, 0) > sessions;
  const line = (head, value, count) =>
    h("tr", {}, h("th", { scope: "row" }, head), h("td", { class: "n" }, value), h("td", { class: "n" }, count));
  return h(
    "details",
    { "data-k": "table" },
    h("summary", { "data-k": "table-s" }, s.asTable),
    h(
      "table",
      { class: "tbl" },
      h(
        "tbody",
        {},
        cols
          .filter((c) => !c.future)
          .map((c) =>
            line(
              name(c),
              c.none ? s.noRecordsShort : b.amountText(c.board.total),
              c.none ? "" : s.sessionCount(c.board.sessions),
            ),
          ),
        extra !== null && line(s.acrossPeriods(period === "year" ? "month" : "day"), b.acrossText(extra), ""),
      ),
    ),
    period !== "year" && crosses && h("p", { class: "keys" }, s.countNote),
  );
}

function breakdown(heading, rows, name, value, phone) {
  return h(
    "section",
    { class: "brk" },
    h("h2", {}, heading),
    h("p", { class: "keys" }, s.unitKey(coin(value))),
    h(
      "ul",
      {},
      rows.map(([key, amount]) => {
        const classes = Array(lineCount(b.dotCents(amount), value)).fill("d5");
        if (amount.unknown) classes.push("d0");
        return h(
          "li",
          {},
          h("span", { class: "any" }, name(key)),
          h("span", { class: "n" }, b.amountText(amount)),
          scaled(layout(classes, 31, phone ? 10 : 12), 31 * (phone ? 10 : 12)),
          h("small", {}, tokensOf(amount, key === "" ? "gap" : key)),
        );
      }),
    ),
  );
}

/**
 * view: {period, on, today, href, phone, room, first, collected}; data: the answers of GET /v1/stats by day and by the
 * period, and for a year by month. null data: statistics could not be loaded.
 */
export function statistics(view, data) {
  const { period, on, today, first, collected } = view;
  const top = controls(view);
  if (!data)
    return [
      top,
      h(
        "div",
        { role: "alert" },
        say(null, h("p", { class: "only" }, s.statsFailed), h("button", { type: "button", class: "btn", "data-k": "retry", "data-act": "retry" }, s.retry)),
      ),
    ];

  const [start, end] = b.range(period, on);
  const row = b.rowOf(data.own, b.periodKey(period, start));
  if (!row) {
    const why =
      first && end <= first
        ? s.noRecords(b.longDate(first))
        : collected && start > collected
          ? s.notCollected(b.longDate(collected))
          : s.noSessions;
    return [top, h("div", { role: "status" }, say(null, h("p", { class: "only" }, why)))];
  }

  const board = b.board(row);
  const { total } = board;
  const cols = data.fine ? b.columns(period, on, data.fine, { first, collected, today }) : [];
  const extra = data.fine ? b.across(period, on, data.fine, board.lines.gap) : null;
  const count = s.integer(row.tokens);
  const tokens = `${s.sessionCount(board.sessions)}, ${s.tokens(board.fewerTokens ? s.atLeast(count) : count)}`;
  // What rounds to nothing is not a minimum worth saying.
  const least = total.unknown && total.cents > 0;
  const big = total.unknown ? (total.cents ? money(total.cents, total.usd) : s.unreadable) : `≈ ${money(total.cents, total.usd)}`;

  const peak = cols.length ? b.peak(cols, (c) => (period === "year" ? b.periodName("month", c.start).split(" ")[0] : b.dayName(c.start))) : null;
  const read = [peak?.text ?? "", peak ? parts(peak.column.board) : ""];
  const items = shownLines(board).map((key) => {
    const amount = board.lines[key];
    return {
      cls: CLASS[key],
      label: NAME[key],
      value: b.isEmpty(amount) ? "—" : b.amountText(amount),
      cents: b.dotCents(amount),
      unknown: amount.unknown,
      sub: tokensOf(amount, key),
    };
  });
  const until = collected && collected < today && end > collected;

  const phone = view.phone;
  const one = Math.max(...[...board.models, ...board.providers].map(([, a]) => b.dotCents(a)), 1);
  const value = unit(one, 30);
  return [
    top,
    h(
      "div",
      { class: "board" },
      h(
        "div",
        { class: "hd" },
        h("div", {}, hero(s.total, big, least, tokens)),
        h(
          "div",
          { class: "rt" },
          total.unknown && h("p", { class: "keys" }, s.incompleteSessions(board.unreadable)),
          until && h("p", { class: "keys" }, s.checkedUntil(b.longDate(collected))),
          cols.length > 0 &&
            h("p", { class: "read", "data-peak": read[0], "data-parts": read[1] }, h("b", {}, read[0]), h("span", {}, read[1])),
        ),
      ),
      cols.length > 0 && chart(view, cols, extra),
      h("h2", { class: "sr" }, s.byLine),
      cols.length > 0
        ? [
            h(
              "ul",
              { class: "fourth" },
              items.map((item) =>
                h(
                  "li",
                  {},
                  dots(layout(Array(4).fill(item.cls), 2, 16)),
                  h("span", {}, h("span", { class: "n" }, item.value), item.label, h("small", {}, item.sub)),
                ),
              ),
            ),
            table(view, cols, extra, board.sessions),
          ]
        : piles(items, b.dotCents(total)),
    ),
    h(
      "div",
      { class: "cols" },
      breakdown(s.byModel, board.models, (key) => (key === "" ? s.gap : key), value, phone),
      breakdown(s.byProvider, board.providers, appName, value, phone),
    ),
  ];
}
