import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRepeatedItemCapacities } from "../packages/core/src/score-repeated-item-capacity.ts";

const THRESHOLDS = [25, 50, 75];

function makeIntegerTools(count, totalTokens) {
  assert.ok(Number.isSafeInteger(count) && count >= 0);
  assert.ok(Number.isSafeInteger(totalTokens) && totalTokens >= 0);
  const base = Math.floor(totalTokens / count);
  const remainder = totalTokens % count;
  return Array.from({ length: count }, (_, index) => ({
    kind: "tool",
    tokens: base + (index < remainder ? 1 : 0),
    loaded: true,
  }));
}

function appendTools(input, count, tokensEach) {
  return {
    ...input,
    items: [
      ...input.items,
      ...Array.from({ length: count }, () => ({
        kind: "tool",
        tokens: tokensEach,
        loaded: true,
      })),
    ],
  };
}

function expectedTenths(itemCount, totalTokens, capacity, multiplier = 5) {
  const n = BigInt(itemCount);
  const t = BigInt(totalTokens);
  const c = BigInt(capacity);
  const m = BigInt(multiplier);
  const num = n * c + 100n * m * t;
  const den = 2n * c;
  return (20n * num + den) / (2n * den);
}

function expectedDisplayFromTenths(tenths) {
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return frac === 0n ? `${whole}` : `${whole}.${frac}`;
}

function expectedLevelFromTenths(tenths) {
  if (tenths >= 750n) return "strong-warning";
  if (tenths >= 500n) return "slow-down";
  if (tenths >= 250n) return "warning";
  return "good";
}

function independentCapacities({
  itemCount,
  totalTokens,
  capacity,
  multiplier = 5,
  tokensEach,
}) {
  const baselineTenths = expectedTenths(
    itemCount,
    totalTokens,
    capacity,
    multiplier,
  );
  return THRESHOLDS.map((threshold) => {
    const thresholdTenths = BigInt(threshold) * 10n;
    if (baselineTenths >= thresholdTenths) {
      return { threshold, status: "impossible", additionalItems: null };
    }
    let count = 0;
    while (
      expectedTenths(
        itemCount + count + 1,
        totalTokens + (count + 1) * tokensEach,
        capacity,
        multiplier,
      ) < thresholdTenths
    ) {
      count += 1;
    }
    return { threshold, status: "possible", additionalItems: count };
  });
}

function minTokensToReachThreshold(itemCount, capacity, threshold, m = 5) {
  const numerator =
    (20n * BigInt(threshold) - 1n - 10n * BigInt(itemCount)) * BigInt(capacity);
  const denominator = 1000n * BigInt(m);
  return Number((numerator + denominator - 1n) / denominator);
}

const EXAMPLE_PAIRS = [
  {
    name: "example 1 (1M total context, centre 14.5)",
    count: 20,
    capacity: 1_000_000,
    context: { totalContext: 1_000_000 },
    centreTokens: 18_000,
    lowTokens: 17_800,
    highTokens: 18_199,
    expectedDisplay: "14.5",
    expectedCentreRaw: 14.5,
  },
  {
    name: "example 2 (200K total context, centre 17.5)",
    count: 20,
    capacity: 200_000,
    context: { totalContext: 200_000 },
    centreTokens: 6_000,
    lowTokens: 5_960,
    highTokens: 6_039,
    expectedDisplay: "17.5",
    expectedCentreRaw: 17.5,
  },
  {
    name: "example 3 (200K total context, centre 32.5)",
    count: 20,
    capacity: 200_000,
    context: { totalContext: 200_000 },
    centreTokens: 18_000,
    lowTokens: 17_960,
    highTokens: 18_039,
    expectedDisplay: "32.5",
    expectedCentreRaw: 32.5,
  },
  {
    name: "example 4 (32K free context overriding 200K total, 56.9)",
    count: 20,
    capacity: 32_000,
    context: { freeContext: 32_000, totalContext: 200_000 },
    centreTokens: 6_000,
    lowTokens: 5_997,
    highTokens: 6_009,
    expectedDisplay: "56.9",
    expectedCentreRaw: 56.875,
  },
  {
    name: "example 5 (60K free context overriding 200K total, centre 85)",
    count: 20,
    capacity: 60_000,
    context: { freeContext: 60_000, totalContext: 200_000 },
    centreTokens: 18_000,
    lowTokens: 17_988,
    highTokens: 18_011,
    expectedDisplay: "85",
    expectedCentreRaw: 85,
  },
];

