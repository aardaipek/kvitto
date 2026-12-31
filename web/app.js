// A plain list until the dashboard is built. Texts are put in as text only: a title is not trusted.
import { atLeast, money } from "/lib/render.js";
import { STRINGS as s } from "/lib/strings.js";

const note = document.getElementById("note");

const amount = (row) => {
  if (row.totalUsd === null) return s.unreadable;
  const shown = money(Math.round(row.totalUsd * 100), row.totalUsd);
  return row.unknown ? atLeast(shown) : `≈ ${shown}`;
};

try {
  const response = await fetch("/v1/list?limit=50");
  if (response.status === 401) note.textContent = "This page has expired. To open it again, run this in a terminal: kvitto open";
  else if (!response.ok) throw new Error();
  else {
    const { rows } = await response.json();
    note.textContent = rows.length ? "" : "No receipts yet.";
    for (const row of rows) {
      const item = document.createElement("li");
      item.dir = "auto";
      item.textContent = `${row.title || s.untitled} · ${amount(row)}`;
      document.getElementById("list").append(item);
    }
  }
} catch {
  note.textContent = "Receipts could not be loaded.";
}
