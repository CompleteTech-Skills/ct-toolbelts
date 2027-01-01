import assert from "node:assert/strict";
import test from "node:test";
import { compareItemEstimateSelection } from "../packages/core/src/estimate-measurement-selection.ts";
import { evaluateEstimateSelectionCostRegret } from "../packages/core/src/estimate-selection-cost-regret.ts";

const BAND_EDGES = [2, 4];

const codePointLength = (text) => Array.from(text).length;

const independentEstimate = (text) => Math.ceil(codePointLength(text) / 4);

const compareCodeUnits = (left, right) => {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
};

function* combinations(items, pick) {
  if (pick === 0) {
    yield [];
    return;
  }
  for (let index = 0; index <= items.length - pick; index += 1) {
    for (const rest of combinations(items.slice(index + 1), pick - 1)) {
      yield [items[index], ...rest];
    }
  }
}

function enumerateCompleteExpectation(observations, removeCount) {
  const enriched = observations.map((observation) => ({
    ...observation,
    estimatedTokens: independentEstimate(observation.context),
  }));
  const totalMeasuredTokens = enriched.reduce(
    (sum, item) => sum + item.measuredTokens,
    0,
  );

  let optimalFreedTokens = 0;
  for (const subset of combinations(enriched, removeCount)) {
    const freed = subset.reduce((sum, item) => sum + item.measuredTokens, 0);
    if (freed > optimalFreedTokens) {
      optimalFreedTokens = freed;
    }
  }
  const optimalRemainingTokens = totalMeasuredTokens - optimalFreedTokens;

  if (removeCount === 0) {
    return {
      totalMeasuredTokens,
      optimalFreedTokens: 0,
      optimalRemainingTokens: totalMeasuredTokens,
      estimatedFreedTokens: { min: 0, max: 0 },
      estimatedRemainingTokens: {
        min: totalMeasuredTokens,
        max: totalMeasuredTokens,
      },
      regretTokens: { min: 0, max: 0 },
      tieCrossesCutoff: false,
      cutoffEstimatedTokens: null,
      tiedSlots: 0,
      lockedInIds: [],
      tiedAtCutoffIds: [],
    };
  }

  if (removeCount === enriched.length) {
    return {
      totalMeasuredTokens,
      optimalFreedTokens: totalMeasuredTokens,
      optimalRemainingTokens: 0,
      estimatedFreedTokens: {
        min: totalMeasuredTokens,
        max: totalMeasuredTokens,
      },
      estimatedRemainingTokens: { min: 0, max: 0 },
      regretTokens: { min: 0, max: 0 },
      tieCrossesCutoff: false,
      cutoffEstimatedTokens: null,
      tiedSlots: 0,
      lockedInIds: enriched.map((item) => item.id).sort(compareCodeUnits),
      tiedAtCutoffIds: [],
    };
  }

  const estimatesDesc = enriched
    .map((item) => item.estimatedTokens)
    .sort((left, right) => right - left);
  const cutoffEstimatedTokens = estimatesDesc[removeCount - 1];
  const lockedIn = enriched.filter(
    (item) => item.estimatedTokens > cutoffEstimatedTokens,
  );
  const tiedAtCutoff = enriched.filter(
    (item) => item.estimatedTokens === cutoffEstimatedTokens,
  );
  const tiedSlots = removeCount - lockedIn.length;
  const lockedInFreed = lockedIn.reduce(
    (sum, item) => sum + item.measuredTokens,
    0,
  );

  const freedTotals = [];
  for (const choice of combinations(tiedAtCutoff, tiedSlots)) {
    const tiedFreed = choice.reduce(
      (sum, item) => sum + item.measuredTokens,
      0,
    );
    freedTotals.push(lockedInFreed + tiedFreed);
  }

  const minFreed = Math.min(...freedTotals);
  const maxFreed = Math.max(...freedTotals);

  return {
    totalMeasuredTokens,
    optimalFreedTokens,
    optimalRemainingTokens,
    estimatedFreedTokens: { min: minFreed, max: maxFreed },
    estimatedRemainingTokens: {
      min: totalMeasuredTokens - maxFreed,
      max: totalMeasuredTokens - minFreed,
    },
    regretTokens: {
      min: optimalFreedTokens - maxFreed,
      max: optimalFreedTokens - minFreed,
    },
    tieCrossesCutoff: tiedAtCutoff.length > tiedSlots,
    cutoffEstimatedTokens,
    tiedSlots,
    lockedInIds: lockedIn.map((item) => item.id).sort(compareCodeUnits),
    tiedAtCutoffIds: tiedAtCutoff.map((item) => item.id).sort(compareCodeUnits),
  };
}

