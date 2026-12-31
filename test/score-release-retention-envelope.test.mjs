import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateReleaseRetentionEnvelope } from "../packages/core/src/score-release-retention-envelope.ts";

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function scoreAt(input, retainedIndexes, removedIndexes = []) {
  const retained = new Set(retainedIndexes);
  const removed = new Set(removedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) => ({
      ...item,
      ...(input.uncertainItemIndexes.includes(index)
        ? { inContext: retained.has(index) }
        : {}),
      ...(removed.has(index) ? { loaded: false } : {}),
    })),
  });
}

function bruteEndpoint(input, retainedIndexes) {
  const baseline = scoreAt(input, retainedIndexes);
  if (baseline.display === "unknown") {
    return { status: "unknown", count: null, projectedScore: "unknown" };
  }
  if (Number(baseline.display) < input.displayedBoundary) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
    };
  }

  let best;
  let finalScore = baseline.display;
  const count = input.eligibleItemIndexes.length;
  for (let mask = 1; mask < 2 ** count; mask += 1) {
    const removed = input.eligibleItemIndexes.filter(
      (_, bit) => mask & (1 << bit),
    );
    const score = scoreAt(input, retainedIndexes, removed);
    if (removed.length === count) finalScore = score.display;
    if (Number(score.display) >= input.displayedBoundary) continue;
    if (!best || removed.length < best.count) {
      best = { count: removed.length, projectedScore: score.display };
    }
  }
  return best
    ? { status: "possible", ...best }
    : {
        status: "impossible",
        count: null,
        projectedScore: finalScore,
      };
}

test("preserves the five documented baseline scores", () => {
  const examples = [
    [tools(Array(20).fill(900)), { totalContext: 1_000_000 }, "14.5"],
    [tools(Array(20).fill(300)), { totalContext: 200_000 }, "17.5"],
    [tools(Array(20).fill(900)), { totalContext: 200_000 }, "32.5"],
    [tools(Array(20).fill(300)), { freeContext: 32_000 }, "56.9"],
    [tools(Array(20).fill(900)), { freeContext: 60_000 }, "85"],
  ];
  for (const [items, capacity, display] of examples) {
    const result = calculateReleaseRetentionEnvelope({
      items,
      ...capacity,
      displayedBoundary: 25,
      uncertainItemIndexes: [],
      eligibleItemIndexes: items.map((_, index) => index),
    });
    assert.equal(result.noneRetained.score.display, display);
    assert.equal(result.allRetained.score.display, display);
  }
});

test("matches exhaustive retention subsets and eligible removals", async (t) => {
  const input = {
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "tool", tokens: 80, loaded: false, inContext: false },
      { kind: "skill", tokens: 200, loaded: false, inContext: false },
      { kind: "tool", tokens: 50, loaded: true },
      { kind: "tool", tokens: 25, loaded: true },
    ],
    totalContext: 700,
    multiplier: 5,
    displayedBoundary: 35,
    uncertainItemIndexes: [1, 2],
    eligibleItemIndexes: [0, 3, 4],
  };
  const actual = calculateReleaseRetentionEnvelope(input);
  for (let mask = 0; mask < 1 << input.uncertainItemIndexes.length; mask += 1) {
    const retained = input.uncertainItemIndexes.filter(
      (_, bit) => mask & (1 << bit),
    );
    await t.test(`retention subset ${retained.join(",") || "empty"}`, () => {
      const expectedScore = scoreAt(input, retained);
      const expectedMinimum = bruteEndpoint(input, retained);
      const actualEndpoint =
        mask === 0 ? actual.noneRetained : actual.allRetained;
      if (mask !== 0 && mask !== (1 << input.uncertainItemIndexes.length) - 1) {
        const removedSets = [];
        for (
          let releases = 0;
          releases < 1 << input.eligibleItemIndexes.length;
          releases += 1
        ) {
          removedSets.push(
            input.eligibleItemIndexes.filter((_, bit) => releases & (1 << bit)),
          );
        }
        for (const removed of removedSets) {
          assert.equal(
            scoreAt(input, retained, removed).display,
            calculateLoadScore({
              ...input,
              items: input.items.map((item, index) => ({
                ...item,
                ...(input.uncertainItemIndexes.includes(index)
                  ? { inContext: retained.includes(index) }
                  : {}),
                ...(removed.includes(index) ? { loaded: false } : {}),
              })),
            }).display,
          );
        }
        return;
      }
      assert.equal(actualEndpoint.score.display, expectedScore.display);
      assert.deepEqual(actualEndpoint.minimumRelease, expectedMinimum);
    });
  }
});

