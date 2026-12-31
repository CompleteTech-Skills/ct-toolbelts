import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRepeatedItemCapacities } from "../packages/core/src/score-repeated-item-capacity.ts";

const loadedTools = (count, tokens) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

const fiveExamples = [
  { items: loadedTools(20, 900), totalContext: 1_000_000, display: "14.5" },
  { items: loadedTools(20, 300), totalContext: 200_000, display: "17.5" },
  { items: loadedTools(20, 900), totalContext: 200_000, display: "32.5" },
  { items: loadedTools(20, 300), totalContext: 32_000, display: "56.9" },
  { items: loadedTools(20, 900), freeContext: 60_000, display: "85" },
];

test("matches the exhaustive oracle for all five documented examples", () => {
  for (const { display, ...input } of fiveExamples) {
    assert.equal(calculateLoadScore(input).display, display);
    assertMatchesOracle(input, 300);
  }
});

test("matches exhaustive boundaries for zero sizes and a zero multiplier", () => {
  assertMatchesOracle({ items: [], totalContext: 1_000 }, 0);
  assertMatchesOracle(
    { items: loadedTools(7, 120), totalContext: 2_000, multiplier: 0 },
    35,
  );
});

test("preserves retained text, hidden definitions, and measured residents", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 90,
        loaded: false,
        resident: true,
        residentTokens: 150,
      },
      { kind: "skill", tokens: 200, loaded: false, inContext: true },
      { kind: "tool", tokens: 800, loaded: true, definitionInContext: false },
      { kind: "tool", tokens: 50, loaded: true, definitionInContext: true },
    ],
    freeContext: 0,
  };
  assert.equal(calculateLoadScore(input).contextCapacity, 150);
  assertMatchesOracle(input, 12);
});

test("keeps unknown and count-only impossible outcomes", () => {
  assert.deepEqual(
    calculateRepeatedItemCapacities({ items: loadedTools(20, 0) }, 100),
    [25, 50, 75].map((threshold) => ({
      threshold,
      status: "unknown",
      additionalItems: null,
    })),
  );
  assert.deepEqual(
    calculateRepeatedItemCapacities({ items: loadedTools(150, 0) }, 0),
    [25, 50, 75].map((threshold) => ({
      threshold,
      status: "impossible",
      additionalItems: null,
    })),
  );
});

function assertMatchesOracle(input, tokensEach) {
  const actual = calculateRepeatedItemCapacities(input, tokensEach);
  const baseline = calculateLoadScore(input);
  const expected = [25, 50, 75].map((threshold) => {
    if (baseline.display === "unknown") {
      return {
        threshold,
        status: baseline.itemCount / 2 >= threshold ? "impossible" : "unknown",
        additionalItems: null,
      };
    }
    if (Number(baseline.display) >= threshold) {
      return { threshold, status: "impossible", additionalItems: null };
    }

    let additionalItems = 0;
    while (
      calculateLoadScore(withAdditional(input, tokensEach, additionalItems + 1))
        .display !== "unknown" &&
      Number(
        calculateLoadScore(
          withAdditional(input, tokensEach, additionalItems + 1),
        ).display,
      ) < threshold
    ) {
      additionalItems += 1;
    }
    return { threshold, status: "possible", additionalItems };
  });
  assert.deepEqual(actual, expected);

  for (const result of actual) {
    if (result.status !== "possible") continue;
    assert.ok(
      Number(
        calculateLoadScore(
          withAdditional(input, tokensEach, result.additionalItems),
        ).display,
      ) < result.threshold,
    );
    assert.ok(
      Number(
        calculateLoadScore(
          withAdditional(input, tokensEach, result.additionalItems + 1),
        ).display,
      ) >= result.threshold,
    );
  }
}

function withAdditional(input, tokensEach, count) {
  return {
    ...input,
    items: [...input.items, ...loadedTools(count, tokensEach)],
  };
}
