import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_WARNING_BOUNDARIES,
  analyzeScoreOutcomeThresholdEvidence,
  formatScoreOutcomeThresholdEvidenceMarkdown,
} from "../experiments/score-outcome-threshold-evidence.ts";

// With 1 loaded tool and totalContext 100_000 (default multiplier 5):
// rawScore = (1 + 5 * tokens / 1000) / 2 = 0.5 + tokens / 400
// => tokens = 400 * (rawScore - 0.5)
const loadForRawScore = (rawScore) => ({
  items: [
    { kind: "tool", tokens: Math.round(400 * (rawScore - 0.5)), loaded: true },
  ],
  totalContext: 100_000,
});

const unknownLoad = () => ({
  items: [{ kind: "tool", tokens: 10_000, loaded: true }],
});

const trial = (agentVersion, taskId, load, outcome) => ({
  agentVersion,
  taskId,
  load,
  outcome,
});

const findPair = (report, agentVersion, taskId) =>
  report.pairs.find(
    (pair) => pair.agentVersion === agentVersion && pair.taskId === taskId,
  );

const findBoundary = (pair, limit) =>
  pair.boundaries.find((boundary) => boundary.limit === limit);

test("half-up crossings place 24.94 below 25 and 24.95 at or above 25", () => {
  const report = analyzeScoreOutcomeThresholdEvidence([
    trial("agent-a", "task-1", loadForRawScore(24.94), "success"),
    trial("agent-a", "task-1", loadForRawScore(24.95), "failure"),
  ]);

  assert.equal(report.multiplier, 5);
  assert.deepEqual(
    DEFAULT_WARNING_BOUNDARIES.map((b) => b.limit),
    [25, 50, 75],
  );

  const pair = findPair(report, "agent-a", "task-1");
  const at25 = findBoundary(pair, 25);
  assert.equal(at25.status, "two-sided");
  assert.equal(at25.hasDirectEvidence, true);
  assert.equal(at25.oneSided, false);
  assert.equal(at25.adjacentLevels, true);
  assert.deepEqual(at25.missingAdjacentLevels, []);
  assert.equal(at25.below.display, "24.9");
  assert.equal(at25.below.level, "good");
  assert.equal(at25.below.successes, 1);
  assert.equal(at25.below.attempts, 1);
  assert.equal(at25.below.gapToLimit, 0.1);
  assert.equal(at25.atOrAbove.display, "25");
  assert.equal(at25.atOrAbove.level, "warning");
  assert.equal(at25.atOrAbove.failures, 1);
  assert.equal(at25.atOrAbove.attempts, 1);
  assert.equal(at25.atOrAbove.gapToLimit, 0);
  assert.equal(at25.gapBetweenObservations, 0.1);

  const summary25 = report.boundaries.find((b) => b.limit === 25);
  assert.equal(summary25.hasDirectEvidence, true);
  assert.equal(summary25.twoSidedPairs, 1);
  assert.equal(summary25.adjacentTwoSidedPairs, 1);
  assert.equal(summary25.smallestGap, 0.1);

  const at50 = findBoundary(pair, 50);
  assert.equal(at50.status, "below-only");
  assert.equal(at50.oneSided, true);
  assert.equal(at50.hasDirectEvidence, false);
  assert.equal(at50.atOrAbove, null);
  assert.equal(at50.gapBetweenObservations, null);
});

test("tied displays retain all repeats and flag conflicting outcomes", () => {
  // Both raw 24.95 and raw 25.0 display as "25" (warning)
  // Both raw 24.0 and raw 24.04 display as "24" (good)
  const report = analyzeScoreOutcomeThresholdEvidence([
    trial("agent-a", "task-tie", loadForRawScore(24.0), "success"),
    trial("agent-a", "task-tie", loadForRawScore(24.04), "success"),
    trial("agent-a", "task-tie", loadForRawScore(24.95), "success"),
    trial("agent-a", "task-tie", loadForRawScore(25.0), "failure"),
    trial("agent-a", "task-tie", loadForRawScore(25.0), "failure"),
    // Further away score should be ignored as closest below 25
    trial("agent-a", "task-tie", loadForRawScore(10.0), "failure"),
    // Further away score should be ignored as closest at/above 25
    trial("agent-a", "task-tie", loadForRawScore(40.0), "success"),
  ]);

  const pair = findPair(report, "agent-a", "task-tie");
  const at25 = findBoundary(pair, 25);
  assert.equal(at25.status, "two-sided");
  assert.equal(at25.below.display, "24");
  assert.equal(at25.below.attempts, 2);
  assert.equal(at25.below.successes, 2);
  assert.equal(at25.below.failures, 0);
  assert.equal(at25.below.conflictingOutcomes, false);
  assert.equal(at25.atOrAbove.display, "25");
  assert.equal(at25.atOrAbove.attempts, 3);
  assert.equal(at25.atOrAbove.successes, 1);
  assert.equal(at25.atOrAbove.failures, 2);
  assert.equal(at25.atOrAbove.successRate, 1 / 3);
  assert.equal(at25.atOrAbove.conflictingOutcomes, true);
  assert.equal(at25.hasConflictingOutcomes, true);
  assert.equal(at25.gapBetweenObservations, 1);

  const summary25 = report.boundaries.find((b) => b.limit === 25);
  assert.equal(summary25.conflictingPairs, 1);
});