test("endpoint results include unknown capacity and impossible targets", () => {
  const unknown = calculateReleaseRetentionEnvelope({
    items: [{ kind: "skill", tokens: 20, loaded: false, inContext: false }],
    displayedBoundary: 1,
    uncertainItemIndexes: [0],
    eligibleItemIndexes: [],
  });
  assert.equal(unknown.noneRetained.minimumRelease.status, "unknown");
  assert.equal(unknown.allRetained.minimumRelease.projectedScore, "unknown");

  const impossible = calculateReleaseRetentionEnvelope({
    items: [
      { kind: "tool", tokens: 20, loaded: true },
      { kind: "skill", tokens: 10, loaded: false, inContext: false },
      {
        kind: "tool",
        tokens: 1_000,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext: 60,
    displayedBoundary: 10,
    uncertainItemIndexes: [1],
    eligibleItemIndexes: [2],
  });
  assert.equal(impossible.noneRetained.minimumRelease.status, "impossible");
  assert.equal(impossible.allRetained.minimumRelease.status, "impossible");
});

test("handles half-up ties, zero multiplier, hidden definitions and residents", () => {
  const tie = calculateReleaseRetentionEnvelope({
    items: [
      ...tools(Array(49).fill(0)),
      { kind: "skill", tokens: 0, loaded: false },
    ],
    totalContext: 100,
    displayedBoundary: 25,
    uncertainItemIndexes: [49],
    eligibleItemIndexes: [0],
  });
  assert.equal(tie.noneRetained.score.display, "24.5");
  assert.equal(tie.noneRetained.minimumRelease.status, "target-met");
  assert.equal(tie.allRetained.score.display, "25");
  assert.equal(tie.allRetained.minimumRelease.status, "possible");

  const zero = calculateReleaseRetentionEnvelope({
    items: [
      { kind: "tool", tokens: 0, loaded: true },
      { kind: "skill", tokens: 0, loaded: false, inContext: false },
    ],
    totalContext: 100,
    multiplier: 0,
    displayedBoundary: 0.5,
    uncertainItemIndexes: [1],
    eligibleItemIndexes: [0],
  });
  assert.equal(zero.noneRetained.minimumRelease.status, "possible");
  assert.equal(zero.allRetained.minimumRelease.status, "impossible");

  const resident = calculateReleaseRetentionEnvelope({
    items: [
      {
        kind: "skill",
        tokens: 1_200,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      },
      { kind: "tool", tokens: 700, loaded: false, inContext: false },
      { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
    ],
    freeContext: 8_000,
    displayedBoundary: 10,
    uncertainItemIndexes: [1],
    eligibleItemIndexes: [2],
  });
  assert.equal(resident.noneRetained.score.contextCapacity, 8_200);
  assert.equal(resident.allRetained.score.contextCapacity, 8_200);
  assert.equal(resident.noneRetained.score.tokensUsed, 1_200);
});

test("keeps measured resident tokens in both retention endpoints", () => {
  const result = calculateReleaseRetentionEnvelope({
    items: [
      {
        kind: "skill",
        tokens: 100,
        loaded: false,
        inContext: false,
        resident: true,
      },
      { kind: "tool", tokens: 20, loaded: true },
    ],
    freeContext: 100,
    displayedBoundary: 30,
    uncertainItemIndexes: [0],
    eligibleItemIndexes: [1],
  });

  assert.equal(result.noneRetained.score.contextCapacity, 200);
  assert.equal(result.allRetained.score.contextCapacity, 200);
  assert.equal(result.noneRetained.score.display, "25.5");
  assert.equal(result.noneRetained.minimumRelease.status, "target-met");
  assert.equal(result.noneRetained.minimumRelease.count, 0);
});

test("rejects overlap between retention uncertainty and release eligibility", () => {
  assert.throws(
    () =>
      calculateReleaseRetentionEnvelope({
        items: [{ kind: "skill", tokens: 1, loaded: false, inContext: false }],
        totalContext: 10,
        displayedBoundary: 1,
        uncertainItemIndexes: [0],
        eligibleItemIndexes: [0],
      }),
    /must be disjoint/,
  );
});
