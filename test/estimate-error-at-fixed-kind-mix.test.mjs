import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateErrorAtFixedKindMix } from "../packages/core/src/estimate-error-at-fixed-kind-mix.ts";

function observation(id, kind, context, measuredTokens) {
  return {
    id: `synthetic:${id}`,
    kind,
    context,
    measuredTokens,
    source: "synthetic:fixed-kind-mix",
  };
}

test("fixed first-set mix separates kind mix from within-kind error changes", () => {
  // Synthetic values: observed ordering reverses after both sets use the first mix.
  const first = [
    observation("first-skill-a", "skill", "abcd", 1),
    observation("first-skill-b", "skill", "abcd", 1),
    observation("first-skill-c", "skill", "abcd", 1),
    observation("first-tool", "tool", "a".repeat(44), 1),
  ];
  const second = [
    observation("second-skill", "skill", "a".repeat(20), 1),
    observation("second-tool-a", "tool", "abcd", 1),
    observation("second-tool-b", "tool", "abcd", 1),
    observation("second-tool-c", "tool", "abcd", 1),
  ];

  const result = reportEstimateErrorAtFixedKindMix(first, second);

  assert.equal(result.first.meanAbsoluteError, 2.5);
  assert.equal(result.second.meanAbsoluteError, 1);
  assert.deepEqual(result.adjustedComparison, {
    weights: { skill: 0.75, tool: 0.25 },
    firstMeanAbsoluteError: 2.5,
    secondMeanAbsoluteError: 3,
  });
  assert.deepEqual(
    [result.first.kinds.skill.sampleCount, result.first.kinds.tool.sampleCount],
    [3, 1],
  );
  assert.deepEqual(
    [
      result.second.kinds.skill.sampleCount,
      result.second.kinds.tool.sampleCount,
    ],
    [1, 3],
  );
});

test("equal measured mixes keep each set's observed mean under standardization", () => {
  const first = [
    observation("first-skill", "skill", "abcd", 2),
    observation("first-tool", "tool", "a".repeat(8), 2),
  ];
  const second = [
    observation("second-skill", "skill", "a".repeat(12), 2),
    observation("second-tool", "tool", "abcd", 2),
  ];

  const result = reportEstimateErrorAtFixedKindMix(first, second);

  assert.deepEqual(result.adjustedComparison, {
    weights: { skill: 0.5, tool: 0.5 },
    firstMeanAbsoluteError: result.first.meanAbsoluteError,
    secondMeanAbsoluteError: result.second.meanAbsoluteError,
  });
  assert.equal(result.first.meanAbsoluteError, 0.5);
  assert.equal(result.second.meanAbsoluteError, 1);
});

test("preserves measured zero, counts missing readings, and withholds incomplete adjustment", () => {
  const first = [
    observation("zero-skill", "skill", "", 0),
    observation("missing-skill", "skill", "abcd", null),
    observation("missing-tool", "tool", "abcd"),
  ];
  const second = [
    observation("measured-skill", "skill", "abcd", 1),
    observation("missing-tool", "tool", "abcd", undefined),
  ];

  const result = reportEstimateErrorAtFixedKindMix(first, second);

  assert.equal(result.first.sampleCount, 1);
  assert.equal(result.first.unknownCount, 2);
  assert.equal(result.first.meanAbsoluteError, 0);
  assert.equal(result.first.kinds.skill.sampleCount, 1);
  assert.equal(result.first.kinds.skill.unknownCount, 1);
  assert.equal(result.first.kinds.tool.sampleCount, 0);
  assert.equal(result.first.kinds.tool.unknownCount, 1);
  assert.equal(result.second.sampleCount, 1);
  assert.equal(result.second.unknownCount, 1);
  assert.equal(result.second.meanAbsoluteError, 0);
  assert.equal(result.adjustedComparison, null);
});

test("rejects non-array observation sets", () => {
  assert.throws(() => reportEstimateErrorAtFixedKindMix(null, []), TypeError);
  assert.throws(() => reportEstimateErrorAtFixedKindMix([], {}), TypeError);
});
