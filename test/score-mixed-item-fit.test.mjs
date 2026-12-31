import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DISPLAYED_SCORE_THRESHOLDS,
  calculateScoreGroupOrderBounds,
} from "../packages/core/src/score-group-order-bounds.ts";
import { calculateScoreMixedItemFit } from "../packages/core/src/score-mixed-item-fit.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function countGroupItems(group) {
  let count = 0;
  for (const item of group.items) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) count += 1;
  }
  return count;
}

function exhaustiveBestFit(initial, groups, threshold = 25) {
  const n = groups.length;
  let bestCount = -1;
  let bestDisplay = null;
  let bestSubsets = [];
  for (let mask = 0; mask < 1 << n; mask += 1) {
    const subset = [];
    let itemCount = 0;
    for (let i = 0; i < n; i += 1) {
      if ((mask & (1 << i)) !== 0) {
        subset.push(groups[i]);
        itemCount += countGroupItems(groups[i]);
      }
    }
    const score = calculateLoadScore({
      ...initial,
      items: [
        ...initial.items,
        ...subset.flatMap((group) =>
          group.items.map((item) => ({ ...item, resident: false })),
        ),
      ],
    });
    if (Number(score.display) < threshold) {
      if (itemCount > bestCount) {
        bestCount = itemCount;
        bestDisplay = score.display;
        bestSubsets = [subset.map((g) => g.id).sort()];
      } else if (itemCount === bestCount) {
        bestSubsets.push(subset.map((g) => g.id).sort());
      }
    }
  }
  return { bestCount, bestDisplay, bestSubsets };
}

function replaySelection(initial, groups, selectedGroupIds) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  return calculateLoadScore({
    ...initial,
    items: [
      ...initial.items,
      ...selectedGroupIds.flatMap((id) =>
        byId.get(id).items.map((item) => ({ ...item, resident: false })),
      ),
    ],
  });
}

test("matches exhaustive subsets when a large batch competes with smaller ones", () => {
  const initial = { items: [], totalContext: 1_000 };
  const groups = [
    { id: "big", items: [tool(20), tool(20), tool(20)] },
    { id: "s1", items: [skill(10), skill(10)] },
    { id: "s2", items: [skill(10), skill(10)] },
    { id: "s3", items: [tool(25)] },
    { id: "s4", items: [tool(15)] },
  ];
  const exhaustive = exhaustiveBestFit(initial, groups, 25);
  const result = calculateScoreMixedItemFit(initial, groups);

  assert.equal(result.threshold, 25);
  assert.equal(result.status, "fit");
  assert.equal(result.maxItems, exhaustive.bestCount);
  const replayed = replaySelection(initial, groups, result.selectedGroupIds);
  assert.equal(replayed.display, result.display);
  assert.ok(Number(replayed.display) < 25);
  assert.equal(
    result.selectedGroupIds.reduce(
      (sum, id) => sum + countGroupItems(groups.find((g) => g.id === id)),
      0,
    ),
    result.maxItems,
  );
  // Also cross-check against group order bounds:
  // If threshold 25 is impossible in order bounds, all groups fit.
  const bounds = calculateScoreGroupOrderBounds(initial, groups)[0];
  assert.equal(bounds.status, "possible");
});

test("handles equal-cost batches deterministically regardless of input order", () => {
  const initial = { items: [], totalContext: 1_000 };
  const groupsA = [
    { id: "d", items: [tool(30)] },
    { id: "b", items: [tool(30)] },
    { id: "a", items: [tool(30)] },
    { id: "c", items: [tool(30)] },
  ];
  const groupsB = [...groupsA].reverse();

  const resA = calculateScoreMixedItemFit(initial, groupsA);
  const resB = calculateScoreMixedItemFit(initial, groupsB);
  const exhaustive = exhaustiveBestFit(initial, groupsA, 25);

  assert.equal(resA.status, "fit");
  assert.equal(resA.maxItems, exhaustive.bestCount);
  assert.deepEqual(resA, resB);
  assert.equal(
    replaySelection(initial, groupsA, resA.selectedGroupIds).display,
    resA.display,
  );
  assert.ok(Number(resA.display) < 25);
});

test("ignores hidden tool definitions and unloaded non-retained items", () => {
  const initial = {
    items: [
      { kind: "tool", tokens: 400, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 40, loaded: false, inContext: true },
    ],
    totalContext: 1_000,
  };
  const groups = [
    {
      id: "hidden-only",
      items: [tool(500, { definitionInContext: false })],
    },
    {
      id: "mixed",
      items: [
        tool(300, { definitionInContext: false }),
        skill(10, { loaded: true }),
      ],
    },
    {
      id: "unloaded",
      items: [skill(300, { loaded: false, inContext: false })],
    },
    {
      id: "normal",
      items: [tool(20), tool(20)],
    },
  ];
  const exhaustive = exhaustiveBestFit(initial, groups, 25);
  const result = calculateScoreMixedItemFit(initial, groups);

  assert.equal(result.status, "fit");
  assert.equal(result.maxItems, exhaustive.bestCount);
  assert.equal(result.selectedGroupIds.includes("hidden-only"), false);
  assert.equal(result.selectedGroupIds.includes("unloaded"), false);
  assert.equal(
    replaySelection(initial, groups, result.selectedGroupIds).display,
    result.display,
  );
});

