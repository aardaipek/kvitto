// The dashboard: what the address says, what has been fetched, and the screen made from both.
import { brand } from "./brand.js";
import { h } from "./dom.js";
import { receiptImage } from "./image.js";
import { keyOf, list, PAGE } from "./list.js";
import { article } from "./receipt.js";
import { labelsFor, statistics } from "./stats.js";
import { command, loading, message, settingsForm } from "./states.js";
import { columns, dayOf, daysBetween, firstDay, longDate } from "/lib/board.js";
import { shareText } from "/lib/share.js";
import { STRINGS as s } from "/lib/strings.js";

const app = document.getElementById("app");
const dialog = document.getElementById("dlg");
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const narrow = matchMedia("(max-width: 860px)");
const phone = matchMedia("(max-width: 520px)");
const STALE_DAYS = 7;

const DEFAULT = { view: "home", period: "week", on: "", open: "", n: "", share: "" };
const today = () => dayOf(Date.now(), timeZone);

function read() {
  const q = { ...DEFAULT, ...Object.fromEntries(new URLSearchParams(location.hash.slice(1))) };
  if (!["home", "stats", "settings"].includes(q.view)) q.view = "home";
  if (!Object.hasOwn(s.periodNames, q.period)) q.period = "week";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.on) || Number.isNaN(Date.parse(q.on))) q.on = today();
  return q;
}

function address(change) {
  const next = { ...read(), share: "", ...change };
  const out = new URLSearchParams();
  for (const key of Object.keys(DEFAULT))
    if (next[key] && next[key] !== DEFAULT[key] && !(key === "on" && next[key] === today())) out.set(key, next[key]);
  return `#${out}`;
}

let route = read();
/** What has been fetched. Dropped when another view is opened, so a view shows the data as it is then. */
let data;
let failure = null;
const forget = () => {
  data = { status: null, settings: null, list: null, limit: 0, receipts: new Map(), stats: new Map(), statsFailed: false };
  failure = null;
};
forget();

class Refused extends Error {
  constructor(status) {
    super(`status ${status}`);
    this.status = status;
  }
}

async function api(path, options) {
  const response = await fetch(path, { cache: "no-store", ...options });
  if (!response.ok) throw new Refused(response.status);
  return response.json();
}

/** A session is over for every screen; anything else is for the caller to say. */
function expired(error) {
  if (error.status === 401) failure = "expired";
  return error.status === 401;
}

async function loadList(limit) {
  if (data.list && data.limit >= limit) return;
  data.list = await api(`/v1/list?limit=${limit}`);
  data.limit = limit;
}

/** How many rows to show: the pages asked for, and those up to the opened receipt. */
function shownRows() {
  const asked = Math.max(PAGE, Math.ceil((Number(route.n) || PAGE) / PAGE) * PAGE);
  const at = data.list.rows.findIndex((row) => keyOf(row) === route.open);
  return Math.max(asked, Math.ceil((at + 1) / PAGE) * PAGE);
}

/** The receipt the home screen shows: the opened one, or on a wide screen the newest. */
function currentKey() {
  if (route.open) return route.open;
  return narrow.matches || !data.list?.rows.length ? "" : keyOf(data.list.rows[0]);
}

async function loadReceipt(key) {
  if (!key || data.receipts.has(key)) return;
  const [provider, ...id] = key.split(":");
  try {
    const made = await api(`/v1/receipt?${new URLSearchParams({ provider, id: id.join(":") })}`);
    data.receipts.set(key, made);
  } catch (error) {
    // Gone since the list was made, or an address that names nothing: the list stands without it.
    if (error.status !== 404) throw error;
    data.receipts.set(key, null);
  }
}

