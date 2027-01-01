import test from "node:test";
import assert from "node:assert/strict";
import { compareLoadScoreMultiplierBreakEven } from "../packages/core/src/score-multiplier-break-even.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function decimalFraction(value) {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function compareFractions(a, b) {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

function independentScore(itemCount, tokensUsed, capacity, multiplier) {
  const factor = decimalFraction(multiplier);
  const count = BigInt(itemCount);
  const tokens = BigInt(tokensUsed);
  const cap = BigInt(capacity);
  const num = count * factor.den * cap + 100n * factor.num * tokens;
  const den = 2n * factor.den * cap;
  const tenths = (20n * num + den) / (2n * den);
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
  return {
    raw: { num, den },
    display,
    level,
  };
}

function independentBreakEven(aSpec, bSpec, multipliers) {
  const sorted = [...multipliers].sort((x, y) => x - y);
  const comparisons = sorted.map((multiplier) => {
    const a = independentScore(
      aSpec.itemCount,
      aSpec.tokensUsed,
      aSpec.capacity,
      multiplier,
    );
    const b = independentScore(
      bSpec.itemCount,
      bSpec.tokensUsed,
      bSpec.capacity,
      multiplier,
    );
    const order = compareFractions(a.raw, b.raw);
    return {
      multiplier,
      aDisplay: a.display,
      aLevel: a.level,
      bDisplay: b.display,
      bLevel: b.level,
      relation: order === 0 ? "equal" : order < 0 ? "a-cheaper" : "b-cheaper",
      sameDisplay: a.display === b.display,
      rawEqual: order === 0,
    };
  });
  const matching = comparisons
    .filter((entry) => entry.sameDisplay)
    .map((entry) => entry.multiplier);
  return {
    comparisons,
    firstMatchingMultiplier: matching[0] ?? null,
    lastMatchingMultiplier: matching.at(-1) ?? null,
  };
}

function summarizeComparison(result) {
  return {
    comparisons: result.comparisons.map((entry) => ({
      multiplier: entry.multiplier,
      aDisplay: entry.aScore.display,
      aLevel: entry.aScore.level,
      bDisplay: entry.bScore.display,
      bLevel: entry.bScore.level,
      relation: entry.relation,
      sameDisplay: entry.sameDisplay,
      rawEqual: entry.rawEqual,
    })),
    firstMatchingMultiplier: result.firstMatchingMultiplier,
    lastMatchingMultiplier: result.lastMatchingMultiplier,
  };
}

const tools = (count, tokens, extra = {}) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));

test("compacting unchanged residents preserves crossover comparisons across explicit, omitted, and split forms", () => {
  const freeContext = 8_000;
  const residentA = {
    kind: "tool",
    tokens: 1_200,
    loaded: true,
    resident: true,
  };
  const residentB = {
    kind: "skill",
    tokens: 800,
    loaded: true,
    resident: true,
  };

  // Capacity = 8,000 free + 2,000 resident = 10,000.
  // A adds 3 small items (0 tokens total -> 5 items, 2,000 tokens).
  // B adds 1 large item (100 tokens -> 3 items, 2,100 tokens).
  // Break-even: (5 + 20m)/2 = (3 + 21m)/2 => m = 2.
  const proposedMoreSmall = tools(3, 0);
  const proposedFewerLarge = tools(1, 100);
  const multipliers = [0, 1.98, 1.99, 2, 2.01, 2.05, 2.1, 3];

  const expected = independentBreakEven(
    { itemCount: 5, tokensUsed: 2_000, capacity: 10_000 },
    { itemCount: 3, tokensUsed: 2_100, capacity: 10_000 },
    multipliers,
  );
  assert.deepEqual(
    expected.comparisons.map(({ multiplier, relation, sameDisplay }) => [
      multiplier,
      relation,
      sameDisplay,
    ]),
    [
      [0, "b-cheaper", false],
      [1.98, "b-cheaper", true],
      [1.99, "b-cheaper", true],
      [2, "equal", true],
      [2.01, "a-cheaper", true],
      [2.05, "a-cheaper", true],
      [2.1, "a-cheaper", false],
      [3, "a-cheaper", false],
    ],
  );
  assert.equal(expected.firstMatchingMultiplier, 1.98);
  assert.equal(expected.lastMatchingMultiplier, 2.05);

  const explicitResult = compareLoadScoreMultiplierBreakEven(
    { freeContext, items: [residentA, residentB, ...proposedMoreSmall] },
    { freeContext, items: [residentA, residentB, ...proposedFewerLarge] },
    multipliers,
  );
  const omittedResult = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 2,
      residentTokens: 2_000,
      items: proposedMoreSmall,
    },
    {
      freeContext,
      residentCount: 2,
      residentTokens: 2_000,
      items: proposedFewerLarge,
    },
    multipliers,
  );
  const splitResult = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 1,
      residentTokens: 800,
      items: [residentA, ...proposedMoreSmall],
    },
    {
      freeContext,
      residentCount: 1,
      residentTokens: 800,
      items: [residentA, ...proposedFewerLarge],
    },
    multipliers,
  );

  assert.deepEqual(summarizeComparison(explicitResult), expected);
  assert.deepEqual(omittedResult, explicitResult);
  assert.deepEqual(splitResult, explicitResult);
});

