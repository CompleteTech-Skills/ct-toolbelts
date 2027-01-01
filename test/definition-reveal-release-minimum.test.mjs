import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

function enumerateMinimum(input, boundary, eligibleIndexes) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return { status: "unknown", count: null };
  }
  if (Number(baseline.display) < boundary) {
    return { status: "target-met", count: 0 };
  }

  let best = null;
  for (let mask = 1; mask < 2 ** eligibleIndexes.length; mask += 1) {
    const removed = new Set(
      eligibleIndexes.filter((_, bit) => (mask & (1 << bit)) !== 0),
    );
    const score = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        removed.has(index) ? { ...item, loaded: false } : item,
      ),
    });
    if (Number(score.display) < boundary) {
      const count = removed.size;
      if (best === null || count < best.count)
        best = { status: "possible", count };
    }
  }
  return best ?? { status: "impossible", count: null };
}

function assertMatchesEnumeration(input, boundary, eligibleIndexes) {
  const actual = calculateMinimumReleaseCount(input, boundary, eligibleIndexes);
  const expected = enumerateMinimum(input, boundary, eligibleIndexes);
  assert.equal(actual.status, expected.status);
  assert.equal(actual.count, expected.count);
  if (actual.status === "possible") {
    assert.ok(Number(actual.projectedScore) < boundary);
    if (actual.count > 1) {
      const priorMasks = 2 ** eligibleIndexes.length;
      let smallerPossible = false;
      for (let mask = 1; mask < priorMasks; mask += 1) {
        const removed = new Set(
          eligibleIndexes.filter((_, bit) => (mask & (1 << bit)) !== 0),
        );
        if (removed.size >= actual.count) continue;
        const score = calculateLoadScore({
          ...input,
          items: input.items.map((item, index) =>
            removed.has(index) ? { ...item, loaded: false } : item,
          ),
        });
        if (Number(score.display) < boundary) smallerPossible = true;
      }
      assert.equal(smallerPossible, false);
    }
  }
}

test("revealing the twentieth definition preserves the five documented totals and release snapshot", () => {
  const examples = [
    { capacity: 1_000_000, tokens: 900, expected: "14.5", boundary: 25 },
    { capacity: 200_000, tokens: 300, expected: "17.5", boundary: 25 },
    { capacity: 200_000, tokens: 900, expected: "32.5", boundary: 25 },
    { capacity: 32_000, tokens: 300, expected: "56.9", boundary: 50 },
    { capacity: 60_000, tokens: 900, expected: "85", boundary: 75, free: true },
  ];

  for (const example of examples) {
    const input = {
      ...(example.free
        ? { freeContext: example.capacity }
        : { totalContext: example.capacity }),
      multiplier: 5,
      items: [
        ...Array.from({ length: 19 }, () => tool(example.tokens)),
        tool(0, { definitionInContext: false }),
      ],
    };
    const before = calculateLoadScore(input);
    assert.equal(before.itemCount, 19);

    const reveal = calculateFirstDefinitionCost(input, 19, example.tokens);
    const resultingSnapshot = {
      ...input,
      items: input.items.map((item, index) =>
        index === 19
          ? { ...item, tokens: example.tokens, definitionInContext: true }
          : item,
      ),
    };
    const revealed = calculateLoadScore(resultingSnapshot);
    assert.equal(reveal.firstDisclosure, true);
    assert.equal(reveal.itemCountDelta, 1);
    assert.equal(reveal.after.itemCount, 20);
    assert.equal(reveal.after.tokensUsed, example.tokens * 20);
    assert.equal(reveal.after.display, example.expected);
    assert.deepEqual(reveal.after, revealed);

    const eligible = resultingSnapshot.items.map((_, index) => index);
    const minimum = calculateMinimumReleaseCount(
      resultingSnapshot,
      example.boundary,
      eligible,
    );
    assertMatchesEnumeration(resultingSnapshot, example.boundary, eligible);
    const releasedIndexes = eligible
      .slice()
      .sort(
        (a, b) =>
          resultingSnapshot.items[b].tokens -
            resultingSnapshot.items[a].tokens || a - b,
      )
      .slice(0, minimum.count ?? 0);
    assert.equal(
      minimum.projectedScore,
      calculateLoadScore({
        ...resultingSnapshot,
        items: resultingSnapshot.items.map((item, index) =>
          releasedIndexes.includes(index) ? { ...item, loaded: false } : item,
        ),
      }).display,
    );
    assert.equal(reveal.after.contextCapacity, example.capacity);
  }
});

