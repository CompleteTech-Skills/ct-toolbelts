import test from "node:test";
import assert from "node:assert/strict";
import { comparePeakOccupancy } from "../packages/core/src/estimate-peak-occupancy.ts";
import { summarizeMissingReadingBounds } from "../packages/core/src/estimate-missing-reading-bounds.ts";

const source = "synthetic:peak-evidence-completion";

const reading = (id, context, measuredTokens) => ({
  id,
  context,
  ...(measuredTokens === undefined ? {} : { measuredTokens }),
  source,
});

test("missing growth evidence proves overflow, then completion resolves a different measured peak", () => {
  const initialSnapshots = [
    {
      label: "skill-description",
      observations: [reading("skill", "desc!", 3)], // ceil(5 / 4) = 2
    },
    {
      label: "skill-grown-tool-lookup",
      observations: [
        reading("skill", "instructions-long", 7), // ceil(17 / 4) = 5
        reading("tool", "lookup-schema", undefined), // ceil(13 / 4) = 4
      ],
    },
    {
      label: "lookup-results",
      observations: [
        reading("skill", "desc!", 3), // 2
        reading("tool", "lookup-schema", 1), // 4
        reading("results", "result-items-long", undefined), // ceil(17 / 4) = 5
      ],
    },
    {
      label: "after-unload-retained-skill",
      observations: [
        reading("skill", "desc!", 3), // still resident: 2
        reading("tool", "lookup-schema", 1), // 4
        reading("results", "result-items-longer-xxxxx", undefined), // ceil(25 / 4) = 7
      ],
    },
  ];

  const partialPeak = comparePeakOccupancy(initialSnapshots);
  const partialBound = summarizeMissingReadingBounds([
    {
      name: "expanded-skill-and-tool",
      budgetTokens: 6,
      observations: initialSnapshots[1].observations,
    },
  ]).groups[0];

  assert.equal(partialPeak.coverageStatus, "partial");
  assert.equal(partialPeak.isDefinitivePeakClaim, false);
  assert.equal(partialPeak.measuredPeak, null);
  assert.equal(partialPeak.peakComparison, null);
  assert.deepEqual(partialPeak.estimatedPeak, {
    tokens: 13,
    firstIndex: 3,
    firstLabel: "after-unload-retained-skill",
    indices: [3],
    labels: ["after-unload-retained-skill"],
  });
  assert.deepEqual(partialBound, {
    name: "expanded-skill-and-tool",
    evidence: "fixture",
    budgetTokens: 6,
    itemCount: 2,
    measuredCount: 1,
    missingCount: 1,
    estimatedTokens: 9,
    measuredTokens: null,
    measuredLowerBound: 7,
    additionalTokensToExceedBudget: 0,
    actualError: null,
    estimatedMargin: -3,
    measuredMargin: null,
    status: "incomplete-proven-overflow",
  });
  assert.ok(
    partialBound.measuredLowerBound > partialPeak.snapshots[0].measuredTokens,
  );

  const completionReadings = [
    { key: "1:tool", index: 1, id: "tool", measuredTokens: 1 },
    { key: "2:results", index: 2, id: "results", measuredTokens: 1 },
    { key: "3:results", index: 3, id: "results", measuredTokens: 2 },
  ];
  const completionOrders = [
    ["1:tool", "2:results", "3:results"],
    ["3:results", "1:tool", "2:results"],
  ];
  for (const order of completionOrders) {
    const completedSnapshots = structuredClone(initialSnapshots);
    for (const [completionIndex, key] of order.entries()) {
      const evidence = completionReadings.find((item) => item.key === key);
      assert.ok(evidence);
      completedSnapshots[evidence.index].observations = completedSnapshots[
        evidence.index
      ].observations.map((item) =>
        item.id === evidence.id
          ? { ...item, measuredTokens: evidence.measuredTokens }
          : item,
      );
      assert.equal(
        comparePeakOccupancy(completedSnapshots).isDefinitivePeakClaim,
        completionIndex === order.length - 1,
      );
    }

    const completedPeak = comparePeakOccupancy(completedSnapshots);
    const completedBound = summarizeMissingReadingBounds([
      {
        name: "expanded-skill-and-tool",
        budgetTokens: 6,
        observations: completedSnapshots[1].observations,
      },
    ]).groups[0];

    assert.equal(completedPeak.coverageStatus, "complete");
    assert.equal(completedPeak.isDefinitivePeakClaim, true);
    assert.deepEqual(completedPeak.estimatedPeak.indices, [3]);
    assert.deepEqual(completedPeak.estimatedPeak.labels, [
      "after-unload-retained-skill",
    ]);
    assert.deepEqual(completedPeak.measuredPeak.indices, [1]);
    assert.equal(completedPeak.measuredPeak.tokens, 8);
    assert.equal(completedPeak.measuredPeak.errorsAtPeak[0].signedError, 1);
    assert.deepEqual(completedPeak.peakComparison, {
      peakMagnitudeSignedError: 5,
      peakMagnitudeAbsoluteError: 5,
      positionsMatch: false,
      firstPositionMatches: false,
      positionsOverlap: false,
    });
    assert.equal(completedPeak.snapshots[0].signedError, -1);
    assert.deepEqual(
      completedPeak.snapshots.map(({ signedError }) => signedError),
      [-1, 1, 6, 7],
    );
    assert.equal(completedBound.evidence, "fixture");
    assert.equal(completedBound.measuredTokens, 8);
    assert.equal(completedBound.actualError, null);
    assert.equal(completedBound.status, "agreement-overflow");
  }
});