function buildBaselineInventory() {
  return [
    {
      id: "skill-full-expand",
      source: "synthetic:skill",
      // Full skill instructions: 17 ASCII code points -> ceil(17 / 4) = 5.
      context: "Use step one now.",
      measuredTokens: 12,
    },
    {
      id: "tool-def-tie",
      source: "synthetic:tool",
      // Tool definition: 9 ASCII code points -> ceil(9 / 4) = 3.
      context: '{"t":"a"}',
      measuredTokens: 14,
    },
    {
      id: "skill-full-tie",
      source: "synthetic:skill",
      // Full instructions with astral emoji: 5 ASCII + 4 emoji = 9 code points
      // (13 UTF-16 units) -> ceil(9 / 4) = 3, keeping it in the tie group.
      context: "Run: 😀😀😀😀",
      measuredTokens: 6,
    },
    {
      id: "tool-schema-tie",
      source: "synthetic:tool",
      // Tool definition: 10 ASCII code points -> ceil(10 / 4) = 3.
      context: '{"k":"vb"}',
      measuredTokens: 3,
    },
    {
      id: "skill-summary-low",
      source: "synthetic:skill",
      // Skill summary (name/brief only): 5 ASCII code points -> ceil(5 / 4) = 2.
      context: "brief",
      measuredTokens: 4,
    },
  ];
}

function verifyAllRemovalCounts(observations) {
  for (
    let removeCount = 0;
    removeCount <= observations.length;
    removeCount += 1
  ) {
    const expected = enumerateCompleteExpectation(observations, removeCount);
    const actual = evaluateEstimateSelectionCostRegret(
      observations,
      removeCount,
    );
    const reversed = evaluateEstimateSelectionCostRegret(
      [...observations].reverse(),
      removeCount,
    );

    assert.equal(actual.status, "complete");
    assert.equal(actual.itemCount, observations.length);
    assert.equal(actual.measuredCount, observations.length);
    assert.equal(actual.unknownCount, 0);
    assert.deepEqual(actual.unknownIds, []);
    assert.equal(actual.removeCount, removeCount);
    assert.deepEqual(actual, {
      status: "complete",
      itemCount: observations.length,
      measuredCount: observations.length,
      unknownCount: 0,
      unknownIds: [],
      removeCount,
      ...expected,
    });
    assert.deepEqual(reversed, actual);
  }
}

test("per-item code point rounding stays distinct from pooled and UTF-16 rounding", () => {
  const baseline = buildBaselineInventory();
  const emojiItem = baseline.find((item) => item.id === "skill-full-tie");
  assert.ok(emojiItem);
  assert.equal(codePointLength(emojiItem.context), 9);
  assert.equal(emojiItem.context.length, 13);
  assert.equal(independentEstimate(emojiItem.context), 3);
  assert.notEqual(Math.ceil(emojiItem.context.length / 4), 3);

  const pooledCodePoints = baseline.reduce(
    (sum, item) => sum + codePointLength(item.context),
    0,
  );
  const summedPerItemEstimates = baseline.reduce(
    (sum, item) => sum + independentEstimate(item.context),
    0,
  );
  assert.equal(pooledCodePoints, 50);
  assert.equal(Math.ceil(pooledCodePoints / 4), 13);
  assert.equal(summedPerItemEstimates, 16);

  const selection = compareItemEstimateSelection(baseline, BAND_EDGES);
  const totalMeasuredEstimate = selection.bySource.reduce(
    (sum, entry) => sum + entry.measured.estimatedTokens,
    0,
  );
  assert.equal(totalMeasuredEstimate, summedPerItemEstimates);
});

