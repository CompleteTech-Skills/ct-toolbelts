import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { DISPLAYED_SCORE_THRESHOLDS } from "../packages/core/src/score-group-order-bounds.ts";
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

function displayTenths(display) {
  const [whole, fractional = "0"] = display.split(".");
  return BigInt(whole) * 10n + BigInt(fractional);
}

function thresholdTenths(threshold) {
  return BigInt(threshold) * 10n;
}

function enumerateSubsets(groups) {
  const n = groups.length;
  const subsets = [];
  for (let mask = 0; mask < 1 << n; mask += 1) {
    const selected = [];
    let count = 0;
    for (let i = 0; i < n; i += 1) {
      if ((mask & (1 << i)) !== 0) {
        selected.push(groups[i]);
        count += countGroupItems(groups[i]);
      }
    }
    subsets.push({
      groups: selected,
      ids: selected.map((group) => group.id),
      count,
      items: selected.flatMap((group) =>
        group.items.map((item) => ({ ...item, resident: false })),
      ),
    });
  }
  return subsets;
}

function replaySelection(initial, groups, selectedGroupIds) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const seen = new Set();
  const addedItems = [];
  for (const id of selectedGroupIds) {
    assert.ok(byId.has(id), `returned unknown group id: ${id}`);
    assert.equal(seen.has(id), false, `returned duplicate group id: ${id}`);
    seen.add(id);
    for (const item of byId.get(id).items) {
      addedItems.push({ ...item, resident: false });
    }
  }
  return calculateLoadScore({
    ...initial,
    items: [...initial.items, ...addedItems],
  });
}

function subsetFitsBelow(initial, subset, threshold) {
  const score = calculateLoadScore({
    ...initial,
    items: [...initial.items, ...subset.items],
  });
  return (
    score.display !== "unknown" &&
    displayTenths(score.display) < thresholdTenths(threshold)
  );
}

function exhaustiveMaxItems(initial, groups, threshold) {
  let best = 0;
  for (const subset of enumerateSubsets(groups)) {
    if (subset.count > best && subsetFitsBelow(initial, subset, threshold)) {
      best = subset.count;
    }
  }
  return best;
}

function findFirstFreeContext(baseInitial, subset, threshold, maxCapacity) {
  const atMax = { ...baseInitial, freeContext: maxCapacity };
  if (!subsetFitsBelow(atMax, subset, threshold)) return null;

  let low = 0;
  let high = maxCapacity;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (
      subsetFitsBelow({ ...baseInitial, freeContext: mid }, subset, threshold)
    ) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return low;
}

function findCountTransitions(baseInitial, groups, threshold, maxCapacity) {
  const subsets = enumerateSubsets(groups);
  const firstByCount = new Map();
  for (const subset of subsets) {
    if (subset.count === 0) continue;
    const cap = findFirstFreeContext(
      baseInitial,
      subset,
      threshold,
      maxCapacity,
    );
    if (cap === null) continue;
    const previous = firstByCount.get(subset.count);
    if (previous === undefined || cap < previous) {
      firstByCount.set(subset.count, cap);
    }
  }
  return [...firstByCount.entries()].sort((a, b) => a[0] - b[0]);
}

