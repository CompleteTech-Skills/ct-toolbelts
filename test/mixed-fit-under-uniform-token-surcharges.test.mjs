import assert from "node:assert/strict";
import test from "node:test";
import {
  addDecimalNumbers,
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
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

/**
 * Return a new array of groups where exactly one definition (the first item)
 * in each prospective group grows by the same token surcharge.
 */
function applyUniformSurcharge(groups, surcharge) {
  return groups.map((group) => ({
    id: group.id,
    items: group.items.map((item, index) =>
      index === 0
        ? { ...item, tokens: addDecimalNumbers(item.tokens, surcharge) }
        : { ...item },
    ),
  }));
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

function displayTenths(display) {
  const [whole, fractional = "0"] = display.split(".");
  return BigInt(whole) * 10n + BigInt(fractional);
}

/**
 * Independently enumerate every subset of groups, score each with
 * calculateLoadScore, and find the maximum item count strictly below
 * threshold together with the lowest-score witness subsets.
 */
function enumerateOptimalFit(initial, groups, threshold = 25) {
  const thresholdTenths = BigInt(Math.round(threshold * 10));
  const n = groups.length;
  let bestCount = -1;
  let bestTokens = null;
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
    if (score.display === "unknown") {
      return { status: "unknown", bestCount: null, bestSubsets: [] };
    }
    if (displayTenths(score.display) < thresholdTenths) {
      const ids = subset.map((g) => g.id).sort();
      if (
        itemCount > bestCount ||
        (itemCount === bestCount &&
          (bestTokens === null || score.tokensUsed < bestTokens))
      ) {
        bestCount = itemCount;
        bestTokens = score.tokensUsed;
        bestDisplay = score.display;
        bestSubsets = [ids];
      } else if (itemCount === bestCount && score.tokensUsed === bestTokens) {
        bestSubsets.push(ids);
      }
    }
  }

  return {
    status: "fit",
    bestCount,
    bestTokens,
    bestDisplay,
    bestSubsets,
  };
}

test("anchors all five decisions.md load score examples including 56.9", () => {
  const examples = [
    {
      label: "20 tools of 900 tokens, 1M at start",
      input: {
        items: Array.from({ length: 20 }, () => tool(900)),
        totalContext: 1_000_000,
      },
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      label: "20 tools of 300 tokens, 200K at start",
      input: {
        items: Array.from({ length: 20 }, () => tool(300)),
        totalContext: 200_000,
      },
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      label: "20 tools of 900 tokens, 200K at start",
      input: {
        items: Array.from({ length: 20 }, () => tool(900)),
        totalContext: 200_000,
      },
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      label: "20 tools of 300 tokens, 32K at start",
      input: {
        items: Array.from({ length: 20 }, () => tool(300)),
        totalContext: 32_000,
      },
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      label: "20 tools of 900 tokens, 60K free later in session",
      input: {
        items: Array.from({ length: 20 }, () => tool(900)),
        freeContext: 60_000,
      },
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const score = calculateLoadScore(example.input);
    assert.equal(score.itemCount, 20, example.label);
    assert.equal(score.rawScore, example.rawScore, example.label);
    assert.equal(score.display, example.display, example.label);
    assert.equal(score.level, example.level, example.label);
  }
});

test("switches from three singletons to one group of three before maxItems drops", () => {
  // Baseline uses 1 item and 10 tokens in 1,000 totalContext (multiplier 5).
  // Threshold 25 requires displayed score < 25, i.e. 2 * count + tokens <= 99
  // for integer tokens, leaving 87 units for added groups (81 tokens for 3 items,
  // 79 for 4 items, 83 for 2 items, 85 for 1 item).
  const initial = { items: [tool(10)], totalContext: 1_000, multiplier: 5 };
  const baseGroups = [
    { id: "triple", items: [tool(24), tool(24), tool(18)] }, // sum 66, 3 items
    { id: "s1", items: [skill(18)] },
    { id: "s2", items: [skill(17)] },
    { id: "s3", items: [skill(15)] }, // sum 50, 3 items
  ];

  const snapshot = structuredClone({ initial, baseGroups });
  const surcharges = [0, 4, 8, 9, 10, 11, 15, 16, 25, 26, 70, 71];
  const history = [];

  for (const surcharge of surcharges) {
    const groups = applyUniformSurcharge(baseGroups, surcharge);
    const actual = calculateScoreMixedItemFit(initial, groups, 25);
    const expected = enumerateOptimalFit(initial, groups, 25);

    assert.equal(actual.status, "fit", `surcharge=${surcharge}`);
    assert.equal(actual.maxItems, expected.bestCount, `surcharge=${surcharge}`);
    assert.equal(
      actual.display,
      expected.bestDisplay,
      `surcharge=${surcharge}`,
    );

    const sortedSelected = [...actual.selectedGroupIds].sort();
    assert.ok(
      expected.bestSubsets.some(
        (candidate) =>
          candidate.length === sortedSelected.length &&
          candidate.every((id, index) => id === sortedSelected[index]),
      ),
      `surcharge=${surcharge}: unexpected selection ${sortedSelected.join(",")}`,
    );

    const replayed = replaySelection(initial, groups, actual.selectedGroupIds);
    assert.equal(replayed.display, actual.display, `surcharge=${surcharge}`);
    assert.ok(
      displayTenths(replayed.display) < 250n,
      `surcharge=${surcharge}: expected display < 25, got ${replayed.display}`,
    );

    history.push({
      surcharge,
      maxItems: actual.maxItems,
      selected: sortedSelected,
    });
  }

  const bySurcharge = new Map(history.map((entry) => [entry.surcharge, entry]));

  // At surcharge 0..8, all three singletons are cheaper than (or tied with) triple.
  assert.equal(bySurcharge.get(0).maxItems, 3);
  assert.deepEqual(bySurcharge.get(0).selected, ["s1", "s2", "s3"]);
  assert.equal(bySurcharge.get(8).maxItems, 3);
  assert.deepEqual(bySurcharge.get(8).selected, ["s1", "s2", "s3"]);

  // At surcharge 9, optimal selection flips to the single group of three
  // while maxItems is still 3 (before it drops at surcharge 16).
  assert.equal(bySurcharge.get(9).maxItems, 3);
  assert.deepEqual(bySurcharge.get(9).selected, ["triple"]);
  assert.equal(bySurcharge.get(15).maxItems, 3);
  assert.deepEqual(bySurcharge.get(15).selected, ["triple"]);

  // At surcharge 16, triple no longer fits and maxItems drops to 2.
  assert.equal(bySurcharge.get(16).maxItems, 2);
  assert.deepEqual(bySurcharge.get(16).selected, ["s2", "s3"]);

  // At surcharge 26, maxItems drops to 1; at surcharge 71, nothing fits.
  assert.equal(bySurcharge.get(26).maxItems, 1);
  assert.deepEqual(bySurcharge.get(26).selected, ["s3"]);
  assert.equal(bySurcharge.get(71).maxItems, 0);
  assert.deepEqual(bySurcharge.get(71).selected, []);

  // Verify inputs were never mutated.
  assert.deepEqual({ initial, baseGroups }, snapshot);
});

test("matches exhaustive subsets across decisions.md capacities with uniform surcharges", () => {
  const cases = [
    {
      label: "900 tokens, 1M context",
      initial: { items: [], totalContext: 1_000_000 },
      base: 900,
      threshold: 25,
      surcharges: [0, 1_000, 10_000],
    },
    {
      label: "300 tokens, 200K context",
      initial: { items: [], totalContext: 200_000 },
      base: 300,
      threshold: 25,
      surcharges: [0, 500, 2_000],
    },
    {
      label: "900 tokens, 200K context",
      initial: { items: [], totalContext: 200_000 },
      base: 900,
      threshold: 25,
      surcharges: [0, 2_000, 6_000],
    },
    {
      label: "300 tokens, 32K context",
      initial: { items: [], totalContext: 32_000 },
      base: 300,
      threshold: 50,
      surcharges: [0, 500, 2_000],
    },
    {
      label: "900 tokens, 60K free context",
      initial: { items: [], freeContext: 60_000 },
      base: 900,
      threshold: 75,
      surcharges: [0, 2_000, 8_000],
    },
  ];

  for (const testCase of cases) {
    const baseGroups = [
      { id: "g1", items: [tool(testCase.base)] },
      { id: "g2", items: [tool(testCase.base), tool(testCase.base)] },
      { id: "g3", items: [skill(testCase.base)] },
      {
        id: "g4",
        items: [tool(testCase.base), tool(testCase.base), tool(testCase.base)],
      },
    ];
    for (const surcharge of testCase.surcharges) {
      const groups = applyUniformSurcharge(baseGroups, surcharge);
      const actual = calculateScoreMixedItemFit(
        testCase.initial,
        groups,
        testCase.threshold,
      );
      const expected = enumerateOptimalFit(
        testCase.initial,
        groups,
        testCase.threshold,
      );
      assert.equal(
        actual.status,
        "fit",
        `${testCase.label} surcharge=${surcharge}`,
      );
      assert.equal(
        actual.maxItems,
        expected.bestCount,
        `${testCase.label} surcharge=${surcharge}`,
      );
      assert.equal(
        actual.display,
        expected.bestDisplay,
        `${testCase.label} surcharge=${surcharge}`,
      );
      const replayed = replaySelection(
        testCase.initial,
        groups,
        actual.selectedGroupIds,
      );
      assert.equal(replayed.display, actual.display);
      assert.ok(
        displayTenths(replayed.display) <
          BigInt(Math.round(testCase.threshold * 10)),
      );
    }
  }
});

test("enforces strict half-up rounding ties when uniform surcharges hit 24.95", () => {
  // With totalContext = 1,000, multiplier = 5, 1 item:
  // rawScore = (1 + 0.5 * tokens) / 2
  // tokens = 97.70 -> rawScore = 24.925  -> display "24.9" (fits)
  // tokens = 97.75 -> rawScore = 24.9375 -> display "24.9" (fits)
  // tokens = 97.80 -> rawScore = 24.95   -> display "25"   (half-up tie, excluded)
  const initial = { items: [], totalContext: 1_000, multiplier: 5 };
  const baseGroups = [{ id: "edge", items: [tool(97.7)] }];

  const steps = [
    {
      surcharge: 0,
      exactNum: 24925n,
      exactDen: 1000n,
      display: "24.9",
      maxItems: 1,
    },
    {
      surcharge: 0.05,
      exactNum: 249375n,
      exactDen: 10000n,
      display: "24.9",
      maxItems: 1,
    },
    {
      surcharge: 0.1,
      exactNum: 2495n,
      exactDen: 100n,
      display: "25",
      maxItems: 0,
    },
  ];

  for (const step of steps) {
    const groups = applyUniformSurcharge(baseGroups, step.surcharge);
    const soloInput = {
      ...initial,
      items: groups[0].items,
    };
    const exact = exactLoadScoreRaw(soloInput);
    assert.notEqual(exact, null);
    assert.equal(
      exact.numerator * step.exactDen,
      step.exactNum * exact.denominator,
      `surcharge=${step.surcharge}`,
    );
    const soloScore = calculateLoadScore(soloInput);
    assert.equal(soloScore.display, step.display);

    const fit = calculateScoreMixedItemFit(initial, groups, 25);
    const expected = enumerateOptimalFit(initial, groups, 25);
    assert.equal(fit.status, "fit");
    assert.equal(fit.maxItems, step.maxItems);
    assert.equal(fit.maxItems, expected.bestCount);
    assert.equal(fit.display, step.maxItems === 1 ? "24.9" : "0");
  }
});

test("keeps maxItems and selection unchanged under uniform surcharges when multiplier is zero", () => {
  const initial = { items: [tool(10)], totalContext: 1_000, multiplier: 0 };
  const baseGroups = [
    { id: "triple", items: [tool(24), tool(24), tool(18)] },
    { id: "s1", items: [skill(18)] },
    { id: "s2", items: [skill(17)] },
    { id: "s3", items: [skill(15)] },
  ];

  const baseline = calculateScoreMixedItemFit(initial, baseGroups, 25);
  assert.equal(baseline.status, "fit");
  assert.equal(baseline.maxItems, 6); // 6 items -> (1 + 6) / 2 = 3.5 < 25

  for (const surcharge of [0, 10, 100, 10_000]) {
    const groups = applyUniformSurcharge(baseGroups, surcharge);
    const fit = calculateScoreMixedItemFit(initial, groups, 25);
    const expected = enumerateOptimalFit(initial, groups, 25);
    assert.equal(fit.status, "fit");
    assert.equal(fit.maxItems, expected.bestCount);
    assert.equal(fit.maxItems, baseline.maxItems);
    assert.equal(fit.display, "3.5");
    assert.deepEqual(fit.selectedGroupIds, baseline.selectedGroupIds);
  }
});

test("returns unknown across uniform surcharges when context capacity is unknown or zero", () => {
  const baseGroups = [
    { id: "triple", items: [tool(24), tool(24), tool(18)] },
    { id: "s1", items: [skill(18)] },
    { id: "s2", items: [skill(17)] },
    { id: "s3", items: [skill(15)] },
  ];
  const unknowns = [{ items: [] }, { items: [], totalContext: 0 }];

  for (const initial of unknowns) {
    for (const surcharge of [0, 9, 100]) {
      const groups = applyUniformSurcharge(baseGroups, surcharge);
      const fit = calculateScoreMixedItemFit(initial, groups, 25);
      const expected = enumerateOptimalFit(initial, groups, 25);
      assert.equal(fit.status, "unknown");
      assert.equal(expected.status, "unknown");
      assert.equal(fit.maxItems, null);
      assert.deepEqual(fit.selectedGroupIds, []);
      assert.equal(fit.display, "unknown");
    }
  }
});
