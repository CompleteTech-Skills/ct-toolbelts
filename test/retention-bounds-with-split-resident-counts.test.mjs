import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateReleaseRetentionEnvelope } from "../packages/core/src/score-release-retention-envelope.ts";
import { compareRetentionUncertainty } from "../packages/core/src/score-retention-uncertainty.ts";

function splitCertainResidents(input) {
  const splitIndexes = new Set(
    input.items.flatMap((item, index) =>
      item.resident &&
      item.inContext === true &&
      (item.residentTokens === undefined ||
        item.residentTokens === item.tokens) &&
      !input.uncertainItemIndexes.includes(index) &&
      !input.eligibleItemIndexes.includes(index)
        ? [index]
        : [],
    ),
  );
  const keptIndexes = input.items.flatMap((_, index) =>
    splitIndexes.has(index) ? [] : [index],
  );
  const remap = new Map(
    keptIndexes.map((oldIndex, newIndex) => [oldIndex, newIndex]),
  );
  const splitResidentTokens = [...splitIndexes].reduce((sum, index) => {
    const item = input.items[index];
    return sum + (item.residentTokens ?? item.tokens);
  }, 0);

  return {
    ...input,
    items: keptIndexes.map((index) => input.items[index]),
    residentTokens: (input.residentTokens ?? 0) + splitResidentTokens,
    residentCount: (input.residentCount ?? 0) + splitIndexes.size,
    uncertainItemIndexes: input.uncertainItemIndexes.map((index) =>
      remap.get(index),
    ),
    eligibleItemIndexes: input.eligibleItemIndexes.map((index) =>
      remap.get(index),
    ),
  };
}

function directEndpointScore(input, retained, removed = []) {
  const retainedSet = new Set(retained);
  const removedSet = new Set(removed);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) => ({
      ...item,
      ...(input.uncertainItemIndexes.includes(index)
        ? { inContext: retainedSet.has(index) }
        : {}),
      ...(removedSet.has(index) ? { loaded: false } : {}),
    })),
  });
}

function bruteMinimumRelease(input, retained, boundary) {
  const initial = directEndpointScore(input, retained);
  if (initial.display === "unknown") {
    return { status: "unknown", count: null, projectedScore: "unknown" };
  }
  if (Number(initial.display) < boundary) {
    return { status: "target-met", count: 0, projectedScore: initial.display };
  }

  for (let count = 1; count <= input.eligibleItemIndexes.length; count += 1) {
    let bestScore;
    const visit = (start, removed) => {
      if (removed.length === count) {
        const score = directEndpointScore(input, retained, removed).display;
        if (
          Number(score) < boundary &&
          (bestScore === undefined || Number(score) < Number(bestScore))
        ) {
          bestScore = score;
        }
        return;
      }
      for (
        let index = start;
        index < input.eligibleItemIndexes.length;
        index += 1
      ) {
        visit(index + 1, [...removed, input.eligibleItemIndexes[index]]);
      }
    };
    visit(0, []);
    if (bestScore !== undefined) {
      return { status: "possible", count, projectedScore: bestScore };
    }
  }
  return {
    status: "impossible",
    count: null,
    projectedScore: directEndpointScore(
      input,
      retained,
      input.eligibleItemIndexes,
    ).display,
  };
}

function assertEquivalentRepresentation(input, boundary) {
  const aggregate = splitCertainResidents(input);
  const listedUncertainty = compareRetentionUncertainty(input);
  const aggregateUncertainty = compareRetentionUncertainty(aggregate);
  const listedEnvelope = calculateReleaseRetentionEnvelope({
    ...input,
    displayedBoundary: boundary,
  });
  const aggregateEnvelope = calculateReleaseRetentionEnvelope({
    ...aggregate,
    displayedBoundary: boundary,
  });

  for (const endpoint of ["noneRetained", "allRetained"]) {
    const retained =
      endpoint === "allRetained" ? input.uncertainItemIndexes : [];
    const listedDirect = directEndpointScore(input, retained);
    const aggregateRetained =
      endpoint === "allRetained" ? aggregate.uncertainItemIndexes : [];
    const aggregateDirect = directEndpointScore(aggregate, aggregateRetained);
    const listedScore = listedEnvelope[endpoint].score;
    const aggregateScore = aggregateEnvelope[endpoint].score;

    assert.deepEqual(listedUncertainty[endpoint], listedDirect);
    assert.deepEqual(aggregateUncertainty[endpoint], aggregateDirect);
    assert.deepEqual(listedScore, listedDirect);
    assert.deepEqual(aggregateScore, aggregateDirect);
    assert.equal(aggregateScore.contextCapacity, listedScore.contextCapacity);
    assert.equal(aggregateScore.itemCount, listedScore.itemCount);
    assert.equal(aggregateScore.tokensUsed, listedScore.tokensUsed);
    assert.equal(aggregateScore.level, listedScore.level);

    const expectedMinimum = bruteMinimumRelease(input, retained, boundary);
    const expectedAggregateMinimum = bruteMinimumRelease(
      aggregate,
      aggregateRetained,
      boundary,
    );
    assert.deepEqual(listedEnvelope[endpoint].minimumRelease, expectedMinimum);
    assert.deepEqual(
      aggregateEnvelope[endpoint].minimumRelease,
      expectedAggregateMinimum,
    );
    assert.deepEqual(
      aggregateEnvelope[endpoint].minimumRelease,
      listedEnvelope[endpoint].minimumRelease,
    );
  }
}

test("matches retention and release bounds when certain residents move to the aggregate", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 700,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      },
      {
        kind: "tool",
        tokens: 0,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 0,
      },
      { kind: "skill", tokens: 240, loaded: false, inContext: false },
      { kind: "tool", tokens: 200, loaded: true },
      { kind: "tool", tokens: 37, loaded: true },
    ],
    freeContext: 10_000,
    uncertainItemIndexes: [2],
    eligibleItemIndexes: [3, 4],
  };

  const unsplit = compareRetentionUncertainty(input);
  assert.ok(unsplit.noneRetained.rawScore > 24.95);
  assert.ok(unsplit.noneRetained.rawScore < 24.97);
  assert.equal(unsplit.noneRetained.display, "25");
  assertEquivalentRepresentation(input, 25);
});
