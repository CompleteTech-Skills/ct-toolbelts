import test from "node:test";
import assert from "node:assert/strict";
import {
  loadedItemsWithSizeConcentration,
  summarizeUnloadSizeConcentration,
} from "../packages/picker/src/unload-size-concentration.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  score: "40",
  level: "okay",
  label: "Okay",
  symbol: "✓",
  message: null,
  note: null,
  confirm: "none",
};
const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });
const snapshot = (loaded, staying = []) => ({ loaded, staying, warning });
const text = (node) =>
  typeof node === "string" ? node : node.children.map(text).join("");

test("summarizes loaded and staying totals and includes largest size ties", () => {
  const current = snapshot(
    [
      row("a", "tool", "Alpha", 500),
      row("b", "tool", "Beta", 500),
      row("c", "skill", "Guide", 250),
    ],
    [row("s", "skill", "Retained", 400), row("t", "tool", "Old tool", 100)],
  );
  const summary = summarizeUnloadSizeConcentration(current);
  assert.deepEqual(summary.loadedByKind, { skill: 250, tool: 1000 });
  assert.deepEqual(summary.stayingByKind, { skill: 400, tool: 100 });
  assert.deepEqual(summary.largestLoadedRows, [
    { id: "a", kind: "tool", name: "Alpha", tokens: 500, percentOfLoaded: 40 },
    { id: "b", kind: "tool", name: "Beta", tokens: 500, percentOfLoaded: 40 },
  ]);
});

test("refresh reflects the largest skill moving into staying and changed estimates", () => {
  const before = snapshot([
    row("skill", "skill", "Large guide", 900),
    row("tool-a", "tool", "Tool A", 300),
    row("tool-b", "tool", "Tool B", 300),
  ]);
  const after = snapshot(
    [
      row("tool-a", "tool", "Tool A", 450),
      row("tool-b", "tool", "Tool B", 300),
    ],
    [row("skill", "skill", "Large guide", 1000)],
  );
  const beforeSummary = summarizeUnloadSizeConcentration(before);
  const afterSummary = summarizeUnloadSizeConcentration(after);
  assert.match(
    renderNodes(loadedItemsWithSizeConcentration(before).body),
    /Largest loaded rows: skill: Large guide, about 900 tokens/,
  );
  assert.equal(beforeSummary.loadedByKind.skill, 900);
  assert.deepEqual(
    beforeSummary.largestLoadedRows.map((item) => item.name),
    ["Large guide"],
  );
  assert.equal(afterSummary.loadedByKind.skill, 0);
  assert.deepEqual(afterSummary.stayingByKind, { skill: 1000, tool: 0 });
  assert.equal(afterSummary.loadedByKind.tool, 750);
  assert.deepEqual(
    afterSummary.largestLoadedRows.map((item) => item.name),
    ["Tool A"],
  );

  const view = loadedItemsWithSizeConcentration(after);
  assert.equal(view.body[0].tag, loadedItemsView(after).body[0].tag);
  const rendered = renderNodes(view.body);
  assert.match(rendered, /Loaded: skills 0, tools 750 tokens/);
  assert.match(rendered, /Staying: skills 1000, tools 0 tokens/);
  assert.match(rendered, /size, not guaranteed reclaimed space/);
});

test("all-zero and empty lists avoid percentages", () => {
  const zeroes = snapshot([
    row("z1", "skill", "Zero one", 0),
    row("z2", "tool", "Zero two", 0),
  ]);
  const zeroSummary = summarizeUnloadSizeConcentration(zeroes);
  assert.equal(zeroSummary.loadedTotal, 0);
  assert.deepEqual(
    zeroSummary.largestLoadedRows.map((item) => item.percentOfLoaded),
    [null, null],
  );
  assert.match(
    renderNodes(loadedItemsWithSizeConcentration(zeroes).body),
    /share unavailable because the loaded estimate is zero/,
  );

  const empty = snapshot([]);
  assert.deepEqual(summarizeUnloadSizeConcentration(empty), {
    loadedByKind: { skill: 0, tool: 0 },
    stayingByKind: { skill: 0, tool: 0 },
    loadedTotal: 0,
    stayingTotal: 0,
    largestLoadedRows: [],
  });
  assert.match(
    renderNodes(loadedItemsWithSizeConcentration(empty).body),
    /No loaded rows to compare/,
  );
});

test("preserves base sort order and unload form identities", () => {
  const current = snapshot([
    row("small", "skill", "Small", 10),
    row("large", "tool", "Large", 100),
  ]);
  const base = loadedItemsView(current);
  const withSummary = loadedItemsWithSizeConcentration(current);
  assert.deepEqual(withSummary.body.slice(0, base.body.length), base.body);
});