test("growing residents stay explicit while unchanged residents are compacted", () => {
  const freeContext = 9_000;
  const unchangedA = {
    kind: "tool",
    tokens: 350,
    loaded: true,
    resident: true,
  };
  const unchangedB = {
    kind: "skill",
    tokens: 250,
    loaded: true,
    resident: true,
  };
  // Measured at 400 tokens, now occupies 700 tokens.
  const growingResident = {
    kind: "tool",
    tokens: 700,
    loaded: true,
    resident: true,
    residentTokens: 400,
  };
  // Measured capacity = 9,000 + 350 + 250 + 400 = 10,000.
  // Resident current usage = 350 + 250 + 700 = 1,300 (3 items).
  // A adds 4 small items of 50 tokens -> 7 items, 1,500 tokens.
  // B adds 1 large item of 400 tokens -> 4 items, 1,700 tokens.
  // Break-even: (7 + 15m)/2 = (4 + 17m)/2 => m = 1.5.
  const proposedMoreSmall = tools(4, 50);
  const proposedFewerLarge = tools(1, 400);
  const multipliers = [0, 1.4, 1.48, 1.5, 1.52, 1.6, 5];

  const expected = independentBreakEven(
    { itemCount: 7, tokensUsed: 1_500, capacity: 10_000 },
    { itemCount: 4, tokensUsed: 1_700, capacity: 10_000 },
    multipliers,
  );
  assert.equal(
    expected.comparisons.find((c) => c.multiplier === 1.5).relation,
    "equal",
  );
  assert.equal(
    expected.comparisons.find((c) => c.multiplier === 1.4).relation,
    "b-cheaper",
  );
  assert.equal(
    expected.comparisons.find((c) => c.multiplier === 1.6).relation,
    "a-cheaper",
  );

  const explicitResult = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      items: [unchangedA, unchangedB, growingResident, ...proposedMoreSmall],
    },
    {
      freeContext,
      items: [unchangedA, unchangedB, growingResident, ...proposedFewerLarge],
    },
    multipliers,
  );
  const omittedUnchangedResult = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 2,
      residentTokens: 600,
      items: [growingResident, ...proposedMoreSmall],
    },
    {
      freeContext,
      residentCount: 2,
      residentTokens: 600,
      items: [growingResident, ...proposedFewerLarge],
    },
    multipliers,
  );
  const splitUnchangedResult = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 1,
      residentTokens: 250,
      items: [unchangedA, growingResident, ...proposedMoreSmall],
    },
    {
      freeContext,
      residentCount: 1,
      residentTokens: 250,
      items: [unchangedA, growingResident, ...proposedFewerLarge],
    },
    multipliers,
  );

  assert.deepEqual(summarizeComparison(explicitResult), expected);
  assert.deepEqual(omittedUnchangedResult, explicitResult);
  assert.deepEqual(splitUnchangedResult, explicitResult);

  // Summarizing the growing resident as a single current or measured total breaks parity.
  const wrongCurrentSummary = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 3,
      residentTokens: 1_300,
      items: proposedMoreSmall,
    },
    {
      freeContext,
      residentCount: 3,
      residentTokens: 1_300,
      items: proposedFewerLarge,
    },
    multipliers,
  );
  assert.notEqual(
    wrongCurrentSummary.comparisons[0].aScore.contextCapacity,
    explicitResult.comparisons[0].aScore.contextCapacity,
  );

  const wrongMeasuredSummary = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 3,
      residentTokens: 1_000,
      items: proposedMoreSmall,
    },
    {
      freeContext,
      residentCount: 3,
      residentTokens: 1_000,
      items: proposedFewerLarge,
    },
    multipliers,
  );
  assert.notEqual(
    wrongMeasuredSummary.comparisons[0].aScore.tokensUsed,
    explicitResult.comparisons[0].aScore.tokensUsed,
  );
});

