import test from "node:test";
import assert from "node:assert/strict";
import { measureEstimateSizeOrderErrors } from "../packages/core/src/estimate-size-order-errors.ts";

test("empty observations return empty groups and zero counts", () => {
  const result = measureEstimateSizeOrderErrors([]);

  assert.deepEqual(result, {
    groupCount: 0,
    strictReversalGroups: 0,
    estimatedTieGroups: 0,
    measuredTieGroups: 0,
    missingEvidenceGroups: 0,
    insufficientItemGroups: 0,
    exactFirstGroups: 0,
    pairCounts: {
      totalPairs: 0,
      concordantPairs: 0,
      strictReversalPairs: 0,
      estimatedTiePairs: 0,
      measuredTiePairs: 0,
      missingEvidencePairs: 0,
    },
    groups: [],
  });
});

test("detects strict reversal with expanded skill displacing a shorter tool definition", () => {
  const expandedSkillContext =
    "name: check-links\ndescription: Check links before release\ninstructions: Verify each link target returns a valid status code and report broken paths.";
  const shortToolContext = '{"name":"q","p":{"x":"s"}}';

  const result = measureEstimateSizeOrderErrors([
    {
      id: "synthetic-expanded-skill",
      context: expandedSkillContext,
      measuredTokens: 10,
      source: "synthetic:skill-vs-tool",
    },
    {
      id: "synthetic-short-tool",
      context: shortToolContext,
      measuredTokens: 18,
      source: "synthetic:skill-vs-tool",
    },
  ]);

  assert.equal(result.groupCount, 1);
  assert.equal(result.strictReversalGroups, 1);
  assert.equal(result.estimatedTieGroups, 0);
  assert.equal(result.measuredTieGroups, 0);
  assert.equal(result.missingEvidenceGroups, 0);
  assert.equal(result.exactFirstGroups, 0);

  assert.deepEqual(result.pairCounts, {
    totalPairs: 1,
    concordantPairs: 0,
    strictReversalPairs: 1,
    estimatedTiePairs: 0,
    measuredTiePairs: 0,
    missingEvidencePairs: 0,
  });

  const [group] = result.groups;
  assert.equal(group.source, "synthetic:skill-vs-tool");
  assert.equal(group.itemCount, 2);
  assert.equal(group.sampleCount, 2);
  assert.equal(group.unknownCount, 0);
  assert.equal(group.outcome, "strict-reversal");
  assert.equal(group.maxEstimatedTokens, 37);
  assert.equal(group.maxMeasuredTokens, 18);
  assert.deepEqual(group.estimatedFirstIds, ["synthetic-expanded-skill"]);
  assert.deepEqual(group.actualLargestIds, ["synthetic-short-tool"]);
  assert.deepEqual(group.displacingItems, [
    {
      id: "synthetic-expanded-skill",
      estimatedTokens: 37,
      measuredTokens: 10,
      measuredDifference: 8,
    },
  ]);
  assert.equal(group.maxMeasuredDifference, 8);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(expandedSkillContext), false);
  assert.equal(serialized.includes(shortToolContext), false);
  assert.equal(serialized.includes("context"), false);
});

