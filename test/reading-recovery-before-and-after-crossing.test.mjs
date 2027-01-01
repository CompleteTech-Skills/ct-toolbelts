import test from "node:test";
import assert from "node:assert/strict";
import { analyzeEstimateWarningEvidenceRevisions } from "../packages/core/src/estimate-warning-evidence-revisions.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

// Synthetic fixture expectations only; no claims about real model measurements.
const SOURCE = "synthetic:skill-catalog";
const SCORE = { totalContext: 100 };
const THRESHOLDS = [25, 50, 75];

const deliveries = [
  {
    source: SOURCE,
    id: "skill-alpha",
    revision: "r1",
    observationId: "obs-alpha-desc",
    context: "a".repeat(20),
  },
  {
    source: SOURCE,
    id: "skill-beta",
    revision: "r1",
    observationId: "obs-beta-desc",
    context: "b".repeat(40),
  },
  {
    source: SOURCE,
    id: "skill-alpha",
    revision: "r2",
    observationId: "obs-alpha-read",
    context: "c".repeat(60),
  },
  {
    source: SOURCE,
    id: "skill-beta",
    revision: "r2",
    observationId: "obs-beta-read",
    context: "d".repeat(24),
  },
];

const expectedIdentities = deliveries.map(
  ({ source, id, revision, observationId }) => ({
    source,
    id,
    revision,
    observationId,
  }),
);
const expectedEstimatedTokens = [5, 10, 15, 6];
const baselineMeasuredTokens = [4, 6, 10, 5];

const reading = (delivery, measuredTokens) => ({
  source: delivery.source,
  id: delivery.id,
  revision: delivery.revision,
  observationId: delivery.observationId,
  measuredTokens,
});

const baselineReadings = deliveries.map((delivery, index) =>
  reading(delivery, baselineMeasuredTokens[index]),
);

const beforeWithdrawnReadings = [
  reading(deliveries[0], null),
  reading(deliveries[1], baselineMeasuredTokens[1]),
  reading(deliveries[2], baselineMeasuredTokens[2]),
  reading(deliveries[3], baselineMeasuredTokens[3]),
];

const afterConflictingReadings = [
  reading(deliveries[0], baselineMeasuredTokens[0]),
  reading(deliveries[1], baselineMeasuredTokens[1]),
  reading(deliveries[2], baselineMeasuredTokens[2]),
  reading(deliveries[2], 12),
  reading(deliveries[3], baselineMeasuredTokens[3]),
];

const bothDegradedReadings = [
  reading(deliveries[0], null),
  reading(deliveries[1], baselineMeasuredTokens[1]),
  reading(deliveries[2], baselineMeasuredTokens[2]),
  reading(deliveries[2], 12),
  reading(deliveries[3], baselineMeasuredTokens[3]),
];

function assertStableEstimatesAndIdentities(report) {
  for (const snapshot of [
    report.withdrawalAnalysis.previous,
    report.withdrawalAnalysis.next,
  ]) {
    assert.deepEqual(
      snapshot.items.map(({ source, id, revision, observationId }) => ({
        source,
        id,
        revision,
        observationId,
      })),
      expectedIdentities,
    );
    assert.deepEqual(
      snapshot.items.map((item) => item.estimatedTokens),
      expectedEstimatedTokens,
    );
  }
  for (const revision of report.revisions) {
    const index = revision.deliveryIndex - 1;
    assert.deepEqual(
      {
        source: revision.source,
        id: revision.id,
        revision: revision.revision,
        observationId: revision.observationId,
      },
      expectedIdentities[index],
    );
    assert.equal(revision.estimatedTokens, expectedEstimatedTokens[index]);
  }
  assert.equal(report.withdrawalAnalysis.reconciliation.reconciled, true);
  assert.match(report.syntheticNote, /Synthetic data/);
}

function prefixScores(tokens) {
  const items = [];
  return tokens.map((tokenCount) => {
    items.push({ kind: "tool", tokens: tokenCount, loaded: true });
    return Number(calculateLoadScore({ ...SCORE, items }).display);
  });
}

function thresholdSummary(report) {
  return report.thresholds.map(
    ({ threshold, estimate, measuredBefore, measuredAfter, change }) => ({
      threshold,
      estimate,
      measuredBefore,
      measuredAfter,
      change,
    }),
  );
}

