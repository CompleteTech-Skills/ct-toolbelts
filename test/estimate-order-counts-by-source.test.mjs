import test from "node:test";
import assert from "node:assert/strict";
import { measureEstimateSizeOrderErrors } from "../packages/core/src/estimate-size-order-errors.ts";

function oracle(observations) {
  const grouped = new Map();
  for (const observation of observations) {
    const items = grouped.get(observation.source) ?? [];
    items.push({
      id: observation.id,
      estimate: Math.ceil(observation.context.length / 4),
      measured: observation.measuredTokens ?? null,
    });
    grouped.set(observation.source, items);
  }

  const zeroCounts = () => ({
    totalPairs: 0,
    concordantPairs: 0,
    strictReversalPairs: 0,
    estimatedTiePairs: 0,
    measuredTiePairs: 0,
    missingEvidencePairs: 0,
  });
  const groups = [...grouped].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const reportGroups = groups.map(([source, items]) => {
    const pairCounts = zeroCounts();
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i];
        const b = items[j];
        pairCounts.totalPairs += 1;
        if (a.measured === null || b.measured === null) {
          pairCounts.missingEvidencePairs += 1;
        } else if (a.measured === b.measured) {
          pairCounts.measuredTiePairs += 1;
        } else if (a.estimate === b.estimate) {
          pairCounts.estimatedTiePairs += 1;
        } else if (a.estimate > b.estimate === a.measured > b.measured) {
          pairCounts.concordantPairs += 1;
        } else {
          pairCounts.strictReversalPairs += 1;
        }
      }
    }

    const measured = items.filter((item) => item.measured !== null);
    const estimatedMaximum = Math.max(...items.map((item) => item.estimate));
    const measuredMaximum = measured.length
      ? Math.max(...measured.map((item) => item.measured))
      : null;
    const estimatedFirst = items.filter(
      (item) => item.estimate === estimatedMaximum,
    );
    const actualLargest = measured.filter(
      (item) => item.measured === measuredMaximum,
    );
    let outcome;
    let displacing = [];
    if (measured.length !== items.length) {
      outcome = "missing-evidence";
    } else if (measured.length < 2) {
      outcome = "insufficient-items";
    } else {
      displacing = estimatedFirst
        .filter((item) => item.measured < measuredMaximum)
        .map((item) => ({
          id: item.id,
          estimatedTokens: item.estimate,
          measuredTokens: item.measured,
          measuredDifference: measuredMaximum - item.measured,
        }))
        .sort(
          (a, b) =>
            b.measuredDifference - a.measuredDifference ||
            b.estimatedTokens - a.estimatedTokens ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
      if (displacing.length) {
        outcome = estimatedFirst.some(
          (item) => item.measured === measuredMaximum,
        )
          ? "estimated-tie"
          : "strict-reversal";
      } else if (actualLargest.length > 1) {
        outcome = "measured-tie";
      } else {
        outcome = "exact-first";
      }
    }
    return {
      source,
      itemCount: items.length,
      sampleCount: measured.length,
      unknownCount: items.length - measured.length,
      outcome,
      maxEstimatedTokens: estimatedMaximum,
      maxMeasuredTokens: measuredMaximum,
      estimatedFirstIds: estimatedFirst.map((item) => item.id).sort(),
      actualLargestIds: actualLargest.map((item) => item.id).sort(),
      displacingItems: displacing,
      maxMeasuredDifference: displacing[0]?.measuredDifference ?? 0,
      pairCounts,
    };
  });

  const summary = {
    groupCount: reportGroups.length,
    strictReversalGroups: 0,
    estimatedTieGroups: 0,
    measuredTieGroups: 0,
    missingEvidenceGroups: 0,
    insufficientItemGroups: 0,
    exactFirstGroups: 0,
    pairCounts: zeroCounts(),
    groups: reportGroups,
  };
  const outcomeKeys = {
    "strict-reversal": "strictReversalGroups",
    "estimated-tie": "estimatedTieGroups",
    "measured-tie": "measuredTieGroups",
    "missing-evidence": "missingEvidenceGroups",
    "insufficient-items": "insufficientItemGroups",
    "exact-first": "exactFirstGroups",
  };
  for (const group of reportGroups) {
    summary[outcomeKeys[group.outcome]] += 1;
    for (const key of Object.keys(summary.pairCounts)) {
      summary.pairCounts[key] += group.pairCounts[key];
    }
  }
  return summary;
}

test("matches the independent pairwise oracle on repeated values and shuffled sources", () => {
  const cases = [
    [
      { id: "a", context: "aaaa", measuredTokens: 8, source: "z" },
      { id: "b", context: "bbbb", measuredTokens: 3, source: "z" },
      { id: "c", context: "cccccccc", measuredTokens: 8, source: "z" },
      { id: "d", context: "dddd", source: "z" },
      { id: "e", context: "eeeeeeee", measuredTokens: 3, source: "z" },
      { id: "f", context: "ffff", measuredTokens: 3, source: "a" },
      { id: "g", context: "gggg", measuredTokens: 9, source: "a" },
    ],
    [
      { id: "h", context: "12345678", measuredTokens: 4, source: "double" },
      { id: "i", context: "abcdefgh", measuredTokens: 4, source: "double" },
      { id: "j", context: "1234", measuredTokens: 10, source: "double" },
      { id: "k", context: "5678", measuredTokens: 2, source: "double" },
    ],
  ];
  const shuffled = [...cases[0]].reverse();
  for (const observations of [...cases, shuffled]) {
    assert.deepEqual(
      measureEstimateSizeOrderErrors(observations),
      oracle(observations),
    );
  }
});

test("counts a large reversed pair block from grouped ranks", () => {
  const blockSize = 20_000;
  const observations = [];
  for (let index = 0; index < blockSize; index += 1) {
    observations.push({
      id: `high-${index}`,
      context: "a".repeat(8),
      measuredTokens: index,
      source: "large",
    });
    observations.push({
      id: `low-${index}`,
      context: "b".repeat(4),
      measuredTokens: blockSize * 2 + index,
      source: "large",
    });
  }
  const result = measureEstimateSizeOrderErrors(observations);
  const withinBlockPairs = (blockSize * (blockSize - 1)) / 2;
  assert.deepEqual(result.pairCounts, {
    totalPairs: blockSize * (blockSize * 2 - 1),
    concordantPairs: 0,
    strictReversalPairs: blockSize * blockSize,
    estimatedTiePairs: withinBlockPairs * 2,
    measuredTiePairs: 0,
    missingEvidencePairs: 0,
  });
});