function verifyMemberAgainstReference({
  label,
  input,
  itemCount,
  totalTokens,
  capacity,
  multiplier = 5,
  tokensEach,
}) {
  const actual = calculateRepeatedItemCapacities(input, tokensEach);
  const expected = independentCapacities({
    itemCount,
    totalTokens,
    capacity,
    multiplier,
    tokensEach,
  });
  assert.deepEqual(actual, expected, `${label}: capacities mismatch`);

  for (const row of actual) {
    if (row.status === "impossible") {
      assert.equal(row.additionalItems, null, `${label} @ ${row.threshold}`);
      continue;
    }
    assert.equal(row.status, "possible", `${label} @ ${row.threshold}`);

    const lastFitInput = appendTools(input, row.additionalItems, tokensEach);
    const lastFitScore = calculateLoadScore(lastFitInput);
    const lastFitTenths = expectedTenths(
      itemCount + row.additionalItems,
      totalTokens + row.additionalItems * tokensEach,
      capacity,
      multiplier,
    );
    assert.equal(
      lastFitScore.display,
      expectedDisplayFromTenths(lastFitTenths),
      `${label} @ ${row.threshold}: last fit display`,
    );
    assert.equal(
      lastFitScore.level,
      expectedLevelFromTenths(lastFitTenths),
      `${label} @ ${row.threshold}: last fit level`,
    );
    assert.ok(
      lastFitTenths < BigInt(row.threshold) * 10n,
      `${label} @ ${row.threshold}: last fit must be strictly below boundary`,
    );

    const firstMissInput = appendTools(
      input,
      row.additionalItems + 1,
      tokensEach,
    );
    const firstMissScore = calculateLoadScore(firstMissInput);
    const firstMissTenths = expectedTenths(
      itemCount + row.additionalItems + 1,
      totalTokens + (row.additionalItems + 1) * tokensEach,
      capacity,
      multiplier,
    );
    assert.equal(
      firstMissScore.display,
      expectedDisplayFromTenths(firstMissTenths),
      `${label} @ ${row.threshold}: first miss display`,
    );
    assert.equal(
      firstMissScore.level,
      expectedLevelFromTenths(firstMissTenths),
      `${label} @ ${row.threshold}: first miss level`,
    );
    assert.ok(
      firstMissTenths >= BigInt(row.threshold) * 10n,
      `${label} @ ${row.threshold}: first miss must reach or exceed boundary`,
    );
  }
  return actual;
}