test("absent middle level is reported with missing adjacent level and exact gap", () => {
  // Observed at 20 (good) and 60 (slow-down); warning level is absent.
  const report = analyzeScoreOutcomeThresholdEvidence([
    trial("agent-a", "task-gap", loadForRawScore(20), "success"),
    trial("agent-a", "task-gap", loadForRawScore(60), "failure"),
  ]);

  const pair = findPair(report, "agent-a", "task-gap");
  const at25 = findBoundary(pair, 25);
  assert.equal(at25.status, "two-sided");
  assert.equal(at25.adjacentLevels, false);
  assert.deepEqual(at25.missingAdjacentLevels, ["warning"]);
  assert.equal(at25.gapBetweenObservations, 40);

  const at50 = findBoundary(pair, 50);
  assert.equal(at50.status, "two-sided");
  assert.equal(at50.below.level, "good");
  assert.equal(at50.atOrAbove.level, "slow-down");
  assert.equal(at50.adjacentLevels, false);
  assert.deepEqual(at50.missingAdjacentLevels, ["warning"]);
  assert.equal(at50.gapBetweenObservations, 40);

  const at75 = findBoundary(pair, 75);
  assert.equal(at75.status, "below-only");
  assert.equal(at75.oneSided, true);
  assert.equal(at75.below.display, "60");
  assert.equal(at75.below.level, "slow-down");
  assert.deepEqual(at75.missingAdjacentLevels, ["strong-warning"]);
});

test("unknown context is marked explicitly and excluded from boundary sides", () => {
  const report = analyzeScoreOutcomeThresholdEvidence([
    trial("agent-a", "task-unk", unknownLoad(), "failure"),
    trial("agent-a", "task-mix", unknownLoad(), "success"),
    trial("agent-a", "task-mix", loadForRawScore(80), "failure"),
  ]);

  assert.equal(report.unknownContext.total, 2);
  assert.equal(report.unknownContext.successes, 1);
  assert.equal(report.unknownContext.failures, 1);

  const unkOnly = findPair(report, "agent-a", "task-unk");
  assert.equal(unkOnly.hasUnknownContext, true);
  assert.equal(unkOnly.knownContextCount, 0);
  assert.equal(unkOnly.unknownContext.total, 1);
  assert.equal(unkOnly.unknownContext.failures, 1);
  for (const boundary of unkOnly.boundaries) {
    assert.equal(boundary.status, "none");
    assert.equal(boundary.hasDirectEvidence, false);
    assert.equal(boundary.oneSided, false);
    assert.equal(boundary.below, null);
    assert.equal(boundary.atOrAbove, null);
  }

  const mix = findPair(report, "agent-a", "task-mix");
  assert.equal(mix.hasUnknownContext, true);
  assert.equal(mix.unknownContext.total, 1);
  const at75 = findBoundary(mix, 75);
  assert.equal(at75.status, "above-only");
  assert.equal(at75.oneSided, true);
  assert.equal(at75.atOrAbove.display, "80");
  assert.equal(at75.atOrAbove.level, "strong-warning");
});

test("keeps separate agents and separate tasks strictly separate", () => {
  const report = analyzeScoreOutcomeThresholdEvidence([
    trial("agent-a", "task-1", loadForRawScore(20), "success"),
    trial("agent-b", "task-1", loadForRawScore(30), "failure"),
    trial("agent-a", "task-2", loadForRawScore(30), "failure"),
  ]);

  assert.equal(report.pairs.length, 3);
  for (const pair of report.pairs) {
    const at25 = findBoundary(pair, 25);
    assert.equal(at25.hasDirectEvidence, false);
    assert.equal(at25.oneSided, true);
  }

  const summary25 = report.boundaries.find((b) => b.limit === 25);
  assert.equal(summary25.twoSidedPairs, 0);
  assert.equal(summary25.hasDirectEvidence, false);
  assert.equal(summary25.oneSidedBelowPairs, 1);
  assert.equal(summary25.oneSidedAbovePairs, 2);
});

test("output is deterministic regardless of input order and empty input works", () => {
  const records = [
    trial("agent-b", "task-2", loadForRawScore(74.95), "failure"),
    trial("agent-a", "task-1", loadForRawScore(24.94), "success"),
    trial("agent-a", "task-1", loadForRawScore(24.95), "failure"),
    trial("agent-b", "task-2", loadForRawScore(74.9), "success"),
    trial("agent-a", "task-1", unknownLoad(), "success"),
  ];
  const forward = analyzeScoreOutcomeThresholdEvidence(records);
  const reversed = analyzeScoreOutcomeThresholdEvidence([...records].reverse());

  assert.equal(
    formatScoreOutcomeThresholdEvidenceMarkdown(forward),
    formatScoreOutcomeThresholdEvidenceMarkdown(reversed),
  );
  assert.match(
    formatScoreOutcomeThresholdEvidenceMarkdown(forward),
    /does not recommend changing defaults/,
  );

  const empty = analyzeScoreOutcomeThresholdEvidence([]);
  assert.equal(empty.totalRecords, 0);
  assert.equal(empty.pairs.length, 0);
  assert.equal(empty.boundaries.length, 3);
  assert.match(formatScoreOutcomeThresholdEvidenceMarkdown(empty), /None/);
});

test("reuses outcome analysis validation without modifying inputs", () => {
  assert.throws(() =>
    analyzeScoreOutcomeThresholdEvidence([
      trial("", "task-1", loadForRawScore(20), "success"),
    ]),
  );
  assert.throws(() =>
    analyzeScoreOutcomeThresholdEvidence([
      trial("agent-a", "task-1", loadForRawScore(20), "maybe"),
    ]),
  );
});
