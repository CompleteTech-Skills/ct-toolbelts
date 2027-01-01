import test from "node:test";
import assert from "node:assert/strict";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { evaluateEstimateSelectionCostRegret } from "../packages/core/src/estimate-selection-cost-regret.ts";

// All observation counts and token values in this file are synthetic fixtures
// used to test tie-cutoff arithmetic across text corrections. They carry no
// empirical claims about real agents or tokenizers.

const FIXTURE_PREFIX = "fixture:cutoff-corrections:";

function fixture(id, context, measuredTokens) {
  return {
    id,
    context,
    measuredTokens,
    source: `${FIXTURE_PREFIX}${id}`,
  };
}

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
}

function crossCheckEstimate(item) {
  const codePoints = countCodePoints(item.context);
  const expected = Math.ceil(codePoints / 4);
  const actual = estimateItemSize(item.context);
  assert.equal(
    actual,
    expected,
    `estimateItemSize mismatch for fixture ${item.id} (${codePoints} code points)`,
  );
  return actual;
}

function combinations(items, choose) {
  if (choose === 0) {
    return [[]];
  }
  if (choose > items.length) {
    return [];
  }
  if (choose === items.length) {
    return [[...items]];
  }
  const [first, ...rest] = items;
  const withFirst = combinations(rest, choose - 1).map((group) => [
    first,
    ...group,
  ]);
  const withoutFirst = combinations(rest, choose);
  return [...withFirst, ...withoutFirst];
}

function enumerateLegalChoices(observations, removeCount) {
  const annotated = observations.map((item) => ({
    ...item,
    estimatedTokens: crossCheckEstimate(item),
  }));

  if (removeCount === 0) {
    return {
      cutoffEstimatedTokens: null,
      lockedInIds: [],
      tiedAtCutoffIds: [],
      tiedSlots: 0,
      tieCrossesCutoff: false,
      choices: [[]],
    };
  }

  if (removeCount === annotated.length) {
    return {
      cutoffEstimatedTokens: null,
      lockedInIds: annotated.map((item) => item.id).sort(),
      tiedAtCutoffIds: [],
      tiedSlots: 0,
      tieCrossesCutoff: false,
      choices: [[...annotated]],
    };
  }

  const byEstimateDesc = [...annotated].sort(
    (left, right) => right.estimatedTokens - left.estimatedTokens,
  );
  const cutoffEstimatedTokens = byEstimateDesc[removeCount - 1].estimatedTokens;
  const lockedIn = annotated.filter(
    (item) => item.estimatedTokens > cutoffEstimatedTokens,
  );
  const tiedAtCutoff = annotated.filter(
    (item) => item.estimatedTokens === cutoffEstimatedTokens,
  );
  const tiedSlots = removeCount - lockedIn.length;

  return {
    cutoffEstimatedTokens,
    lockedInIds: lockedIn.map((item) => item.id).sort(),
    tiedAtCutoffIds: tiedAtCutoff.map((item) => item.id).sort(),
    tiedSlots,
    tieCrossesCutoff: tiedAtCutoff.length > tiedSlots,
    choices: combinations(tiedAtCutoff, tiedSlots).map((picked) => [
      ...lockedIn,
      ...picked,
    ]),
  };
}

