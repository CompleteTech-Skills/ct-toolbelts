import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";

const LEVEL_ORDER = ["good", "warning", "slow-down", "strong-warning"];

/**
 * Independent score derivation using exact small-integer ratios and half-up
 * rounding to tenths:
 *   score = (itemCount * capacity + 100 * multiplier * tokens) / (2 * capacity)
 */
function expectedScoreFromRatio(itemCount, tokens, capacity, multiplier = 5) {
  const numerator =
    BigInt(itemCount) * BigInt(capacity) +
    100n * BigInt(multiplier) * BigInt(tokens);
  const denominator = 2n * BigInt(capacity);
  const tenths = (20n * numerator + denominator) / (2n * denominator);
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

function expectedCrossedLevels(beforeLevel, afterLevel) {
  const start = LEVEL_ORDER.indexOf(beforeLevel);
  const end = LEVEL_ORDER.indexOf(afterLevel);
  if (start === end) return [];
  return start < end
    ? LEVEL_ORDER.slice(start + 1, end + 1)
    : LEVEL_ORDER.slice(end, start).reverse();
}

function withCapacity(input, capacity) {
  return input.freeContext === undefined
    ? { ...input, totalContext: capacity }
    : { ...input, freeContext: capacity };
}

function replaceToolTokens(input, itemIndex, visibleTokens) {
  return {
    ...input,
    items: input.items.map((item, index) =>
      index === itemIndex
        ? { ...item, tokens: visibleTokens, definitionInContext: true }
        : item,
    ),
  };
}

function checkBandEdges(scenario) {
  const {
    baseInput,
    itemIndex,
    visibleTokens,
    beforeItems,
    beforeTokens,
    afterItems,
    afterTokens,
    multiplier = 5,
    expectedDisplay,
    expectedFirstDisclosure,
    expectedItemCountDelta,
    expectedTokenDelta,
    expectedByCapacity,
  } = scenario;

  const band = calculateScoreDisplayCapacityBand(baseInput);
  assert.equal(band.status, "bounded");
  assert.equal(band.display, expectedDisplay);
  assert.ok(band.lowerCapacity > 1, "lowerCapacity - 1 must be feasible");
  assert.ok(
    band.lowerCapacity < band.upperCapacity,
    "band should span multiple capacities with identical initial display",
  );

  const probeCapacities = [
    band.lowerCapacity - 1,
    band.lowerCapacity,
    band.upperCapacity,
    band.upperCapacity + 1,
  ];

  for (const capacity of probeCapacities) {
    const beforeInput = withCapacity(baseInput, capacity);
    const beforeSnapshot = structuredClone(beforeInput);
    const afterInput = replaceToolTokens(beforeInput, itemIndex, visibleTokens);

    const directBefore = calculateLoadScore(beforeInput);
    const directAfter = calculateLoadScore(afterInput);
    const cost = calculateFirstDefinitionCost(
      beforeInput,
      itemIndex,
      visibleTokens,
    );

    assert.deepEqual(beforeInput, beforeSnapshot);
    assert.deepEqual(cost.before, directBefore);
    assert.deepEqual(cost.after, directAfter);

    const expectedBefore = expectedScoreFromRatio(
      beforeItems,
      beforeTokens,
      capacity,
      multiplier,
    );
    const expectedAfter = expectedScoreFromRatio(
      afterItems,
      afterTokens,
      capacity,
      multiplier,
    );
    const expectedCrossed = expectedCrossedLevels(
      expectedBefore.level,
      expectedAfter.level,
    );

    assert.equal(cost.before.display, expectedBefore.display);
    assert.equal(cost.before.level, expectedBefore.level);
    assert.equal(cost.after.display, expectedAfter.display);
    assert.equal(cost.after.level, expectedAfter.level);
    assert.deepEqual(cost.crossedLevels, expectedCrossed);

    assert.equal(cost.firstDisclosure, expectedFirstDisclosure);
    assert.equal(cost.itemCountDelta, expectedItemCountDelta);
    assert.equal(cost.tokenDelta, expectedTokenDelta);

    if (capacity === band.lowerCapacity || capacity === band.upperCapacity) {
      assert.equal(directBefore.display, band.display);
    } else {
      assert.notEqual(directBefore.display, band.display);
    }

    const row = expectedByCapacity[capacity];
    assert.ok(row, `missing expected check for capacity ${capacity}`);
    assert.equal(cost.before.display, row.beforeDisplay);
    assert.equal(cost.after.display, row.afterDisplay);
    assert.deepEqual(cost.crossedLevels, row.crossedLevels);
  }

  return band;
}

test("first disclosure splits good vs warning across identical initial displays", () => {
  // Base: 1 visible skill (60 tokens) + 1 hidden tool (0 tokens) at totalContext = 1000.
  // Initial display "15.5" spans [997, 1003].
  // Disclosing the hidden tool with 36 tokens produces:
  //   cap 996: 15.6 -> 25.1 (crosses warning)
  //   cap 997: 15.5 -> 25.1 (crosses warning)
  //   cap 1003: 15.5 -> 24.9 (stays good)
  //   cap 1004: 15.4 -> 24.9 (stays good)
  const band = checkBandEdges({
    baseInput: {
      items: [
        { kind: "skill", tokens: 60, loaded: true },
        { kind: "tool", tokens: 0, loaded: true, definitionInContext: false },
      ],
      totalContext: 1_000,
    },
    itemIndex: 1,
    visibleTokens: 36,
    beforeItems: 1,
    beforeTokens: 60,
    afterItems: 2,
    afterTokens: 96,
    expectedDisplay: "15.5",
    expectedFirstDisclosure: true,
    expectedItemCountDelta: 1,
    expectedTokenDelta: 36,
    expectedByCapacity: {
      996: {
        beforeDisplay: "15.6",
        afterDisplay: "25.1",
        crossedLevels: ["warning"],
      },
      997: {
        beforeDisplay: "15.5",
        afterDisplay: "25.1",
        crossedLevels: ["warning"],
      },
      1003: {
        beforeDisplay: "15.5",
        afterDisplay: "24.9",
        crossedLevels: [],
      },
      1004: {
        beforeDisplay: "15.4",
        afterDisplay: "24.9",
        crossedLevels: [],
      },
    },
  });

  assert.equal(band.lowerCapacity, 997);
  assert.equal(band.upperCapacity, 1003);
});

test("first disclosure with retained skill and custom multiplier splits slow-down boundary", () => {
  // Base: retained unloaded skill (140 tokens) + visible tool (100 tokens) + hidden tool (0 tokens),
  // freeContext = 1000, custom multiplier = 3.
  // Initial display "37" spans [999, 1001].
  // Disclosing the hidden tool with 83 tokens produces:
  //   cap 998: 37.1 -> 50 (crosses slow-down via half-up rounding)
  //   cap 999: 37 -> 50 (crosses slow-down via half-up rounding)
  //   cap 1001: 37 -> 49.9 (stays warning)
  //   cap 1002: 36.9 -> 49.9 (stays warning)
  const band = checkBandEdges({
    baseInput: {
      items: [
        { kind: "skill", tokens: 140, loaded: false, inContext: true },
        { kind: "tool", tokens: 100, loaded: true, definitionInContext: true },
        { kind: "tool", tokens: 0, loaded: true, definitionInContext: false },
      ],
      freeContext: 1_000,
      multiplier: 3,
    },
    itemIndex: 2,
    visibleTokens: 83,
    beforeItems: 2,
    beforeTokens: 240,
    afterItems: 3,
    afterTokens: 323,
    multiplier: 3,
    expectedDisplay: "37",
    expectedFirstDisclosure: true,
    expectedItemCountDelta: 1,
    expectedTokenDelta: 83,
    expectedByCapacity: {
      998: {
        beforeDisplay: "37.1",
        afterDisplay: "50",
        crossedLevels: ["slow-down"],
      },
      999: {
        beforeDisplay: "37",
        afterDisplay: "50",
        crossedLevels: ["slow-down"],
      },
      1001: {
        beforeDisplay: "37",
        afterDisplay: "49.9",
        crossedLevels: [],
      },
      1002: {
        beforeDisplay: "36.9",
        afterDisplay: "49.9",
        crossedLevels: [],
      },
    },
  });

  assert.equal(band.lowerCapacity, 999);
  assert.equal(band.upperCapacity, 1001);
});

test("first disclosure can jump across two warning boundaries at the lower edge only", () => {
  // Base: 1 visible tool (80 tokens) + 1 hidden tool (0 tokens) at totalContext = 1000.
  // Initial display "20.5" spans [998, 1002].
  // Disclosing the hidden tool with 116 tokens produces:
  //   cap 997: 20.6 -> 50.1 (jumps good -> warning -> slow-down)
  //   cap 998: 20.5 -> 50.1 (jumps good -> warning -> slow-down)
  //   cap 1002: 20.5 -> 49.9 (crosses only warning)
  //   cap 1003: 20.4 -> 49.9 (crosses only warning)
  const band = checkBandEdges({
    baseInput: {
      items: [
        { kind: "tool", tokens: 80, loaded: true, definitionInContext: true },
        { kind: "tool", tokens: 0, loaded: true, definitionInContext: false },
      ],
      totalContext: 1_000,
    },
    itemIndex: 1,
    visibleTokens: 116,
    beforeItems: 1,
    beforeTokens: 80,
    afterItems: 2,
    afterTokens: 196,
    expectedDisplay: "20.5",
    expectedFirstDisclosure: true,
    expectedItemCountDelta: 1,
    expectedTokenDelta: 116,
    expectedByCapacity: {
      997: {
        beforeDisplay: "20.6",
        afterDisplay: "50.1",
        crossedLevels: ["warning", "slow-down"],
      },
      998: {
        beforeDisplay: "20.5",
        afterDisplay: "50.1",
        crossedLevels: ["warning", "slow-down"],
      },
      1002: {
        beforeDisplay: "20.5",
        afterDisplay: "49.9",
        crossedLevels: ["warning"],
      },
      1003: {
        beforeDisplay: "20.4",
        afterDisplay: "49.9",
        crossedLevels: ["warning"],
      },
    },
  });

  assert.equal(band.lowerCapacity, 998);
  assert.equal(band.upperCapacity, 1002);
});

test("second disclosure changes only tokens and still splits outcomes across the band", () => {
  // Start with a hidden tool, perform its first disclosure (0 -> 40 tokens),
  // locate the resulting band around totalContext = 2000, then perform a second
  // disclosure on the same tool that adds only tokens (40 -> 307 tokens, +267).
  const initial = {
    items: [
      { kind: "skill", tokens: 50, loaded: false, inContext: true },
      { kind: "tool", tokens: 30, loaded: true, definitionInContext: true },
      { kind: "tool", tokens: 0, loaded: true, definitionInContext: false },
    ],
    totalContext: 2_000,
  };
  const firstStep = calculateFirstDefinitionCost(initial, 2, 40);
  assert.equal(firstStep.firstDisclosure, true);
  assert.equal(firstStep.itemCountDelta, 1);
  assert.equal(firstStep.tokenDelta, 40);
  assert.equal(firstStep.after.display, "16.5");

  const afterFirstInput = replaceToolTokens(initial, 2, 40);
  const band = checkBandEdges({
    baseInput: afterFirstInput,
    itemIndex: 2,
    visibleTokens: 307,
    beforeItems: 3,
    beforeTokens: 120,
    afterItems: 3,
    afterTokens: 387,
    expectedDisplay: "16.5",
    expectedFirstDisclosure: false,
    expectedItemCountDelta: 0,
    expectedTokenDelta: 267,
    expectedByCapacity: {
      1993: {
        beforeDisplay: "16.6",
        afterDisplay: "50",
        crossedLevels: ["warning", "slow-down"],
      },
      1994: {
        beforeDisplay: "16.5",
        afterDisplay: "50",
        crossedLevels: ["warning", "slow-down"],
      },
      2006: {
        beforeDisplay: "16.5",
        afterDisplay: "49.7",
        crossedLevels: ["warning"],
      },
      2007: {
        beforeDisplay: "16.4",
        afterDisplay: "49.7",
        crossedLevels: ["warning"],
      },
    },
  });

  assert.equal(band.lowerCapacity, 1994);
  assert.equal(band.upperCapacity, 2006);

  // Confirm the second disclosure has zero item-count score impact at both ends.
  for (const capacity of [band.lowerCapacity, band.upperCapacity]) {
    const cost = calculateFirstDefinitionCost(
      withCapacity(afterFirstInput, capacity),
      2,
      307,
    );
    assert.equal(cost.countChange.delta, 0);
    assert.equal(cost.countChange.scoreDelta, 0);
    assert.equal(cost.tokenChange.delta, 267);
    assert.ok(cost.tokenChange.scoreDelta > 0);
  }
});
