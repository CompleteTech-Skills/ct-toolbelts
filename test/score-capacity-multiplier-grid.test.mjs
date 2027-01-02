import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";
import { compareLoadScoreMultiplierDisplayIntervals } from "../packages/core/src/score-multiplier-display-intervals.ts";

const LEVELS = ["good", "warning", "slow-down", "strong-warning"];
const MULTIPLIERS = [0, 0.0001, 5, 43.3, 100];

const loadedTools = (count, tokens) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

const FIVE_EXAMPLES = [
  {
    name: "example 1: 20 x 900 at totalContext 1,000,000",
    input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
    expectedAtFive: { display: "14.5", level: "good" },
  },
  {
    name: "example 2: 20 x 300 at totalContext 200,000",
    input: { items: loadedTools(20, 300), totalContext: 200_000 },
    expectedAtFive: { display: "17.5", level: "good" },
  },
  {
    name: "example 3: 20 x 900 at totalContext 200,000",
    input: { items: loadedTools(20, 900), totalContext: 200_000 },
    expectedAtFive: { display: "32.5", level: "warning" },
  },
  {
    name: "example 4: 20 x 300 at mid-session freeContext 32,000",
    input: { items: loadedTools(20, 300), freeContext: 32_000 },
    expectedAtFive: { display: "56.9", level: "slow-down" },
  },
  {
    name: "example 5: 20 x 900 at mid-session freeContext 60,000",
    input: { items: loadedTools(20, 900), freeContext: 60_000 },
    expectedAtFive: { display: "85", level: "strong-warning" },
  },
];

function decimalToRatio(value) {
  const [mantissa, expText = "0"] = value.toString().toLowerCase().split("e");
  const [whole, frac = ""] = mantissa.split(".");
  const exp = Number(expText) - frac.length;
  const digits = BigInt(whole + frac);
  return exp >= 0
    ? { num: digits * 10n ** BigInt(exp), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exp) };
}

/**
 * Independent oracle using exact integer ratios and half-up rounding to tenths
 * before classifying the displayed score into warning levels.
 */
