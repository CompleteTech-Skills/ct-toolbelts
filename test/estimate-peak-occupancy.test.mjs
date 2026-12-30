import test from "node:test";
import assert from "node:assert/strict";
import { comparePeakOccupancy } from "../packages/core/src/estimate-peak-occupancy.ts";

test("empty snapshot sequence reports empty coverage and no peak claim", () => {
  const result = comparePeakOccupancy([]);

  assert.deepEqual(result, {
    coverageStatus: "empty",
    isDefinitivePeakClaim: false,
    snapshotCount: 0,
    measuredSnapshotCount: 0,
    unknownSnapshotCount: 0,
    snapshots: [],
    estimatedPeak: null,
    measuredPeak: null,
    peakComparison: null,
  });
});

test("reports late peak when full skill instructions arrive after initial stub", () => {
  const result = comparePeakOccupancy([
    {
      label: "initial-stub",
      observations: [
        {
          id: "skill-alpha",
          context: "alpha: short desc", // 17 code points -> 5 est
          measuredTokens: 4,
          source: "synthetic:late-skill",
        },
        {
          id: "tool-list",
          context: "list files in workspace", // 23 code points -> 6 est
          measuredTokens: 6,
          source: "synthetic:late-skill",
        },
      ],
    },
    {
      label: "full-instructions-loaded",
      observations: [
        {
          id: "skill-alpha",
          context: "alpha-full-instructions-".repeat(4), // 96 code points -> 24 est
          measuredTokens: 20,
          source: "synthetic:late-skill",
        },
        {
          id: "tool-list",
          context: "list files in workspace", // 23 code points -> 6 est
          measuredTokens: 6,
          source: "synthetic:late-skill",
        },
      ],
    },
    {
      label: "after-unload",
      observations: [
        {
          id: "tool-list",
          context: "list files in workspace", // 23 code points -> 6 est
          measuredTokens: 6,
          source: "synthetic:late-skill",
        },
      ],
    },
  ]);

  assert.equal(result.coverageStatus, "complete");
  assert.equal(result.isDefinitivePeakClaim, true);
  assert.deepEqual(result.estimatedPeak, {
    tokens: 30,
    firstIndex: 1,
    firstLabel: "full-instructions-loaded",
    indices: [1],
    labels: ["full-instructions-loaded"],
  });
  assert.deepEqual(result.measuredPeak, {
    tokens: 26,
    firstIndex: 1,
    firstLabel: "full-instructions-loaded",
    indices: [1],
    labels: ["full-instructions-loaded"],
    errorsAtPeak: [
      {
        index: 1,
        label: "full-instructions-loaded",
        estimatedTokens: 30,
        measuredTokens: 26,
        signedError: 4,
        absoluteError: 4,
      },
    ],
  });
  assert.deepEqual(result.peakComparison, {
    peakMagnitudeSignedError: 4,
    peakMagnitudeAbsoluteError: 4,
    positionsMatch: true,
    firstPositionMatches: true,
    positionsOverlap: true,
  });
});