test("reports multiple displacing items ordered by measured difference descending", () => {
  const result = measureEstimateSizeOrderErrors([
    {
      id: "synthetic-actual-largest",
      context: "abcdefgh", // 2
      measuredTokens: 20,
      source: "synthetic:multi-displace",
    },
    {
      id: "synthetic-displacer-small-gap",
      context: "a".repeat(20), // 5
      measuredTokens: 12, // diff 8
      source: "synthetic:multi-displace",
    },
    {
      id: "synthetic-displacer-large-gap",
      context: "a".repeat(20), // 5
      measuredTokens: 4, // diff 16
      source: "synthetic:multi-displace",
    },
  ]);

  const [group] = result.groups;
  assert.equal(group.outcome, "strict-reversal");
  assert.deepEqual(group.estimatedFirstIds, [
    "synthetic-displacer-large-gap",
    "synthetic-displacer-small-gap",
  ]);
  assert.deepEqual(group.actualLargestIds, ["synthetic-actual-largest"]);
  assert.deepEqual(group.displacingItems, [
    {
      id: "synthetic-displacer-large-gap",
      estimatedTokens: 5,
      measuredTokens: 4,
      measuredDifference: 16,
    },
    {
      id: "synthetic-displacer-small-gap",
      estimatedTokens: 5,
      measuredTokens: 12,
      measuredDifference: 8,
    },
  ]);
  assert.equal(group.maxMeasuredDifference, 16);
  assert.deepEqual(group.pairCounts, {
    totalPairs: 3,
    concordantPairs: 0,
    strictReversalPairs: 2,
    estimatedTiePairs: 1,
    measuredTiePairs: 0,
    missingEvidencePairs: 0,
  });
});

test("separates estimated ties from strict reversals when actual largest shares top estimate", () => {
  const result = measureEstimateSizeOrderErrors([
    {
      id: "synthetic-tool-actual-largest",
      context: "abcd", // 1
      measuredTokens: 9,
      source: "synthetic:estimated-tie",
    },
    {
      id: "synthetic-skill-tied-estimate",
      context: "efgh", // 1
      measuredTokens: 2,
      source: "synthetic:estimated-tie",
    },
  ]);

  assert.equal(result.strictReversalGroups, 0);
  assert.equal(result.estimatedTieGroups, 1);

  const [group] = result.groups;
  assert.equal(group.outcome, "estimated-tie");
  assert.deepEqual(group.estimatedFirstIds, [
    "synthetic-skill-tied-estimate",
    "synthetic-tool-actual-largest",
  ]);
  assert.deepEqual(group.actualLargestIds, ["synthetic-tool-actual-largest"]);
  assert.deepEqual(group.displacingItems, [
    {
      id: "synthetic-skill-tied-estimate",
      estimatedTokens: 1,
      measuredTokens: 2,
      measuredDifference: 7,
    },
  ]);
  assert.equal(group.maxMeasuredDifference, 7);
  assert.deepEqual(group.pairCounts, {
    totalPairs: 1,
    concordantPairs: 0,
    strictReversalPairs: 0,
    estimatedTiePairs: 1,
    measuredTiePairs: 0,
    missingEvidencePairs: 0,
  });
});

test("handles a shared measured maximum without flagging a false displacement", () => {
  const result = measureEstimateSizeOrderErrors([
    {
      id: "synthetic-max-a",
      context: "a".repeat(12), // 3
      measuredTokens: 10,
      source: "synthetic:shared-max",
    },
    {
      id: "synthetic-max-b",
      context: "a".repeat(16), // 4
      measuredTokens: 10,
      source: "synthetic:shared-max",
    },
    {
      id: "synthetic-smaller",
      context: "abcd", // 1
      measuredTokens: 2,
      source: "synthetic:shared-max",
    },
  ]);

  assert.equal(result.strictReversalGroups, 0);
  assert.equal(result.estimatedTieGroups, 0);
  assert.equal(result.measuredTieGroups, 1);

  const [group] = result.groups;
  assert.equal(group.outcome, "measured-tie");
  assert.deepEqual(group.estimatedFirstIds, ["synthetic-max-b"]);
  assert.deepEqual(group.actualLargestIds, [
    "synthetic-max-a",
    "synthetic-max-b",
  ]);
  assert.deepEqual(group.displacingItems, []);
  assert.equal(group.maxMeasuredDifference, 0);
  assert.deepEqual(group.pairCounts, {
    totalPairs: 3,
    concordantPairs: 2,
    strictReversalPairs: 0,
    estimatedTiePairs: 0,
    measuredTiePairs: 1,
    missingEvidencePairs: 0,
  });
});

