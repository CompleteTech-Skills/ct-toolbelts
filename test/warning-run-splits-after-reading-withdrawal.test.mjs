import test from "node:test";
import assert from "node:assert/strict";
import { analyzeEstimateReadingWithdrawals } from "../packages/core/src/estimate-reading-withdrawals.ts";
import { compareWarningDisagreementRuns } from "../packages/core/src/estimate-warning-disagreement-runs.ts";

// Synthetic arithmetic fixtures only. No empirical claims about any agent.
const SOURCE = "synthetic:warning-run-withdrawal-arithmetic";
const SCORE = { totalContext: 100 };

const delivery = (
  id,
  revision,
  observationId,
  context,
  snapshotIndex,
  kind,
) => ({
  source: SOURCE,
  id,
  revision,
  observationId,
  context,
  snapshotIndex,
  kind,
});

const reading = (id, revision, observationId, measuredTokens) => ({
  source: SOURCE,
  id,
  revision,
  observationId,
  measuredTokens,
});

function toSnapshots(pairingSummary, deliveryList, labels) {
  const deliveryByObservationId = new Map(
    deliveryList.map((item) => [item.observationId, item]),
  );
  const grouped = labels.map(() => []);
  for (const paired of pairingSummary.items) {
    const meta = deliveryByObservationId.get(paired.observationId);
    assert.ok(meta, `Missing metadata for ${paired.observationId}`);
    grouped[meta.snapshotIndex].push({
      id: paired.id,
      source: paired.source,
      context: meta.context,
      kind: meta.kind,
      measuredTokens: paired.status === "paired" ? paired.measuredTokens : null,
    });
  }
  return labels.map((label, index) => ({
    label,
    observations: grouped[index],
    score: SCORE,
  }));
}

