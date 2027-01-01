import test from "node:test";
import assert from "node:assert/strict";
import {
  compareDuplicateOtherItemSizes,
  duplicateOtherItemSizeRangeSection,
  withDuplicateOtherItemSizeRangeSection,
} from "../packages/picker/src/other-items-duplicate-size-range.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const report = (items) => ({ supported: true, items });
const item = (kind, name, tokens) => ({ kind, name, tokens });

function html(result) {
  return renderNodes([duplicateOtherItemSizeRangeSection(result)]);
}

function snapshot() {
  return {
    loaded: [{ id: "loaded", kind: "tool", name: "kept", tokens: 300 }],
    staying: [],
    warning: {
      score: "4",
      level: "good",
      label: "Good",
      symbol: "✓",
      message: "The load is small.",
      note: "Estimate.",
      confirm: "none",
    },
  };
}

test("cancels equal known readings by multiplicity regardless of row order", () => {
  const before = report([
    item("tool", "dupe", 100),
    item("tool", "dupe", 200),
    item("tool", "dupe", 200),
  ]);
  const after = report([
    item("tool", "dupe", 200),
    item("tool", "dupe", 300),
    item("tool", "dupe", 200),
  ]);
  const forward = compareDuplicateOtherItemSizes(before, after);
  const reverseOrder = compareDuplicateOtherItemSizes(
    report([...before.items].reverse()),
    report([...after.items].reverse()),
  );

  assert.deepEqual(forward.groups, [
    {
      kind: "tool",
      name: "dupe",
      previousCount: 3,
      currentCount: 3,
      unchangedKnownReadings: 2,
      minimumChangedKnownReadings: 1,
      added: 0,
      removed: 0,
      previousUnknownSizes: 0,
      currentUnknownSizes: 0,
      uncertainKnownReadings: 0,
    },
  ]);
  assert.deepEqual(reverseOrder, forward);
  assert.match(html(forward), /at least 1 known size reading changed/);
});

test("separates additions and removals from the minimum possible corrections", () => {
  const result = compareDuplicateOtherItemSizes(
    report([
      item("skill", "dupe", 10),
      item("skill", "dupe", 20),
      item("skill", "dupe", 20),
      item("tool", "new", 5),
    ]),
    report([
      item("skill", "dupe", 20),
      item("skill", "dupe", 30),
      item("tool", "new", 5),
      item("tool", "new", 6),
    ]),
  );
  assert.deepEqual(
    result.groups.find(({ name }) => name === "dupe"),
    {
      kind: "skill",
      name: "dupe",
      previousCount: 3,
      currentCount: 2,
      unchangedKnownReadings: 1,
      minimumChangedKnownReadings: 1,
      added: 0,
      removed: 1,
      previousUnknownSizes: 0,
      currentUnknownSizes: 0,
      uncertainKnownReadings: 0,
    },
  );
  assert.equal(result.groups.find(({ name }) => name === "new").added, 1);
  assert.match(html(result), /1 removed/);
  assert.match(html(result), /at least 1 known size reading changed/);
});

test("identical totals with different distributions still show the change bound", () => {
  const result = compareDuplicateOtherItemSizes(
    report([item("tool", "dupe", 100), item("tool", "dupe", 300)]),
    report([item("tool", "dupe", 200), item("tool", "dupe", 200)]),
  );
  assert.equal(result.previousKnownTokens, 400);
  assert.equal(result.currentKnownTokens, 400);
  assert.equal(result.groups[0].minimumChangedKnownReadings, 2);
  assert.match(
    html(result),
    /estimated total is unchanged at about 400 tokens/,
  );
  assert.match(html(result), /at least 2 known size readings changed/);
});

test("keeps an unknown becoming zero explicitly uncertain", () => {
  const result = compareDuplicateOtherItemSizes(
    report([item("tool", "dupe", null), item("tool", "dupe", 10)]),
    report([item("tool", "dupe", 0), item("tool", "dupe", 10)]),
  );
  assert.equal(result.groups[0].minimumChangedKnownReadings, 0);
  assert.equal(result.groups[0].uncertainKnownReadings, 1);
  assert.match(html(result), /1 unknown reading before, none now/);
  assert.match(
    html(result),
    /may reflect a correction or a different reported entry/,
  );
  assert.doesNotMatch(html(result), /at least 1 known size reading changed/);
});