test("zero-token resident compacts without losing item count across crossover", () => {
  const freeContext = 9_000;
  const zeroResident = {
    kind: "skill",
    tokens: 0,
    loaded: true,
    resident: true,
  };
  const sizedResident = {
    kind: "tool",
    tokens: 1_000,
    loaded: true,
    resident: true,
  };
  // Capacity = 9,000 + 1,000 = 10,000. Resident count = 2, tokens = 1,000.
  // A adds 3 small items of 100 tokens -> 5 items, 1,300 tokens.
  // B adds 1 large item of 500 tokens -> 3 items, 1,500 tokens.
  // Break-even: (5 + 13m)/2 = (3 + 15m)/2 => m = 1.
  const proposedMoreSmall = tools(3, 100);
  const proposedFewerLarge = tools(1, 500);
  const multipliers = [0, 0.95, 1, 1.05, 2];

  const expected = independentBreakEven(
    { itemCount: 5, tokensUsed: 1_300, capacity: 10_000 },
    { itemCount: 3, tokensUsed: 1_500, capacity: 10_000 },
    multipliers,
  );

  const explicitResult = compareLoadScoreMultiplierBreakEven(
    { freeContext, items: [zeroResident, sizedResident, ...proposedMoreSmall] },
    {
      freeContext,
      items: [zeroResident, sizedResident, ...proposedFewerLarge],
    },
    multipliers,
  );
  const omittedAllResult = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 2,
      residentTokens: 1_000,
      items: proposedMoreSmall,
    },
    {
      freeContext,
      residentCount: 2,
      residentTokens: 1_000,
      items: proposedFewerLarge,
    },
    multipliers,
  );
  const omittedZeroOnlyResult = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 1,
      residentTokens: 0,
      items: [sizedResident, ...proposedMoreSmall],
    },
    {
      freeContext,
      residentCount: 1,
      residentTokens: 0,
      items: [sizedResident, ...proposedFewerLarge],
    },
    multipliers,
  );

  assert.deepEqual(summarizeComparison(explicitResult), expected);
  assert.deepEqual(omittedAllResult, explicitResult);
  assert.deepEqual(omittedZeroOnlyResult, explicitResult);

  // Dropping the zero-token resident from residentCount lowers itemCount and rawScore by 0.5.
  const droppedZeroCount = calculateLoadScore({
    freeContext,
    residentCount: 1,
    residentTokens: 1_000,
    items: proposedMoreSmall,
    multiplier: 1,
  });
  assert.equal(droppedZeroCount.itemCount, 4);
  assert.equal(droppedZeroCount.rawScore, 8.5);
  assert.equal(explicitResult.comparisons[2].aScore.itemCount, 5);
  assert.equal(explicitResult.comparisons[2].aScore.rawScore, 9);
});

