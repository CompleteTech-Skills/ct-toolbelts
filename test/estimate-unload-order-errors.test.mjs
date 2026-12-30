import test from "node:test";
import assert from "node:assert/strict";
import { analyzeEstimateUnloadOrder } from "../packages/core/src/estimate-unload-order-errors.ts";

const sample = (id, context, measuredTokens) => ({
  id,
  context,
  measuredTokens,
  source: `synthetic:${id}`,
});

test("synthetic exact agreement counts correctly ordered pairs and shared leaders", () => {
  const result = analyzeEstimateUnloadOrder([
    sample("small", "a", 1),
    sample("middle", "abcde", 2),
    sample("large", "abcdefghi", 3),
  ]);

  assert.deepEqual(result, {
    measuredItemCount: 3,
    unknownObservationCount: 0,
    unknownIds: [],
    pairCounts: {
      total: 3,
      correctlyOrdered: 3,
      reversed: 0,
      estimateTies: 0,
      measuredTies: 0,
    },
    estimatedLeaderIds: ["large"],
    measuredLeaderIds: ["large"],
    missedMeasuredLeaderIds: [],
  });
});

test("synthetic reversed order counts a reversal and reports the missed measured leader", () => {
  const result = analyzeEstimateUnloadOrder([
    sample("measured-largest", "a", 10),
    sample("estimated-largest", "abcdefgh", 1),
  ]);

  assert.equal(result.pairCounts.total, 1);
  assert.equal(result.pairCounts.correctlyOrdered, 0);
  assert.equal(result.pairCounts.reversed, 1);
  assert.deepEqual(result.estimatedLeaderIds, ["estimated-largest"]);
  assert.deepEqual(result.measuredLeaderIds, ["measured-largest"]);
  assert.deepEqual(result.missedMeasuredLeaderIds, ["measured-largest"]);
});

test("synthetic rounding ties count separately from measured ties", () => {
  const result = analyzeEstimateUnloadOrder([
    sample("rounded-a", "a", 2),
    sample("rounded-b", "b", 1),
    sample("measured-tie", "abcdefgh", 2),
  ]);

  assert.equal(result.pairCounts.total, 3);
  assert.equal(result.pairCounts.correctlyOrdered, 1);
  assert.equal(result.pairCounts.reversed, 0);
  assert.equal(result.pairCounts.estimateTies, 1);
  assert.equal(result.pairCounts.measuredTies, 1);
  assert.deepEqual(result.estimatedLeaderIds, ["measured-tie"]);
  assert.deepEqual(result.measuredLeaderIds, ["measured-tie", "rounded-a"]);
  assert.deepEqual(result.missedMeasuredLeaderIds, ["rounded-a"]);
});

test("synthetic shared first place only misses measured leaders outside estimated leaders", () => {
  const result = analyzeEstimateUnloadOrder([
    sample("shared-leader", "abcdefgh", 10),
    sample("estimated-co-leader", "abcdefgh", 9),
    sample("missed-co-leader", "abcd", 10),
  ]);

  assert.deepEqual(result.estimatedLeaderIds, [
    "estimated-co-leader",
    "shared-leader",
  ]);
  assert.deepEqual(result.measuredLeaderIds, [
    "missed-co-leader",
    "shared-leader",
  ]);
  assert.deepEqual(result.missedMeasuredLeaderIds, ["missed-co-leader"]);
});

test("synthetic partial observations exclude unknown values instead of treating them as zero", () => {
  const result = analyzeEstimateUnloadOrder([
    sample("known", "abcd", 0),
    sample("unknown-null", "abcdefgh", null),
    {
      id: "unknown-omitted",
      context: "abcdefgh",
      source: "synthetic:unknown-omitted",
    },
  ]);

  assert.equal(result.measuredItemCount, 1);
  assert.equal(result.unknownObservationCount, 2);
  assert.deepEqual(result.unknownIds, ["unknown-null", "unknown-omitted"]);
  assert.deepEqual(result.pairCounts, {
    total: 0,
    correctlyOrdered: 0,
    reversed: 0,
    estimateTies: 0,
    measuredTies: 0,
  });
  assert.deepEqual(result.estimatedLeaderIds, ["known"]);
  assert.deepEqual(result.measuredLeaderIds, ["known"]);
  assert.deepEqual(result.missedMeasuredLeaderIds, []);
});

test("synthetic result is invariant to input permutation", () => {
  const observations = [
    sample("a", "a", 5),
    sample("b", "abcd", 5),
    sample("c", "abcdefgh", 1),
    sample("d", "abcdefghijkl", null),
  ];

  assert.deepEqual(
    analyzeEstimateUnloadOrder(observations),
    analyzeEstimateUnloadOrder([...observations].reverse()),
  );
});