test("captures peak when a looked-up tool remains after unload", () => {
  const result = comparePeakOccupancy([
    {
      label: "before-lookup",
      observations: [
        {
          id: "skill-beta",
          context: "beta-summary-text", // 17 -> 5 est
          measuredTokens: 5,
          source: "synthetic:retained-tool",
        },
      ],
    },
    {
      label: "lookup-and-use",
      observations: [
        {
          id: "skill-beta",
          context: "beta-summary-text", // 17 -> 5 est
          measuredTokens: 5,
          source: "synthetic:retained-tool",
        },
        {
          id: "tool-lookup-schema",
          context: "schema-payload-abcdefghijklmno", // 30 -> 8 est
          measuredTokens: 11,
          source: "synthetic:retained-tool",
        },
      ],
    },
    {
      label: "skill-unloaded-tool-retained",
      observations: [
        {
          id: "tool-lookup-schema",
          context: "schema-payload-abcdefghijklmno", // 30 -> 8 est
          measuredTokens: 11,
          source: "synthetic:retained-tool",
        },
      ],
    },
    {
      label: "new-skill-with-retained-tool",
      observations: [
        {
          id: "tool-lookup-schema",
          context: "schema-payload-abcdefghijklmno", // 30 -> 8 est
          measuredTokens: 11,
          source: "synthetic:retained-tool",
        },
        {
          id: "skill-gamma",
          context: "gamma-full-body-12345678", // 24 -> 6 est
          measuredTokens: 9,
          source: "synthetic:retained-tool",
        },
      ],
    },
  ]);

  assert.equal(result.coverageStatus, "complete");
  assert.equal(result.isDefinitivePeakClaim, true);
  assert.equal(result.snapshots[2].measuredTokens, 11);
  assert.equal(result.snapshots[2].estimatedTokens, 8);
  assert.deepEqual(result.estimatedPeak, {
    tokens: 14,
    firstIndex: 3,
    firstLabel: "new-skill-with-retained-tool",
    indices: [3],
    labels: ["new-skill-with-retained-tool"],
  });
  assert.deepEqual(result.measuredPeak, {
    tokens: 20,
    firstIndex: 3,
    firstLabel: "new-skill-with-retained-tool",
    indices: [3],
    labels: ["new-skill-with-retained-tool"],
    errorsAtPeak: [
      {
        index: 3,
        label: "new-skill-with-retained-tool",
        estimatedTokens: 14,
        measuredTokens: 20,
        signedError: -6,
        absoluteError: 6,
      },
    ],
  });
});

test("reports all tied peaks and per-position errors at each tied measured peak", () => {
  const result = comparePeakOccupancy([
    {
      label: "first-tie",
      observations: [
        {
          id: "item-a",
          context: "abcdefghijkl", // 12 -> 3 est
          measuredTokens: 5,
          source: "synthetic:ties",
        },
        {
          id: "item-b",
          context: "abcdefgh", // 8 -> 2 est
          measuredTokens: 5,
          source: "synthetic:ties",
        },
      ],
    },
    {
      label: "valley",
      observations: [
        {
          id: "item-c",
          context: "abcd", // 4 -> 1 est
          measuredTokens: 2,
          source: "synthetic:ties",
        },
      ],
    },
    {
      label: "second-tie",
      observations: [
        {
          id: "item-d",
          context: "abcdefghijklmnopqrst", // 20 -> 5 est
          measuredTokens: 4,
          source: "synthetic:ties",
        },
        {
          id: "item-e",
          context: "abcdefghijkl", // 12 -> 3 est
          measuredTokens: 6,
          source: "synthetic:ties",
        },
      ],
    },
  ]);

  assert.equal(result.coverageStatus, "complete");
  assert.deepEqual(result.estimatedPeak, {
    tokens: 8,
    firstIndex: 2,
    firstLabel: "second-tie",
    indices: [2],
    labels: ["second-tie"],
  });
  assert.deepEqual(result.measuredPeak, {
    tokens: 10,
    firstIndex: 0,
    firstLabel: "first-tie",
    indices: [0, 2],
    labels: ["first-tie", "second-tie"],
    errorsAtPeak: [
      {
        index: 0,
        label: "first-tie",
        estimatedTokens: 5,
        measuredTokens: 10,
        signedError: -5,
        absoluteError: 5,
      },
      {
        index: 2,
        label: "second-tie",
        estimatedTokens: 8,
        measuredTokens: 10,
        signedError: -2,
        absoluteError: 2,
      },
    ],
  });
  assert.deepEqual(result.peakComparison, {
    peakMagnitudeSignedError: -2,
    peakMagnitudeAbsoluteError: 2,
    positionsMatch: false,
    firstPositionMatches: false,
    positionsOverlap: true,
  });
});