function assertMatchesExhaustiveEnumeration(observations, removeCount, label) {
  const actual = evaluateEstimateSelectionCostRegret(observations, removeCount);
  const reversed = evaluateEstimateSelectionCostRegret(
    [...observations].reverse(),
    removeCount,
  );
  assert.deepEqual(
    actual,
    reversed,
    `${label} (k=${removeCount}): result must not depend on row order`,
  );

  const enumeration = enumerateLegalChoices(observations, removeCount);
  const totalMeasured = observations.reduce(
    (sum, item) => sum + item.measuredTokens,
    0,
  );
  const optimalFreed = [...observations]
    .map((item) => item.measuredTokens)
    .sort((left, right) => right - left)
    .slice(0, removeCount)
    .reduce((sum, tokens) => sum + tokens, 0);
  const optimalRemaining = totalMeasured - optimalFreed;

  const freedValues = enumeration.choices.map((choice) =>
    choice.reduce((sum, item) => sum + item.measuredTokens, 0),
  );
  const remainingValues = freedValues.map((freed) => totalMeasured - freed);
  const excessValues = freedValues.map((freed) => optimalFreed - freed);

  assert.equal(actual.status, "complete", label);
  assert.equal(actual.itemCount, observations.length, label);
  assert.equal(actual.measuredCount, observations.length, label);
  assert.equal(actual.unknownCount, 0, label);
  assert.deepEqual(actual.unknownIds, [], label);
  assert.equal(actual.removeCount, removeCount, label);
  assert.equal(actual.totalMeasuredTokens, totalMeasured, label);
  assert.equal(actual.optimalFreedTokens, optimalFreed, label);
  assert.equal(actual.optimalRemainingTokens, optimalRemaining, label);
  assert.equal(actual.cutoffEstimatedTokens, enumeration.cutoffEstimatedTokens);
  assert.equal(actual.tiedSlots, enumeration.tiedSlots, label);
  assert.equal(actual.tieCrossesCutoff, enumeration.tieCrossesCutoff, label);
  assert.deepEqual(actual.lockedInIds, enumeration.lockedInIds, label);
  assert.deepEqual(actual.tiedAtCutoffIds, enumeration.tiedAtCutoffIds, label);

  assert.deepEqual(
    actual.estimatedFreedTokens,
    { min: Math.min(...freedValues), max: Math.max(...freedValues) },
    `${label} (k=${removeCount}): freed token range`,
  );
  assert.deepEqual(
    actual.estimatedRemainingTokens,
    { min: Math.min(...remainingValues), max: Math.max(...remainingValues) },
    `${label} (k=${removeCount}): remaining token range`,
  );
  assert.deepEqual(
    actual.regretTokens,
    { min: Math.min(...excessValues), max: Math.max(...excessValues) },
    `${label} (k=${removeCount}): excess token range`,
  );

  // Conservation identities at both endpoints of every range.
  assert.equal(
    actual.estimatedFreedTokens.min + actual.estimatedRemainingTokens.max,
    totalMeasured,
    label,
  );
  assert.equal(
    actual.estimatedFreedTokens.max + actual.estimatedRemainingTokens.min,
    totalMeasured,
    label,
  );
  assert.equal(
    actual.estimatedFreedTokens.min + actual.regretTokens.max,
    optimalFreed,
    label,
  );
  assert.equal(
    actual.estimatedFreedTokens.max + actual.regretTokens.min,
    optimalFreed,
    label,
  );

  // Confirm synthetic context text never leaks into the output.
  const serialized = JSON.stringify(actual);
  for (const item of observations) {
    if (item.context.length > 0) {
      assert.equal(
        serialized.includes(item.context),
        false,
        `${label}: context text must not appear in result`,
      );
    }
  }

  return actual;
}

test("distinct Unicode code point lengths round to the same estimateItemSize tie", () => {
  // 5 astral emoji = 5 code points (10 UTF-16 code units) -> ceil(5/4) = 2
  // 6 CJK chars = 6 code points (6 UTF-16 code units) -> ceil(6/4) = 2
  // 8 ASCII chars = 8 code points (8 UTF-16 code units) -> ceil(8/4) = 2
  const astral = fixture("astral-5", "😀😀😀😀😀", 40);
  const cjk = fixture("cjk-6", "漢字漢字漢字", 15);
  const ascii = fixture("ascii-8", "abcdefgh", 5);

  assert.equal(countCodePoints(astral.context), 5);
  assert.equal(astral.context.length, 10);
  assert.equal(countCodePoints(cjk.context), 6);
  assert.equal(cjk.context.length, 6);
  assert.equal(countCodePoints(ascii.context), 8);
  assert.equal(ascii.context.length, 8);

  assert.equal(crossCheckEstimate(astral), 2);
  assert.equal(crossCheckEstimate(cjk), 2);
  assert.equal(crossCheckEstimate(ascii), 2);

  // All 3 items tie at estimate 2 despite distinct code point and UTF-16 lengths.
  const observations = [astral, cjk, ascii];
  for (let k = 0; k <= observations.length; k += 1) {
    assertMatchesExhaustiveEnumeration(observations, k, "unicode-tie-fixture");
  }

  const pickOne = evaluateEstimateSelectionCostRegret(observations, 1);
  assert.equal(pickOne.tieCrossesCutoff, true);
  assert.equal(pickOne.cutoffEstimatedTokens, 2);
  assert.deepEqual(pickOne.estimatedFreedTokens, { min: 5, max: 40 });
  assert.deepEqual(pickOne.estimatedRemainingTokens, { min: 20, max: 55 });
  assert.deepEqual(pickOne.regretTokens, { min: 0, max: 35 });
});

