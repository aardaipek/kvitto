// What stands where receipts would: nothing yet, loading, an error, an expired page. And the settings form.
import { dots, h } from "./dom.js";
import { layout } from "/lib/dots.js";
import { PRODUCT_NAME } from "/lib/product.js";
import { STRINGS as s } from "/lib/strings.js";

export const say = (heading, ...body) =>
  h("div", { class: "state" }, dots(layout(Array(6).fill("d0"), 6, 26)), heading && h("h1", {}, heading), body);

export const command = (name) => h("code", {}, `${PRODUCT_NAME} ${name}`);

export const message = (heading, body, run, retry) =>
  h(
    "div",
    { role: retry ? "alert" : "status" },
    say(
      heading,
      h("p", {}, body),
      command(run),
      retry && h("button", { type: "button", class: "btn", "data-k": "retry", "data-act": "retry" }, s.retry),
    ),
  );

export const loading = () =>
  h(
    "div",
    { role: "status" },
    h("p", { class: "wait" }, s.loading),
    h("div", { class: "sk" }, Array.from({ length: 6 }, () => h("i"))),
  );

/** `values`: {idle, hide} as the form shows them; `note`: what the last save came to. */
export function settingsForm(values, note) {
  const field = (label, help, control) => h("div", { class: "field" }, h("div", {}, label, help), h("div", {}, control));
  return h(
    "form",
    { class: "set", id: "f", novalidate: true },
    h("h1", {}, s.settingsNav),
    field(
      h("label", { class: "lab", for: "idle" }, s.idleLabel),
      h("p", { id: "ih" }, s.idleHelp),
      [
        h("input", {
          id: "idle",
          "data-k": "idle",
          type: "number",
          min: "1",
          max: "720",
          step: "1",
          value: values.idle,
          "aria-describedby": "ih ie",
        }),
        ` ${s.hoursUnit}`,
        h("p", { class: "err", id: "ie", role: "alert" }),
      ],
    ),
    field(
      h("label", { class: "lab", for: "hide" }, s.hideLabel),
      h("p", { id: "hh" }, s.hideHelp),
      h("input", { type: "checkbox", id: "hide", "data-k": "hide", checked: values.hide, "aria-describedby": "hh" }),
    ),
    h("div", { class: "acts" }, h("button", { class: "btn main", "data-k": "save" }, s.save), h("span", { role: "status", id: "saved" }, note)),
  );
}