test("distinguishes disagreeing peak positions and error at the measured peak", () => {
  const result = comparePeakOccupancy([
    {
      label: "estimated-peak-step",
      observations: [
        {
          id: "verbose-ascii",
          context: "a".repeat(40), // 10 est
          measuredTokens: 6,
          source: "synthetic:disagree",
        },
      ],
    },
    {
      label: "measured-peak-step",
      observations: [
        {
          id: "dense-code",
          context: "x".repeat(28), // 7 est
          measuredTokens: 15,
          source: "synthetic:disagree",
        },
      ],
    },
  ]);

  assert.equal(result.coverageStatus, "complete");
  assert.deepEqual(result.estimatedPeak, {
    tokens: 10,
    firstIndex: 0,
    firstLabel: "estimated-peak-step",
    indices: [0],
    labels: ["estimated-peak-step"],
  });
  assert.deepEqual(result.measuredPeak, {
    tokens: 15,
    firstIndex: 1,
    firstLabel: "measured-peak-step",
    indices: [1],
    labels: ["measured-peak-step"],
    errorsAtPeak: [
      {
        index: 1,
        label: "measured-peak-step",
        estimatedTokens: 7,
        measuredTokens: 15,
        signedError: -8,
        absoluteError: 8,
      },
    ],
  });
  assert.deepEqual(result.peakComparison, {
    peakMagnitudeSignedError: -5,
    peakMagnitudeAbsoluteError: 5,
    positionsMatch: false,
    firstPositionMatches: false,
    positionsOverlap: false,
  });
});

test("refuses definitive peak claim on partial coverage without treating missing as zero", () => {
  const result = comparePeakOccupancy([
    {
      label: "measured-step",
      observations: [
        {
          id: "tool-a",
          context: "abcd", // 1 est
          measuredTokens: 2,
          source: "synthetic:partial",
        },
      ],
    },
    {
      label: "missing-observation-step",
      observations: [
        {
          id: "tool-a",
          context: "abcd", // 1 est
          measuredTokens: 2,
          source: "synthetic:partial",
        },
        {
          id: "skill-missing",
          context: "s".repeat(40), // 10 est
          measuredTokens: null,
          source: "synthetic:partial",
        },
      ],
    },
  ]);

  assert.equal(result.coverageStatus, "partial");
  assert.equal(result.isDefinitivePeakClaim, false);
  assert.equal(result.measuredSnapshotCount, 1);
  assert.equal(result.unknownSnapshotCount, 1);
  assert.equal(result.measuredPeak, null);
  assert.equal(result.peakComparison, null);
  assert.deepEqual(result.estimatedPeak, {
    tokens: 11,
    firstIndex: 1,
    firstLabel: "missing-observation-step",
    indices: [1],
    labels: ["missing-observation-step"],
  });
  assert.deepEqual(result.snapshots[1], {
    index: 1,
    label: "missing-observation-step",
    status: "unknown",
    itemCount: 2,
    measuredItemCount: 1,
    unknownItemCount: 1,
    estimatedTokens: 11,
    measuredTokens: null,
    signedError: null,
    absoluteError: null,
  });
});

test("reports unmeasured status when every snapshot has unknown observations", () => {
  const result = comparePeakOccupancy([
    {
      label: "only-unknown",
      observations: [
        {
          id: "item-u",
          context: "abcdefgh", // 2 est
          source: "synthetic:unmeasured",
        },
      ],
    },
  ]);

  assert.equal(result.coverageStatus, "unmeasured");
  assert.equal(result.isDefinitivePeakClaim, false);
  assert.equal(result.measuredSnapshotCount, 0);
  assert.equal(result.unknownSnapshotCount, 1);
  assert.equal(result.measuredPeak, null);
  assert.equal(result.peakComparison, null);
  assert.equal(result.estimatedPeak?.tokens, 2);
});