async function load() {
  const base = [];
  if (!data.status) base.push(api("/v1/status").then((v) => (data.status = v)));
  if (!data.settings) base.push(api("/v1/settings").then((v) => (data.settings = v)));
  const asked = Math.max(PAGE, Math.ceil((Number(route.n) || PAGE) / PAGE) * PAGE);
  base.push(loadList(asked));
  await Promise.all(base);

  if (route.view === "home") {
    // An address can name a receipt further down than what is loaded.
    if (route.open && data.list.rows.length < data.list.count && !data.list.rows.some((r) => keyOf(r) === route.open))
      await loadList(data.list.count);
    await loadReceipt(currentKey());
  }
  if (route.view === "stats" && data.list.count) {
    const kinds = new Set(["day", route.period, route.period === "year" ? "month" : "day"]);
    try {
      await Promise.all(
        [...kinds]
          .filter((kind) => !data.stats.has(kind))
          .map(async (kind) =>
            data.stats.set(kind, await api(`/v1/stats?${new URLSearchParams({ period: kind, tz: timeZone })}`)),
          ),
      );
      data.statsFailed = false;
    } catch (error) {
      if (error.status === 401) throw error;
      data.statsFailed = true;
    }
  }
}

const needsFetch = () =>
  !failure &&
  (!data.list || (route.view === "stats" && !data.statsFailed && !data.stats.has(route.period)));

let turn = 0;
/** Fetches what the address needs and draws it. */
async function show() {
  const mine = ++turn;
  // "Loading" only when an answer takes noticeably long.
  const wait = needsFetch() ? setTimeout(() => mine === turn && render(true), 300) : 0;
  try {
    if (!failure) await load();
  } catch (error) {
    if (!expired(error)) failure = "error";
  }
  clearTimeout(wait);
  if (mine === turn) render();
}

const collectedDay = () => (data.status?.lastCollectedMs ? dayOf(data.status.lastCollectedMs, timeZone) : null);

/** The statistics screen's inputs, or null when they are not all there. */
function statsData() {
  const own = data.stats.get(route.period);
  const byDay = data.stats.get("day");
  const fine = route.period === "day" ? null : data.stats.get(route.period === "year" ? "month" : "day");
  if (data.statsFailed || !own || !byDay || fine === undefined) return null;
  return { own, fine, byDay };
}

const room = () => {
  const style = getComputedStyle(app);
  // Inside the sheet: its padding, and on a phone the little it reaches out.
  return app.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (phone.matches ? 16 : 64);
};

function statsView() {
  const found = statsData();
  return {
    period: route.period,
    on: route.on,
    today: today(),
    href: address,
    phone: phone.matches,
    room: room(),
    first: found ? firstDay(found.byDay) : null,
    collected: collectedDay(),
  };
}

/** The column labels as last drawn: a resize draws again only when they would differ. */
let drawn = "";
function fitted() {
  const found = statsData();
  if (route.view !== "stats" || !found?.fine) return "";
  const view = statsView();
  const cols = columns(view.period, view.on, found.fine, view);
  return JSON.stringify(labelsFor(cols, view.period, view.room, view.phone));
}

function header(quiet) {
  const day = quiet ? null : collectedDay();
  const links = [
    ["home", s.receiptsNav],
    ["stats", s.statsNav],
    ["settings", s.settingsNav],
  ];
  let when = null;
  if (day) {
    const ago = daysBetween(day, today());
    const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(data.status.lastCollectedMs);
    when = s.lastCollected(ago <= 0 ? s.today(time) : s.daysAgo(longDate(day), ago));
  }
  return h(
    "header",
    { class: "top" },
    h("span", { class: "brand" }, brand()),
    h(
      "nav",
      {},
      links.map(([view, label]) =>
        h(
          "a",
          { "data-k": `n-${view}`, href: address({ view, open: "", n: "" }), "aria-current": route.view === view && "page" },
          label,
        ),
      ),
    ),
    when && h("span", { class: "when" }, when),
  );
}

function home() {
  const rows = data.list.rows.slice(0, shownRows());
  const key = currentKey();
  const receipt = data.receipts.get(key);
  return h(
    "div",
    { class: route.open && receipt ? "split has" : "split" },
    list(rows, data.list.count, {
      current: key,
      href: (open) => address({ open }),
      phone: phone.matches,
      timeZone,
    }),
    h(
      "div",
      { class: "pane" },
      h("button", { type: "button", class: "back", "data-k": "back", "data-act": "back" }, s.back),
      receipt && article(receipt, { hideTitle: false, timeZone }),
    ),
  );
}

/** What the settings form holds; kept through a failed save. */
let form = null;
let note = "";