test("tracks selection cost and band coverage as a tied reading disappears and returns as zero", () => {
  const baseline = buildBaselineInventory();
  verifyAllRemovalCounts(baseline);

  const baselineSelection = compareItemEstimateSelection(baseline, BAND_EDGES);
  assert.deepEqual(
    baselineSelection.bySource.map((entry) => entry.source),
    ["synthetic:skill", "synthetic:tool"],
  );
  assert.equal(baselineSelection.bySource[0].measured.itemCount, 3);
  assert.equal(baselineSelection.bySource[0].unmeasured.itemCount, 0);
  assert.equal(baselineSelection.bySource[0].estimatedTokenMeasurementShare, 1);
  assert.equal(baselineSelection.bySource[1].measured.itemCount, 2);
  assert.equal(baselineSelection.bySource[1].unmeasured.itemCount, 0);
  assert.equal(baselineSelection.bySource[1].estimatedTokenMeasurementShare, 1);

  const baselineRegretK2 = evaluateEstimateSelectionCostRegret(baseline, 2);
  const baselineRegretSnapshot = structuredClone(baselineRegretK2);
  assert.equal(baselineRegretK2.status, "complete");
  assert.equal(baselineRegretK2.tieCrossesCutoff, true);
  assert.equal(baselineRegretK2.cutoffEstimatedTokens, 3);
  assert.equal(baselineRegretK2.tiedSlots, 1);
  assert.deepEqual(baselineRegretK2.lockedInIds, ["skill-full-expand"]);
  assert.deepEqual(baselineRegretK2.tiedAtCutoffIds, [
    "skill-full-tie",
    "tool-def-tie",
    "tool-schema-tie",
  ]);
  assert.deepEqual(baselineRegretK2.estimatedFreedTokens, { min: 15, max: 26 });
  assert.deepEqual(baselineRegretK2.estimatedRemainingTokens, {
    min: 13,
    max: 24,
  });
  assert.deepEqual(baselineRegretK2.regretTokens, { min: 0, max: 11 });

  // Phase 2: reading disappears from the tied group (both null and omitted forms).
  for (const makeMissing of [
    (item) => ({ ...item, measuredTokens: null }),
    ({ measuredTokens: _removed, ...rest }) => rest,
  ]) {
    const withLoss = baseline.map((item) =>
      item.id === "tool-def-tie" ? makeMissing(item) : item,
    );

    const lossSelection = compareItemEstimateSelection(withLoss, BAND_EDGES);
    assert.deepEqual(lossSelection.bySource[1].measured, {
      itemCount: 1,
      estimatedTokens: 3,
      medianEstimatedTokens: 3,
      maximumEstimatedTokens: 3,
    });
    assert.deepEqual(lossSelection.bySource[1].unmeasured, {
      itemCount: 1,
      estimatedTokens: 3,
      medianEstimatedTokens: 3,
      maximumEstimatedTokens: 3,
    });
    assert.equal(lossSelection.bySource[1].estimatedTokenMeasurementShare, 0.5);
    assert.deepEqual(lossSelection.bySource[1].bands[1], {
      lowerInclusive: 2,
      upperExclusive: 4,
      measuredCount: 1,
      unmeasuredCount: 1,
      hasMeasuredExample: true,
    });

    for (
      let removeCount = 0;
      removeCount <= withLoss.length;
      removeCount += 1
    ) {
      const incomplete = evaluateEstimateSelectionCostRegret(
        withLoss,
        removeCount,
      );
      assert.deepEqual(incomplete, {
        status: "incomplete",
        itemCount: baseline.length,
        measuredCount: baseline.length - 1,
        unknownCount: 1,
        unknownIds: ["tool-def-tie"],
        removeCount,
        totalMeasuredTokens: null,
        optimalFreedTokens: null,
        optimalRemainingTokens: null,
        estimatedFreedTokens: null,
        estimatedRemainingTokens: null,
        regretTokens: null,
        tieCrossesCutoff: null,
        cutoffEstimatedTokens: null,
        tiedSlots: null,
        lockedInIds: [],
        tiedAtCutoffIds: [],
      });
    }

    // Prior complete snapshot is untouched and not reused.
    assert.deepEqual(baselineRegretK2, baselineRegretSnapshot);
  }

  // Phase 3: the missing reading returns as measured 0.
  const returnedZero = baseline.map((item) =>
    item.id === "tool-def-tie" ? { ...item, measuredTokens: 0 } : item,
  );
  verifyAllRemovalCounts(returnedZero);

  const zeroSelection = compareItemEstimateSelection(returnedZero, BAND_EDGES);
  assert.deepEqual(zeroSelection.bySource, baselineSelection.bySource);

  const zeroRegretK2 = evaluateEstimateSelectionCostRegret(returnedZero, 2);
  assert.equal(zeroRegretK2.status, "complete");
  assert.equal(zeroRegretK2.totalMeasuredTokens, 25);
  assert.equal(zeroRegretK2.optimalFreedTokens, 18);
  assert.equal(zeroRegretK2.optimalRemainingTokens, 7);
  assert.deepEqual(zeroRegretK2.estimatedFreedTokens, { min: 12, max: 18 });
  assert.deepEqual(zeroRegretK2.estimatedRemainingTokens, { min: 7, max: 13 });
  assert.deepEqual(zeroRegretK2.regretTokens, { min: 0, max: 6 });
  assert.equal(zeroRegretK2.tieCrossesCutoff, true);
  assert.deepEqual(zeroRegretK2.lockedInIds, baselineRegretK2.lockedInIds);
  assert.deepEqual(
    zeroRegretK2.tiedAtCutoffIds,
    baselineRegretK2.tiedAtCutoffIds,
  );

  // Neither report echoes raw observation text or ids in selection summary.
  for (const item of returnedZero) {
    assert.equal(JSON.stringify(zeroSelection).includes(item.context), false);
    assert.equal(JSON.stringify(zeroRegretK2).includes(item.context), false);
    assert.equal(JSON.stringify(zeroSelection).includes(item.id), false);
  }
});