test("explicit prefix totals match baseline crossings for the ordered skill delivery trace", () => {
  const estimatePrefixTotals = [5, 15, 30, 36];
  const measuredPrefixTotals = [4, 10, 20, 25];

  assert.deepEqual(prefixScores(expectedEstimatedTokens), [13, 38.5, 76.5, 92]);
  assert.deepEqual(
    prefixScores(baselineMeasuredTokens),
    [10.5, 26, 51.5, 64.5],
  );
  assert.deepEqual(
    estimatePrefixTotals,
    expectedEstimatedTokens.map((_, index) =>
      expectedEstimatedTokens
        .slice(0, index + 1)
        .reduce((sum, value) => sum + value, 0),
    ),
  );
  assert.deepEqual(
    measuredPrefixTotals,
    baselineMeasuredTokens.map((_, index) =>
      baselineMeasuredTokens
        .slice(0, index + 1)
        .reduce((sum, value) => sum + value, 0),
    ),
  );

  const baseline = analyzeEstimateWarningEvidenceRevisions({
    deliveries,
    previousReadings: baselineReadings,
    nextReadings: baselineReadings,
    score: SCORE,
    thresholds: THRESHOLDS,
  });

  assertStableEstimatesAndIdentities(baseline);
  assert.deepEqual(baseline.revisions, []);
  assert.deepEqual(thresholdSummary(baseline), [
    {
      threshold: 25,
      estimate: { status: "reached", firstStep: 2 },
      measuredBefore: { status: "reached", firstStep: 2 },
      measuredAfter: { status: "reached", firstStep: 2 },
      change: "unchanged",
    },
    {
      threshold: 50,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: { status: "reached", firstStep: 3 },
      measuredAfter: { status: "reached", firstStep: 3 },
      change: "unchanged",
    },
    {
      threshold: 75,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: { status: "never-reached", firstStep: null },
      measuredAfter: { status: "never-reached", firstStep: null },
      change: "unchanged",
    },
  ]);
});