function content(waiting) {
  if (failure === "expired") return message(s.expiredTitle, s.expiredBody, "open");
  if (failure === "error") return message(s.errorTitle, s.errorBody, "doctor", true);
  if (waiting || !data.list || !data.status || !data.settings) return loading();
  if (route.view === "settings")
    return settingsForm(form ?? { idle: data.settings.idleHours, hide: data.settings.hideOnShare }, note);
  if (!data.list.count) return message(s.emptyTitle, s.emptyBody, "scan");
  if (route.view === "stats") return statistics(statsView(), statsData());
  return home();
}

function render(waiting = false) {
  const focused = document.activeElement?.dataset?.k;
  const opened = [...app.querySelectorAll("details[open]")].map((d) => d.dataset.k);
  const quiet = !!failure || waiting || !data.list?.count;
  const day = collectedDay();
  const behind = day ? daysBetween(day, today()) : 0;
  app.replaceChildren(
    header(quiet),
    h(
      "main",
      {},
      !failure &&
        !waiting &&
        behind > STALE_DAYS &&
        h("div", { class: "stale", role: "status" }, h("strong", {}, s.staleTitle(behind)), `${s.staleBody} `, command("scan")),
    ),
  );
  const main = app.querySelector("main");
  main.append(...[content(waiting)].flat().filter(Boolean));
  for (const key of opened) app.querySelector(`details[data-k="${key}"]`)?.setAttribute("open", "");
  drawn = waiting || failure ? "" : fitted();
  if (!waiting) drawShare();
  if (focused && !dialog.open) app.querySelector(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

// The share window.

let once = false;
/** Whether opening the window added an entry to the history, which closing then takes back. */
let pushed = false;

const sharing = () => (route.share && !failure ? data.receipts.get(currentKey()) : null);
const hideTitle = () => data.settings.hideOnShare && !once;

function drawShare() {
  const receipt = sharing();
  if (!receipt) {
    once = false;
    if (dialog.open) dialog.close();
    return;
  }
  const hidden = hideTitle();
  const focused = document.activeElement?.id;
  const button = (act, label, look) => h("button", { type: "button", class: `btn ${look}`, "data-act": act }, label);
  dialog.replaceChildren(
    h(
      "div",
      { class: "dlg" },
      h("h1", { id: "dlgh", tabindex: "-1", autofocus: true }, s.shareHeading),
      h(
        "p",
        {},
        h("span", { role: "status" }, hidden ? s.shareHidden : receipt.title === null ? s.shareUntitled : s.shareVisible),
        " ",
        h("a", { href: address({ view: "settings", open: "" }) }, s.changeSettings),
      ),
      data.settings.hideOnShare &&
        h("label", { class: "chk" }, h("input", { type: "checkbox", id: "once", checked: once }), s.showTitleOnce),
      h(
        "div",
        { class: "shot", tabindex: "0", role: "region", "aria-label": s.shareHeading },
        article(receipt, { hideTitle: hidden, timeZone, copy: true }),
      ),
      h(
        "div",
        { class: "acts" },
        button("png", s.downloadImage, "main"),
        button("copy", s.copyText, "alt"),
        button("close", s.close, "alt"),
        h("span", { role: "status", id: "ds" }),
      ),
    ),
  );
  if (!dialog.open) {
    dialog.showModal();
    dialog.querySelector("h1").focus();
  }
  if (focused === "once") document.getElementById("once")?.focus();
}

const say = (text) => {
  const at = document.getElementById("ds");
  if (at) at.textContent = text;
};

function colors() {
  const style = getComputedStyle(dialog.querySelector(".shot"));
  return Object.fromEntries(
    ["sheet", "ink", "muted", "f1", "f2"].map((name) => [name, style.getPropertyValue(`--${name}`).trim()]),
  );
}

async function download() {
  const receipt = sharing();
  const blob = await receiptImage(receipt, { hideTitle: hideTitle(), timeZone }, colors());
  const url = URL.createObjectURL(blob);
  const day = receipt.lastActivityMs === null ? "" : `-${dayOf(receipt.lastActivityMs, timeZone)}`;
  h("a", { href: url, download: `receipt${day}.png` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const go = (hash) => {
  if (location.hash === hash || (!location.hash && hash === "#")) return;
  location.hash = hash;
};

/** Leaves what an entry of ours added; without one, changes the address in place. */
function leave(change) {
  history.replaceState(history.state, "", address(change) === "#" ? location.pathname : address(change));
  moved();
}

async function more() {
  const before = shownRows();
  history.replaceState(history.state, "", address({ n: String(before + PAGE) }));
  route = read();
  await show();
  app.querySelectorAll(".row")[before]?.focus();
}

const ACTS = {
  share: () => {
    pushed = true;
    go(address({ open: route.open || currentKey(), share: "1" }));
  },
  close: () => dialog.close(),
  back: () => go(address({ open: "" })),
  more,
  retry: () => {
    forget();
    show();
  },
  png: () => download().catch(() => say(s.copyFailed)),
  copy: () =>
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(shareText(sharing(), { hideTitle: hideTitle(), timeZone })))
      .then(
        () => say(s.copied),
        () => say(s.copyFailed),
      ),
};

document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-act], [data-go]");
  if (!target) return;
  if (target.dataset.go !== undefined) go(target.dataset.go);
  else ACTS[target.dataset.act]();
});

dialog.addEventListener("close", () => {
  if (!route.share) return;
  once = false;
  if (pushed) history.back();
  else leave({ share: "" });
  pushed = false;
});

document.addEventListener("change", (event) => {
  if (event.target.id !== "once") return;
  once = event.target.checked;
  drawShare();
});

document.addEventListener("submit", async (event) => {
  event.preventDefault();
  const idle = document.getElementById("idle");
  const hide = document.getElementById("hide");
  const hours = Number(idle.value);
  const right = Number.isInteger(hours) && hours >= 1 && hours <= 720;
  idle.setAttribute("aria-invalid", String(!right));
  document.getElementById("ie").textContent = right ? "" : s.idleWrong;
  document.getElementById("saved").textContent = "";
  if (!right) return idle.focus();
  form = { idle: idle.value, hide: hide.checked };
  try {
    const saved = await api("/v1/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idleHours: hours, hideOnShare: hide.checked }),
    });
    // The waiting time changes what state receipts are in.
    forget();
    data.settings = saved;
    form = null;
    note = s.saved;
    await show();
  } catch (error) {
    if (expired(error)) return render();
    note = s.saveFailed;
    render();
  }
});