test("handles zero-token items where only item count drives the score", () => {
  const initial = { items: [], totalContext: 10_000 };
  const groups = [
    { id: "g1", items: Array.from({ length: 20 }, () => tool(0)) },
    { id: "g2", items: Array.from({ length: 20 }, () => skill(0)) },
    { id: "g3", items: Array.from({ length: 15 }, () => tool(0)) },
    { id: "g4", items: Array.from({ length: 9 }, () => skill(0)) },
    { id: "g5", items: Array.from({ length: 10 }, () => skill(0)) },
  ];
  const exhaustive = exhaustiveBestFit(initial, groups, 25);
  const result = calculateScoreMixedItemFit(initial, groups);

  assert.equal(result.status, "fit");
  assert.equal(result.maxItems, 49);
  assert.equal(result.maxItems, exhaustive.bestCount);
  assert.equal(result.display, "24.5");
  assert.equal(
    replaySelection(initial, groups, result.selectedGroupIds).display,
    "24.5",
  );
});

test("keeps resident tokens and later freeContext fixed when evaluating groups", () => {
  const initial = {
    items: [skill(50, { loaded: true, resident: true })],
    freeContext: 950,
  };
  const groups = [
    { id: "res-flag", items: [tool(20, { resident: true })] },
    { id: "plain", items: [tool(15), skill(10)] },
    { id: "heavy", items: [tool(80)] },
  ];
  const exhaustive = exhaustiveBestFit(initial, groups, 25);
  const result = calculateScoreMixedItemFit(initial, groups);

  assert.equal(result.status, "fit");
  assert.equal(result.maxItems, exhaustive.bestCount);
  const replayed = replaySelection(initial, groups, result.selectedGroupIds);
  assert.equal(replayed.contextCapacity, 1_000);
  assert.equal(replayed.display, result.display);
  assert.ok(Number(replayed.display) < 25);
});

test("rejects raw score just below 25 that rounds half-up to displayed 25", () => {
  // With totalContext = 1000, multiplier = 5, 1 item:
  // rawScore = (1 + 5 * tokens / 1000 * 100) / 2 = (1 + 0.5 * tokens) / 2
  // rawScore = 24.95  => 1 + 0.5 * tokens = 49.9 => tokens = 97.8 (rounds half-up to 25)
  // rawScore = 24.945 => 1 + 0.5 * tokens = 49.89 => tokens = 97.78 (displays 24.9)
  const initial = { items: [], totalContext: 1_000, multiplier: 5 };
  const groups = [
    { id: "rounds-to-25", items: [tool(97.8)] },
    { id: "stays-24-9", items: [tool(97.78)] },
  ];
  assert.equal(
    calculateLoadScore({
      ...initial,
      items: groups[0].items,
    }).rawScore,
    24.95,
  );
  assert.equal(
    calculateLoadScore({
      ...initial,
      items: groups[0].items,
    }).display,
    "25",
  );
  assert.equal(
    calculateLoadScore({
      ...initial,
      items: groups[1].items,
    }).display,
    "24.9",
  );

  const result = calculateScoreMixedItemFit(initial, groups);
  assert.equal(result.status, "fit");
  assert.equal(result.maxItems, 1);
  assert.deepEqual(result.selectedGroupIds, ["stays-24-9"]);
  assert.equal(result.display, "24.9");
});

test("separates unknown capacity from a baseline already at the boundary", () => {
  const groups = [{ id: "g1", items: [tool(1)] }];

  const noCapacity = calculateScoreMixedItemFit({ items: [] }, groups);
  assert.equal(noCapacity.status, "unknown");
  assert.equal(noCapacity.maxItems, null);
  assert.deepEqual(noCapacity.selectedGroupIds, []);
  assert.equal(noCapacity.display, "unknown");

  const zeroCapacity = calculateScoreMixedItemFit(
    { items: [], totalContext: 0 },
    groups,
  );
  assert.equal(zeroCapacity.status, "unknown");
  assert.equal(zeroCapacity.maxItems, null);
  assert.deepEqual(zeroCapacity.selectedGroupIds, []);
  assert.equal(zeroCapacity.display, "unknown");

  const atBoundary = calculateScoreMixedItemFit(
    { items: [tool(97.8)], totalContext: 1_000, multiplier: 5 },
    groups,
  );
  assert.equal(atBoundary.status, "at-boundary");
  assert.equal(atBoundary.maxItems, 0);
  assert.deepEqual(atBoundary.selectedGroupIds, []);
  assert.equal(atBoundary.display, "25");

  const aboveBoundary = calculateScoreMixedItemFit(
    { items: [tool(200)], totalContext: 1_000, multiplier: 5 },
    groups,
  );
  assert.equal(aboveBoundary.status, "at-boundary");
  assert.equal(aboveBoundary.maxItems, 0);
  assert.deepEqual(aboveBoundary.selectedGroupIds, []);
  assert.equal(aboveBoundary.display, "50.5");
});

