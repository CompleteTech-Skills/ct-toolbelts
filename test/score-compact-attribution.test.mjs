import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";

function loadedTools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

function compactResident(count, totalTokens, context) {
  return {
    items: [],
    residentCount: count,
    residentTokens: totalTokens,
    ...context,
  };
}

// The five settled examples from the load-score spec:
// 14.5, 17.5, 32.5, 56.875 (display "56.9"), and 85 (60K free-space case).
const EXAMPLES = [
  {
    name: "example 1 (14.5, 1M total)",
    expanded: { items: loadedTools(20, 900), totalContext: 1_000_000 },
    compact: compactResident(20, 18_000, { totalContext: 1_000_000 }),
    rawScore: 14.5,
    display: "14.5",
    level: "good",
  },
  {
    name: "example 2 (17.5, 200K total)",
    expanded: { items: loadedTools(20, 300), totalContext: 200_000 },
    compact: compactResident(20, 6_000, { totalContext: 200_000 }),
    rawScore: 17.5,
    display: "17.5",
    level: "good",
  },
  {
    name: "example 3 (32.5, 200K total)",
    expanded: { items: loadedTools(20, 900), totalContext: 200_000 },
    compact: compactResident(20, 18_000, { totalContext: 200_000 }),
    rawScore: 32.5,
    display: "32.5",
    level: "warning",
  },
  {
    name: "example 4 (56.875 / 56.9, 32K free)",
    expanded: { items: loadedTools(20, 300), freeContext: 32_000 },
    compact: compactResident(20, 6_000, { freeContext: 26_000 }),
    rawScore: 56.875,
    display: "56.9",
    level: "slow-down",
  },
  {
    name: "example 5 (85, 60K free)",
    expanded: { items: loadedTools(20, 900), freeContext: 60_000 },
    compact: compactResident(20, 18_000, { freeContext: 42_000 }),
    rawScore: 85,
    display: "85",
    level: "strong-warning",
  },
];

const EXPECTED_ORDER = [
  "item-count",
  "occupied-tokens",
  "available-capacity",
  "multiplier",
];

test("all five settled examples match compact vs expanded in both directions", async (t) => {
  const zeroTotal = { items: [], totalContext: 200_000 };
  for (const example of EXAMPLES) {
    await t.test(`${example.name} unchanged`, () => {
      const compactResult = explainLoadScoreChange(
        example.compact,
        example.compact,
      );
      const expandedResult = explainLoadScoreChange(
        example.expanded,
        example.expanded,
      );
      assert.deepEqual(compactResult, expandedResult);
      assert.equal(compactResult.before.rawScore, example.rawScore);
      assert.equal(compactResult.before.display, example.display);
      assert.equal(compactResult.before.level, example.level);
      assert.deepEqual(
        compactResult.components.map((c) => c.name),
        EXPECTED_ORDER,
      );
      assert.ok(compactResult.components.every((c) => c.delta === 0));
      assert.deepEqual(compactResult.crossedLevels, []);
    });

    await t.test(`${example.name} forward from empty`, () => {
      const compactResult = explainLoadScoreChange(zeroTotal, example.compact);
      const expandedResult = explainLoadScoreChange(
        zeroTotal,
        example.expanded,
      );
      assert.deepEqual(compactResult, expandedResult);
      assert.equal(compactResult.after.rawScore, example.rawScore);
      assert.equal(compactResult.after.display, example.display);
      assert.equal(compactResult.components[3].toScore, example.rawScore);
    });

    await t.test(`${example.name} reverse to empty`, () => {
      const compactResult = explainLoadScoreChange(example.compact, zeroTotal);
      const expandedResult = explainLoadScoreChange(
        example.expanded,
        zeroTotal,
      );
      assert.deepEqual(compactResult, expandedResult);
      assert.equal(compactResult.before.rawScore, example.rawScore);
      assert.equal(compactResult.before.display, example.display);
      assert.equal(compactResult.components[3].toScore, 0);
    });
  }
});

test("compares compact and expanded inputs for all ordered pairs in both directions", () => {
  for (let i = 0; i < EXAMPLES.length; i++) {
    for (let j = 0; j < EXAMPLES.length; j++) {
      const compactResult = explainLoadScoreChange(
        EXAMPLES[i].compact,
        EXAMPLES[j].compact,
      );
      const expandedResult = explainLoadScoreChange(
        EXAMPLES[i].expanded,
        EXAMPLES[j].expanded,
      );
      assert.deepEqual(
        compactResult,
        expandedResult,
        `${EXAMPLES[i].name} -> ${EXAMPLES[j].name}`,
      );
      assert.deepEqual(
        compactResult.components.map((c) => c.name),
        EXPECTED_ORDER,
      );
    }
  }
});

