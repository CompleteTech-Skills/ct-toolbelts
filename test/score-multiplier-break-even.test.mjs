import test from "node:test";
import assert from "node:assert/strict";
import { compareLoadScoreMultiplierBreakEven } from "../packages/core/src/score-multiplier-break-even.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

test("anchors comparisons to all five documented scores", () => {
  const examples = [
    [{ items: tools(20, 900), totalContext: 1_000_000 }, 14.5, "14.5"],
    [{ items: tools(20, 300), totalContext: 200_000 }, 17.5, "17.5"],
    [{ items: tools(20, 900), totalContext: 200_000 }, 32.5, "32.5"],
    [{ items: tools(20, 300), totalContext: 32_000 }, 56.875, "56.9"],
    [{ items: tools(20, 900), freeContext: 60_000 }, 85, "85"],
  ];

  for (const [input, raw, display] of examples) {
    const result = compareLoadScoreMultiplierBreakEven(input, input, [5]);
    assert.equal(result.comparisons[0].aScore.rawScore, raw);
    assert.equal(result.comparisons[0].aScore.display, display);
    assert.equal(result.comparisons[0].relation, "equal");
    assert.equal(result.comparisons[0].sameDisplay, true);
    assert.equal(result.firstMatchingMultiplier, 5);
    assert.equal(result.lastMatchingMultiplier, 5);
  }
});

test("shows displayed matches around a half-up boundary separately from raw ties", () => {
  const a = { items: tools(5, 1_000), totalContext: 100_000 };
  const b = { items: tools(10, 400), totalContext: 100_000 };
  const result = compareLoadScoreMultiplierBreakEven(a, b, [4.99, 5, 5.01]);

  assert.deepEqual(
    result.comparisons.map(({ multiplier, relation, sameDisplay }) => [
      multiplier,
      relation,
      sameDisplay,
    ]),
    [
      [4.99, "a-cheaper", true],
      [5, "equal", true],
      [5.01, "b-cheaper", true],
    ],
  );
  assert.equal(result.comparisons[1].rawEqual, true);
  assert.equal(result.firstMatchingMultiplier, 4.99);
  assert.equal(result.lastMatchingMultiplier, 5.01);
});

test("recognizes exact decimal ties even when raw score numbers round differently", () => {
  const a = { items: tools(14, 300), totalContext: 200_000 };
  const b = { items: tools(7, 1_000), totalContext: 200_000 };
  const result = compareLoadScoreMultiplierBreakEven(a, b, [5]);

  assert.equal(result.comparisons[0].aScore.rawScore, 12.25);
  assert.equal(result.comparisons[0].bScore.rawScore, 12.250000000000002);
  assert.equal(result.comparisons[0].relation, "equal");
  assert.equal(result.comparisons[0].rawEqual, true);
});

test("keeps decimal token differences that tokensUsed rounds away", () => {
  const a = {
    items: [
      { kind: "tool", tokens: 0.9, loaded: true },
      { kind: "tool", tokens: 0.09999999999999999, loaded: true },
    ],
    totalContext: 1_000,
  };
  const b = {
    items: [
      { kind: "tool", tokens: 0.9, loaded: true },
      { kind: "tool", tokens: 0.1, loaded: true },
    ],
    totalContext: 1_000,
  };
  const result = compareLoadScoreMultiplierBreakEven(a, b, [1]);
  const comparison = result.comparisons[0];

  assert.equal(comparison.aScore.tokensUsed, 1);
  assert.equal(comparison.bScore.tokensUsed, 1);
  assert.equal(comparison.aScore.display, "1");
  assert.equal(comparison.bScore.display, "1.1");
  assert.equal(comparison.relation, "a-cheaper");
  assert.equal(comparison.rawEqual, false);
});

test("orders many small tools against fewer large tools and reports matching endpoints", () => {
  const moreSmall = { items: tools(10, 100), totalContext: 10_000 };
  const fewerLarge = { items: tools(5, 300), totalContext: 10_000 };
  const result = compareLoadScoreMultiplierBreakEven(
    moreSmall,
    fewerLarge,
    [0, 0.99, 1, 1.01, 1.1],
  );

  assert.deepEqual(
    result.comparisons.map(({ relation }) => relation),
    ["b-cheaper", "b-cheaper", "equal", "a-cheaper", "a-cheaper"],
  );
  assert.deepEqual(
    result.comparisons.map(({ sameDisplay }) => sameDisplay),
    [false, false, true, true, false],
  );
  assert.equal(result.firstMatchingMultiplier, 1);
  assert.equal(result.lastMatchingMultiplier, 1.01);
});

test("equal percentages keep the same raw ordering as the item-count difference scales", () => {
  const a = { items: tools(10, 100), totalContext: 10_000 };
  const b = { items: tools(5, 200), totalContext: 10_000 };
  const result = compareLoadScoreMultiplierBreakEven(a, b, [0, 1, 5, 100]);
  assert.ok(
    result.comparisons.every(({ relation }) => relation === "b-cheaper"),
  );
});

test("uses half-up rounding at the displayed tenth boundary", () => {
  const boundary = { items: tools(1, 578), totalContext: 10_000 };
  const below = { items: tools(1, 577), totalContext: 10_000 };
  const result = compareLoadScoreMultiplierBreakEven(boundary, below, [5]);
  assert.equal(result.comparisons[0].aScore.rawScore, 14.95);
  assert.equal(result.comparisons[0].aScore.display, "15");
  assert.equal(result.comparisons[0].bScore.display, "14.9");
  assert.equal(result.comparisons[0].sameDisplay, false);
});

test("uses scorer visibility, retained text, and the later free-space measurement", () => {
  const a = {
    freeContext: 500,
    items: [
      { kind: "skill", tokens: 100, loaded: false, inContext: true },
      { kind: "tool", tokens: 200, loaded: true, definitionInContext: false },
      {
        kind: "tool",
        tokens: 300,
        loaded: false,
        resident: true,
        residentTokens: 500,
      },
    ],
  };
  const b = {
    freeContext: 500,
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "tool", tokens: 200, loaded: false },
      {
        kind: "tool",
        tokens: 300,
        loaded: false,
        resident: true,
        residentTokens: 500,
      },
    ],
  };
  const result = compareLoadScoreMultiplierBreakEven(a, b, [0, 5]);
  assert.equal(result.comparisons[0].aScore.itemCount, 2);
  assert.equal(result.comparisons[0].aScore.tokensUsed, 400);
  assert.equal(result.comparisons[0].aScore.contextCapacity, 1_000);
  assert.deepEqual(
    result.comparisons.map(({ relation }) => relation),
    ["equal", "equal"],
  );
});

test("keeps unknown capacity out of the ranking", () => {
  const result = compareLoadScoreMultiplierBreakEven(
    { items: tools(1, 10) },
    { items: tools(1, 10), totalContext: 100 },
    [0, 5],
  );
  assert.deepEqual(
    result.comparisons.map(({ relation, sameDisplay, rawEqual }) => [
      relation,
      sameDisplay,
      rawEqual,
    ]),
    [
      ["unknown", null, null],
      ["unknown", null, null],
    ],
  );
  assert.equal(result.firstMatchingMultiplier, null);
  assert.equal(result.lastMatchingMultiplier, null);
});

test("rejects invalid or duplicate multiplier settings", () => {
  const input = { items: tools(1, 1), totalContext: 10 };
  for (const values of [[-1], [Number.NaN], [Infinity], [1, 1]]) {
    assert.throws(
      () => compareLoadScoreMultiplierBreakEven(input, input, values),
      RangeError,
    );
  }
});