test("respects custom multiplier and zero multiplier", () => {
  const initialZero = { items: [], totalContext: 1_000, multiplier: 0 };
  const groups = [
    { id: "a", items: [tool(900), tool(900)] },
    { id: "b", items: [tool(500)] },
  ];
  const zeroRes = calculateScoreMixedItemFit(initialZero, groups);
  assert.equal(zeroRes.status, "fit");
  assert.equal(zeroRes.maxItems, 3);
  assert.equal(zeroRes.display, "1.5");

  const initialHigh = { items: [], totalContext: 1_000, multiplier: 10 };
  const highRes = calculateScoreMixedItemFit(initialHigh, groups);
  assert.equal(highRes.status, "fit");
  assert.equal(highRes.maxItems, 0);
  assert.deepEqual(highRes.selectedGroupIds, []);
  assert.equal(highRes.display, "0");
});

test("matches group order bounds when all groups fit or none fit", () => {
  const initial = { items: [], totalContext: 10_000 };
  const groups = [
    { id: "g1", items: [tool(10)] },
    { id: "g2", items: [tool(20)] },
  ];
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  const firstBound = bounds.find(
    (b) => b.threshold === DISPLAYED_SCORE_THRESHOLDS[0],
  );
  assert.equal(firstBound.status, "impossible");

  const fit = calculateScoreMixedItemFit(initial, groups);
  assert.equal(fit.status, "fit");
  assert.equal(fit.maxItems, 2);
  assert.deepEqual(fit.selectedGroupIds, ["g1", "g2"]);
});

test("handles all five documented example shapes against exhaustive checks", () => {
  const cases = [
    [900, 1_000_000],
    [300, 200_000],
    [900, 200_000],
    [300, 32_000],
    [900, 60_000],
  ];
  for (const [tokens, capacity] of cases) {
    const initial = { items: [], totalContext: capacity };
    const groups = [
      { id: "a", items: [tool(tokens)] },
      { id: "b", items: [tool(tokens), tool(tokens)] },
      { id: "c", items: [tool(tokens)] },
      { id: "d", items: [tool(tokens), tool(tokens), tool(tokens)] },
    ];
    const exhaustive = exhaustiveBestFit(initial, groups, 25);
    const result = calculateScoreMixedItemFit(initial, groups);
    assert.equal(result.status, "fit");
    assert.equal(result.maxItems, exhaustive.bestCount);
    const replayed = replaySelection(initial, groups, result.selectedGroupIds);
    assert.equal(replayed.display, result.display);
    assert.ok(Number(replayed.display) < 25);
  }
});

test("validates duplicate or empty group ids and invalid threshold or tokens", () => {
  const initial = { items: [], totalContext: 1_000 };
  assert.throws(
    () => calculateScoreMixedItemFit(initial, [{ id: "", items: [tool(1)] }]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateScoreMixedItemFit(initial, [
        { id: "dup", items: [tool(1)] },
        { id: "dup", items: [tool(2)] },
      ]),
    RangeError,
  );
  assert.throws(() => calculateScoreMixedItemFit(initial, [], 0), RangeError);
  assert.throws(
    () => calculateScoreMixedItemFit(initial, [], Number.NaN),
    RangeError,
  );
  assert.throws(
    () =>
      calculateScoreMixedItemFit(initial, [{ id: "bad", items: [tool(-1)] }]),
    RangeError,
  );
});

test("supports higher thresholds and large group counts without subset enumeration", () => {
  const initial = { items: [], totalContext: 1_000 };
  const groups = Array.from({ length: 40 }, (_, index) => ({
    id: `g${String(index).padStart(2, "0")}`,
    items: [tool(5 + (index % 7))],
  }));
  const fit50 = calculateScoreMixedItemFit(initial, groups, 50);
  assert.equal(fit50.status, "fit");
  assert.ok(fit50.maxItems > 0);
  const replayed = replaySelection(initial, groups, fit50.selectedGroupIds);
  assert.equal(replayed.display, fit50.display);
  assert.ok(Number(replayed.display) < 50);
});
