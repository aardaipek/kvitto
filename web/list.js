// The list: saved receipts, newest first, grouped by the day they were last active.
import { dots, h, svg } from "./dom.js";
import { status } from "./receipt.js";
import { amountText, dayOf, rowAmount, shortMonth, weekdayName } from "/lib/board.js";
import { dot, LIST, listCount } from "/lib/dots.js";
import { STRINGS as s } from "/lib/strings.js";

export const PAGE = 50;
export const keyOf = (row) => `${row.provider}:${row.sessionId}`;

/** The same box in every row, and dots that start at the same place, also when there are none. */
function rowDots(amount, phone) {
  const per = phone ? LIST.most : LIST.row;
  const pitch = 9;
  const width = (per + 1) * pitch;
  const height = phone ? 12 : 18;
  const top = phone ? 1.5 : 0;
  const count = listCount(amount.cents);
  const list = [];
  for (let i = 0; i < Math.min(count, LIST.most); i++)
    list.push(dot("d5", ((i % per) + 0.5) * pitch, top + (Math.floor(i / per) + 0.5) * pitch, pitch));
  if (amount.unknown) list.push(dot("d0", amount.cents ? per * pitch + 4.5 : 7, height / 2, phone ? 12 : 15));
  const arrow =
    count > LIST.most ? [svg("path", { class: "d5", d: `M${per * pitch + 2} ${height / 2 - 5}l6 5l-6 5z` })] : [];
  return dots({ width, height, dots: list }, ...arrow);
}

function row(item, { current, href, phone, timeZone }) {
  const amount = rowAmount(item);
  const key = keyOf(item);
  return h(
    "a",
    { class: "row", "data-k": key, href: href(key), "aria-current": current && "true" },
    h("span", { class: "tt any clamp", dir: "auto" }, item.title || s.untitled),
    h("span", { class: amount.unknown ? "n words" : "n" }, amountText(amount)),
    h(
      "span",
      { class: "m" },
      item.lastActivityMs !== null &&
        h("span", {}, new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(item.lastActivityMs)),
      h("span", {}, item.app),
      status(item.state),
    ),
    rowDots(amount, phone),
  );
}

/** `rows` are the ones to show; `count` is how many there are. */
export function list(rows, count, options) {
  const days = [];
  for (const item of rows) {
    const day = item.lastActivityMs === null ? null : dayOf(item.lastActivityMs, options.timeZone);
    if (!days.length || days.at(-1).day !== day) days.push({ day, items: [] });
    days.at(-1).items.push(item);
  }
  const left = count - rows.length;
  return h(
    "div",
    { class: "list" },
    h("p", { class: "keys" }, s.listKey),
    days.map(({ day, items }) =>
      h(
        "section",
        { class: "day" },
        day
          ? h(
              "h2",
              {},
              h("b", {}, String(Number(day.slice(8)))),
              shortMonth(day),
              h("span", { class: "sr" }, `, ${weekdayName(day)}`),
            )
          : h("div"),
        h(
          "ul",
          {},
          items.map((item) => h("li", {}, row(item, { ...options, current: keyOf(item) === options.current }))),
        ),
      ),
    ),
    count > PAGE &&
      h(
        "div",
        { class: "more" },
        left > 0 && h("button", { type: "button", class: "btn", "data-k": "more", "data-act": "more" }, s.showMore(Math.min(PAGE, left))),
        h("span", { role: "status" }, s.shownOf(rows.length, count)),
      ),
  );
}