test("enumerates strict half-up boundaries, expansion, unknown capacity, and multiplier changes", () => {
  const tied = {
    totalContext: 1_000,
    multiplier: 5,
    items: [tool(97.8), tool(0)],
  };
  assert.equal(calculateLoadScore(tied).display, "25.5");
  assertMatchesEnumeration(tied, 25.5, [0, 1]);
  assert.equal(
    calculateMinimumReleaseCount(tied, 25.5, [0, 1]).status,
    "possible",
  );

  const hidden = {
    totalContext: 1_000,
    multiplier: 5,
    items: [tool(97.7), tool(0, { definitionInContext: false })],
  };
  const expanded = calculateFirstDefinitionCost(hidden, 1, 97.8);
  assert.equal(expanded.firstDisclosure, true);
  assert.equal(expanded.itemCountDelta, 1);
  const afterExpansion = {
    ...hidden,
    items: [tool(97.7), tool(97.8)],
  };
  assert.deepEqual(expanded.after, calculateLoadScore(afterExpansion));
  assertMatchesEnumeration(afterExpansion, 25, [0, 1]);

  const unknown = { multiplier: 5, items: [tool(10)] };
  assertMatchesEnumeration(unknown, 25, [0]);
  assert.deepEqual(calculateMinimumReleaseCount(unknown, 25, [0]), {
    status: "unknown",
    count: null,
    projectedScore: "unknown",
  });

  const changedMultiplier = {
    totalContext: 1_000,
    multiplier: 2.5,
    items: [tool(100), tool(40), tool(10)],
  };
  assertMatchesEnumeration(changedMultiplier, 25, [0, 1, 2]);
});

test("keeps measured residents in capacity and retained text in use; impossible differs from zero cost", () => {
  const measured = {
    freeContext: 800,
    multiplier: 5,
    items: [tool(200, { resident: true, residentTokens: 200 }), tool(100)],
  };
  const residentReveal = calculateFirstDefinitionCost(measured, 0, 400);
  assert.equal(residentReveal.after.contextCapacity, 1_000);
  assert.equal(residentReveal.after.tokensUsed, 500);
  assert.equal(residentReveal.itemCountDelta, 0);

  const retained = {
    totalContext: 1_000,
    multiplier: 5,
    items: [
      tool(400, { loaded: false, inContext: true }),
      tool(0, { definitionInContext: false }),
    ],
  };
  const retainedReveal = calculateFirstDefinitionCost(retained, 1, 100);
  const retainedSnapshot = {
    ...retained,
    items: [retained.items[0], tool(100)],
  };
  assert.equal(retainedReveal.after.tokensUsed, 500);
  assert.deepEqual(retainedReveal.after, calculateLoadScore(retainedSnapshot));
  assertMatchesEnumeration(retainedSnapshot, 25, [1]);
  assert.deepEqual(calculateMinimumReleaseCount(retainedSnapshot, 25, [1]), {
    status: "impossible",
    count: null,
    projectedScore: "100.5",
  });

  const alreadyBelow = {
    totalContext: 1_000,
    items: [tool(0)],
  };
  assert.deepEqual(calculateMinimumReleaseCount(alreadyBelow, 25, [0]), {
    status: "target-met",
    count: 0,
    projectedScore: "0.5",
  });
});