test("issue 262 26,000 free plus 6,000 occupied example matches across explicit, omitted, and split forms", () => {
  const freeContext = 26_000;
  const residentTools = tools(20, 300, { resident: true });

  // Baseline check at default multiplier 5: 20 items, 6,000 used, 32,000 capacity -> 56.875 ("56.9").
  const baseline = calculateLoadScore({ freeContext, items: residentTools });
  assert.equal(baseline.itemCount, 20);
  assert.equal(baseline.tokensUsed, 6_000);
  assert.equal(baseline.contextCapacity, 32_000);
  assert.equal(baseline.rawScore, 56.875);
  assert.equal(baseline.display, "56.9");
  assert.equal(baseline.level, "slow-down");

  // A adds 4 small tools of 200 tokens -> 24 items, 6,800 tokens.
  // B adds 1 large tool of 1,600 tokens -> 21 items, 7,600 tokens.
  // Break-even: +3 items vs +800 tokens (2.5% of 32,000) => m = 1.2.
  const proposedMoreSmall = tools(4, 200);
  const proposedFewerLarge = tools(1, 1_600);
  const multipliers = [0, 1.15, 1.2, 1.25, 5];

  const expected = independentBreakEven(
    { itemCount: 24, tokensUsed: 6_800, capacity: 32_000 },
    { itemCount: 21, tokensUsed: 7_600, capacity: 32_000 },
    multipliers,
  );
  assert.deepEqual(
    expected.comparisons.map(({ multiplier, relation, sameDisplay }) => [
      multiplier,
      relation,
      sameDisplay,
    ]),
    [
      [0, "b-cheaper", false],
      [1.15, "b-cheaper", true],
      [1.2, "equal", true],
      [1.25, "a-cheaper", true],
      [5, "a-cheaper", false],
    ],
  );
  assert.equal(expected.firstMatchingMultiplier, 1.15);
  assert.equal(expected.lastMatchingMultiplier, 1.25);

  const explicitResult = compareLoadScoreMultiplierBreakEven(
    { freeContext, items: [...residentTools, ...proposedMoreSmall] },
    { freeContext, items: [...residentTools, ...proposedFewerLarge] },
    multipliers,
  );
  const omittedResult = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 20,
      residentTokens: 6_000,
      items: proposedMoreSmall,
    },
    {
      freeContext,
      residentCount: 20,
      residentTokens: 6_000,
      items: proposedFewerLarge,
    },
    multipliers,
  );
  const splitResult = compareLoadScoreMultiplierBreakEven(
    {
      freeContext,
      residentCount: 10,
      residentTokens: 3_000,
      items: [...residentTools.slice(0, 10), ...proposedMoreSmall],
    },
    {
      freeContext,
      residentCount: 10,
      residentTokens: 3_000,
      items: [...residentTools.slice(0, 10), ...proposedFewerLarge],
    },
    multipliers,
  );

  assert.deepEqual(summarizeComparison(explicitResult), expected);
  assert.deepEqual(omittedResult, explicitResult);
  assert.deepEqual(splitResult, explicitResult);
});

test("omitted resident totals must not duplicate already listed items or be given partially", () => {
  const freeContext = 26_000;
  const residentTools = tools(20, 300, { resident: true });
  const explicit = calculateLoadScore({ freeContext, items: residentTools });

  const doubled = calculateLoadScore({
    freeContext,
    residentCount: 20,
    residentTokens: 6_000,
    items: residentTools,
  });
  assert.equal(doubled.itemCount, 40);
  assert.equal(doubled.tokensUsed, 12_000);
  assert.equal(doubled.contextCapacity, 38_000);
  assert.notEqual(doubled.display, explicit.display);

  const partiallyDoubled = calculateLoadScore({
    freeContext,
    residentCount: 10,
    residentTokens: 3_000,
    items: residentTools,
  });
  assert.equal(partiallyDoubled.itemCount, 30);
  assert.equal(partiallyDoubled.tokensUsed, 9_000);
  assert.equal(partiallyDoubled.contextCapacity, 35_000);
  assert.notEqual(partiallyDoubled.display, explicit.display);

  assert.throws(
    () =>
      compareLoadScoreMultiplierBreakEven(
        { freeContext, residentTokens: 6_000, items: [] },
        { freeContext, items: residentTools },
        [5],
      ),
    RangeError,
  );
  assert.throws(
    () =>
      compareLoadScoreMultiplierBreakEven(
        { freeContext, residentCount: 20, items: [] },
        { freeContext, items: residentTools },
        [5],
      ),
    RangeError,
  );
  assert.throws(
    () =>
      compareLoadScoreMultiplierBreakEven(
        { freeContext, residentCount: 0, residentTokens: 1, items: [] },
        { freeContext, items: residentTools },
        [5],
      ),
    RangeError,
  );
});