test("keeps measured zero distinct from unknown and accepts empty snapshot observations", () => {
  const result = comparePeakOccupancy([
    {
      label: "empty-context",
      observations: [],
    },
    {
      label: "measured-zero",
      observations: [
        {
          id: "zero-item",
          context: "a", // 1 est
          measuredTokens: -0,
          source: "synthetic:zero",
        },
      ],
    },
  ]);

  assert.equal(result.coverageStatus, "complete");
  assert.equal(result.isDefinitivePeakClaim, true);
  assert.equal(Object.is(result.snapshots[0].measuredTokens, 0), true);
  assert.equal(Object.is(result.snapshots[1].measuredTokens, 0), true);
  assert.deepEqual(result.measuredPeak, {
    tokens: 0,
    firstIndex: 0,
    firstLabel: "empty-context",
    indices: [0, 1],
    labels: ["empty-context", "measured-zero"],
    errorsAtPeak: [
      {
        index: 0,
        label: "empty-context",
        estimatedTokens: 0,
        measuredTokens: 0,
        signedError: 0,
        absoluteError: 0,
      },
      {
        index: 1,
        label: "measured-zero",
        estimatedTokens: 1,
        measuredTokens: 0,
        signedError: 1,
        absoluteError: 1,
      },
    ],
  });
});

test("reuses per-item rounding across Unicode code points via compareItemEstimates", () => {
  const result = comparePeakOccupancy([
    {
      label: "unicode-items",
      observations: [
        {
          id: "u1",
          context: "🙂", // 1 code point -> 1 est
          measuredTokens: 1,
          source: "synthetic:rounding",
        },
        {
          id: "u2",
          context: "é", // 1 code point -> 1 est
          measuredTokens: 1,
          source: "synthetic:rounding",
        },
        {
          id: "u3",
          context: "𐐷", // 1 code point -> 1 est
          measuredTokens: 1,
          source: "synthetic:rounding",
        },
      ],
    },
  ]);

  // 3 code points total would be ceil(3/4)=1 if concatenated, but per-item rounding gives 1+1+1=3.
  assert.equal(result.estimatedPeak?.tokens, 3);
  assert.equal(result.measuredPeak?.tokens, 3);
  assert.equal(result.peakComparison?.peakMagnitudeSignedError, 0);
});

test("does not return supplied context text and rejects invalid inputs without leaking context", () => {
  const secretContext = "synthetic-do-not-return-this-context";
  const result = comparePeakOccupancy([
    {
      label: "redacted",
      observations: [
        {
          id: "secret-item",
          context: secretContext,
          measuredTokens: 9,
          source: "synthetic:redaction",
        },
      ],
    },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretContext), false);
  assert.equal(serialized.includes("context"), false);

  assert.throws(() => comparePeakOccupancy(null), TypeError);
  assert.throws(() => comparePeakOccupancy([null]), TypeError);
  assert.throws(
    () => comparePeakOccupancy([{ label: "   ", observations: [] }]),
    TypeError,
  );
  assert.throws(
    () =>
      comparePeakOccupancy([
        {
          label: "bad-measurement",
          observations: [
            {
              id: "bad",
              context: secretContext,
              measuredTokens: -1,
              source: "synthetic:invalid",
            },
          ],
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secretContext), false);
      return true;
    },
  );
});

test("does not mutate frozen input snapshots or observations", () => {
  const observation = Object.freeze({
    id: "frozen-item",
    context: "abcd",
    measuredTokens: 1,
    source: "synthetic:frozen",
  });
  const snapshot = Object.freeze({
    label: "frozen-step",
    observations: Object.freeze([observation]),
  });
  const snapshots = Object.freeze([snapshot]);

  const result = comparePeakOccupancy(snapshots);
  assert.equal(result.coverageStatus, "complete");
  assert.equal(result.estimatedPeak?.tokens, 1);
  assert.equal(result.measuredPeak?.tokens, 1);
});
