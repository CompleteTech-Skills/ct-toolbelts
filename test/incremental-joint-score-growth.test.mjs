import test from "node:test";
import assert from "node:assert/strict";
import {
  addDecimalNumbers,
  calculateLoadScore,
} from "../packages/core/src/load-score.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function literalJointExpansion(input, expansions) {
  const baseline = calculateLoadScore(input);
  let items = [...input.items];
  let previousScore = baseline;
  let firstCrossing = null;
  const steps = [];
  for (let index = 0; index < expansions.length; index += 1) {
    const expansion = expansions[index];
    items = items.map((current, itemIndex) =>
      itemIndex === expansion.itemIndex
        ? {
            ...current,
            tokens: addDecimalNumbers(
              current.tokens,
              expansion.additionalTokens,
            ),
            ...(current.resident && current.residentTokens === undefined
              ? { residentTokens: current.tokens }
              : {}),
          }
        : current,
    );
    const score = calculateLoadScore({ ...input, items });
    steps.push({
      step: index + 1,
      itemIndex: expansion.itemIndex,
      additionalTokens: expansion.additionalTokens,
      score,
    });
    if (
      firstCrossing === null &&
      previousScore.level !== null &&
      score.level !== null &&
      previousScore.level !== score.level
    ) {
      firstCrossing = {
        step: index + 1,
        itemIndex: expansion.itemIndex,
        from: previousScore.level,
        to: score.level,
        score,
      };
    }
    previousScore = score;
  }
  return { baseline, steps, finalScore: previousScore, firstCrossing };
}

function assertMatchesLiteral(input, expansions) {
  const expected = literalJointExpansion(input, expansions);
  const actual = calculateScoreJointExpansion(input, expansions);
  assert.deepEqual(actual.baseline, expected.baseline);
  assert.equal(actual.steps.length, expected.steps.length);
  for (let index = 0; index < expected.steps.length; index += 1) {
    assert.deepEqual(actual.steps[index], expected.steps[index]);
  }
  assert.deepEqual(actual.firstCrossing, expected.firstCrossing);
  assert.deepEqual(actual.finalScore, expected.finalScore);
  return actual;
}

test("matches literal expansion for all five documented loads and prefixes", () => {
  const cases = [
    {
      name: "20x900 total 1M (14.5)",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      rawScore: 14.5,
      display: "14.5",
      level: "good",
      expansions: [
        { itemIndex: 0, additionalTokens: 0 },
        { itemIndex: 1, additionalTokens: 20_000 },
        { itemIndex: 2, additionalTokens: 25_000 },
        { itemIndex: 3, additionalTokens: 100_000 },
      ],
    },
    {
      name: "20x300 total 200k (17.5)",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      rawScore: 17.5,
      display: "17.5",
      level: "good",
      expansions: [
        { itemIndex: 0, additionalTokens: 6_000 },
        { itemIndex: 5, additionalTokens: 10_000 },
        { itemIndex: 19, additionalTokens: 20_000 },
      ],
    },
    {
      name: "20x900 total 200k (32.5)",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
      expansions: [
        { itemIndex: 0, additionalTokens: 14_000 },
        { itemIndex: 10, additionalTokens: 20_000 },
      ],
    },
    {
      name: "20x300 free 32k (56.875)",
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
      expansions: [
        { itemIndex: 2, additionalTokens: 2_000 },
        { itemIndex: 3, additionalTokens: 3_000 },
      ],
    },
    {
      name: "20x900 free 60k (85)",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      rawScore: 85,
      display: "85",
      level: "strong-warning",
      expansions: [{ itemIndex: 0, additionalTokens: 1_000 }],
    },
  ];

  for (const example of cases) {
    const empty = assertMatchesLiteral(example.input, []);
    assert.equal(empty.baseline.rawScore, example.rawScore, example.name);
    assert.equal(empty.baseline.display, example.display, example.name);
    assert.equal(empty.baseline.level, example.level, example.name);
    assert.equal(empty.firstCrossing, null, example.name);

    assertMatchesLiteral(example.input, example.expansions);
  }
});

