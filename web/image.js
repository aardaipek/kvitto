// The shared receipt as a PNG, drawn on a canvas here: 480 px wide at twice the resolution, always in light colours.
// What it says is `receiptModel`, the same as the window before it; no request leaves the computer for it.
import { LETTERS } from "./brand.js";
import { pileDots, receiptModel, unitLine } from "./receipt.js";
import { PILE } from "/lib/dots.js";
import { STRINGS as s } from "/lib/strings.js";

const WIDTH = 480;
const SIDE = 24;
const INNER = WIDTH - 2 * SIDE;
const PILE_WIDTH = 175;
const FAMILY = "kvitto image";

let face;
/** A canvas takes no style, so the font is loaded once more with the page's axes built in. */
async function loadFont() {
  face ??= new FontFace(FAMILY, "url(/fonts/Recursive.woff2)", {
    weight: "300 1000",
    variationSettings: '"MONO" 0, "CASL" 1, "slnt" 0, "CRSV" 0.5',
  });
  try {
    await face.load();
    document.fonts.add(face);
  } catch {
    // Without the file the image is drawn in the fallback font.
  }
}

const rightToLeft = (text) => /^[^A-Za-z\u00c0-\u024f]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(text);

/** Lines no wider than `width`; a word that is wider than a line is broken. */
function wrap(ctx, text, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const char of word) {
      if (ctx.measureText(line + char).width > width && line) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Draws the receipt and returns its height. */
function paint(ctx, model, colors) {
  const { share } = model;
  const font = (size, weight) => (ctx.font = `${weight} ${size}px "${FAMILY}", "Trebuchet MS", sans-serif`);
  let y = SIDE;
  /** Wrapped text from `y`; returns the height used. */
  const write = (text, x, top, { size = 14, weight = 400, line = 20, color = colors.ink, width = INNER } = {}) => {
    font(size, weight);
    ctx.fillStyle = color;
    const rtl = rightToLeft(text);
    ctx.direction = rtl ? "rtl" : "ltr";
    // Every text starts at `x`, right-to-left ones too.
    ctx.textAlign = "left";
    const lines = wrap(ctx, text, width);
    lines.forEach((part, i) => ctx.fillText(part, x, top + i * line + (line + size * 0.7) / 2));
    ctx.direction = "ltr";
    return lines.length * line;
  };
  const ring = (x, cy, radius, width, dash, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.arc(x, cy, radius, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.setLineDash([]);
  };

  y += write(share.total.label, SIDE, y, { size: 15 }) + 2;
  if (model.least) y += write(s.atLeastWord, SIDE, y, { size: 20, weight: 700, line: 24 }) + 4;
  const big = Math.min(84, INNER / (model.big.length * 0.62));
  y += write(model.big, SIDE, y, { size: big, weight: 900, line: big * 1.2, width: Infinity }) + 4;
  y += write(share.tokens, SIDE, y, { color: colors.muted }) + 14;
  y += write(share.title, SIDE, y, { size: 20, weight: 700, line: 26 }) + 2;

  // The state: a shape and a word.
  const cx = SIDE + 5.5;
  const cy = y + 10;
  if (share.status.state === "open") ring(cx, cy, 4.75, 1.5, [2.5, 2], colors.muted);
  else ring(cx, cy, 4.5, 2, [], colors.muted);
  if (share.status.state !== "open") {
    ctx.fillStyle = colors.muted;
    ctx.beginPath();
    if (share.status.state === "done") ctx.arc(cx, cy, 4.5, 0, 2 * Math.PI);
    else ctx.arc(cx, cy, 4.5, 0, Math.PI);
    ctx.fill();
  }
  y += write(share.status.value, SIDE + 17, y, { color: colors.muted }) + 16;

  if (model.total > 0) y += write(unitLine(model.total), SIDE, y, { color: colors.muted }) + 8;
  const textX = SIDE + PILE_WIDTH + 14;
  const textWidth = WIDTH - SIDE - textX;
  // One factor for every line, as on the page.
  const scale = PILE_WIDTH / PILE.width;
  for (const item of model.piles) {
    const drawing = pileDots(item, model.total);
        for (const d of drawing.dots) {
      const x = SIDE + d.x * scale;
      const dy = y + d.y * scale;
      const color = d.cls === "d2" ? colors.f2 : colors.f1;
      if (d.stroke) ring(x, dy, d.r * scale, d.stroke * scale, d.dash?.map((v) => v * scale) ?? [], color);
      else {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, dy, d.r * scale, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
    const small = { width: textWidth };
    let used = write(item.value, textX, y, { ...small, size: item.unknown ? 16 : 18, weight: 800, line: 22 });
    if (item.note) {
      // The share stands beside the amount, on its baseline, when both fit.
      font(item.unknown ? 16 : 18, 800);
      const after = ctx.measureText(item.value).width + 8;
      font(14, 400);
      if (used === 22 && after + ctx.measureText(item.note).width <= textWidth)
        write(item.note, textX + after, y + (item.unknown ? 1.7 : 2.4), { color: colors.muted, width: textWidth - after });
      else used += write(item.note, textX, y + used, { ...small, color: colors.muted });
    }
    used += write(item.label, textX, y + used, { ...small, size: 15 });
    y += Math.max(used, drawing.height * scale) + 14;
  }
  y += 4;

  // Two columns of facts; the date takes a whole row.
  const half = (INNER - 24) / 2;
  let column = 0;
  let tallest = 0;
  for (const fact of share.facts) {
    const wide = fact.label === s.date;
    if (wide && column) {
      y += tallest + 12;
      column = 0;
      tallest = 0;
    }
    const x = SIDE + column * (half + 24);
    const width = wide ? INNER : half;
    const head = write(fact.label, x, y, { width, color: colors.muted });
    const height = head + write(fact.value, x, y + head, { width, weight: 600 });
    tallest = Math.max(tallest, height);
    if (wide || column) {
      y += tallest + 12;
      column = 0;
      tallest = 0;
    } else column = 1;
  }
  if (column) y += tallest + 12;
  y -= 12;

  for (const warning of share.warnings) {
    y += 12;
    ring(SIDE + 8, y + 10, 7, 2, [3.5, 2.6], colors.ink);
    y += write(warning, SIDE + 26, y, { width: INNER - 26, weight: 600 });
  }
  y += 20;
  y += write(share.note, SIDE, y, { color: colors.muted });

  // The mark, its two lines running to both edges.
  y += 24 + 25;
  ctx.save();
  ctx.translate(SIDE, y);
  ctx.fillStyle = colors.ink;
  ctx.fill(new Path2D(LETTERS));
  ctx.restore();
  ctx.fillStyle = colors.ink;
  ctx.fillRect(0, y + 4, WIDTH, 2);
  ctx.fillRect(0, y + 9, WIDTH, 2);
  return y + 11 + 20;
}

/** `colors`: sheet, ink, muted, f1, f2 of the light shared receipt. */
export async function receiptImage(receipt, options, colors) {
  await loadFont();
  const model = receiptModel(receipt, options);
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH * 2;
  canvas.height = 10;
  const height = Math.ceil(paint(canvas.getContext("2d"), model, colors));
  canvas.height = height * 2;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  ctx.fillStyle = colors.sheet;
  ctx.fillRect(0, 0, WIDTH, height);
  paint(ctx, model, colors);
  return new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("no image"))), "image/png"));
}
