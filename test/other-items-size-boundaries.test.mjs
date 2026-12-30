import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsWithSizeBoundaries } from "../packages/picker/src/other-items-size-boundaries.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  score: "12",
  level: "good",
  label: "Good",
  symbol: "✓",
  message: "The load is small.",
  note: "Estimate.",
  confirm: "none",
};
const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });
const snapshot = (loaded, staying = []) => ({ loaded, staying, warning });
const score = (value) =>
  calculateLoadScore({
    items: [...value.loaded, ...value.staying].map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: 10_000,
  });
const html = (view) => renderNodes(view.body);

test("compares filtered external sizes to the largest active item only", () => {
  const current = snapshot(
    [row("active", "skill", "present", 100)],
    [row("retained", "tool", "retained", 900)],
  );
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "present", tokens: 800 },
      { kind: "tool", name: "retained", tokens: 700 },
      { kind: "skill", name: "above", tokens: 101 },
      { kind: "tool", name: "equal", tokens: 100 },
      { kind: "skill", name: "below", tokens: 99 },
      { kind: "tool", name: "unknown", tokens: null },
      { kind: "tool", name: "same name", tokens: 100 },
      { kind: "skill", name: "same name", tokens: 101 },
    ],
  };
  const beforeScore = score(current);
  const beforeWarning = current.warning;
  const view = loadedItemsWithSizeBoundaries(current, report);
  const rendered = html(view);

  assert.match(rendered, /Largest active item is about 100 tokens/);
  assert.match(rendered, /2 above, 2 equal to, and 1 below/);
  assert.match(rendered, /plus 1 item of unknown size/);
  assert.match(rendered, /Not loaded by Tool Belts/);
  assert.doesNotMatch(rendered, /skill present: about 800/);
  assert.doesNotMatch(rendered, /tool retained: about 700/);
  assert.deepEqual(score(current), beforeScore);
  assert.deepEqual(view.body[0], {
    tag: "section",
    attrs: {},
    children: [
      {
        tag: "p",
        attrs: {},
        children: [{ tag: "strong", attrs: {}, children: ["✓ Good"] }, " 12"],
      },
      { tag: "p", attrs: {}, children: ["The load is small."] },
      { tag: "p", attrs: {}, children: ["Estimate."] },
    ],
  });
  assert.deepEqual(current.warning, beforeWarning);
  assert.doesNotMatch(rendered, /Unload above|Unload equal|Unload below/);
});

test("does not invent a threshold for unsupported reports or no active rows", () => {
  const unsupported = loadedItemsWithSizeBoundaries(
    snapshot([row("a", "tool", "a", 5)]),
    {
      supported: false,
      reason: "not reported",
    },
  );
  const empty = loadedItemsWithSizeBoundaries(
    snapshot([], [row("retained", "tool", "r", 900)]),
    {
      supported: true,
      items: [{ kind: "skill", name: "outside", tokens: 50 }],
    },
  );
  assert.match(
    html(unsupported),
    /comparison unavailable because this agent does not report external items/,
  );
  assert.match(html(empty), /No active loaded items to compare/);
  assert.doesNotMatch(html(unsupported), /0 tokens/);
  assert.doesNotMatch(html(empty), /largest active item is/);
});

test("a refreshed loaded snapshot moves external rows across the boundary", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "external", tokens: 120 },
      { kind: "tool", name: "equal", tokens: 100 },
    ],
  };
  const first = loadedItemsWithSizeBoundaries(
    snapshot([row("a", "tool", "active", 100)]),
    report,
  );
  const refreshed = loadedItemsWithSizeBoundaries(
    snapshot([row("a", "tool", "active", 130)]),
    report,
  );
  assert.match(html(first), /1 above, 1 equal to, and 0 below/);
  assert.match(html(refreshed), /0 above, 0 equal to, and 2 below/);

  const externalBefore = loadedItemsWithSizeBoundaries(
    snapshot([row("a", "tool", "active", 100)]),
    {
      supported: true,
      items: [{ kind: "skill", name: "external", tokens: 120 }],
    },
  );
  const externalAfter = loadedItemsWithSizeBoundaries(
    snapshot([row("a", "tool", "active", 100)]),
    {
      supported: true,
      items: [{ kind: "skill", name: "external", tokens: 80 }],
    },
  );
  assert.match(html(externalBefore), /1 above, 0 equal to, and 0 below/);
  assert.match(html(externalAfter), /0 above, 0 equal to, and 1 below/);
});