test("handles zero growth, zero tokens, and zero or unknown context", () => {
  assertMatchesLiteral({ items: loadedTools(3, 100), totalContext: 10_000 }, [
    { itemIndex: 0, additionalTokens: 0 },
    { itemIndex: 1, additionalTokens: 0 },
    { itemIndex: 2, additionalTokens: 0 },
  ]);
  assertMatchesLiteral(
    { items: [{ kind: "skill", tokens: 0, loaded: true }], totalContext: 1000 },
    [{ itemIndex: 0, additionalTokens: 0 }],
  );
  const zeroContext = assertMatchesLiteral(
    { items: loadedTools(2, 100), totalContext: 0 },
    [{ itemIndex: 0, additionalTokens: 50 }],
  );
  assert.equal(zeroContext.baseline.display, "unknown");
  assert.equal(zeroContext.finalScore.display, "unknown");
  assert.equal(zeroContext.firstCrossing, null);

  const zeroFree = assertMatchesLiteral(
    { items: loadedTools(2, 100), freeContext: 0 },
    [{ itemIndex: 0, additionalTokens: 50 }],
  );
  assert.equal(zeroFree.baseline.contextCapacity, 0);
  assert.equal(zeroFree.finalScore.display, "unknown");

  const unknown = assertMatchesLiteral({ items: loadedTools(4, 250) }, [
    { itemIndex: 0, additionalTokens: 100 },
    { itemIndex: 2, additionalTokens: 0 },
    { itemIndex: 3, additionalTokens: 400 },
  ]);
  assert.equal(unknown.baseline.contextCapacity, null);
  assert.equal(unknown.finalScore.tokensUsed, 1_500);
  assert.equal(unknown.firstCrossing, null);
});

test("keeps measured resident sizes distinct from expanded current sizes", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 200, loaded: true },
      { kind: "tool", tokens: 300, loaded: true, resident: true },
      {
        kind: "skill",
        tokens: 500,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 250,
      },
      {
        kind: "tool",
        tokens: 900,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 150,
      },
    ],
    freeContext: 9_300,
    residentTokens: 400,
    residentCount: 2,
  };

  const result = assertMatchesLiteral(input, [
    { itemIndex: 1, additionalTokens: 400 },
    { itemIndex: 2, additionalTokens: 600 },
    { itemIndex: 0, additionalTokens: 1_000 },
  ]);

  // freeContext (9300) + resident(1:300, 2:250, 3:150) + unlisted(400) = 10400
  assert.equal(result.baseline.contextCapacity, 10_400);
  assert.equal(result.finalScore.contextCapacity, 10_400);
  assert.equal(result.finalScore.itemCount, 5);
  assert.equal(result.finalScore.tokensUsed, 3_400);
});

test("excludes hidden code-mode tools and rejects expanding them", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 100, loaded: true },
      {
        kind: "tool",
        tokens: 500,
        loaded: true,
        definitionInContext: false,
      },
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        resident: true,
        definitionInContext: false,
        residentTokens: 400,
      },
      { kind: "skill", tokens: 200, loaded: true },
    ],
    freeContext: 9_600,
  };

  const result = assertMatchesLiteral(input, [
    { itemIndex: 0, additionalTokens: 50 },
    { itemIndex: 3, additionalTokens: 100 },
  ]);
  assert.equal(result.baseline.itemCount, 2);
  assert.equal(result.baseline.tokensUsed, 300);
  assert.equal(result.baseline.contextCapacity, 10_000);

  assert.throws(
    () =>
      calculateScoreJointExpansion(input, [
        { itemIndex: 0, additionalTokens: 10 },
        { itemIndex: 1, additionalTokens: 10 },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateScoreJointExpansion(input, [
        { itemIndex: 2, additionalTokens: 10 },
      ]),
    RangeError,
  );
});

test("preserves fractional half-up ties and custom multipliers", () => {
  // Fallback path: fractional item tokens at exact half-up boundary (24.95 -> 25).
  const fractional = assertMatchesLiteral(
    {
      items: [
        { kind: "skill", tokens: 0.1, loaded: true },
        { kind: "tool", tokens: 0.2, loaded: true },
      ],
      totalContext: 800,
      multiplier: 479,
    },
    [
      { itemIndex: 0, additionalTokens: 0.3 },
      { itemIndex: 1, additionalTokens: 0.2 },
    ],
  );
  assert.equal(fractional.finalScore.tokensUsed, 0.8);
  assert.equal(fractional.finalScore.display, "25");
  assert.equal(fractional.finalScore.level, "warning");

  // Fast path: whole-token items with fractional multiplier at half-up tie.
  const wholeWithFractionalMultiplier = assertMatchesLiteral(
    {
      items: [{ kind: "skill", tokens: 1, loaded: true }],
      totalContext: 1000,
      multiplier: 489,
    },
    [{ itemIndex: 0, additionalTokens: 1 }],
  );
  assert.equal(wholeWithFractionalMultiplier.finalScore.display, "49.4");
  assert.equal(wholeWithFractionalMultiplier.finalScore.level, "warning");

  // Fast path: exact 24.95 half-up tie using integer inputs and custom multiplier.
  const tie = assertMatchesLiteral(
    {
      items: [{ kind: "skill", tokens: 1, loaded: true }],
      totalContext: 1000,
      multiplier: 48.9,
    },
    [{ itemIndex: 0, additionalTokens: 9 }],
  );
  assert.equal(tie.finalScore.rawScore, 24.95);
  assert.equal(tie.finalScore.display, "25");
  assert.equal(tie.finalScore.level, "warning");
  assert.equal(tie.firstCrossing?.step, 1);

  // Zero multiplier: score depends only on itemCount / 2.
  const zeroMultiplier = assertMatchesLiteral(
    {
      items: loadedTools(4, 100),
      totalContext: 1000,
      multiplier: 0,
    },
    [
      { itemIndex: 0, additionalTokens: 500 },
      { itemIndex: 1, additionalTokens: 500 },
    ],
  );
  assert.equal(zeroMultiplier.finalScore.rawScore, 2);
  assert.equal(zeroMultiplier.finalScore.display, "2");
  assert.equal(zeroMultiplier.firstCrossing, null);
});

