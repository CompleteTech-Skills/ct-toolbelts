import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRepeatedItemCapacities } from "../packages/core/src/score-repeated-item-capacity.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const examples = [
  { items: loadedTools(20, 900), totalContext: 1_000_000 },
  { items: loadedTools(20, 300), totalContext: 200_000 },
  { items: loadedTools(20, 900), totalContext: 200_000 },
  { items: loadedTools(20, 300), freeContext: 32_000 },
  { items: loadedTools(20, 900), freeContext: 60_000 },
];

test("verifies each fitting count and its successor for the five examples", () => {
  const expectedScores = ["14.5", "17.5", "32.5", "56.9", "85"];
  for (const [index, input] of examples.entries()) {
    assert.equal(calculateLoadScore(input).display, expectedScores[index]);
    const results = calculateRepeatedItemCapacities(input, 300);
    assert.deepEqual(
      results.map(({ threshold }) => threshold),
      [25, 50, 75],
    );
    for (const result of results) {
      if (result.status === "impossible") {
        assert.equal(result.additionalItems, null);
        assert.ok(
          Number(calculateLoadScore(input).display) >= result.threshold,
        );
        continue;
      }
      assert.equal(result.status, "possible");
      assert.equal(
        scoreWithAdditional(input, 300, result.additionalItems).display <
          result.threshold,
        true,
      );
      assert.ok(
        Number(
          scoreWithAdditional(input, 300, result.additionalItems + 1).display,
        ) >= result.threshold,
      );
    }
  }
});

function scoreWithAdditional(input, tokensEach, count) {
  return calculateLoadScore({
    ...input,
    items: [...input.items, ...loadedTools(count, tokensEach)],
  });
}

test("uses displayed half-up ties for an already reached threshold", () => {
  const input = {
    items: loadedTools(20, 29.9),
    totalContext: 10_000,
  };
  assert.equal(calculateLoadScore(input).display, "25");
  assert.deepEqual(calculateRepeatedItemCapacities(input, 0), [
    { threshold: 25, status: "impossible", additionalItems: null },
    { threshold: 50, status: "possible", additionalItems: 49 },
    { threshold: 75, status: "possible", additionalItems: 99 },
  ]);
});

test("keeps capacity unknown separate from a reached level", () => {
  const input = { items: loadedTools(20, 0) };
  assert.ok(
    calculateRepeatedItemCapacities(input, 100).every(
      ({ status, additionalItems }) =>
        status === "unknown" && additionalItems === null,
    ),
  );
});

test("reports count-only reached levels when capacity is unknown", () => {
  assert.deepEqual(
    calculateRepeatedItemCapacities({ items: loadedTools(150, 0) }, 0),
    [
      { threshold: 25, status: "impossible", additionalItems: null },
      { threshold: 50, status: "impossible", additionalItems: null },
      { threshold: 75, status: "impossible", additionalItems: null },
    ],
  );
  assert.deepEqual(
    calculateRepeatedItemCapacities({ items: loadedTools(60, 0) }, 0),
    [
      { threshold: 25, status: "impossible", additionalItems: null },
      { threshold: 50, status: "unknown", additionalItems: null },
      { threshold: 75, status: "unknown", additionalItems: null },
    ],
  );
});

test("preserves retained text, resident accounting, and custom multipliers", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 80,
        loaded: false,
        resident: true,
        residentTokens: 240,
      },
      { kind: "tool", tokens: 500, loaded: true, inContext: true },
      { kind: "tool", tokens: 200, loaded: true, definitionInContext: false },
    ],
    freeContext: 900,
    multiplier: 2.5,
  };
  const results = calculateRepeatedItemCapacities(input, 125);
  for (const result of results) {
    if (result.status !== "possible") continue;
    assert.ok(
      Number(scoreWithAdditional(input, 125, result.additionalItems).display) <
        result.threshold,
    );
    assert.ok(
      Number(
        scoreWithAdditional(input, 125, result.additionalItems + 1).display,
      ) >= result.threshold,
    );
  }
});

test("counts zero-token definitions against count-only limits", () => {
  const input = { items: [], totalContext: 1_000 };
  assert.deepEqual(calculateRepeatedItemCapacities(input, 0), [
    { threshold: 25, status: "possible", additionalItems: 49 },
    { threshold: 50, status: "possible", additionalItems: 99 },
    { threshold: 75, status: "possible", additionalItems: 149 },
  ]);
  for (const { threshold, additionalItems } of calculateRepeatedItemCapacities(
    input,
    0,
  )) {
    assert.ok(
      Number(scoreWithAdditional(input, 0, additionalItems).display) <
        threshold,
    );
    assert.ok(
      Number(scoreWithAdditional(input, 0, additionalItems + 1).display) >=
        threshold,
    );
  }
});