test("maximizes unknown-involving matches before counting forced changes", () => {
  const result = compareDuplicateOtherItemSizes(
    report([item("tool", "dupe", null), item("tool", "dupe", 3)]),
    report([item("tool", "dupe", null), item("tool", "dupe", 4)]),
  );
  assert.equal(result.groups[0].minimumChangedKnownReadings, 0);
  assert.equal(result.groups[0].uncertainKnownReadings, 2);
  assert.doesNotMatch(html(result), /at least 1 known size reading changed/);
});

test("qualifies known subtotals and reports unknown sizes across all items", () => {
  const mixed = compareDuplicateOtherItemSizes(
    report([item("tool", "single", null), item("tool", "known", 5)]),
    report([item("tool", "single", null), item("tool", "known", 5)]),
  );
  assert.match(
    html(mixed),
    /known-size subtotal is unchanged at about 5 tokens; unknown item sizes: 1 before, 1 now/,
  );

  const unknownOnly = compareDuplicateOtherItemSizes(
    report([item("tool", "single", null)]),
    report([item("tool", "single", null)]),
  );
  assert.match(
    html(unknownOnly),
    /No known item sizes are available; unknown item sizes: 1 before, 1 now/,
  );
  assert.doesNotMatch(html(unknownOnly), /total .*0 tokens/);
});

test("reports known zero-token readings alongside unknown sizes", () => {
  const result = compareDuplicateOtherItemSizes(
    report([item("tool", "dupe", 0), item("tool", "dupe", null)]),
    report([item("tool", "dupe", 0), item("tool", "dupe", null)]),
  );

  assert.equal(result.previousKnownReadings, 1);
  assert.equal(result.currentKnownReadings, 1);
  assert.match(
    html(result),
    /known-size subtotal is unchanged at about 0 tokens; unknown item sizes: 1 before, 1 now/,
  );
  assert.doesNotMatch(html(result), /No known item sizes are available/);
});

test("groups by kind and name and distinguishes unsupported reporting", () => {
  const result = compareDuplicateOtherItemSizes(
    report([
      item("skill", "same", 10),
      item("skill", "same", 20),
      item("tool", "same", 30),
      item("tool", "same", 40),
    ]),
    report([
      item("skill", "same", 10),
      item("skill", "same", 30),
      item("tool", "same", 30),
      item("tool", "same", 50),
    ]),
  );
  assert.deepEqual(
    result.groups.map(({ kind }) => kind),
    ["skill", "tool"],
  );
  assert.deepEqual(
    result.groups.map(
      ({ minimumChangedKnownReadings }) => minimumChangedKnownReadings,
    ),
    [1, 1],
  );

  const unsupported = compareDuplicateOtherItemSizes(
    { supported: false, reason: "inventory API unavailable" },
    report([]),
  );
  assert.deepEqual(unsupported, {
    supported: false,
    previousReason: "inventory API unavailable",
    currentSupported: true,
  });
  assert.match(html(unsupported), /Cannot compare duplicate size readings/);
});

test("renders from synthetic snapshots without changing score, warning, or unload controls", () => {
  const current = snapshot();
  const before = structuredClone(current.warning);
  const base = loadedItemsView(current);
  const result = compareDuplicateOtherItemSizes(
    report([item("tool", "repeat", 10), item("tool", "repeat", 20)]),
    report([item("tool", "repeat", 10), item("tool", "repeat", 30)]),
  );
  const view = withDuplicateOtherItemSizeRangeSection(base, result);
  const scoreBefore = calculateLoadScore({
    items: current.loaded.map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: 10_000,
  });

  assert.deepEqual(current.warning, before);
  assert.deepEqual(view.body.slice(0, base.body.length), base.body);
  assert.deepEqual(
    view.body.flatMap((node) => renderNodes([node]).match(/>Unload</g) ?? []),
    [],
  );
  const scoreAfter = calculateLoadScore({
    items: current.loaded.map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: 10_000,
  });
  assert.deepEqual(scoreAfter, scoreBefore);
  assert.match(renderNodes(view.body), /do not change the load score/);
});
