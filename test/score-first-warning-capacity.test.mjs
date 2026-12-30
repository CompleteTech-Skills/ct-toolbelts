import test from "node:test";
import assert from "node:assert/strict";
import { calculateFirstWarningCapacities } from "../packages/core/src/score-first-warning-capacity.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const cases = [
  { items: loadedTools(20, 900), totalContext: 1_000_000 },
  { items: loadedTools(20, 300), totalContext: 200_000 },
  { items: loadedTools(20, 900), totalContext: 200_000 },
  { items: loadedTools(20, 300), freeContext: 32_000 },
  { items: loadedTools(20, 900), freeContext: 60_000 },
];

test("finds the first whole capacities below each default warning level", () => {
  const expectedScores = ["14.5", "17.5", "32.5", "56.9", "85"];
  for (const [index, input] of cases.entries()) {
    assert.equal(calculateLoadScore(input).display, expectedScores[index]);
    const results = calculateFirstWarningCapacities(input);
    assert.deepEqual(
      results.map((result) => result.threshold),
      [25, 50, 75],
    );
    for (const result of results) {
      assert.equal(result.status, "possible");
      const key =
        input.freeContext === undefined ? "totalContext" : "freeContext";
      const capacity = result.availableContext;
      assert.ok(Number.isInteger(capacity));
      assert.ok(
        Number(calculateLoad(input, key, capacity).display) < result.threshold,
      );
      assert.ok(
        Number(calculateLoad(input, key, capacity - 1).display) >=
          result.threshold,
      );
    }
  }
});

function calculateLoad(input, key, value) {
  // Import lazily here only to keep the boundary assertion explicit.
  return calculateLoadScore({
    ...input,
    totalContext: key === "totalContext" ? value : undefined,
    freeContext: key === "freeContext" ? value : undefined,
  });
}

import { calculateLoadScore } from "../packages/core/src/load-score.ts";

test("reports impossible targets when item count alone reaches the threshold", () => {
  const results = calculateFirstWarningCapacities({
    items: loadedTools(149, 0),
    totalContext: 10_000,
  });
  assert.deepEqual(
    results.map(({ threshold, status }) => ({ threshold, status })),
    [
      { threshold: 25, status: "impossible" },
      { threshold: 50, status: "impossible" },
      { threshold: 75, status: "possible" },
    ],
  );
});

test("handles zero multiplier, unknown capacity, retained items, and unseen definitions", () => {
  const fixedItems = [
    {
      kind: "tool",
      tokens: 100,
      loaded: false,
      resident: true,
      residentTokens: 250,
    },
    { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
    { kind: "tool", tokens: 300, loaded: true, definitionInContext: true },
  ];
  const unknown = calculateFirstWarningCapacities({ items: fixedItems });
  assert.ok(unknown.every((result) => result.status === "unknown"));

  const zeroMultiplier = calculateFirstWarningCapacities({
    items: fixedItems,
    freeContext: 1_000,
    multiplier: 0,
  });
  assert.ok(zeroMultiplier.every((result) => result.status === "possible"));
  assert.ok(zeroMultiplier.every((result) => result.availableContext === 1));

  const retained = calculateFirstWarningCapacities({
    items: fixedItems,
    freeContext: 1_000,
  });
  for (const result of retained) {
    if (result.status !== "possible") continue;
    const exact = calculateLoadScore({
      ...fixedItemsInput(),
      freeContext: result.availableContext,
    });
    assert.ok(Number(exact.display) < result.threshold);
  }
  assert.ok(retained.every((result) => result.status === "possible"));
});

function fixedItemsInput() {
  return {
    items: [
      {
        kind: "tool",
        tokens: 100,
        loaded: false,
        resident: true,
        residentTokens: 250,
      },
      { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
      { kind: "tool", tokens: 300, loaded: true, definitionInContext: true },
    ],
  };
}
