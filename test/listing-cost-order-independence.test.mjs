import assert from "node:assert/strict";
import test from "node:test";
import { compareCodeMode } from "../packages/core/src/code-mode-suggestion.ts";

test("listing cost is independent of visible item order", () => {
  const items = [
    { kind: "skill", tokens: 0.1, loaded: true },
    { kind: "skill", tokens: 0.2, loaded: true, resident: true },
    {
      kind: "tool",
      tokens: 17.35,
      loaded: false,
      inContext: true,
      definitionInContext: false,
    },
  ];
  const permutations = [items, [...items].reverse()];
  const results = permutations.map((orderedItems) =>
    compareCodeMode({
      items: orderedItems,
      context: { totalContext: 100 },
      listingTokens: 1.4,
    }),
  );

  for (const result of results) {
    assert.equal(result.normal.display, "1.8");
    assert.equal(result.codeMode.display, "5.3");
    assert.equal(result.normal.itemCount, 2);
    assert.equal(result.codeMode.itemCount, 2);
    assert.equal(result.lowersLevel, false);
  }
  assert.deepEqual(
    results.map(({ normal, codeMode, lowersLevel }) => [
      normal.display,
      codeMode.display,
      normal.itemCount,
      codeMode.itemCount,
      lowersLevel,
    ]),
    Array.from({ length: results.length }, () => ["1.8", "5.3", 2, 2, false]),
  );
});

test("listing cost leaves measured resident capacity unchanged", () => {
  const result = compareCodeMode({
    items: [
      { kind: "skill", tokens: 1.25, loaded: true, resident: true },
      { kind: "tool", tokens: 2.5, loaded: true },
    ],
    context: { freeContext: 96.25 },
    listingTokens: 0.05,
  });

  assert.equal(result.normal.itemCount, 2);
  assert.equal(result.codeMode.itemCount, 1);
  assert.equal(result.codeMode.tokensUsed, 1.3);
  assert.equal(result.normal.contextCapacity, 97.5);
  assert.equal(result.codeMode.contextCapacity, 97.5);
});

test("an empty listing adds tokens without adding a scored item", () => {
  const result = compareCodeMode({
    items: [],
    context: { totalContext: 1000 },
    listingTokens: 173,
  });

  assert.equal(result.normal.itemCount, 0);
  assert.equal(result.codeMode.itemCount, 0);
  assert.equal(result.codeMode.tokensUsed, 173);
  assert.equal(result.codeMode.display, "43.3");
  assert.equal(result.lowersLevel, false);
});

test("listing cost preserves half-up scoring at a fractional boundary", () => {
  const result = compareCodeMode({
    items: [{ kind: "skill", tokens: 0.15, loaded: true }],
    context: { totalContext: 1000 },
    listingTokens: 172.85,
  });

  assert.equal(result.normal.itemCount, 1);
  assert.equal(result.codeMode.itemCount, 1);
  assert.equal(result.codeMode.tokensUsed, 173);
  assert.equal(result.codeMode.display, "43.8");
  assert.equal(result.lowersLevel, false);
});