test("all five documented examples pair opposite ends of the same displayed rounding interval", () => {
  for (const example of EXAMPLE_PAIRS) {
    const centreInput = {
      items: makeIntegerTools(example.count, example.centreTokens),
      ...example.context,
    };
    const lowInput = {
      items: makeIntegerTools(example.count, example.lowTokens),
      ...example.context,
    };
    const highInput = {
      items: makeIntegerTools(example.count, example.highTokens),
      ...example.context,
    };
    const belowInput = {
      items: makeIntegerTools(example.count, example.lowTokens - 1),
      ...example.context,
    };
    const aboveInput = {
      items: makeIntegerTools(example.count, example.highTokens + 1),
      ...example.context,
    };

    const centreScore = calculateLoadScore(centreInput);
    const lowScore = calculateLoadScore(lowInput);
    const highScore = calculateLoadScore(highInput);
    const belowScore = calculateLoadScore(belowInput);
    const aboveScore = calculateLoadScore(aboveInput);

    assert.equal(centreScore.contextCapacity, example.capacity, example.name);
    assert.equal(centreScore.rawScore, example.expectedCentreRaw, example.name);
    assert.equal(centreScore.display, example.expectedDisplay, example.name);

    assert.equal(lowScore.contextCapacity, example.capacity, example.name);
    assert.equal(highScore.contextCapacity, example.capacity, example.name);
    assert.equal(lowScore.display, example.expectedDisplay, example.name);
    assert.equal(highScore.display, example.expectedDisplay, example.name);
    assert.equal(lowScore.level, highScore.level, example.name);
    assert.ok(lowScore.rawScore < centreScore.rawScore, example.name);
    assert.ok(centreScore.rawScore < highScore.rawScore, example.name);

    // One integer token outside either end leaves the displayed interval.
    assert.notEqual(belowScore.display, example.expectedDisplay, example.name);
    assert.notEqual(aboveScore.display, example.expectedDisplay, example.name);

    // Verify independent reference capacities for the base 300-token addition too.
    verifyMemberAgainstReference({
      label: `${example.name} low (+300)`,
      input: lowInput,
      itemCount: example.count,
      totalTokens: example.lowTokens,
      capacity: example.capacity,
      tokensEach: 300,
    });
    verifyMemberAgainstReference({
      label: `${example.name} high (+300)`,
      input: highInput,
      itemCount: example.count,
      totalTokens: example.highTokens,
      capacity: example.capacity,
      tokensEach: 300,
    });
  }
});

test("one more identical integer-token tool reaches 25, 50, or 75 in only the high-edge member", () => {
  for (const example of EXAMPLE_PAIRS) {
    const baseDisplay = Number(example.expectedDisplay);
    const lowInput = {
      items: makeIntegerTools(example.count, example.lowTokens),
      ...example.context,
    };
    const highInput = {
      items: makeIntegerTools(example.count, example.highTokens),
      ...example.context,
    };

    const reachable = THRESHOLDS.filter((t) => baseDisplay < t);
    if (reachable.length === 0) {
      // Example 5 (display "85") is already at or above all three thresholds.
      const lowCap = calculateRepeatedItemCapacities(lowInput, 300);
      const highCap = calculateRepeatedItemCapacities(highInput, 300);
      assert.deepEqual(lowCap, highCap, example.name);
      assert.ok(
        lowCap.every(
          (row) => row.status === "impossible" && row.additionalItems === null,
        ),
        example.name,
      );
      continue;
    }

    for (const threshold of reachable) {
      const tokensEach =
        minTokensToReachThreshold(
          example.count + 1,
          example.capacity,
          threshold,
        ) - example.highTokens;
      assert.ok(
        Number.isSafeInteger(tokensEach) && tokensEach > 0,
        `${example.name} @ ${threshold}: tokensEach must be positive integer`,
      );

      const lowCaps = verifyMemberAgainstReference({
        label: `${example.name} low @ ${threshold} (+${tokensEach})`,
        input: lowInput,
        itemCount: example.count,
        totalTokens: example.lowTokens,
        capacity: example.capacity,
        tokensEach,
      });
      const highCaps = verifyMemberAgainstReference({
        label: `${example.name} high @ ${threshold} (+${tokensEach})`,
        input: highInput,
        itemCount: example.count,
        totalTokens: example.highTokens,
        capacity: example.capacity,
        tokensEach,
      });

      const lowRow = lowCaps.find((row) => row.threshold === threshold);
      const highRow = highCaps.find((row) => row.threshold === threshold);
      assert.equal(lowRow.status, "possible");
      assert.equal(highRow.status, "possible");
      assert.equal(
        lowRow.additionalItems,
        1,
        `${example.name} @ ${threshold}: low edge must fit 1 more tool`,
      );
      assert.equal(
        highRow.additionalItems,
        0,
        `${example.name} @ ${threshold}: high edge must fit 0 more tools`,
      );

      const lowAfterOne = calculateLoadScore(
        appendTools(lowInput, 1, tokensEach),
      );
      const highAfterOne = calculateLoadScore(
        appendTools(highInput, 1, tokensEach),
      );
      assert.ok(Number(lowAfterOne.display) < threshold);
      assert.equal(Number(highAfterOne.display), threshold);
    }
  }
});