test("expanding a summary moves the tie across every interior removal count", () => {
  // Two items with different Unicode code point counts both round to estimate 2:
  // - tie-astral: 5 code points (10 UTF-16 units) -> ceil(5/4) = 2
  // - tie-ascii:  8 code points (8 UTF-16 units)  -> ceil(8/4) = 2
  // Two anchor items sit strictly below the tie at estimate 0 and estimate 1.
  // Expanding the summary shifts which removal count k sees the tie cross the cutoff.
  const stages = [
    {
      label: "stage-0-summary-below-tie",
      summaryText: "abcd", // 4 cp -> est 1; sorted [5,2,2,1,1] -> ties cross k=2 and k=4
      expectedCrossings: [false, false, true, false, true, false],
    },
    {
      label: "stage-1-summary-joins-tie",
      summaryText: "abcdefg", // 7 cp -> est 2; sorted [5,2,2,2,1] -> 3-way tie crosses k=2 and k=3
      expectedCrossings: [false, false, true, true, false, false],
    },
    {
      label: "stage-2-summary-clears-tie",
      summaryText: "abcdefghijkl", // 12 cp -> est 3; sorted [5,3,2,2,1] -> 2-way tie crosses k=3
      expectedCrossings: [false, false, false, true, false, false],
    },
    {
      label: "stage-3-summary-matches-anchor-high",
      summaryText: "abcdefghijklmnopqr", // 18 cp -> est 5; sorted [5,5,2,2,1] -> ties cross k=1 and k=3
      expectedCrossings: [false, true, false, true, false, false],
    },
  ];

  // Measured token counts are held constant fixtures while text is corrected.
  const baselineMeasured = {
    "anchor-high": 12,
    "tie-astral": 30,
    "tie-ascii": 4,
    "anchor-one": 9,
    summary: 18,
  };

  for (const stage of stages) {
    const observations = [
      fixture(
        "anchor-high",
        "ABCDEFGHIJKLMNOPQR",
        baselineMeasured["anchor-high"],
      ), // 18 cp -> est 5
      fixture("tie-astral", "😀😀😀😀😀", baselineMeasured["tie-astral"]), // 5 cp -> est 2
      fixture("tie-ascii", "abcdefgh", baselineMeasured["tie-ascii"]), // 8 cp -> est 2
      fixture("anchor-one", "λ", baselineMeasured["anchor-one"]), // 1 cp -> est 1
      fixture("summary", stage.summaryText, baselineMeasured.summary),
    ];

    const crossings = [];
    for (let k = 0; k <= observations.length; k += 1) {
      const result = assertMatchesExhaustiveEnumeration(
        observations,
        k,
        stage.label,
      );
      crossings.push(result.tieCrossesCutoff);

      // Zero removal and full removal never have a crossing tie or excess tokens.
      if (k === 0) {
        assert.equal(result.cutoffEstimatedTokens, null);
        assert.deepEqual(result.estimatedFreedTokens, { min: 0, max: 0 });
        assert.deepEqual(result.estimatedRemainingTokens, { min: 73, max: 73 });
        assert.deepEqual(result.regretTokens, { min: 0, max: 0 });
      }
      if (k === observations.length) {
        assert.equal(result.cutoffEstimatedTokens, null);
        assert.deepEqual(result.estimatedFreedTokens, { min: 73, max: 73 });
        assert.deepEqual(result.estimatedRemainingTokens, { min: 0, max: 0 });
        assert.deepEqual(result.regretTokens, { min: 0, max: 0 });
      }
    }

    assert.deepEqual(
      crossings,
      stage.expectedCrossings,
      `${stage.label}: tie-crossing vector across k=0..5`,
    );
  }
});