test("evidence loss before and after the crossing degrades conclusions and recovers independently or together", () => {
  const analyze = (previousReadings, nextReadings) =>
    analyzeEstimateWarningEvidenceRevisions({
      deliveries,
      previousReadings,
      nextReadings,
      score: SCORE,
      thresholds: THRESHOLDS,
    });

  // Lose evidence on both sides: withdraw step 1 (before crossing) and conflict step 3 (after crossing).
  const degraded = analyze(baselineReadings, bothDegradedReadings);
  assertStableEstimatesAndIdentities(degraded);
  assert.deepEqual(
    degraded.revisions.map(
      ({ observationId, deliveryIndex, previousStatus, nextStatus }) => [
        observationId,
        deliveryIndex,
        previousStatus,
        nextStatus,
      ],
    ),
    [
      ["obs-alpha-desc", 1, "paired", "missing-measurement"],
      ["obs-alpha-read", 3, "paired", "conflict"],
    ],
  );
  assert.deepEqual(
    degraded.withdrawalAnalysis.lostEvidence.map(
      ({ observationId, nextStatus }) => [observationId, nextStatus],
    ),
    [
      ["obs-alpha-desc", "missing-measurement"],
      ["obs-alpha-read", "conflict"],
    ],
  );
  assert.deepEqual(
    degraded.withdrawalAnalysis.next.conflicts.map(
      ({ observationId, reason, distinctMeasuredTokens }) => [
        observationId,
        reason,
        distinctMeasuredTokens,
      ],
    ),
    [["obs-alpha-read", "conflicting-measurements", [10, 12]]],
  );
  assert.deepEqual(thresholdSummary(degraded), [
    {
      threshold: 25,
      estimate: { status: "reached", firstStep: 2 },
      measuredBefore: { status: "reached", firstStep: 2 },
      measuredAfter: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      change: "became-indeterminate",
    },
    {
      threshold: 50,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: { status: "reached", firstStep: 3 },
      measuredAfter: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      change: "became-indeterminate",
    },
    {
      threshold: 75,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: { status: "never-reached", firstStep: null },
      measuredAfter: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      change: "became-indeterminate",
    },
  ]);
  assert.deepEqual(
    degraded.thresholds.map(({ threshold, revisions }) => [
      threshold,
      revisions.map(({ observationId, relevance }) => [
        observationId,
        relevance,
      ]),
    ]),
    [
      [
        25,
        [
          ["obs-alpha-desc", "up-to-crossing"],
          ["obs-alpha-read", "after-crossing"],
        ],
      ],
      [
        50,
        [
          ["obs-alpha-desc", "up-to-crossing"],
          ["obs-alpha-read", "up-to-crossing"],
        ],
      ],
      [
        75,
        [
          ["obs-alpha-desc", "up-to-crossing"],
          ["obs-alpha-read", "up-to-crossing"],
        ],
      ],
    ],
  );

  // Restore only the reading before the crossing: threshold 25 is supported again; 50 and 75 stay unknown at step 3.
  const restoreBeforeOnly = analyze(
    bothDegradedReadings,
    afterConflictingReadings,
  );
  assertStableEstimatesAndIdentities(restoreBeforeOnly);
  assert.deepEqual(
    restoreBeforeOnly.revisions.map(
      ({ observationId, previousStatus, nextStatus }) => [
        observationId,
        previousStatus,
        nextStatus,
      ],
    ),
    [["obs-alpha-desc", "missing-measurement", "paired"]],
  );
  assert.deepEqual(thresholdSummary(restoreBeforeOnly), [
    {
      threshold: 25,
      estimate: { status: "reached", firstStep: 2 },
      measuredBefore: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      measuredAfter: { status: "reached", firstStep: 2 },
      change: "supportable-again",
    },
    {
      threshold: 50,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      measuredAfter: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 3,
      },
      change: "unchanged",
    },
    {
      threshold: 75,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      measuredAfter: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 3,
      },
      change: "unchanged",
    },
  ]);

  // Restore only the conflicting reading after the crossing: all thresholds stay unknown at step 1.
  const restoreAfterOnly = analyze(
    bothDegradedReadings,
    beforeWithdrawnReadings,
  );
  assertStableEstimatesAndIdentities(restoreAfterOnly);
  assert.deepEqual(
    restoreAfterOnly.revisions.map(
      ({ observationId, previousStatus, nextStatus }) => [
        observationId,
        previousStatus,
        nextStatus,
      ],
    ),
    [["obs-alpha-read", "conflict", "paired"]],
  );
  assert.deepEqual(thresholdSummary(restoreAfterOnly), [
    {
      threshold: 25,
      estimate: { status: "reached", firstStep: 2 },
      measuredBefore: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      measuredAfter: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      change: "unchanged",
    },
    {
      threshold: 50,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      measuredAfter: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      change: "unchanged",
    },
    {
      threshold: 75,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      measuredAfter: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      change: "unchanged",
    },
  ]);
  assert.deepEqual(
    restoreAfterOnly.thresholds.map(({ threshold, revisions }) => [
      threshold,
      revisions.map(({ observationId, relevance }) => [
        observationId,
        relevance,
      ]),
    ]),
    [
      [25, [["obs-alpha-read", "after-crossing"]]],
      [50, [["obs-alpha-read", "after-crossing"]]],
      [75, [["obs-alpha-read", "after-crossing"]]],
    ],
  );

  // Restore both together: 25 and 50 are supportable again; 75 is known never-reached.
  const restoreBoth = analyze(bothDegradedReadings, baselineReadings);
  assertStableEstimatesAndIdentities(restoreBoth);
  assert.deepEqual(
    restoreBoth.revisions.map(
      ({ observationId, previousStatus, nextStatus }) => [
        observationId,
        previousStatus,
        nextStatus,
      ],
    ),
    [
      ["obs-alpha-desc", "missing-measurement", "paired"],
      ["obs-alpha-read", "conflict", "paired"],
    ],
  );
  assert.deepEqual(thresholdSummary(restoreBoth), [
    {
      threshold: 25,
      estimate: { status: "reached", firstStep: 2 },
      measuredBefore: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      measuredAfter: { status: "reached", firstStep: 2 },
      change: "supportable-again",
    },
    {
      threshold: 50,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      measuredAfter: { status: "reached", firstStep: 3 },
      change: "supportable-again",
    },
    {
      threshold: 75,
      estimate: { status: "reached", firstStep: 3 },
      measuredBefore: {
        status: "incomplete-prefix",
        firstStep: null,
        incompleteAtStep: 1,
      },
      measuredAfter: { status: "never-reached", firstStep: null },
      change: "became-unreached",
    },
  ]);

  // Complete recovery from each single-side restoration yields the same baseline conclusions.
  const finishFromBefore = analyze(afterConflictingReadings, baselineReadings);
  assertStableEstimatesAndIdentities(finishFromBefore);
  assert.deepEqual(
    finishFromBefore.thresholds.map(({ threshold, change, measuredAfter }) => [
      threshold,
      change,
      measuredAfter,
    ]),
    [
      [25, "unchanged", { status: "reached", firstStep: 2 }],
      [50, "supportable-again", { status: "reached", firstStep: 3 }],
      [75, "became-unreached", { status: "never-reached", firstStep: null }],
    ],
  );

  const finishFromAfter = analyze(beforeWithdrawnReadings, baselineReadings);
  assertStableEstimatesAndIdentities(finishFromAfter);
  assert.deepEqual(
    finishFromAfter.thresholds.map(({ threshold, change, measuredAfter }) => [
      threshold,
      change,
      measuredAfter,
    ]),
    [
      [25, "supportable-again", { status: "reached", firstStep: 2 }],
      [50, "supportable-again", { status: "reached", firstStep: 3 }],
      [75, "became-unreached", { status: "never-reached", firstStep: null }],
    ],
  );
});