test("handles zero measured and estimated counts accurately", () => {
  const result = measureEstimateSizeOrderErrors([
    {
      id: "synthetic-zero-est-nonzero-meas",
      context: "", // 0
      measuredTokens: 3,
      source: "synthetic:zero-reversal",
    },
    {
      id: "synthetic-nonzero-est-zero-meas",
      context: "abcd", // 1
      measuredTokens: 0,
      source: "synthetic:zero-reversal",
    },
    {
      id: "synthetic-both-zero-a",
      context: "", // 0
      measuredTokens: -0,
      source: "synthetic:zero-tie",
    },
    {
      id: "synthetic-both-zero-b",
      context: "", // 0
      measuredTokens: 0,
      source: "synthetic:zero-tie",
    },
  ]);

  assert.equal(result.strictReversalGroups, 1);
  assert.equal(result.measuredTieGroups, 1);

  const reversal = result.groups.find(
    (group) => group.source === "synthetic:zero-reversal",
  );
  assert.equal(reversal.outcome, "strict-reversal");
  assert.deepEqual(reversal.displacingItems, [
    {
      id: "synthetic-nonzero-est-zero-meas",
      estimatedTokens: 1,
      measuredTokens: 0,
      measuredDifference: 3,
    },
  ]);
  assert.equal(Object.is(reversal.displacingItems[0].measuredTokens, 0), true);

  const tie = result.groups.find(
    (group) => group.source === "synthetic:zero-tie",
  );
  assert.equal(tie.outcome, "measured-tie");
  assert.equal(Object.is(tie.maxMeasuredTokens, 0), true);
  assert.equal(Object.is(tie.maxEstimatedTokens, 0), true);
  assert.deepEqual(tie.displacingItems, []);
});

test("never compares items across different supplied observation groups", () => {
  const result = measureEstimateSizeOrderErrors([
    {
      id: "synthetic-group-a-large-est",
      context: "a".repeat(40), // 10
      measuredTokens: 1,
      source: "synthetic:group-a",
    },
    {
      id: "synthetic-group-b-small-est",
      context: "abcd", // 1
      measuredTokens: 20,
      source: "synthetic:group-b",
    },
  ]);

  assert.equal(result.groupCount, 2);
  assert.equal(result.strictReversalGroups, 0);
  assert.equal(result.insufficientItemGroups, 2);
  assert.equal(result.pairCounts.totalPairs, 0);
  assert.deepEqual(
    result.groups.map((group) => group.source),
    ["synthetic:group-a", "synthetic:group-b"],
  );
  assert.equal(result.groups[0].outcome, "insufficient-items");
  assert.equal(result.groups[1].outcome, "insufficient-items");
});

