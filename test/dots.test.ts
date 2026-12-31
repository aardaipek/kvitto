// The dot rules of the dashboard, from the examples of its design.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coin, fitLabels, layout, lineCount, listCount, pile, split, unit } from "../src/dots.js";

test("a list row has one dot per dollar, rounded half up from the shown cents", () => {
  const counts = [1, 49, 50, 125, 149, 150, 1516, 2049, 2050, 17197].map(listCount);
  assert.deepEqual(counts, [0, 0, 1, 1, 1, 2, 15, 20, 21, 172]);
});

test("a receipt takes the first value that keeps its total within 400 dots; a larger value is a larger dot", () => {
  const of = (cents: number) => [pile(cents).value, pile(cents).cols];
  assert.deepEqual(of(1), [1, 25]);
  assert.deepEqual(of(400), [1, 25]);
  assert.deepEqual(of(401), [10, 20]);
  assert.deepEqual(of(4000), [10, 20]);
  assert.deepEqual(of(4001), [100, 16]);
  assert.deepEqual(of(40000), [100, 16]);
  assert.deepEqual(of(40001), [1000, 13]);
  assert.deepEqual(of(400001), [10000, 10]);
  const dots = (lines: number[]) => lines.map((c) => lineCount(c, pile(lines.reduce((a, b) => a + b, 0)).value));
  assert.deepEqual(dots([0.4, 1, 0.4]), [1, 1, 1]);
  assert.deepEqual(dots([58, 42, 27]), [58, 42, 27]);
  assert.deepEqual(dots([174, 280, 61, 21]), [17, 28, 6, 2]);
  assert.deepEqual(dots([2461, 8602, 6134]), [25, 86, 61]);
});

test("a chart takes the first of 1, 2, 5, 10 … that fits its highest amount, and one column is split in four", () => {
  assert.equal(unit(19900, 128), 200);
  assert.equal(unit(19900, 32), 1000);
  assert.equal(unit(166801, 80), 5000);
  assert.equal(unit(128.4, 128), 1);
  assert.equal(unit(128.4, 120), 2);
  // The design's examples: total dots first, then the four lines share them.
  const column = (lines: number[], total: number, value: number) => split(lines, lineCount(total, value));
  assert.deepEqual(column([3290, 9920, 6690, 0], 19900, 200), [16, 50, 34, 0]);
  assert.deepEqual(column([831, 1061, 618, 0], 2510, 200), [4, 6, 3, 0]);
  assert.deepEqual(column([3290, 9920, 6690, 0], 19900, 1000), [3, 10, 7, 0]);
  assert.deepEqual(column([392, 432, 331, 0], 1155, 1000), [0, 1, 0, 0]);
  assert.deepEqual(column([50038, 71700, 44245, 818], 166801, 5000), [10, 13, 9, 1]);
  assert.deepEqual(column([2134, 2746, 556, 0], 5436, 5000), [0, 1, 0, 0]);
  assert.deepEqual(column([0, 0, 0, 0], 0, 1000), [0, 0, 0, 0]);
  // A line with a cost keeps a dot while the fullest one has one to give.
  assert.deepEqual(split([1, 1000, 0, 0], 10), [1, 9, 0, 0]);
});

test("dots are placed in rows, from the top or from the floor", () => {
  const down = layout(["d1", "d1", "d2"], 2, 10);
  assert.deepEqual([down.width, down.height], [20, 20]);
  assert.deepEqual(
    down.dots.map((d) => [d.x, d.y, d.cls]),
    [
      [5, 5, "d1"],
      [15, 5, "d1"],
      [5, 15, "d2"],
    ],
  );
  const up = layout(["d1", "d1", "d2"], 2, 10, true);
  assert.deepEqual(
    up.dots.map((d) => d.y),
    [15, 15, 5],
  );
  // One short row is as wide as its dots, so it stays centred under its amount.
  assert.equal(layout(["d1"], 8, 17).width, 17);
});

test("a dot value is written short, and a chart uses one label format that fits every column", () => {
  assert.deepEqual([1, 10, 100, 1000, 5000, 1e6].map(coin), ["$0.01", "$0.10", "$1", "$10", "$50", "$10K"]);
  const amounts = [
    { cents: 166801, plus: true },
    { cents: 5436, plus: false },
  ];
  assert.deepEqual(fitLabels(amounts, 90, 14), ["$1,668.01+", "$54.36"]);
  assert.deepEqual(fitLabels(amounts, 60, 14), ["$1,668+", "$54"]);
  assert.deepEqual(fitLabels(amounts, 50, 14), ["$1.7K+", "$54"]);
  assert.equal(fitLabels(amounts, 30, 14), null);
});