/** The column under the pointer or in focus is read out above the chart. */
const readout = (event) => {
  const column = event.target.closest?.("[data-read]");
  const at = app.querySelector(".read");
  if (!at) return;
  at.children[0].textContent = column ? column.dataset.read : at.dataset.peak;
  at.children[1].textContent = (column ?? at).dataset.parts;
};
document.addEventListener("mouseover", readout);
document.addEventListener("focusin", readout);

// The chart is one stop for Tab; the arrows move inside it.
document.addEventListener("keydown", (event) => {
  const column = event.target.closest?.(".plot button");
  if (!column || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  const all = [...app.querySelectorAll(".plot button")];
  const next = all[all.indexOf(column) + (event.key === "ArrowRight" ? 1 : -1)];
  if (!next) return;
  column.tabIndex = -1;
  next.tabIndex = 0;
  next.focus();
  event.preventDefault();
});

/** The address changed: fetch what it needs, draw it, and put the focus where it belongs. */
async function moved() {
  const was = route;
  route = read();
  if (was.view !== route.view) {
    forget();
    form = null;
    note = "";
  }
  if (!route.share) pushed = false;
  await show();
  if (route.view !== "home") return;
  if (was.share && !route.share) app.querySelector('[data-k="share"]')?.focus({ preventScroll: true });
  else if (narrow.matches && route.open && route.open !== was.open) {
    scrollTo(0, 0);
    app.querySelector(".pane h1")?.focus({ preventScroll: true });
  } else if (narrow.matches && was.open && !route.open)
    (app.querySelector(`[data-k="${CSS.escape(was.open)}"]`) ?? app.querySelector(".row"))?.focus();
}
addEventListener("hashchange", moved);

const redraw = () => {
  if (failure || !data.list) return;
  show();
};
narrow.addEventListener("change", redraw);
phone.addEventListener("change", redraw);
addEventListener("resize", () => {
  if (route.view === "stats" && !failure && data.list && fitted() !== drawn) render();
});

show().then(() => {
  if (narrow.matches && route.view === "home" && route.open) app.querySelector(".pane h1")?.focus({ preventScroll: true });
});