test("marks groups with no measurements or partial measurements as missing-evidence", () => {
  const result = measureEstimateSizeOrderErrors([
    {
      id: "synthetic-unmeasured-1",
      context: "a".repeat(20), // 5
      measuredTokens: null,
      source: "synthetic:no-measurements",
    },
    {
      id: "synthetic-unmeasured-2",
      context: "abcd", // 1
      source: "synthetic:no-measurements",
    },
    {
      id: "synthetic-partial-measured-1",
      context: "a".repeat(20), // 5
      measuredTokens: 2,
      source: "synthetic:partial-measurements",
    },
    {
      id: "synthetic-partial-measured-2",
      context: "abcd", // 1
      measuredTokens: 10,
      source: "synthetic:partial-measurements",
    },
    {
      id: "synthetic-partial-unknown",
      context: "abcdefgh", // 2
      measuredTokens: undefined,
      source: "synthetic:partial-measurements",
    },
  ]);

  assert.equal(result.missingEvidenceGroups, 2);
  assert.equal(result.strictReversalGroups, 0);

  const noMeasurements = result.groups.find(
    (group) => group.source === "synthetic:no-measurements",
  );
  assert.equal(noMeasurements.outcome, "missing-evidence");
  assert.equal(noMeasurements.sampleCount, 0);
  assert.equal(noMeasurements.unknownCount, 2);
  assert.equal(noMeasurements.maxMeasuredTokens, null);
  assert.deepEqual(noMeasurements.actualLargestIds, []);
  assert.deepEqual(noMeasurements.displacingItems, []);
  assert.equal(noMeasurements.maxMeasuredDifference, 0);
  assert.deepEqual(noMeasurements.pairCounts, {
    totalPairs: 1,
    concordantPairs: 0,
    strictReversalPairs: 0,
    estimatedTiePairs: 0,
    measuredTiePairs: 0,
    missingEvidencePairs: 1,
  });

  const partial = result.groups.find(
    (group) => group.source === "synthetic:partial-measurements",
  );
  assert.equal(partial.outcome, "missing-evidence");
  assert.equal(partial.sampleCount, 2);
  assert.equal(partial.unknownCount, 1);
  assert.equal(partial.maxMeasuredTokens, 10);
  assert.deepEqual(partial.actualLargestIds, ["synthetic-partial-measured-2"]);
  assert.deepEqual(partial.displacingItems, []);
  assert.equal(partial.maxMeasuredDifference, 0);
  assert.deepEqual(partial.pairCounts, {
    totalPairs: 3,
    concordantPairs: 0,
    strictReversalPairs: 1,
    estimatedTiePairs: 0,
    measuredTiePairs: 0,
    missingEvidencePairs: 2,
  });
});

test("reports exact-first when the unique actual largest has the unique highest estimate", () => {
  const result = measureEstimateSizeOrderErrors([
    {
      id: "synthetic-largest",
      context: "a".repeat(24), // 6
      measuredTokens: 12,
      source: "synthetic:exact",
    },
    {
      id: "synthetic-smaller",
      context: "a".repeat(8), // 2
      measuredTokens: 4,
      source: "synthetic:exact",
    },
  ]);

  assert.equal(result.exactFirstGroups, 1);
  assert.equal(result.strictReversalGroups, 0);
  assert.deepEqual(result.groups[0].displacingItems, []);
  assert.equal(result.groups[0].maxMeasuredDifference, 0);
  assert.equal(result.groups[0].pairCounts.concordantPairs, 1);
});

test("produces identical output across input permutations and does not mutate inputs", () => {
  const a = Object.freeze({
    id: "synthetic-alpha",
    context: "a".repeat(24), // 6
    measuredTokens: 3,
    source: "synthetic:perm-b",
  });
  const b = Object.freeze({
    id: "synthetic-beta",
    context: "abcd", // 1
    measuredTokens: 10,
    source: "synthetic:perm-b",
  });
  const c = Object.freeze({
    id: "synthetic-gamma",
    context: "a".repeat(24), // 6
    measuredTokens: 1,
    source: "synthetic:perm-b",
  });
  const d = Object.freeze({
    id: "synthetic-delta",
    context: "abcd", // 1
    measuredTokens: 5,
    source: "synthetic:perm-a",
  });

  const permutations = [
    [a, b, c, d],
    [d, c, b, a],
    [b, d, a, c],
    [c, b, d, a],
  ];

  const baseline = measureEstimateSizeOrderErrors(
    Object.freeze(permutations[0]),
  );
  for (const permutation of permutations.slice(1)) {
    assert.deepEqual(
      measureEstimateSizeOrderErrors(Object.freeze(permutation)),
      baseline,
    );
  }
});

test("rejects invalid observations without echoing context text", () => {
  const privateContext = "synthetic-private-context-do-not-echo";

  assert.throws(
    () =>
      measureEstimateSizeOrderErrors([
        {
          id: "synthetic-invalid",
          context: privateContext,
          measuredTokens: -1,
          source: "synthetic:invalid",
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(privateContext), false);
      return true;
    },
  );
});