test("correction outside the tie changes the optimum without changing estimated order", () => {
  const beforeCorrection = buildBaselineInventory().map((item) =>
    item.id === "tool-def-tie" ? { ...item, measuredTokens: 0 } : item,
  );
  const afterCorrection = beforeCorrection.map((item) =>
    item.id === "skill-summary-low" ? { ...item, measuredTokens: 25 } : item,
  );

  verifyAllRemovalCounts(afterCorrection);

  const selectionBefore = compareItemEstimateSelection(
    beforeCorrection,
    BAND_EDGES,
  );
  const selectionAfter = compareItemEstimateSelection(
    afterCorrection,
    BAND_EDGES,
  );
  assert.deepEqual(selectionAfter, selectionBefore);

  const regretBefore = evaluateEstimateSelectionCostRegret(beforeCorrection, 2);
  const regretAfter = evaluateEstimateSelectionCostRegret(afterCorrection, 2);
  assert.equal(regretBefore.status, "complete");
  assert.equal(regretAfter.status, "complete");

  assert.equal(
    regretAfter.cutoffEstimatedTokens,
    regretBefore.cutoffEstimatedTokens,
  );
  assert.equal(regretAfter.tiedSlots, regretBefore.tiedSlots);
  assert.equal(regretAfter.tieCrossesCutoff, regretBefore.tieCrossesCutoff);
  assert.deepEqual(regretAfter.lockedInIds, regretBefore.lockedInIds);
  assert.deepEqual(regretAfter.tiedAtCutoffIds, regretBefore.tiedAtCutoffIds);
  assert.deepEqual(
    regretAfter.estimatedFreedTokens,
    regretBefore.estimatedFreedTokens,
  );

  // The corrected low-estimate summary is now the single largest measured item.
  assert.equal(regretBefore.optimalFreedTokens, 18);
  assert.equal(regretAfter.optimalFreedTokens, 37);
  assert.deepEqual(regretBefore.regretTokens, { min: 0, max: 6 });
  assert.deepEqual(regretAfter.regretTokens, { min: 19, max: 25 });
  assert.deepEqual(regretAfter.estimatedRemainingTokens, { min: 28, max: 34 });
  assert.equal(regretAfter.optimalRemainingTokens, 9);
});