function assertFitMatchesExhaustive(initial, groups, threshold) {
  const result = calculateScoreMixedItemFit(initial, groups, threshold);
  const expectedMax = exhaustiveMaxItems(initial, groups, threshold);
  const baseline = calculateLoadScore(initial);
  const target = thresholdTenths(threshold);

  assert.equal(result.threshold, threshold);
  if (baseline.contextCapacity === null || baseline.contextCapacity === 0) {
    assert.equal(result.status, "unknown");
    assert.equal(result.maxItems, null);
    assert.deepEqual(result.selectedGroupIds, []);
    assert.equal(result.display, "unknown");
    return result;
  }

  if (displayTenths(baseline.display) >= target) {
    assert.equal(result.status, "at-boundary");
    assert.equal(result.maxItems, 0);
    assert.deepEqual(result.selectedGroupIds, []);
    assert.equal(result.display, baseline.display);
    return result;
  }

  assert.equal(result.status, "fit");
  assert.equal(result.maxItems, expectedMax);
  const byId = new Map(groups.map((group) => [group.id, group]));
  const counted = result.selectedGroupIds.reduce(
    (sum, id) => sum + countGroupItems(byId.get(id)),
    0,
  );
  assert.equal(counted, result.maxItems);

  const replayed = replaySelection(initial, groups, result.selectedGroupIds);
  assert.equal(replayed.display, result.display);
  assert.ok(displayTenths(replayed.display) < target);
  return result;
}

test("matches exhaustive subsets immediately before and at every attainable count transition", () => {
  const baseInitial = { items: [], multiplier: 5 };
  const groups = [
    { id: "light-skill", items: [skill(10)] },
    { id: "mixed-pair", items: [tool(20), skill(15)] },
    { id: "heavy-trio", items: [tool(30), tool(30), skill(30)] },
    { id: "small-tool", items: [tool(25)] },
  ];
  const threshold = DISPLAYED_SCORE_THRESHOLDS[0];
  const transitions = findCountTransitions(
    baseInitial,
    groups,
    threshold,
    10_000,
  );

  assert.ok(transitions.length >= 4);
  for (const [count, firstCap] of transitions) {
    if (firstCap > 0) {
      const before = assertFitMatchesExhaustive(
        { ...baseInitial, freeContext: firstCap - 1 },
        groups,
        threshold,
      );
      if (before.status === "fit") {
        assert.ok(before.maxItems < count);
      }
    }
    const at = assertFitMatchesExhaustive(
      { ...baseInitial, freeContext: firstCap },
      groups,
      threshold,
    );
    assert.equal(at.status, "fit");
    assert.ok(at.maxItems >= count);
  }
});

test("tracks two groups trading places as the best choice across free space", () => {
  const baseInitial = { items: [], multiplier: 5 };
  const groups = [
    { id: "light-pair", items: [tool(10), skill(10)] },
    { id: "heavy-trio", items: [tool(20), skill(20), tool(20)] },
  ];
  const threshold = 25;
  const transitions = findCountTransitions(
    baseInitial,
    groups,
    threshold,
    10_000,
  );
  const byCount = new Map(transitions);
  const pairCap = byCount.get(2);
  const trioCap = byCount.get(3);
  const bothCap = byCount.get(5);

  assert.ok(pairCap < trioCap);
  assert.ok(trioCap < bothCap);

  const beforePair = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: pairCap - 1 },
    groups,
    threshold,
  );
  assert.equal(beforePair.maxItems, 0);
  assert.deepEqual(beforePair.selectedGroupIds, []);

  const atPair = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: pairCap },
    groups,
    threshold,
  );
  assert.equal(atPair.maxItems, 2);
  assert.deepEqual(atPair.selectedGroupIds, ["light-pair"]);

  const beforeTrio = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: trioCap - 1 },
    groups,
    threshold,
  );
  assert.equal(beforeTrio.maxItems, 2);
  assert.deepEqual(beforeTrio.selectedGroupIds, ["light-pair"]);

  const atTrio = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: trioCap },
    groups,
    threshold,
  );
  assert.equal(atTrio.maxItems, 3);
  assert.deepEqual(atTrio.selectedGroupIds, ["heavy-trio"]);

  const beforeBoth = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: bothCap - 1 },
    groups,
    threshold,
  );
  assert.equal(beforeBoth.maxItems, 3);
  assert.deepEqual(beforeBoth.selectedGroupIds, ["heavy-trio"]);

  const atBoth = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: bothCap },
    groups,
    threshold,
  );
  assert.equal(atBoth.maxItems, 5);
  assert.deepEqual([...atBoth.selectedGroupIds].sort(), [
    "heavy-trio",
    "light-pair",
  ]);
});

