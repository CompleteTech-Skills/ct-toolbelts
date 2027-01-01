import test from "node:test";
import assert from "node:assert/strict";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { estimatePairedAgentSpread } from "../packages/core/src/estimate-paired-agent-spread.ts";
import { comparePeakOccupancy } from "../packages/core/src/estimate-peak-occupancy.ts";

// All counts below are synthetic fixtures for offline reconciliation only.
// No real tokenizer calibration or live agent measurement is claimed.
const FIXTURE_TEXT = {
  // 5 Unicode code points (6 UTF-16 code units) -> ceil(5 / 4) = 2
  skillSummary: "a😀bcd",
  // 9 Unicode code points -> ceil(9 / 4) = 3
  skillInstructions: "step-1-go",
  // 5 Unicode code points -> ceil(5 / 4) = 2 (looked-up portion only)
  toolLookupPortion: "find!",
  // Full tool definition intentionally omitted from context (code mode lookup).
  toolFullDefinition: "full-tool-definition-not-loaded-in-context",
};

const STAGES = [
  "01-skill-summary",
  "02-instructions-and-lookup",
  "03-after-skill-unload",
];

function buildFixtureObservations({ omitBetaPeakTool = false } = {}) {
  const alphaSource = "fixture:synthetic-agent-alpha";
  const betaSource = "fixture:synthetic-agent-beta";

  return [
    // Stage 1: skill summary only
    {
      agent: "agent-alpha",
      id: "skill-guide",
      stage: STAGES[0],
      textKind: "skill-summary",
      context: FIXTURE_TEXT.skillSummary,
      measuredTokens: 1,
      source: alphaSource,
    },
    {
      agent: "agent-beta",
      id: "skill-guide",
      stage: STAGES[0],
      textKind: "skill-summary",
      context: FIXTURE_TEXT.skillSummary,
      measuredTokens: 2,
      source: betaSource,
    },
    // Stage 2 (estimated peak): expanded skill instructions + looked-up tool portion
    {
      agent: "agent-alpha",
      id: "skill-guide",
      stage: STAGES[1],
      textKind: "skill-instructions",
      context: FIXTURE_TEXT.skillInstructions,
      measuredTokens: 3,
      source: alphaSource,
    },
    {
      agent: "agent-beta",
      id: "skill-guide",
      stage: STAGES[1],
      textKind: "skill-instructions",
      context: FIXTURE_TEXT.skillInstructions,
      measuredTokens: 4,
      source: betaSource,
    },
    {
      agent: "agent-alpha",
      id: "tool-search",
      stage: STAGES[1],
      textKind: "tool-lookup-portion",
      context: FIXTURE_TEXT.toolLookupPortion,
      measuredTokens: 1,
      source: alphaSource,
    },
    {
      agent: "agent-beta",
      id: "tool-search",
      stage: STAGES[1],
      textKind: "tool-lookup-portion",
      context: FIXTURE_TEXT.toolLookupPortion,
      measuredTokens: omitBetaPeakTool ? null : 2,
      source: betaSource,
    },
    // Stage 3: skill unloaded, looked-up tool portion remains
    {
      agent: "agent-alpha",
      id: "tool-search",
      stage: STAGES[2],
      textKind: "tool-lookup-portion",
      context: FIXTURE_TEXT.toolLookupPortion,
      measuredTokens: 2,
      source: alphaSource,
    },
    {
      agent: "agent-beta",
      id: "tool-search",
      stage: STAGES[2],
      textKind: "tool-lookup-portion",
      context: FIXTURE_TEXT.toolLookupPortion,
      measuredTokens: 3,
      source: betaSource,
    },
  ];
}

function buildSnapshotsForAgent(observations, agent) {
  return STAGES.map((stage) => ({
    label: stage,
    observations: observations
      .filter((row) => row.agent === agent && row.stage === stage)
      .map(({ id, context, measuredTokens, source }) => ({
        id,
        context,
        measuredTokens,
        source,
      })),
  }));
}

function summarizeStageFromSpread(spread, stage, agent) {
  const rows = spread
    .filter((entry) => entry.stage === stage)
    .map((entry) => {
      const agentRow = entry.agents.find((row) => row.agent === agent);
      assert.ok(agentRow, `missing ${agent} row for ${entry.id} at ${stage}`);
      return { entry, agentRow };
    });

  const estimatedTokens = rows.reduce(
    (sum, { agentRow }) => sum + (agentRow.estimatedTokens ?? 0),
    0,
  );
  const allMeasured = rows.every(
    ({ agentRow }) => agentRow.status === "measured",
  );
  const measuredTokens = allMeasured
    ? rows.reduce((sum, { agentRow }) => sum + agentRow.measuredTokens, 0)
    : null;
  const signedError = allMeasured
    ? rows.reduce((sum, { agentRow }) => sum + agentRow.signedError, 0)
    : null;

  return { estimatedTokens, measuredTokens, signedError, allMeasured };
}

