// Run with:  node --test tests/dots.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../static/js/dots.js", import.meta.url));
const { DotField, remainder } = await import(`data:text/javascript;base64,${source.toString("base64")}`);

// A field without a page: every character is 10 wide and 20 high.
function fakeField(cols, rows) {
  const field = Object.create(DotField.prototype);
  const maskCtx = { measureText: (s) => ({ width: s.length * 10 }) };
  return Object.assign(field, { cols, rows, unit: 1, textSize: 20, bottomInset: 0, maskCtx });
}

function readAll(text, sizes) {
  const parts = [];
  for (let rest = text; rest; ) {
    const [cols, rows] = sizes[parts.length % sizes.length];
    const screen = fakeField(cols, rows).layout(rest)[0];
    parts.push(screen.join(""));
    rest = remainder(rest, screen);
    assert.ok(parts.length < 500, "reading never ends");
  }
  return parts.join("").replace(/\s/g, "");
}

const long = "The  quick brown fox, supercalifragilisticexpialidocious 👋 and\tthen some more words. ".repeat(3);

test("reading part by part shows every character once", () => {
  assert.equal(readAll(long, [[200, 60]]), long.replace(/\s/g, ""));
});

test("changing the size between parts loses nothing", () => {
  assert.equal(readAll(long, [[200, 60], [120, 90], [400, 30]]), long.replace(/\s/g, ""));
});