test("rejects an exact half-up rounding tie at freeContext 5000 and accepts 5001", () => {
  // With 1 item, 489 tokens, multiplier 5, freeContext 5000:
  // rawScore = (1 + 5 * 489 / 5000 * 100) / 2 = (1 + 48.9) / 2 = 24.95 -> "25".
  const baseInitial = { items: [], multiplier: 5 };
  const groups = [{ id: "tie-tool", items: [tool(489)] }];
  const atTie = calculateLoadScore({
    ...baseInitial,
    freeContext: 5_000,
    items: groups[0].items,
  });
  const afterTie = calculateLoadScore({
    ...baseInitial,
    freeContext: 5_001,
    items: groups[0].items,
  });

  assert.equal(atTie.rawScore, 24.95);
  assert.equal(atTie.display, "25");
  assert.equal(afterTie.display, "24.9");

  const before = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: 5_000 },
    groups,
    25,
  );
  assert.equal(before.maxItems, 0);
  assert.deepEqual(before.selectedGroupIds, []);

  const at = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: 5_001 },
    groups,
    25,
  );
  assert.equal(at.maxItems, 1);
  assert.deepEqual(at.selectedGroupIds, ["tie-tool"]);
  assert.equal(at.display, "24.9");
});

test("checks equal-cost ties without demanding a particular winner", () => {
  const baseInitial = { items: [], multiplier: 5 };
  const groups = [
    { id: "alpha", items: [tool(30), skill(20)] },
    { id: "beta", items: [skill(25), tool(25)] },
  ];
  const threshold = 25;
  const transitions = findCountTransitions(
    baseInitial,
    groups,
    threshold,
    10_000,
  );
  const byCount = new Map(transitions);
  const twoCap = byCount.get(2);
  const fourCap = byCount.get(4);

  assert.ok(twoCap < fourCap);

  assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: twoCap - 1 },
    groups,
    threshold,
  );
  const atTwo = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: twoCap },
    groups,
    threshold,
  );
  assert.equal(atTwo.maxItems, 2);
  assert.equal(atTwo.selectedGroupIds.length, 1);

  assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: fourCap - 1 },
    groups,
    threshold,
  );
  const atFour = assertFitMatchesExhaustive(
    { ...baseInitial, freeContext: fourCap },
    groups,
    threshold,
  );
  assert.equal(atFour.maxItems, 4);
  assert.equal(atFour.selectedGroupIds.length, 2);
});

test("uses all five documented scores as baseline controls", () => {
  const documented = [
    {
      items: Array.from({ length: 20 }, () => tool(900)),
      context: { totalContext: 1_000_000 },
      rawScore: 14.5,
      display: "14.5",
    },
    {
      items: Array.from({ length: 20 }, () => tool(300)),
      context: { totalContext: 200_000 },
      rawScore: 17.5,
      display: "17.5",
    },
    {
      items: Array.from({ length: 20 }, () => tool(900)),
      context: { totalContext: 200_000 },
      rawScore: 32.5,
      display: "32.5",
    },
    {
      items: Array.from({ length: 20 }, () => tool(300)),
      context: { freeContext: 32_000 },
      rawScore: 56.875,
      display: "56.9",
    },
    {
      items: Array.from({ length: 20 }, () => tool(900)),
      context: { freeContext: 60_000 },
      rawScore: 85,
      display: "85",
    },
  ];
  const groups = [
    { id: "s1", items: [skill(300)] },
    { id: "t2", items: [tool(900), tool(900)] },
    { id: "mix", items: [tool(600), skill(300)] },
  ];

  for (const example of documented) {
    const initial = { items: example.items, ...example.context };
    const baseline = calculateLoadScore(initial);
    assert.equal(baseline.rawScore, example.rawScore);
    assert.equal(baseline.display, example.display);

    for (const threshold of DISPLAYED_SCORE_THRESHOLDS) {
      assertFitMatchesExhaustive(initial, groups, threshold);
    }
  }
});

