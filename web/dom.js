// Elements are built one by one and every text goes in as a text node: a session title is never read as HTML.
// The page's policy allows no inline style, so varying values are set through the style object.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === "vars") for (const [key, v] of Object.entries(value)) el.style.setProperty(key, v);
    else el.setAttribute(name, value === true ? "" : String(value));
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false && child !== ""));
  return el;
}

export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs))
    if (value !== undefined) el.setAttribute(name, String(value));
  el.append(...children);
  return el;
}

export const circle = (d) =>
  svg("circle", {
    class: d.cls,
    cx: d.x,
    cy: d.y,
    r: d.r,
    "stroke-width": d.stroke,
    "stroke-dasharray": d.dash?.join(" "),
  });

/**
 * Dots that shrink with their place by the same factor in every row or column: `full` is the width of a full one, so
 * a short row is not left larger than a long one.
 */
export function scaled(drawing, full) {
  const el = dots(drawing);
  el.style.width = `calc(min(100%, ${full}px) * ${drawing.width / full})`;
  return el;
}

/** A drawing of dots. It says nothing to a screen reader: the amount beside it does. */
export const dots = ({ width, height, dots: list }, ...extra) =>
  svg(
    "svg",
    { class: "dots", width, height, viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true" },
    ...list.map(circle),
    ...extra,
  );