test("synthetic arithmetic fixtures split and reverse warning disagreement runs after reading withdrawal, conflict, and restoration", () => {
  const labels = [
    "s0-zero-reading",
    "s1-unicode-expanded-skill",
    "s2-middle-target",
    "s3-overestimate",
    "s4-overestimate-end",
  ];

  // Fixed delivery sequence across all four reading snapshots.
  // With totalContext = 100 and default multiplier = 5:
  //   1 item:  score = (1 + 5 * tokens) / 2 -> 0: good, 10..12: warning, 20: slow-down
  //   2 items: score = (2 + 5 * tokens) / 2 -> 9: good (23.5), 10: warning (26.0)
  const deliveries = [
    // Snapshot 0: explicit zero measured reading (must remain scored, not missing).
    delivery("tool-zero", "r1", "obs-0", "x".repeat(40), 0, "tool"),
    // Snapshot 1: skill expands from 4 ASCII chars to 21 emoji code points (UTF-16 length 42).
    // Per-item Unicode rounding gives ceil(21/4) + ceil(13/4) = 6 + 4 = 10 (warning).
    // Rounding combined code points once would give ceil(34/4) = 9 (good).
    delivery("skill-expand", "r1", "obs-1a", "abcd", 1, "skill"),
    delivery("skill-expand", "r2", "obs-1b", "😀".repeat(21), 1, "skill"),
    delivery("tool-unicode", "r1", "obs-1c", "🚀".repeat(13), 1, "tool"),
    // Snapshot 2: middle reading that is withdrawn, conflicted, then restored with a reversing value.
    delivery("tool-middle", "r1", "obs-2", "y".repeat(40), 2, "tool"),
    // Snapshot 3: zero measured reading after the middle snapshot.
    delivery("tool-after-a", "r1", "obs-3", "z".repeat(44), 3, "tool"),
    // Snapshot 4: zero measured reading ending the sequence.
    delivery("skill-after-b", "r1", "obs-4", "w".repeat(48), 4, "skill"),
  ];

  const baseReadings = [
    reading("tool-zero", "r1", "obs-0", 0),
    reading("skill-expand", "r1", "obs-1a", 0),
    reading("skill-expand", "r2", "obs-1b", 4),
    reading("tool-unicode", "r1", "obs-1c", 5),
    reading("tool-after-a", "r1", "obs-3", 0),
    reading("skill-after-b", "r1", "obs-4", 0),
  ];

  const initialReadings = [
    ...baseReadings,
    reading("tool-middle", "r1", "obs-2", 0),
  ];
  const withdrawnReadings = [...baseReadings];
  const conflictingReadings = [
    ...baseReadings,
    reading("tool-middle", "r1", "obs-2", 0),
    reading("tool-middle", "r1", "obs-2", 25),
  ];
  const reversedReadings = [
    ...baseReadings,
    reading("tool-middle", "r1", "obs-2", 20),
  ];

  // Stage 1 -> Stage 2: remove middle reading from a continuous overestimate.
  const withdrawalReport = analyzeEstimateReadingWithdrawals(
    deliveries,
    initialReadings,
    withdrawnReadings,
  );
  assert.equal(withdrawalReport.reconciliation.reconciled, true);
  assert.equal(withdrawalReport.previous.sampleCount, 7);
  assert.equal(withdrawalReport.next.sampleCount, 6);
  assert.equal(withdrawalReport.next.unmatchedDeliveryCount, 1);
  assert.deepEqual(
    withdrawalReport.lostEvidence.map(
      ({
        observationId,
        previousStatus,
        nextStatus,
        previousMeasuredTokens,
      }) => ({
        observationId,
        previousStatus,
        nextStatus,
        previousMeasuredTokens,
      }),
    ),
    [
      {
        observationId: "obs-2",
        previousStatus: "paired",
        nextStatus: "unmatched-delivery",
        previousMeasuredTokens: 0,
      },
    ],
  );

  // Confirm per-item rounding on expanded Unicode skill text and zero readings at pairing layer.
  const expandedItem = withdrawalReport.previous.items.find(
    (item) => item.observationId === "obs-1b",
  );
  const unicodeToolItem = withdrawalReport.previous.items.find(
    (item) => item.observationId === "obs-1c",
  );
  const zeroItem = withdrawalReport.previous.items.find(
    (item) => item.observationId === "obs-0",
  );
  assert.equal(expandedItem.estimatedTokens, 6);
  assert.equal(unicodeToolItem.estimatedTokens, 4);
  assert.equal(zeroItem.status, "paired");
  assert.equal(zeroItem.measuredTokens, 0);

  const initialRuns = compareWarningDisagreementRuns(
    toSnapshots(withdrawalReport.previous, deliveries, labels),
  );
  assert.deepEqual(
    initialRuns.snapshots.map(
      ({ index, label, status, itemCount, estimatedLevel, measuredLevel }) => ({
        index,
        label,
        status,
        itemCount,
        estimatedLevel,
        measuredLevel,
      }),
    ),
    [
      {
        index: 0,
        label: "s0-zero-reading",
        status: "scored",
        itemCount: 1,
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 1,
        label: "s1-unicode-expanded-skill",
        status: "scored",
        itemCount: 2,
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 2,
        label: "s2-middle-target",
        status: "scored",
        itemCount: 1,
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 3,
        label: "s3-overestimate",
        status: "scored",
        itemCount: 1,
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 4,
        label: "s4-overestimate-end",
        status: "scored",
        itemCount: 1,
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
    ],
  );
  assert.deepEqual(initialRuns.runs, [
    {
      direction: "too-high",
      startIndex: 0,
      startLabel: "s0-zero-reading",
      endIndex: 4,
      endLabel: "s4-overestimate-end",
    },
  ]);

  const withdrawnRuns = compareWarningDisagreementRuns(
    toSnapshots(withdrawalReport.next, deliveries, labels),
  );
  assert.deepEqual(
    withdrawnRuns.snapshots.map(
      ({ index, label, status, estimatedLevel, measuredLevel }) => ({
        index,
        label,
        status,
        estimatedLevel,
        measuredLevel,
      }),
    ),
    [
      {
        index: 0,
        label: "s0-zero-reading",
        status: "scored",
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 1,
        label: "s1-unicode-expanded-skill",
        status: "scored",
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 2,
        label: "s2-middle-target",
        status: "missing-reading",
        estimatedLevel: null,
        measuredLevel: null,
      },
      {
        index: 3,
        label: "s3-overestimate",
        status: "scored",
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 4,
        label: "s4-overestimate-end",
        status: "scored",
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
    ],
  );
  assert.deepEqual(withdrawnRuns.runs, [
    {
      direction: "too-high",
      startIndex: 0,
      startLabel: "s0-zero-reading",
      endIndex: 1,
      endLabel: "s1-unicode-expanded-skill",
    },
    {
      direction: "too-high",
      startIndex: 3,
      startLabel: "s3-overestimate",
      endIndex: 4,
      endLabel: "s4-overestimate-end",
    },
  ]);

  // Stage 2 -> Stage 3: replace missing middle reading with conflicting readings.
  const conflictReport = analyzeEstimateReadingWithdrawals(
    deliveries,
    withdrawnReadings,
    conflictingReadings,
  );
  assert.equal(conflictReport.reconciliation.reconciled, true);
  assert.deepEqual(conflictReport.lostEvidence, []);
  assert.deepEqual(conflictReport.becameMeasurable, []);
  assert.equal(conflictReport.next.conflictingDeliveryCount, 1);
  assert.deepEqual(
    conflictReport.next.conflicts.map(
      ({ observationId, reason, distinctMeasuredTokens }) => ({
        observationId,
        reason,
        distinctMeasuredTokens,
      }),
    ),
    [
      {
        observationId: "obs-2",
        reason: "conflicting-measurements",
        distinctMeasuredTokens: [0, 25],
      },
    ],
  );

  const conflictingRuns = compareWarningDisagreementRuns(
    toSnapshots(conflictReport.next, deliveries, labels),
  );
  assert.equal(conflictingRuns.snapshots[2].index, 2);
  assert.equal(conflictingRuns.snapshots[2].label, "s2-middle-target");
  assert.equal(conflictingRuns.snapshots[2].status, "missing-reading");
  assert.equal(conflictingRuns.snapshots[2].estimatedLevel, null);
  assert.equal(conflictingRuns.snapshots[2].measuredLevel, null);
  assert.deepEqual(conflictingRuns.runs, [
    {
      direction: "too-high",
      startIndex: 0,
      startLabel: "s0-zero-reading",
      endIndex: 1,
      endLabel: "s1-unicode-expanded-skill",
    },
    {
      direction: "too-high",
      startIndex: 3,
      startLabel: "s3-overestimate",
      endIndex: 4,
      endLabel: "s4-overestimate-end",
    },
  ]);

  // Stage 3 -> Stage 4: restore middle reading with a value that reverses the disagreement.
  const restoredReport = analyzeEstimateReadingWithdrawals(
    deliveries,
    conflictingReadings,
    reversedReadings,
  );
  assert.equal(restoredReport.reconciliation.reconciled, true);
  assert.deepEqual(restoredReport.lostEvidence, []);
  assert.deepEqual(
    restoredReport.becameMeasurable.map(
      ({
        observationId,
        previousStatus,
        nextStatus,
        measuredTokens,
        absoluteError,
      }) => ({
        observationId,
        previousStatus,
        nextStatus,
        measuredTokens,
        absoluteError,
      }),
    ),
    [
      {
        observationId: "obs-2",
        previousStatus: "conflict",
        nextStatus: "paired",
        measuredTokens: 20,
        absoluteError: 10,
      },
    ],
  );

  const restoredRuns = compareWarningDisagreementRuns(
    toSnapshots(restoredReport.next, deliveries, labels),
  );
  assert.deepEqual(
    restoredRuns.snapshots.map(
      ({ index, label, status, estimatedLevel, measuredLevel }) => ({
        index,
        label,
        status,
        estimatedLevel,
        measuredLevel,
      }),
    ),
    [
      {
        index: 0,
        label: "s0-zero-reading",
        status: "scored",
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 1,
        label: "s1-unicode-expanded-skill",
        status: "scored",
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 2,
        label: "s2-middle-target",
        status: "scored",
        estimatedLevel: "warning",
        measuredLevel: "slow-down",
      },
      {
        index: 3,
        label: "s3-overestimate",
        status: "scored",
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
      {
        index: 4,
        label: "s4-overestimate-end",
        status: "scored",
        estimatedLevel: "warning",
        measuredLevel: "good",
      },
    ],
  );
  assert.deepEqual(restoredRuns.runs, [
    {
      direction: "too-high",
      startIndex: 0,
      startLabel: "s0-zero-reading",
      endIndex: 1,
      endLabel: "s1-unicode-expanded-skill",
    },
    {
      direction: "too-low",
      startIndex: 2,
      startLabel: "s2-middle-target",
      endIndex: 2,
      endLabel: "s2-middle-target",
    },
    {
      direction: "too-high",
      startIndex: 3,
      startLabel: "s3-overestimate",
      endIndex: 4,
      endLabel: "s4-overestimate-end",
    },
  ]);

  // Verify raw item text is omitted from all serialized reports and runs.
  const serialized = JSON.stringify({
    withdrawalReport,
    conflictReport,
    restoredReport,
    initialRuns,
    withdrawnRuns,
    conflictingRuns,
    restoredRuns,
  });
  assert.equal(serialized.includes("😀"), false);
  assert.equal(serialized.includes("🚀"), false);
  assert.equal(serialized.includes("x".repeat(40)), false);
});