test("matches exhaustive transitions with a changed multiplier", () => {
  const groups = [
    { id: "g1", items: [tool(15)] },
    { id: "g2", items: [skill(20), tool(10)] },
    { id: "g3", items: [tool(40), skill(40)] },
  ];
  const threshold = 25;

  for (const multiplier of [2, 8]) {
    const baseInitial = { items: [], multiplier };
    const transitions = findCountTransitions(
      baseInitial,
      groups,
      threshold,
      20_000,
    );
    assert.ok(transitions.length >= 3);
    for (const [count, firstCap] of transitions) {
      if (firstCap > 0) {
        const before = assertFitMatchesExhaustive(
          { ...baseInitial, freeContext: firstCap - 1 },
          groups,
          threshold,
        );
        if (before.status === "fit") {
          assert.ok(before.maxItems < count);
        }
      }
      const at = assertFitMatchesExhaustive(
        { ...baseInitial, freeContext: firstCap },
        groups,
        threshold,
      );
      assert.equal(at.status, "fit");
      assert.ok(at.maxItems >= count);
    }
  }

  const zeroMult = assertFitMatchesExhaustive(
    { items: [], freeContext: 1, multiplier: 0 },
    groups,
    threshold,
  );
  assert.equal(zeroMult.maxItems, 5);
  assert.equal(zeroMult.display, "2.5");
});

test("accounts for retained text, unseen tool definitions, and resident tokens", () => {
  const baseInitial = {
    items: [
      skill(50, { loaded: true, resident: true }),
      skill(30, { loaded: false, inContext: true }),
      tool(400, { loaded: true, definitionInContext: false }),
      skill(100, { loaded: false, inContext: false }),
    ],
    multiplier: 5,
  };
  const groups = [
    { id: "hidden-only", items: [tool(500, { definitionInContext: false })] },
    {
      id: "retained-only",
      items: [skill(20, { loaded: false, inContext: true })],
    },
    {
      id: "mixed-visibility",
      items: [
        tool(300, { definitionInContext: false }),
        tool(25),
        skill(15, { loaded: false, inContext: true }),
      ],
    },
    {
      id: "unloaded-only",
      items: [skill(200, { loaded: false, inContext: false })],
    },
  ];
  const threshold = 25;
  const transitions = findCountTransitions(
    baseInitial,
    groups,
    threshold,
    10_000,
  );

  assert.ok(transitions.length >= 2);
  for (const [count, firstCap] of transitions) {
    if (firstCap > 0) {
      const before = assertFitMatchesExhaustive(
        { ...baseInitial, freeContext: firstCap - 1 },
        groups,
        threshold,
      );
      if (before.status === "fit") {
        assert.ok(before.maxItems < count);
      }
    }
    const at = assertFitMatchesExhaustive(
      { ...baseInitial, freeContext: firstCap },
      groups,
      threshold,
    );
    assert.equal(at.status, "fit");
    assert.ok(at.maxItems >= count);
    assert.equal(at.selectedGroupIds.includes("hidden-only"), false);
    assert.equal(at.selectedGroupIds.includes("unloaded-only"), false);
  }
});

test("returns unknown when capacity is missing or zero", () => {
  const groups = [{ id: "g1", items: [tool(10)] }];

  for (const initial of [
    { items: [] },
    { items: [], freeContext: 0 },
    { items: [], totalContext: 0 },
  ]) {
    const result = assertFitMatchesExhaustive(initial, groups, 25);
    assert.equal(result.status, "unknown");
    assert.equal(result.maxItems, null);
    assert.deepEqual(result.selectedGroupIds, []);
    assert.equal(result.display, "unknown");
  }
});
