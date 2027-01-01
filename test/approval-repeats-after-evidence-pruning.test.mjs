import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalMinimalEvidence } from "../packages/core/src/approval-minimal-evidence-review.ts";
import { summarizeApprovalRepeatedAttemptAmbiguity } from "../packages/core/src/approval-repeated-attempt-ambiguity.ts";

const VERSION = `sha256:${"a".repeat(64)}`;
const FIRST_TOOL = "server-one/run_task";
const SECOND_TOOL = "server-two/run_task";

function evidence(itemId, operation) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:repeat-review",
    setting: "one-time",
    operations: [operation],
    itemId,
    approvedVersion: VERSION,
  };
}

function facts(itemId, operation, approvalEvidence) {
  return {
    operation,
    scope: "belt",
    scopeId: "belt:repeat-review",
    setting: "one-time",
    itemId,
    currentVersion: VERSION,
    isNewItem: false,
    scan: "passed",
    ...(approvalEvidence === undefined ? {} : { evidence: approvalEvidence }),
  };
}

function attempt(itemId, operation, approvalEvidence) {
  const decisionFacts = facts(itemId, operation, approvalEvidence);
  return {
    kind: "tool",
    itemId,
    version: VERSION,
    facts: decisionFacts,
    decision: decideApproval(decisionFacts),
  };
}

function byItem(summary, itemId) {
  return summary.find((group) => group.itemId === itemId);
}

function counts(items) {
  return items.map(({ outcome, attempts, unmatchedAttempts }) => ({
    outcome,
    attempts,
    unmatchedAttempts,
  }));
}

test("pruning redundant evidence and withdrawing its last witness never grants permission", () => {
  const firstEvidence = evidence(FIRST_TOOL, "load");
  const minimalFacts = facts(FIRST_TOOL, "load");
  const duplicateReview = reviewApprovalMinimalEvidence({
    facts: minimalFacts,
    records: [firstEvidence, { ...firstEvidence }],
  });
  assert.equal(duplicateReview.grantsPermission, false);
  assert.equal(duplicateReview.noEvidence.outcome, "approval-required");
  assert.deepEqual(duplicateReview.byOutcome.allowed, [0, 1]);
  assert.deepEqual(duplicateReview.redundantPositions, [0, 1]);

  const afterRedundantRemoval = reviewApprovalMinimalEvidence({
    facts: minimalFacts,
    records: [firstEvidence],
  });
  assert.equal(afterRedundantRemoval.grantsPermission, false);
  assert.deepEqual(afterRedundantRemoval.byOutcome.allowed, [0]);
  assert.deepEqual(afterRedundantRemoval.essentialPositions, [0]);
  assert.deepEqual(afterRedundantRemoval.redundantPositions, []);

  const afterWithdrawal = reviewApprovalMinimalEvidence({
    facts: minimalFacts,
    records: [],
  });
  assert.equal(afterWithdrawal.noEvidence.outcome, "approval-required");
  assert.deepEqual(afterWithdrawal.byOutcome.allowed, []);
  assert.deepEqual(afterWithdrawal.essentialPositions, []);
  assert.equal(afterWithdrawal.grantsPermission, false);

  const downloads = [
    attempt(FIRST_TOOL, "download", evidence(FIRST_TOOL, "download")),
    attempt(FIRST_TOOL, "download", evidence(FIRST_TOOL, "download")),
    attempt(FIRST_TOOL, "download", evidence(FIRST_TOOL, "download")),
    attempt(SECOND_TOOL, "download", evidence(SECOND_TOOL, "download")),
  ];
  const supportedLoads = [
    attempt(FIRST_TOOL, "load", firstEvidence),
    attempt(FIRST_TOOL, "load", firstEvidence),
    attempt(SECOND_TOOL, "load", evidence(SECOND_TOOL, "load")),
  ];
  const beforeWithdrawal = summarizeApprovalRepeatedAttemptAmbiguity({
    download: downloads,
    load: supportedLoads,
  });
  const beforeFirst = byItem(beforeWithdrawal, FIRST_TOOL);
  assert.equal(beforeFirst.classification, "interchangeable-repeats");
  assert.deepEqual(counts(beforeFirst.download), [
    { outcome: "allowed", attempts: 3, unmatchedAttempts: 1 },
  ]);
  assert.deepEqual(counts(beforeFirst.load), [
    { outcome: "allowed", attempts: 2, unmatchedAttempts: 0 },
  ]);

  // Withdraw the sole remaining load witness for one retry; the other retry
  // still has its own supplied witness, so only that load outcome changes.
  const loads = [
    supportedLoads[0],
    attempt(FIRST_TOOL, "load"),
    supportedLoads[2],
  ];

  assert.equal(loads[0].decision.outcome, "allowed");
  assert.equal(loads[1].decision.outcome, "approval-required");
  assert.equal(loads[2].decision.outcome, "allowed");
  const summary = summarizeApprovalRepeatedAttemptAmbiguity({
    download: downloads,
    load: loads,
  });
  const first = byItem(summary, FIRST_TOOL);
  const second = byItem(summary, SECOND_TOOL);
  assert.equal(
    summary.length,
    2,
    "same short tool name on different servers stays distinct",
  );
  assert.equal(first.classification, "ambiguous-repeats");
  assert.deepEqual(counts(first.download), [
    { outcome: "allowed", attempts: 3, unmatchedAttempts: null },
  ]);
  assert.deepEqual(counts(first.load), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
    { outcome: "approval-required", attempts: 1, unmatchedAttempts: null },
  ]);
  assert.equal(first.unmatchedAttempts, 1);
  assert.equal(second.classification, "unique-pair");
  assert.deepEqual(counts(second.download), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: 0 },
  ]);
  assert.deepEqual(counts(second.load), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: 0 },
  ]);
  assert.equal(second.unmatchedAttempts, 0);

  const permuted = summarizeApprovalRepeatedAttemptAmbiguity({
    download: [...downloads].reverse(),
    load: [loads[2], loads[1], loads[0]],
  });
  assert.deepEqual(
    [...permuted].sort((left, right) =>
      left.itemId.localeCompare(right.itemId),
    ),
    [...summary].sort((left, right) => left.itemId.localeCompare(right.itemId)),
  );
});
