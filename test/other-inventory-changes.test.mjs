import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  compareOtherInventories,
  otherInventoryChangesSection,
} from "../packages/picker/src/other-inventory-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const report = (items) => ({ supported: true, items });
const item = (kind, name, tokens) => ({ kind, name, tokens });

test("compares filtered inventories with partial sizes and kind-name identity", () => {
  const previous = report([
    item("skill", "shared", null),
    item("tool", "shared", 30),
    item("tool", "repeated", 10),
    item("tool", "repeated", null),
    item("skill", "gone", 40),
  ]);
  const current = report([
    item("tool", "repeated", 10),
    item("skill", "shared", 25),
    item("tool", "shared", 30),
    item("tool", "repeated", 12),
    item("tool", "new", null),
  ]);

  const changes = compareOtherInventories(previous, current);
  assert.deepEqual(changes, {
    comparable: true,
    added: [item("tool", "new", null)],
    removed: [item("skill", "gone", 40)],
    newlyEstimated: [item("skill", "shared", 25), item("tool", "repeated", 12)],
  });

  const html = renderNodes([otherInventoryChangesSection(changes)]);
  assert.match(html, /Added/);
  assert.match(html, /known token subtotal: none; all sizes unknown/);
  assert.match(html, /known token subtotal: about 37 tokens \(estimate\)/);
  assert.match(html, /Newly available size estimates/);
  assert.match(html, /skill shared: about 25 tokens \(estimate\)/);
  assert.match(html, /tool repeated: about 12 tokens \(estimate\)/);
  assert.match(html, /Repeated kind and name labels are counted/);
  assert.doesNotMatch(html, /tool shared: about 30 tokens.*Newly available/);
});

test("reordering does not create changes and duplicate labels use occurrence counts", () => {
  const a = report([
    item("tool", "same", 10),
    item("tool", "same", 20),
    item("skill", "same", 15),
  ]);
  const reordered = report([
    item("skill", "same", 15),
    item("tool", "same", 20),
    item("tool", "same", 10),
  ]);
  assert.deepEqual(compareOtherInventories(a, reordered), {
    comparable: true,
    added: [],
    removed: [],
    newlyEstimated: [],
  });

  const oneFewer = report([
    item("tool", "same", 10),
    item("skill", "same", 15),
  ]);
  assert.deepEqual(compareOtherInventories(a, oneFewer), {
    comparable: true,
    added: [],
    removed: [item("tool", "same", 20)],
    newlyEstimated: [],
  });
});

test("a missing or unsupported report is a reporting gap, not an empty inventory", () => {
  for (const changes of [
    compareOtherInventories(undefined, report([])),
    compareOtherInventories(report([item("tool", "known", 20)]), undefined),
    compareOtherInventories(
      { supported: false, reason: "temporarily unavailable" },
      report([]),
    ),
    compareOtherInventories(report([item("tool", "known", 20)]), {
      supported: false,
      reason: "temporarily unavailable",
    }),
  ]) {
    assert.equal(changes.comparable, false);
    const html = renderNodes([otherInventoryChangesSection(changes)]);
    assert.match(html, /Comparison unavailable/);
    assert.match(html, /No additions or removals are inferred/);
    assert.doesNotMatch(html, /Removed:|Added:/);
  }
});

test("change display has no unload controls and leaves score inputs untouched", () => {
  const scoreItems = [
    { kind: "skill", tokens: 100, loaded: true },
    { kind: "tool", tokens: 50, loaded: true },
  ];
  const before = structuredClone(scoreItems);
  const scoreBefore = calculateLoadScore({
    items: scoreItems,
    totalContext: 10_000,
  });
  const html = renderNodes([
    otherInventoryChangesSection(
      compareOtherInventories(
        report([item("tool", "outside", null)]),
        report([item("tool", "outside", 60)]),
      ),
    ),
  ]);
  const scoreAfter = calculateLoadScore({
    items: scoreItems,
    totalContext: 10_000,
  });
  assert.deepEqual(scoreItems, before);
  assert.deepEqual(scoreAfter, scoreBefore);
  assert.doesNotMatch(
    html,
    /<\/(?:button|form|input|select|a)>|<button\b|<form\b|<input\b|<select\b|<a\b/i,
  );
});

test("size revisions do not create inventory additions or removals", () => {
  for (const [before, after] of [
    [10, 12],
    [12, null],
  ]) {
    assert.deepEqual(
      compareOtherInventories(
        report([item("tool", "same", before)]),
        report([item("tool", "same", after)]),
      ),
      { comparable: true, added: [], removed: [], newlyEstimated: [] },
    );
  }

  assert.deepEqual(
    compareOtherInventories(
      report([item("tool", "same", 10), item("tool", "same", 20)]),
      report([item("tool", "same", 10), item("tool", "same", 25)]),
    ),
    { comparable: true, added: [], removed: [], newlyEstimated: [] },
  );
});
