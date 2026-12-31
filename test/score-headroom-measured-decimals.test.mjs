import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreRoundingHeadroom } from "../packages/core/src/score-rounding-headroom.ts";

function withTokens(input, index, tokens) {
  return {
    ...input,
    items: input.items.map((item, itemIndex) =>
      itemIndex === index ? { ...item, tokens } : item,
    ),
  };
}

function assertRangeMatchesMeasuredScore(input, itemIndex) {
  const target = calculateLoadScore(input).display;
  const result = calculateScoreRoundingHeadroom(input, itemIndex);
  assert.equal(result.status, "finite");
  assert.equal(result.display, target);
  for (const tokens of [result.minimumTokens, result.maximumTokens]) {
    assert.equal(
      calculateLoadScore(withTokens(input, itemIndex, tokens)).display,
      target,
    );
  }
  for (const tokens of [result.minimumTokens - 1, result.maximumTokens + 1]) {
    assert.notEqual(
      calculateLoadScore(withTokens(input, itemIndex, tokens)).display,
      target,
    );
  }
}

test("keeps a tiny measured resident contribution at a half-up tie", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 489,
        loaded: true,
        resident: true,
        residentTokens: 1e-15,
      },
    ],
    freeContext: 5_000,
  };

  assert.equal(calculateLoadScore(input).display, "24.9");
  assertRangeMatchesMeasuredScore(input, 0);
});

test("freezes resident expansion while counting retained and omitted residents", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 300,
        loaded: false,
        resident: true,
        residentTokens: 700,
      },
      { kind: "tool", tokens: 900, loaded: false, inContext: true },
      {
        kind: "tool",
        tokens: 4_000,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext: 8_800,
    residentTokens: 250,
    residentCount: 1,
  };

  assertRangeMatchesMeasuredScore(input, 0);
  const hiddenDefinition = calculateScoreRoundingHeadroom(input, 2);
  assert.deepEqual(hiddenDefinition, {
    status: "constant",
    display: calculateLoadScore(input).display,
  });
});

test("does not freeze a resident tool that the score calculator excludes", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        definitionInContext: false,
      },
      { kind: "skill", tokens: 100, loaded: true },
    ],
    freeContext: 5_000,
  };

  assert.equal(calculateLoadScore(input).display, "5.5");
  const result = calculateScoreRoundingHeadroom(input, 1);
  assert.equal(result.status, "finite");
  assert.ok(result.minimumTokens <= input.items[1].tokens);
  assert.ok(result.maximumTokens >= input.items[1].tokens);
  assertRangeMatchesMeasuredScore(input, 1);
});

test("preserves the five documented scores and unknown handling", () => {
  const examples = [
    [20, 900, { totalContext: 1_000_000 }, "14.5"],
    [20, 300, { totalContext: 200_000 }, "17.5"],
    [20, 900, { totalContext: 200_000 }, "32.5"],
    [20, 300, { totalContext: 32_000 }, "56.9"],
    [20, 900, { freeContext: 60_000 }, "85"],
  ];
  for (const [count, tokens, capacity, display] of examples) {
    const input = {
      items: Array.from({ length: count }, () => ({
        kind: "tool",
        tokens,
        loaded: true,
      })),
      ...capacity,
    };
    assert.equal(calculateLoadScore(input).display, display);
    const range = calculateScoreRoundingHeadroom(input, 0);
    assert.equal(range.status, "finite");
    assert.equal(range.display, display);
  }

  assert.deepEqual(
    calculateScoreRoundingHeadroom(
      { items: [{ kind: "skill", tokens: 10, loaded: true }] },
      0,
    ),
    { status: "unknown" },
  );
  assert.throws(
    () => calculateScoreRoundingHeadroom({ items: [] }, 0),
    RangeError,
  );
});