test("withdrawing and restoring one measurement preserves missing evidence as incomplete", () => {
  // Hold text fixed across all steps so code point estimates never change.
  const baseObservations = [
    fixture("tie-astral", "😀😀😀😀😀", 25), // 5 cp -> est 2
    fixture("tie-cjk", "漢字漢字漢字", 7), // 6 cp -> est 2
    fixture("summary", "abcd", 14), // 4 cp -> est 1
  ];
  const snapshotBefore = structuredClone(baseObservations);
  const fixedEstimates = baseObservations.map((item) =>
    crossCheckEstimate(item),
  );
  assert.deepEqual(fixedEstimates, [2, 2, 1]);

  const baseline = assertMatchesExhaustiveEnumeration(
    baseObservations,
    1,
    "fixed-text-baseline",
  );
  assert.equal(baseline.tieCrossesCutoff, true);
  assert.equal(baseline.totalMeasuredTokens, 46);
  assert.deepEqual(baseline.estimatedFreedTokens, { min: 7, max: 25 });
  assert.deepEqual(baseline.estimatedRemainingTokens, { min: 21, max: 39 });
  assert.deepEqual(baseline.regretTokens, { min: 0, max: 18 });

  // Withdraw tie-cjk using null: must return incomplete, never treat missing as 0.
  const withdrawnNull = baseObservations.map((item) =>
    item.id === "tie-cjk" ? { ...item, measuredTokens: null } : { ...item },
  );
  const nullResult = evaluateEstimateSelectionCostRegret(withdrawnNull, 1);
  assert.deepEqual(nullResult, {
    status: "incomplete",
    itemCount: 3,
    measuredCount: 2,
    unknownCount: 1,
    unknownIds: ["tie-cjk"],
    removeCount: 1,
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

  // Withdraw tie-cjk by omitting measuredTokens: identical incomplete outcome.
  const withdrawnOmitted = baseObservations.map((item) =>
    item.id === "tie-cjk"
      ? { id: item.id, context: item.context, source: item.source }
      : { ...item },
  );
  const omittedResult = evaluateEstimateSelectionCostRegret(
    withdrawnOmitted,
    1,
  );
  assert.deepEqual(omittedResult, nullResult);

  // Explicit measured zero is distinct from missing evidence.
  const measuredZero = baseObservations.map((item) =>
    item.id === "tie-cjk" ? { ...item, measuredTokens: 0 } : { ...item },
  );
  const zeroResult = assertMatchesExhaustiveEnumeration(
    measuredZero,
    1,
    "fixed-text-measured-zero",
  );
  assert.equal(zeroResult.totalMeasuredTokens, 39);
  assert.deepEqual(zeroResult.estimatedFreedTokens, { min: 0, max: 25 });
  assert.deepEqual(zeroResult.estimatedRemainingTokens, { min: 14, max: 39 });
  assert.deepEqual(zeroResult.regretTokens, { min: 0, max: 25 });
  assert.notEqual(zeroResult.status, nullResult.status);

  // Restore the original measurement: exact match with the baseline complete result.
  const restored = withdrawnNull.map((item) =>
    item.id === "tie-cjk" ? { ...item, measuredTokens: 7 } : { ...item },
  );
  const restoredResult = assertMatchesExhaustiveEnumeration(
    restored,
    1,
    "fixed-text-restored",
  );
  assert.deepEqual(restoredResult, baseline);

  // Code point estimates and input objects stayed unchanged throughout.
  assert.deepEqual(
    restored.map((item) => crossCheckEstimate(item)),
    fixedEstimates,
  );
  assert.deepEqual(baseObservations, snapshotBefore);
});

test("boundary validation rejects out-of-range removal counts without side effects", () => {
  const observations = [
    fixture("tie-a", "😀😀😀😀😀", 10),
    fixture("tie-b", "abcdef", 5),
  ];
  const before = structuredClone(observations);

  assert.throws(
    () => evaluateEstimateSelectionCostRegret(observations, -1),
    RangeError,
  );
  assert.throws(
    () => evaluateEstimateSelectionCostRegret(observations, 3),
    RangeError,
  );
  assert.deepEqual(observations, before);
});