test("zero multiplier eliminates rounding-edge divergence across paired loads", () => {
  const example = EXAMPLE_PAIRS[0];
  const lowInput = {
    items: makeIntegerTools(example.count, example.lowTokens),
    ...example.context,
    multiplier: 0,
  };
  const highInput = {
    items: makeIntegerTools(example.count, example.highTokens),
    ...example.context,
    multiplier: 0,
  };

  assert.equal(calculateLoadScore(lowInput).rawScore, 10);
  assert.equal(calculateLoadScore(highInput).rawScore, 10);
  assert.equal(calculateLoadScore(lowInput).display, "10");
  assert.equal(calculateLoadScore(highInput).display, "10");

  const tokensEach = 39_601;
  const lowCaps = verifyMemberAgainstReference({
    label: "zero multiplier low",
    input: lowInput,
    itemCount: example.count,
    totalTokens: example.lowTokens,
    capacity: example.capacity,
    multiplier: 0,
    tokensEach,
  });
  const highCaps = verifyMemberAgainstReference({
    label: "zero multiplier high",
    input: highInput,
    itemCount: example.count,
    totalTokens: example.highTokens,
    capacity: example.capacity,
    multiplier: 0,
    tokensEach,
  });
  assert.deepEqual(lowCaps, highCaps);
  assert.deepEqual(lowCaps, [
    { threshold: 25, status: "possible", additionalItems: 29 },
    { threshold: 50, status: "possible", additionalItems: 79 },
    { threshold: 75, status: "possible", additionalItems: 129 },
  ]);
});

test("unknown capacity control stays distinct from zero remaining additions", () => {
  const unknownLow = { items: makeIntegerTools(20, 17_800) };
  const unknownHigh = { items: makeIntegerTools(20, 18_199) };

  assert.equal(calculateLoadScore(unknownLow).display, "unknown");
  assert.equal(calculateLoadScore(unknownHigh).display, "unknown");
  assert.equal(calculateLoadScore(unknownLow).level, null);
  assert.equal(calculateLoadScore(unknownHigh).level, null);

  assert.deepEqual(calculateRepeatedItemCapacities(unknownLow, 39_601), [
    { threshold: 25, status: "unknown", additionalItems: null },
    { threshold: 50, status: "unknown", additionalItems: null },
    { threshold: 75, status: "unknown", additionalItems: null },
  ]);
  assert.deepEqual(calculateRepeatedItemCapacities(unknownHigh, 39_601), [
    { threshold: 25, status: "unknown", additionalItems: null },
    { threshold: 50, status: "unknown", additionalItems: null },
    { threshold: 75, status: "unknown", additionalItems: null },
  ]);

  // Free space of 0 takes precedence over totalContext and also yields unknown.
  const fullFreeSpace = {
    items: makeIntegerTools(20, 18_000),
    totalContext: 1_000_000,
    freeContext: 0,
  };
  assert.equal(calculateLoadScore(fullFreeSpace).display, "unknown");
  assert.deepEqual(calculateRepeatedItemCapacities(fullFreeSpace, 300), [
    { threshold: 25, status: "unknown", additionalItems: null },
    { threshold: 50, status: "unknown", additionalItems: null },
    { threshold: 75, status: "unknown", additionalItems: null },
  ]);

  // Count alone still marks reached levels as impossible when capacity is unknown.
  const countOnlyReached = { items: makeIntegerTools(60, 0) };
  assert.deepEqual(calculateRepeatedItemCapacities(countOnlyReached, 0), [
    { threshold: 25, status: "impossible", additionalItems: null },
    { threshold: 50, status: "unknown", additionalItems: null },
    { threshold: 75, status: "unknown", additionalItems: null },
  ]);
});