test("falls back when cumulative whole tokens exceed MAX_SAFE_INTEGER", () => {
  const input = {
    items: [
      { kind: "skill", tokens: Number.MAX_SAFE_INTEGER - 2, loaded: true },
      { kind: "tool", tokens: 1, loaded: true },
    ],
    totalContext: Number.MAX_SAFE_INTEGER,
  };
  assertMatchesLiteral(input, [
    { itemIndex: 0, additionalTokens: 2 },
    { itemIndex: 1, additionalTokens: 3 },
  ]);
});

test("rejects invalid late steps without mutating input", () => {
  const items = [
    { kind: "skill", tokens: 100, loaded: true },
    { kind: "tool", tokens: 200, loaded: true },
    { kind: "tool", tokens: 300, loaded: false },
  ];
  const snapshot = structuredClone(items);
  const input = { items, totalContext: 10_000 };

  const invalidLate = [
    [
      { itemIndex: 0, additionalTokens: 10 },
      { itemIndex: 0, additionalTokens: 20 },
    ],
    [
      { itemIndex: 0, additionalTokens: 10 },
      { itemIndex: 2, additionalTokens: 20 },
    ],
    [
      { itemIndex: 0, additionalTokens: 10 },
      { itemIndex: 99, additionalTokens: 20 },
    ],
    [
      { itemIndex: 0, additionalTokens: 10 },
      { itemIndex: 1, additionalTokens: -1 },
    ],
    [
      { itemIndex: 0, additionalTokens: 10 },
      { itemIndex: 1, additionalTokens: Number.POSITIVE_INFINITY },
    ],
    [
      { itemIndex: 0, additionalTokens: 10 },
      { itemIndex: 1, additionalTokens: Number.NaN },
    ],
  ];

  for (const expansions of invalidLate) {
    assert.throws(
      () => calculateScoreJointExpansion(input, expansions),
      RangeError,
    );
    assert.deepEqual(input.items, snapshot);
  }
});

test("uses linear item-token reads on a large deterministic sequence", () => {
  const itemCount = 300;
  let tokenReads = 0;
  const items = Array.from({ length: itemCount }, (_, index) => {
    const tokens = 100 + (index % 7) * 25;
    const item = { kind: index % 2 === 0 ? "tool" : "skill", loaded: true };
    Object.defineProperty(item, "tokens", {
      enumerable: true,
      get() {
        tokenReads += 1;
        return tokens;
      },
    });
    return item;
  });
  const expansions = Array.from({ length: itemCount }, (_, index) => ({
    itemIndex: index,
    additionalTokens: 50 + (index % 5) * 10,
  }));
  const input = { items, totalContext: 2_000_000 };

  const actual = calculateScoreJointExpansion(input, expansions);
  // Literal O(N*M) would read item.tokens > 2 * itemCount * itemCount (180,000+).
  // Fast path reads only during baseline + fast-path eligibility check.
  assert.ok(
    tokenReads <= itemCount * 4,
    `expected <= ${itemCount * 4} item.tokens reads, got ${tokenReads}`,
  );
  assert.equal(actual.steps.length, itemCount);
  assert.equal(actual.baseline.itemCount, itemCount);
  assert.equal(actual.finalScore.itemCount, itemCount);

  // Spot-check exact parity against literal expansion on the same deterministic input.
  const plainItems = Array.from({ length: itemCount }, (_, index) => ({
    kind: index % 2 === 0 ? "tool" : "skill",
    tokens: 100 + (index % 7) * 25,
    loaded: true,
  }));
  const expected = literalJointExpansion(
    { items: plainItems, totalContext: 2_000_000 },
    expansions,
  );
  assert.deepEqual(actual.baseline, expected.baseline);
  assert.deepEqual(actual.firstCrossing, expected.firstCrossing);
  assert.deepEqual(actual.finalScore, expected.finalScore);
  for (let index = 0; index < itemCount; index += 1) {
    assert.deepEqual(actual.steps[index], expected.steps[index]);
  }
});