test("preserves documented order of effects across count, tokens, capacity, and multiplier", () => {
  const before = compactResident(10, 4_000, {
    totalContext: 100_000,
    multiplier: 5,
  });
  const after = compactResident(20, 12_000, {
    totalContext: 200_000,
    multiplier: 3,
  });

  const compactResult = explainLoadScoreChange(before, after);
  const expandedResult = explainLoadScoreChange(
    {
      items: loadedTools(10, 400),
      totalContext: 100_000,
      multiplier: 5,
    },
    {
      items: loadedTools(20, 600),
      totalContext: 200_000,
      multiplier: 3,
    },
  );
  assert.deepEqual(compactResult, expandedResult);
  assert.deepEqual(
    compactResult.components.map((c) => c.name),
    EXPECTED_ORDER,
  );
  // Before: (10 + 5 * 4) / 2 = 15
  // After item-count (20, 4000, 100000, 5): (20 + 5 * 4) / 2 = 20 (+5)
  // After occupied-tokens (20, 12000, 100000, 5): (20 + 5 * 12) / 2 = 40 (+20)
  // After available-capacity (20, 12000, 200000, 5): (20 + 5 * 6) / 2 = 25 (-15)
  // After multiplier (20, 12000, 200000, 3): (20 + 3 * 6) / 2 = 19 (-6)
  assert.deepEqual(
    compactResult.components.map((c) => c.delta),
    [5, 20, -15, -6],
  );
  assert.equal(compactResult.components[0].fromScore, 15);
  assert.equal(compactResult.components[3].toScore, 19);
});

test("preserves separate zero-count adjustment when count drops to zero while tokens remain", () => {
  const before = compactResident(2, 1_000, { totalContext: 10_000 });
  const after = { items: [], totalContext: 10_000 };

  const compactResult = explainLoadScoreChange(before, after);
  const expandedResult = explainLoadScoreChange(
    { items: loadedTools(2, 500), totalContext: 10_000 },
    after,
  );
  assert.deepEqual(compactResult, expandedResult);
  // Before: (2 + 5 * 10) / 2 = 26
  // After item-count (0, 1000, 10000, 5): (0 + 5 * 10) / 2 = 25 (-1)
  // After occupied-tokens (0, 0, 10000, 5): 0 (-25)
  assert.deepEqual(
    compactResult.components.map((c) => c.delta),
    [-1, -25, 0, 0],
  );
  assert.equal(compactResult.components[0].fromScore, 26);
  assert.equal(compactResult.components[0].toScore, 25);
  assert.equal(compactResult.components[1].toScore, 0);
});

test("handles a valid aggregate residentCount above the JS array length limit", () => {
  const aboveMaxArrayLength = 2 ** 32; // 4_294_967_296 > 2**32 - 1
  const before = { items: [], totalContext: 1_000_000 };
  const after = compactResident(aboveMaxArrayLength, 10_000, {
    totalContext: 1_000_000,
  });

  const expectedAfter = calculateLoadScore(after);
  assert.equal(expectedAfter.itemCount, aboveMaxArrayLength);
  assert.equal(expectedAfter.tokensUsed, 10_000);

  const result = explainLoadScoreChange(before, after);
  assert.equal(result.before.rawScore, 0);
  assert.equal(result.after.rawScore, expectedAfter.rawScore);
  assert.deepEqual(
    result.components.map((c) => c.name),
    EXPECTED_ORDER,
  );
  assert.equal(result.components[0].fromScore, 0);
  assert.equal(result.components[0].toScore, aboveMaxArrayLength / 2);
  assert.equal(result.components[0].delta, aboveMaxArrayLength / 2);
  assert.equal(result.components[1].fromScore, aboveMaxArrayLength / 2);
  assert.equal(result.components[1].toScore, expectedAfter.rawScore);
  assert.equal(result.components[2].delta, 0);
  assert.equal(result.components[3].delta, 0);
  assert.deepEqual(result.crossedLevels, [
    "warning",
    "slow-down",
    "strong-warning",
  ]);
});

test("handles reverse transition from a residentCount above the JS array length limit", () => {
  const aboveMaxArrayLength = 2 ** 32 + 17;
  const before = compactResident(aboveMaxArrayLength, 10_000, {
    totalContext: 1_000_000,
  });
  const after = { items: [], totalContext: 1_000_000 };

  const result = explainLoadScoreChange(before, after);
  const expectedBefore = calculateLoadScore(before);
  assert.equal(result.before.rawScore, expectedBefore.rawScore);
  assert.equal(result.after.rawScore, 0);
  // In the item-count stage, count drops to 0 while 10_000 tokens remain (needs countAdjustment = -1).
  assert.equal(result.components[0].toScore, 2.5);
  assert.equal(result.components[0].delta, 2.5 - expectedBefore.rawScore);
  assert.equal(result.components[1].toScore, 0);
  assert.equal(result.components[1].delta, -2.5);
  assert.equal(result.components[2].delta, 0);
  assert.equal(result.components[3].delta, 0);
  assert.deepEqual(result.crossedLevels, ["slow-down", "warning", "good"]);
});