test("per-item rounding differs from rounding concatenated peak text", () => {
  const skillEst = estimateItemSize(FIXTURE_TEXT.skillInstructions);
  const toolEst = estimateItemSize(FIXTURE_TEXT.toolLookupPortion);
  const fullToolEst = estimateItemSize(FIXTURE_TEXT.toolFullDefinition);
  const concatenatedEst = estimateItemSize(
    FIXTURE_TEXT.skillInstructions + FIXTURE_TEXT.toolLookupPortion,
  );

  // 9 code points -> 3, 5 code points -> 2, sum = 5
  // concatenated 14 code points -> ceil(14 / 4) = 4
  assert.equal(skillEst, 3);
  assert.equal(toolEst, 2);
  assert.equal(skillEst + toolEst, 5);
  assert.equal(concatenatedEst, 4);
  assert.notEqual(skillEst + toolEst, concatenatedEst);
  // Confirm only the looked-up portion is sized, not the full definition.
  assert.ok(toolEst < fullToolEst);
});

test("reconciles paired spread and peak occupancy with one omitted peak reading and after restoring it", () => {
  // Phase 1: Omit one fixture reading at the estimated peak in agent-beta only.
  const partialObservations = buildFixtureObservations({
    omitBetaPeakTool: true,
  });
  const partialSpread = estimatePairedAgentSpread(partialObservations);
  const partialAlphaPeak = comparePeakOccupancy(
    buildSnapshotsForAgent(partialObservations, "agent-alpha"),
  );
  const partialBetaPeak = comparePeakOccupancy(
    buildSnapshotsForAgent(partialObservations, "agent-beta"),
  );

  // Coverage: alpha is complete and definitive; beta is partial and non-definitive.
  assert.equal(partialAlphaPeak.coverageStatus, "complete");
  assert.equal(partialAlphaPeak.isDefinitivePeakClaim, true);
  assert.equal(partialAlphaPeak.measuredSnapshotCount, 3);
  assert.equal(partialAlphaPeak.unknownSnapshotCount, 0);

  assert.equal(partialBetaPeak.coverageStatus, "partial");
  assert.equal(partialBetaPeak.isDefinitivePeakClaim, false);
  assert.equal(partialBetaPeak.measuredSnapshotCount, 2);
  assert.equal(partialBetaPeak.unknownSnapshotCount, 1);

  // Equal estimated totals and peak position remain supported across both histories.
  assert.deepEqual(partialAlphaPeak.estimatedPeak, {
    tokens: 5,
    firstIndex: 1,
    firstLabel: STAGES[1],
    indices: [1],
    labels: [STAGES[1]],
  });
  assert.deepEqual(
    partialBetaPeak.estimatedPeak,
    partialAlphaPeak.estimatedPeak,
  );

  // Measured peak and peak comparison remain supported only for complete agent-alpha.
  assert.deepEqual(partialAlphaPeak.measuredPeak, {
    tokens: 4,
    firstIndex: 1,
    firstLabel: STAGES[1],
    indices: [1],
    labels: [STAGES[1]],
    errorsAtPeak: [
      {
        index: 1,
        label: STAGES[1],
        estimatedTokens: 5,
        measuredTokens: 4,
        signedError: 1,
        absoluteError: 1,
      },
    ],
  });
  assert.deepEqual(partialAlphaPeak.peakComparison, {
    peakMagnitudeSignedError: 1,
    peakMagnitudeAbsoluteError: 1,
    positionsMatch: true,
    firstPositionMatches: true,
    positionsOverlap: true,
  });
  assert.equal(partialBetaPeak.measuredPeak, null);
  assert.equal(partialBetaPeak.peakComparison, null);

  // Paired spread keeps comparable items and isolates only the omitted peak item.
  assert.deepEqual(
    partialSpread.map(({ id, stage, textKind, status, observedRange }) => ({
      id,
      stage,
      textKind,
      status,
      observedRange,
    })),
    [
      {
        id: "skill-guide",
        stage: STAGES[0],
        textKind: "skill-summary",
        status: "comparable",
        observedRange: { min: 1, max: 2 },
      },
      {
        id: "skill-guide",
        stage: STAGES[1],
        textKind: "skill-instructions",
        status: "comparable",
        observedRange: { min: 3, max: 4 },
      },
      {
        id: "tool-search",
        stage: STAGES[1],
        textKind: "tool-lookup-portion",
        status: "missing-measurement",
        observedRange: null,
      },
      {
        id: "tool-search",
        stage: STAGES[2],
        textKind: "tool-lookup-portion",
        status: "comparable",
        observedRange: { min: 2, max: 3 },
      },
    ],
  );

  // Reconcile per-stage estimates and comparable stage errors between both functions.
  for (let i = 0; i < STAGES.length; i += 1) {
    const stage = STAGES[i];
    const alphaSpreadSummary = summarizeStageFromSpread(
      partialSpread,
      stage,
      "agent-alpha",
    );
    const betaSpreadSummary = summarizeStageFromSpread(
      partialSpread,
      stage,
      "agent-beta",
    );
    const alphaSnapshot = partialAlphaPeak.snapshots[i];
    const betaSnapshot = partialBetaPeak.snapshots[i];

    assert.equal(alphaSnapshot.estimatedTokens, betaSnapshot.estimatedTokens);
    assert.equal(
      alphaSpreadSummary.estimatedTokens,
      alphaSnapshot.estimatedTokens,
    );
    assert.equal(
      betaSpreadSummary.estimatedTokens,
      betaSnapshot.estimatedTokens,
    );

    assert.equal(alphaSnapshot.status, "measured");
    assert.equal(alphaSpreadSummary.allMeasured, true);
    assert.equal(
      alphaSpreadSummary.measuredTokens,
      alphaSnapshot.measuredTokens,
    );
    assert.equal(alphaSpreadSummary.signedError, alphaSnapshot.signedError);

    if (stage === STAGES[1]) {
      assert.equal(betaSnapshot.status, "unknown");
      assert.equal(betaSnapshot.measuredItemCount, 1);
      assert.equal(betaSnapshot.unknownItemCount, 1);
      assert.equal(betaSnapshot.measuredTokens, null);
      assert.equal(betaSnapshot.signedError, null);
      assert.equal(betaSpreadSummary.allMeasured, false);
    } else {
      assert.equal(betaSnapshot.status, "measured");
      assert.equal(betaSpreadSummary.allMeasured, true);
      assert.equal(
        betaSpreadSummary.measuredTokens,
        betaSnapshot.measuredTokens,
      );
      assert.equal(betaSpreadSummary.signedError, betaSnapshot.signedError);
    }
  }

  // Phase 2: Restore the omitted reading and recompute from scratch.
  const restoredObservations = buildFixtureObservations({
    omitBetaPeakTool: false,
  });
  const restoredSpread = estimatePairedAgentSpread(restoredObservations);
  const restoredAlphaPeak = comparePeakOccupancy(
    buildSnapshotsForAgent(restoredObservations, "agent-alpha"),
  );
  const restoredBetaPeak = comparePeakOccupancy(
    buildSnapshotsForAgent(restoredObservations, "agent-beta"),
  );

  // Alpha is unchanged; beta is now complete and definitive.
  assert.deepEqual(restoredAlphaPeak, partialAlphaPeak);
  assert.equal(restoredBetaPeak.coverageStatus, "complete");
  assert.equal(restoredBetaPeak.isDefinitivePeakClaim, true);
  assert.equal(restoredBetaPeak.measuredSnapshotCount, 3);
  assert.equal(restoredBetaPeak.unknownSnapshotCount, 0);

  assert.deepEqual(restoredBetaPeak.measuredPeak, {
    tokens: 6,
    firstIndex: 1,
    firstLabel: STAGES[1],
    indices: [1],
    labels: [STAGES[1]],
    errorsAtPeak: [
      {
        index: 1,
        label: STAGES[1],
        estimatedTokens: 5,
        measuredTokens: 6,
        signedError: -1,
        absoluteError: 1,
      },
    ],
  });
  assert.deepEqual(restoredBetaPeak.peakComparison, {
    peakMagnitudeSignedError: -1,
    peakMagnitudeAbsoluteError: 1,
    positionsMatch: true,
    firstPositionMatches: true,
    positionsOverlap: true,
  });

  // All paired items are now comparable with ranges populated.
  for (const entry of restoredSpread) {
    assert.equal(entry.status, "comparable");
    assert.ok(entry.observedRange !== null);
  }

  // Reconcile restored per-stage totals and errors for both agents.
  for (let i = 0; i < STAGES.length; i += 1) {
    const stage = STAGES[i];
    for (const [agent, peakResult] of [
      ["agent-alpha", restoredAlphaPeak],
      ["agent-beta", restoredBetaPeak],
    ]) {
      const spreadSummary = summarizeStageFromSpread(
        restoredSpread,
        stage,
        agent,
      );
      const snapshot = peakResult.snapshots[i];
      assert.equal(snapshot.status, "measured");
      assert.equal(spreadSummary.estimatedTokens, snapshot.estimatedTokens);
      assert.equal(spreadSummary.measuredTokens, snapshot.measuredTokens);
      assert.equal(spreadSummary.signedError, snapshot.signedError);
    }
  }

  // Neither API echoes raw context text.
  const serialized = JSON.stringify({
    partialSpread,
    partialAlphaPeak,
    partialBetaPeak,
    restoredSpread,
    restoredAlphaPeak,
    restoredBetaPeak,
  });
  for (const text of Object.values(FIXTURE_TEXT)) {
    assert.equal(serialized.includes(text), false);
  }
});
