import test from "node:test";
import assert from "node:assert/strict";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";
import { summarizeEstimateUnderstatementTail } from "../packages/core/src/estimate-understatement-tail.ts";

function observation(
  id,
  estimatedTokens,
  measuredTokens,
  source = "synthetic:test",
) {
  return {
    id,
    context: "x".repeat(estimatedTokens * 4),
    measuredTokens,
    source,
  };
}

function summarize(observations) {
  return summarizeEstimateUnderstatementTail(
    compareItemEstimates(observations),
  );
}

test("a single large miss remains visible among many accurate measurements", () => {
  const observations = Array.from({ length: 99 }, (_, index) =>
    observation(`synthetic-accurate-${index}`, 1, 1),
  );
  observations.push(observation("synthetic-large-miss", 1, 101));

  const result = summarize(observations);

  assert.equal(result.sampleCount, 100);
  assert.equal(result.meanAbsoluteError, 1);
  assert.equal(result.underestimatedCount, 1);
  assert.equal(result.totalMissingTokens, 100);
  assert.deepEqual(result.largestShortfalls, [
    {
      source: "synthetic:test",
      id: "synthetic-large-miss",
      occurrence: 1,
      shortfallTokens: 100,
    },
  ]);
});

test("includes all tied shortfalls at the half-total cutoff", () => {
  const result = summarize([
    observation("synthetic-tied-a", 1, 7),
    observation("synthetic-tied-b", 1, 7),
    observation("synthetic-smaller", 1, 3),
  ]);

  assert.equal(result.totalMissingTokens, 14);
  assert.deepEqual(
    result.largestShortfalls.map(({ id, shortfallTokens }) => ({
      id,
      shortfallTokens,
    })),
    [
      { id: "synthetic-tied-a", shortfallTokens: 6 },
      { id: "synthetic-tied-b", shortfallTokens: 6 },
    ],
  );
});

test("overestimates do not count as missing tokens", () => {
  const result = summarize([observation("synthetic-overestimate", 8, 2)]);

  assert.equal(result.underestimatedCount, 0);
  assert.equal(result.totalMissingTokens, 0);
  assert.deepEqual(result.largestShortfalls, []);
});

test("measured zero is counted while unknown measurements remain separate", () => {
  const result = summarize([
    observation("synthetic-zero", 0, 0),
    { id: "synthetic-unknown", context: "x", source: "synthetic:test" },
  ]);

  assert.equal(result.sampleCount, 1);
  assert.equal(result.unknownCount, 1);
  assert.equal(result.underestimatedCount, 0);
  assert.equal(result.totalMissingTokens, 0);
  assert.deepEqual(result.largestShortfalls, []);
});

test("an entirely unknown batch has no measured tail", () => {
  const result = summarize([
    { id: "synthetic-unknown-a", context: "x", source: "synthetic:test" },
    {
      id: "synthetic-unknown-b",
      context: "xxxx",
      measuredTokens: null,
      source: "synthetic:test",
    },
  ]);

  assert.equal(result.sampleCount, 0);
  assert.equal(result.unknownCount, 2);
  assert.equal(result.meanAbsoluteError, null);
  assert.equal(result.underestimatedCount, 0);
  assert.equal(result.totalMissingTokens, 0);
  assert.deepEqual(result.largestShortfalls, []);
});

test("repeated source and id observations retain distinct occurrence identities", () => {
  const result = summarize([
    observation("synthetic-repeat", 1, 4, "synthetic:repeat"),
    observation("synthetic-repeat", 1, 4, "synthetic:repeat"),
  ]);

  assert.deepEqual(
    result.largestShortfalls.map(({ source, id, occurrence }) => ({
      source,
      id,
      occurrence,
    })),
    [
      { source: "synthetic:repeat", id: "synthetic-repeat", occurrence: 1 },
      { source: "synthetic:repeat", id: "synthetic-repeat", occurrence: 2 },
    ],
  );
  assert.equal(JSON.stringify(result).includes("context"), false);
});