function expectedScoreFromIntegerRatios({
  itemCount,
  tokens,
  capacity,
  multiplier,
}) {
  if (capacity === null || capacity === 0) {
    return { tenths: null, display: "unknown", level: null };
  }
  const m = decimalToRatio(multiplier);
  const count = BigInt(itemCount);
  const tok = BigInt(tokens);
  const cap = BigInt(capacity);
  // raw = (count + (m.num / m.den) * tok / cap * 100) / 2
  const rawNum = count * m.den * cap + 100n * m.num * tok;
  const rawDen = 2n * m.den * cap;
  // Half-up round to tenths: floor(10 * raw + 1/2)
  const tenths = (20n * rawNum + rawDen) / (2n * rawDen);
  const whole = tenths / 10n;
  const fractional = tenths % 10n;
  const display = fractional === 0n ? `${whole}` : `${whole}.${fractional}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return { tenths, display, level };
}

function visibleTotals(items) {
  let itemCount = 0;
  let tokens = 0;
  for (const item of items) {
    const visible =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (visible) {
      itemCount += 1;
      tokens += item.tokens;
    }
  }
  return { itemCount, tokens };
}

function withCapacity(input, capacity) {
  return input.freeContext === undefined
    ? { ...input, totalContext: capacity, freeContext: undefined }
    : { ...input, totalContext: undefined, freeContext: capacity };
}

test("crosses display capacity bands and multiplier samples for the five examples", () => {
  for (const example of FIVE_EXAMPLES) {
    const { itemCount, tokens } = visibleTotals(example.input.items);
    const baseCapacity =
      example.input.freeContext ?? example.input.totalContext;

    const baseline = calculateLoadScore(example.input);
    assert.equal(
      baseline.display,
      example.expectedAtFive.display,
      example.name,
    );
    assert.equal(baseline.level, example.expectedAtFive.level, example.name);

    const intervalComparison = compareLoadScoreMultiplierDisplayIntervals(
      example.input,
      MULTIPLIERS,
    );
    assert.deepEqual(intervalComparison.unknownMultipliers, [], example.name);
    assert.deepEqual(
      intervalComparison.levels.map((entry) => entry.level),
      LEVELS,
      example.name,
    );

    const baselineBand = calculateScoreDisplayCapacityBand(example.input);
    assert.equal(baselineBand.status, "bounded", example.name);

    const seenBands = new Map();
    for (const multiplier of MULTIPLIERS) {
      const expectedAtBase = expectedScoreFromIntegerRatios({
        itemCount,
        tokens,
        capacity: baseCapacity,
        multiplier,
      });
      const bucket = intervalComparison.levels.find(
        (entry) => entry.level === expectedAtBase.level,
      );
      assert.ok(
        bucket?.multipliers.includes(multiplier),
        `${example.name} at m=${multiplier} expected in ${expectedAtBase.level}`,
      );

      const scoredInput = { ...example.input, multiplier };
      const band = calculateScoreDisplayCapacityBand(scoredInput);
      seenBands.set(multiplier, band);

      if (expectedAtBase.tenths === BigInt(itemCount) * 5n) {
        assert.equal(
          band.status,
          "unbounded",
          `${example.name} at m=${multiplier}`,
        );
        assert.ok(band.lowerCapacity >= 1, example.name);
        assert.equal(band.upperCapacity, null, example.name);
        const atLower = calculateLoadScore(
          withCapacity(scoredInput, band.lowerCapacity),
        );
        const expectedLower = expectedScoreFromIntegerRatios({
          itemCount,
          tokens,
          capacity: band.lowerCapacity,
          multiplier,
        });
        assert.equal(atLower.display, expectedLower.display, example.name);
        assert.equal(atLower.level, expectedLower.level, example.name);
        assert.equal(atLower.display, band.display, example.name);

        if (band.lowerCapacity > 1) {
          const belowLower = calculateLoadScore(
            withCapacity(scoredInput, band.lowerCapacity - 1),
          );
          const expectedBelow = expectedScoreFromIntegerRatios({
            itemCount,
            tokens,
            capacity: band.lowerCapacity - 1,
            multiplier,
          });
          assert.equal(belowLower.display, expectedBelow.display, example.name);
          assert.equal(belowLower.level, expectedBelow.level, example.name);
          assert.notEqual(belowLower.display, band.display, example.name);
        } else {
          const zeroCap = calculateLoadScore(withCapacity(scoredInput, 0));
          assert.equal(zeroCap.display, "unknown", example.name);
          assert.equal(zeroCap.level, null, example.name);
        }

        for (const capacity of [baseCapacity, baseCapacity * 10]) {
          const expected = expectedScoreFromIntegerRatios({
            itemCount,
            tokens,
            capacity,
            multiplier,
          });
          const actual = calculateLoadScore(
            withCapacity(scoredInput, capacity),
          );
          assert.equal(actual.display, expected.display, example.name);
          assert.equal(actual.level, expected.level, example.name);
        }
        continue;
      }

      assert.equal(
        band.status,
        "bounded",
        `${example.name} at m=${multiplier}`,
      );
      assert.ok(band.lowerCapacity >= 1, example.name);
      assert.ok(band.upperCapacity >= band.lowerCapacity, example.name);

      const edgesAndNeighbors = [
        band.lowerCapacity - 1,
        band.lowerCapacity,
        band.upperCapacity,
        band.upperCapacity + 1,
      ];
      for (const capacity of edgesAndNeighbors) {
        const expected = expectedScoreFromIntegerRatios({
          itemCount,
          tokens,
          capacity,
          multiplier,
        });
        const actual = calculateLoadScore(withCapacity(scoredInput, capacity));
        assert.equal(
          actual.display,
          expected.display,
          `${example.name} m=${multiplier} cap=${capacity} display`,
        );
        assert.equal(
          actual.level,
          expected.level,
          `${example.name} m=${multiplier} cap=${capacity} level`,
        );

        const atEdge =
          capacity === band.lowerCapacity || capacity === band.upperCapacity;
        if (atEdge) {
          assert.equal(
            actual.display,
            band.display,
            `${example.name} m=${multiplier} cap=${capacity} should match band`,
          );
        } else {
          assert.notEqual(
            actual.display,
            band.display,
            `${example.name} m=${multiplier} cap=${capacity} should leave band`,
          );
        }
      }

      // Verify crossing multiplier intervals at the band edges agrees with the oracle.
      for (const edge of [band.lowerCapacity, band.upperCapacity]) {
        const atEdgeInput = withCapacity(scoredInput, edge);
        const edgeIntervals = compareLoadScoreMultiplierDisplayIntervals(
          atEdgeInput,
          MULTIPLIERS,
        );
        assert.deepEqual(edgeIntervals.unknownMultipliers, [], example.name);
        for (const m of MULTIPLIERS) {
          const expected = expectedScoreFromIntegerRatios({
            itemCount,
            tokens,
            capacity: edge,
            multiplier: m,
          });
          const edgeBucket = edgeIntervals.levels.find(
            (entry) => entry.level === expected.level,
          );
          assert.ok(
            edgeBucket?.multipliers.includes(m),
            `${example.name} edge=${edge} m=${m} expected in ${expected.level}`,
          );
        }
      }
    }

    // Changing the multiplier invalidates the old capacity band and requires recalculation.
    for (const multiplier of MULTIPLIERS) {
      if (multiplier === 5) continue;
      const otherBand = seenBands.get(multiplier);
      assert.notDeepEqual(
        otherBand,
        baselineBand,
        `${example.name} m=${multiplier} must recalculate band`,
      );
      if (otherBand.status === "bounded") {
        // Reusing the baseline band edges under the new multiplier must not preserve the baseline display.
        const atOldLower = calculateLoadScore(
          withCapacity(
            { ...example.input, multiplier },
            baselineBand.lowerCapacity,
          ),
        );
        const atOldUpper = calculateLoadScore(
          withCapacity(
            { ...example.input, multiplier },
            baselineBand.upperCapacity,
          ),
        );
        assert.ok(
          atOldLower.display !== baselineBand.display ||
            atOldUpper.display !== baselineBand.display,
          `${example.name} baseline band should be stale at m=${multiplier}`,
        );
      }
    }
  }
});

test("checks capacity and multiplier interactions that cross warning boundaries", () => {
  // Start from example 3: 20 x 900 at totalContext 200,000, m=5 -> 32.5 (warning).
  const baseItems = loadedTools(20, 900);
  const { itemCount, tokens } = visibleTotals(baseItems);
  const baseInput = { items: baseItems, totalContext: 200_000, multiplier: 5 };
  const baseScore = calculateLoadScore(baseInput);
  assert.equal(baseScore.display, "32.5");
  assert.equal(baseScore.level, "warning");

  // Single-factor changes that each cross a warning boundary on their own.
  const lowerCap = 80_000; // 10 + 5 * 18000 / 80000 * 50 = 66.25 -> 66.3 (slow-down)
  const higherCap = 600_000; // 10 + 5 * 18000 / 600000 * 50 = 17.5 (good)
  const higherMult = 12.5; // 10 + 12.5 * 9 * 0.5 = 66.25 -> 66.3 (slow-down)
  const lowerMult = 2; // 10 + 2 * 9 * 0.5 = 19 (good)

  const matrix = [
    {
      label: "lower cap only",
      capacity: lowerCap,
      multiplier: 5,
      level: "slow-down",
    },
    {
      label: "higher cap only",
      capacity: higherCap,
      multiplier: 5,
      level: "good",
    },
    {
      label: "higher mult only",
      capacity: 200_000,
      multiplier: higherMult,
      level: "slow-down",
    },
    {
      label: "lower mult only",
      capacity: 200_000,
      multiplier: lowerMult,
      level: "good",
    },
    {
      label: "lower cap + higher mult",
      capacity: lowerCap,
      multiplier: higherMult,
      level: "strong-warning",
    },
    {
      label: "higher cap + lower mult",
      capacity: higherCap,
      multiplier: lowerMult,
      level: "good",
    },
    {
      label: "lower cap + lower mult",
      capacity: lowerCap,
      multiplier: lowerMult,
      level: "warning",
    },
    {
      label: "higher cap + higher mult",
      capacity: higherCap,
      multiplier: higherMult,
      level: "warning",
    },
  ];

  for (const row of matrix) {
    const expected = expectedScoreFromIntegerRatios({
      itemCount,
      tokens,
      capacity: row.capacity,
      multiplier: row.multiplier,
    });
    assert.equal(expected.level, row.level, row.label);
    const actual = calculateLoadScore({
      items: baseItems,
      totalContext: row.capacity,
      multiplier: row.multiplier,
    });
    assert.equal(actual.display, expected.display, row.label);
    assert.equal(actual.level, expected.level, row.label);
  }
});

test("keeps unknown capacity separate from known scores across all multipliers", () => {
  const unknownInput = { items: loadedTools(20, 900) };
  const intervals = compareLoadScoreMultiplierDisplayIntervals(
    unknownInput,
    MULTIPLIERS,
  );
  assert.deepEqual(
    intervals.levels.map(({ level, multipliers }) => [level, multipliers]),
    LEVELS.map((level) => [level, []]),
  );
  assert.deepEqual(intervals.unknownMultipliers, MULTIPLIERS);

  for (const multiplier of MULTIPLIERS) {
    const scored = calculateLoadScore({ ...unknownInput, multiplier });
    assert.equal(scored.rawScore, null);
    assert.equal(scored.display, "unknown");
    assert.equal(scored.level, null);
    assert.deepEqual(
      calculateScoreDisplayCapacityBand({ ...unknownInput, multiplier }),
      {
        status: "unknown-capacity",
        display: "unknown",
        lowerCapacity: null,
        upperCapacity: null,
      },
    );
  }

  // Zero capacity is also unscoreable and has no whole capacity band.
  for (const zeroCapInput of [
    { items: loadedTools(20, 900), totalContext: 0 },
    { items: loadedTools(20, 900), freeContext: 0 },
  ]) {
    const zeroIntervals = compareLoadScoreMultiplierDisplayIntervals(
      zeroCapInput,
      MULTIPLIERS,
    );
    assert.deepEqual(zeroIntervals.unknownMultipliers, MULTIPLIERS);
    for (const multiplier of MULTIPLIERS) {
      assert.equal(
        calculateScoreDisplayCapacityBand({ ...zeroCapInput, multiplier })
          .status,
        "no-whole-capacity",
      );
    }
  }
});

test("recalculates bands and warning levels when a hidden tool definition becomes visible", () => {
  const hiddenInput = {
    items: [
      ...loadedTools(20, 300),
      { kind: "tool", tokens: 6_000, loaded: true, definitionInContext: false },
    ],
    freeContext: 32_000,
  };
  const visibleInput = {
    items: [
      ...loadedTools(20, 300),
      { kind: "tool", tokens: 6_000, loaded: true, definitionInContext: true },
    ],
    freeContext: 32_000,
  };

  const hiddenTotals = visibleTotals(hiddenInput.items);
  const visibleTotal = visibleTotals(visibleInput.items);
  assert.equal(hiddenTotals.itemCount, 20);
  assert.equal(hiddenTotals.tokens, 6_000);
  assert.equal(visibleTotal.itemCount, 21);
  assert.equal(visibleTotal.tokens, 12_000);

  const testMultipliers = [0, 2, 5, 10];
  const hiddenIntervals = compareLoadScoreMultiplierDisplayIntervals(
    hiddenInput,
    testMultipliers,
  );
  const visibleIntervals = compareLoadScoreMultiplierDisplayIntervals(
    visibleInput,
    testMultipliers,
  );
  assert.deepEqual(hiddenIntervals.unknownMultipliers, []);
  assert.deepEqual(visibleIntervals.unknownMultipliers, []);

  // At default multiplier 5, revealing the hidden definition crosses slow-down -> strong-warning.
  assert.equal(calculateLoadScore(hiddenInput).level, "slow-down");
  assert.equal(calculateLoadScore(visibleInput).level, "strong-warning");

  for (const multiplier of testMultipliers) {
    const hiddenScore = calculateLoadScore({ ...hiddenInput, multiplier });
    const visibleScore = calculateLoadScore({ ...visibleInput, multiplier });
    const expectedHidden = expectedScoreFromIntegerRatios({
      ...hiddenTotals,
      capacity: 32_000,
      multiplier,
    });
    const expectedVisible = expectedScoreFromIntegerRatios({
      ...visibleTotal,
      capacity: 32_000,
      multiplier,
    });
    assert.equal(hiddenScore.display, expectedHidden.display);
    assert.equal(hiddenScore.level, expectedHidden.level);
    assert.equal(visibleScore.display, expectedVisible.display);
    assert.equal(visibleScore.level, expectedVisible.level);
    assert.ok(expectedVisible.tenths > expectedHidden.tenths);

    const hiddenBand = calculateScoreDisplayCapacityBand({
      ...hiddenInput,
      multiplier,
    });
    const visibleBand = calculateScoreDisplayCapacityBand({
      ...visibleInput,
      multiplier,
    });
    assert.notDeepEqual(visibleBand, hiddenBand);

    if (visibleBand.status === "bounded") {
      for (const capacity of [
        visibleBand.lowerCapacity - 1,
        visibleBand.lowerCapacity,
        visibleBand.upperCapacity,
        visibleBand.upperCapacity + 1,
      ]) {
        const expected = expectedScoreFromIntegerRatios({
          ...visibleTotal,
          capacity,
          multiplier,
        });
        const actual = calculateLoadScore(
          withCapacity({ ...visibleInput, multiplier }, capacity),
        );
        assert.equal(actual.display, expected.display);
        assert.equal(actual.level, expected.level);
      }
    }
  }
});