test("handles unknown capacity on either or both endpoints", () => {
  const known = compactResident(20, 900, { totalContext: 200_000 });
  const unknown = compactResident(20, 900, {});
  const zeroFree = compactResident(0, 0, { freeContext: 0 });

  for (const [before, after] of [
    [known, unknown],
    [unknown, known],
    [unknown, unknown],
    [known, zeroFree],
  ]) {
    const result = explainLoadScoreChange(before, after);
    assert.deepEqual(
      result.components.map((c) => c.name),
      EXPECTED_ORDER,
    );
    assert.ok(result.components.every((c) => c.delta === null));
    assert.ok(result.components.every((c) => c.fromScore === null));
    assert.ok(result.components.every((c) => c.toScore === null));
    assert.deepEqual(result.crossedLevels, []);
  }
});

test("reports unchanged endpoints and half-up level crossings in both directions", () => {
  // Exact half-up rounding cases:
  // rawScore = 24.95 -> displays as "25" (warning)
  // rawScore = 49.95 -> displays as "50" (slow-down)
  // rawScore = 74.95 -> displays as "75" (strong-warning)
  // Formula: (count + 5 * tokens / 10_000 * 100) / 2 = (count + 0.05 * tokens) / 2
  // To get 24.95: count = 1, 0.05 * tokens = 48.9 -> tokens = 978
  // Check: (1 + 5 * 978 / 10_000 * 100) / 2 = (1 + 48.9) / 2 = 24.95 -> "25"
  // To get 24.9: count = 1, tokens = 976 -> (1 + 48.8) / 2 = 24.9 -> "24.9" (good)
  const belowWarning = compactResident(1, 976, { totalContext: 10_000 });
  const atWarningHalfUp = compactResident(1, 978, { totalContext: 10_000 });
  const atSlowDownHalfUp = compactResident(1, 1_978, { totalContext: 10_000 });
  const atStrongHalfUp = compactResident(1, 2_978, { totalContext: 10_000 });

  assert.equal(calculateLoadScore(belowWarning).display, "24.9");
  assert.equal(calculateLoadScore(belowWarning).level, "good");
  assert.equal(calculateLoadScore(atWarningHalfUp).display, "25");
  assert.equal(calculateLoadScore(atWarningHalfUp).level, "warning");
  assert.equal(calculateLoadScore(atSlowDownHalfUp).display, "50");
  assert.equal(calculateLoadScore(atSlowDownHalfUp).level, "slow-down");
  assert.equal(calculateLoadScore(atStrongHalfUp).display, "75");
  assert.equal(calculateLoadScore(atStrongHalfUp).level, "strong-warning");

  // Unchanged half-up endpoint has zero deltas and no crossings.
  const same = explainLoadScoreChange(atWarningHalfUp, atWarningHalfUp);
  assert.ok(same.components.every((c) => c.delta === 0));
  assert.deepEqual(same.crossedLevels, []);

  // Upward crossing across half-up threshold.
  const up = explainLoadScoreChange(belowWarning, atWarningHalfUp);
  assert.deepEqual(up.crossedLevels, ["warning"]);
  assert.deepEqual(
    up.components.map((c) => c.name),
    EXPECTED_ORDER,
  );

  // Full upward crossing from good to strong-warning via half-up display values.
  const upAll = explainLoadScoreChange(belowWarning, atStrongHalfUp);
  assert.deepEqual(upAll.crossedLevels, [
    "warning",
    "slow-down",
    "strong-warning",
  ]);

  // Full downward crossing back to good.
  const downAll = explainLoadScoreChange(atStrongHalfUp, belowWarning);
  assert.deepEqual(downAll.crossedLevels, ["slow-down", "warning", "good"]);
});

test("rejects invalid compact resident inputs without side effects", () => {
  assert.throws(
    () =>
      explainLoadScoreChange(
        { items: [], residentCount: 1, totalContext: 1_000 },
        { items: [], totalContext: 1_000 },
      ),
    RangeError,
  );
  assert.throws(
    () =>
      explainLoadScoreChange(
        {
          items: [],
          residentCount: 0,
          residentTokens: 100,
          totalContext: 1_000,
        },
        { items: [], totalContext: 1_000 },
      ),
    RangeError,
  );
});
