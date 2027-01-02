import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  previewApprovalOperationCorrection,
  previewApprovalOperationCorrectionDetailed,
} from "../packages/core/src/approval-operation-correction-preview.ts";
import { reviewApprovalOperationRecordCoverage } from "../packages/core/src/approval-operation-record-coverage.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:coverage-replacement";
const OTHER_SCOPE = "provider";
const OTHER_SCOPE_ID = "provider:other-scope";
const ITEM = "github.com/example-org/skills/target";
const OTHER_ITEM = "github.com/example-org/skills/neighbor";
const SHARED_VERSION = "c".repeat(40);
const JOINT_OPERATIONS = ["download", "load"];

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      freezeDeep(child);
    }
    Object.freeze(value);
  }
  return value;
}

function makeEvidence(overrides = {}) {
  return freezeDeep({
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time",
    operations: ["download"],
    itemId: ITEM,
    approvedVersion: SHARED_VERSION,
    ...overrides,
  });
}

function makeFact(operation, overrides = {}) {
  return freezeDeep({
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time",
    itemId: ITEM,
    currentVersion: SHARED_VERSION,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeCoverageSteps(overridesByOp = {}) {
  return freezeDeep(
    JOINT_OPERATIONS.map((operation) => ({
      operation,
      facts: makeFact(operation, overridesByOp[operation] ?? {}),
    })),
  );
}

function deriveDetailedChanges(facts, scope, scopeId, identity, replacement) {
  const expected = [];
  for (let inputIndex = 0; inputIndex < facts.length; inputIndex += 1) {
    const fact = facts[inputIndex];
    const matches =
      fact.scope === scope &&
      fact.scopeId === scopeId &&
      (replacement.setting === "never-ask" || fact.itemId === identity);
    const previous = decideApproval(fact);
    const proposed = decideApproval(
      matches ? { ...fact, evidence: replacement } : fact,
    );
    if (
      previous.outcome !== proposed.outcome ||
      previous.requiresHumanApproval !== proposed.requiresHumanApproval
    ) {
      expected.push({
        inputIndex,
        currentVersion: fact.currentVersion,
        operation: fact.operation,
        itemId: fact.itemId ?? identity,
        previousOutcome: previous.outcome,
        proposedOutcome: proposed.outcome,
        previousRequiresHumanApproval: previous.requiresHumanApproval,
        proposedRequiresHumanApproval: proposed.requiresHumanApproval,
      });
    }
  }
  return expected;
}

function assertCoverageMatchesDecideApproval(report, steps, records) {
  assert.equal(report.informationalOnly, true);
  assert.equal(report.grantsPermission, false);
  assert.equal(report.selectsWinningSetting, false);
  assert.equal(report.combinesRecords, false);
  assert.equal(Object.isFrozen(report), true);

  for (let s = 0; s < steps.length; s += 1) {
    const step = steps[s];
    const reportedStep = report.steps[s];
    assert.equal(reportedStep.operation, step.operation);
    const expectedNoEvidence = decideApproval(step.facts);
    assert.deepEqual(reportedStep.noEvidence, expectedNoEvidence);
    assert.deepEqual(reportedStep.review.noEvidence, expectedNoEvidence);

    for (let p = 0; p < records.length; p += 1) {
      const cell = reportedStep.review.evaluations[p];
      assert.equal(cell.position, p);
      if (!Object.hasOwn(records, p)) {
        assert.equal(cell.present, false);
        assert.equal(cell.decision.outcome, "unverified");
        assert.equal(cell.decision.requiresHumanApproval, true);
        continue;
      }
      const record = records[p];
      assert.equal(cell.present, record !== undefined);
      const expected = decideApproval(
        record !== undefined ? { ...step.facts, evidence: record } : step.facts,
      );
      assert.deepEqual(cell.decision, expected);
    }
  }
}

test("replacing one split record creates joint coverage and reverses cleanly", () => {
  const downloadOnly = makeEvidence({ operations: ["download"] });
  const loadOnly = makeEvidence({ operations: ["load"] });
  const correctedBoth = makeEvidence({ operations: ["download", "load"] });
  const otherScopeEvidence = makeEvidence({
    scope: OTHER_SCOPE,
    scopeId: OTHER_SCOPE_ID,
    itemId: OTHER_ITEM,
    operations: ["download"],
    approvedVersion: SHARED_VERSION,
  });

  const allAllowedPattern = freezeDeep({
    label: "joint-download-load-allowed",
    outcomes: {
      download: "allowed",
      load: "allowed",
    },
  });

  const steps = makeCoverageSteps();
  const splitRecords = freezeDeep([downloadOnly, loadOnly]);
  const beforeCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: splitRecords,
    patterns: [allAllowedPattern],
  });
  assertCoverageMatchesDecideApproval(beforeCoverage, steps, splitRecords);

  const beforePattern = beforeCoverage.patterns[0];
  assert.deepEqual(beforePattern.matchingRecordPositions, []);
  assert.equal(beforePattern.fullMatchCount, 0);
  assert.equal(beforePattern.hasFullMatch, false);
  assert.deepEqual(beforePattern.partialMatchPositions, [0, 1]);
  assert.deepEqual(beforePattern.partialMatchesByOperation, {
    download: [0],
    load: [1],
  });

  const beforeFacts = freezeDeep([
    makeFact("download", {
      scope: OTHER_SCOPE,
      scopeId: OTHER_SCOPE_ID,
      itemId: OTHER_ITEM,
      currentVersion: SHARED_VERSION,
      evidence: otherScopeEvidence,
    }),
    makeFact("download", { evidence: downloadOnly }),
    makeFact("load", { evidence: downloadOnly }),
    makeFact("load", {
      scope: OTHER_SCOPE,
      scopeId: OTHER_SCOPE_ID,
      itemId: OTHER_ITEM,
      currentVersion: SHARED_VERSION,
      evidence: otherScopeEvidence,
    }),
  ]);

  const forwardDetailed = previewApprovalOperationCorrectionDetailed({
    facts: beforeFacts,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    identity: ITEM,
    evidence: correctedBoth,
  });
  const expectedForward = deriveDetailedChanges(
    beforeFacts,
    SCOPE,
    SCOPE_ID,
    ITEM,
    correctedBoth,
  );
  assert.equal(Object.isFrozen(forwardDetailed), true);
  assert.deepEqual(forwardDetailed, expectedForward);
  assert.deepEqual(
    forwardDetailed.map(({ inputIndex, operation, currentVersion }) => ({
      inputIndex,
      operation,
      currentVersion,
    })),
    [{ inputIndex: 2, operation: "load", currentVersion: SHARED_VERSION }],
  );
  assert.equal(forwardDetailed[0].previousOutcome, "approval-required");
  assert.equal(forwardDetailed[0].proposedOutcome, "allowed");
  assert.equal(forwardDetailed[0].previousRequiresHumanApproval, true);
  assert.equal(forwardDetailed[0].proposedRequiresHumanApproval, false);

  // Confirm plain preview matches detailed preview without index/version fields.
  assert.deepEqual(
    previewApprovalOperationCorrection({
      facts: beforeFacts,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      identity: ITEM,
      evidence: correctedBoth,
    }),
    forwardDetailed.map(
      ({
        inputIndex: _inputIndex,
        currentVersion: _currentVersion,
        ...change
      }) => change,
    ),
  );

  // Rows outside the corrected scope are absent from the detailed diff.
  assert.deepEqual(
    forwardDetailed.filter((change) => change.itemId === OTHER_ITEM),
    [],
  );

  // Joint coverage after replacing record 0 shows record 0 as sole full witness.
  const replacedRecords = freezeDeep([correctedBoth, loadOnly]);
  const afterCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: replacedRecords,
    patterns: [allAllowedPattern],
  });
  assertCoverageMatchesDecideApproval(afterCoverage, steps, replacedRecords);

  const afterPattern = afterCoverage.patterns[0];
  assert.deepEqual(afterPattern.matchingRecordPositions, [0]);
  assert.equal(afterPattern.fullMatchCount, 1);
  assert.equal(afterPattern.hasFullMatch, true);
  assert.deepEqual(afterPattern.partialMatchPositions, [1]);
  assert.deepEqual(afterPattern.partialMatchesByOperation, {
    download: [],
    load: [1],
  });

  // Reversing back to the original split record restores the exact prior state.
  const afterFacts = freezeDeep([
    beforeFacts[0],
    makeFact("download", { evidence: correctedBoth }),
    makeFact("load", { evidence: correctedBoth }),
    beforeFacts[3],
  ]);
  const reversalDetailed = previewApprovalOperationCorrectionDetailed({
    facts: afterFacts,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    identity: ITEM,
    evidence: downloadOnly,
  });
  const expectedReversal = deriveDetailedChanges(
    afterFacts,
    SCOPE,
    SCOPE_ID,
    ITEM,
    downloadOnly,
  );
  assert.deepEqual(reversalDetailed, expectedReversal);
  assert.deepEqual(
    reversalDetailed.map(({ inputIndex, operation, currentVersion }) => ({
      inputIndex,
      operation,
      currentVersion,
    })),
    [{ inputIndex: 2, operation: "load", currentVersion: SHARED_VERSION }],
  );
  assert.equal(reversalDetailed[0].previousOutcome, "allowed");
  assert.equal(reversalDetailed[0].proposedOutcome, "approval-required");
  assert.equal(reversalDetailed[0].previousRequiresHumanApproval, false);
  assert.equal(reversalDetailed[0].proposedRequiresHumanApproval, true);

  const reversedCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: splitRecords,
    patterns: [allAllowedPattern],
  });
  assertCoverageMatchesDecideApproval(reversedCoverage, steps, splitRecords);
  assert.deepEqual(reversedCoverage.patterns[0], beforePattern);
});

test("missing evidence stays approval-required and matches no-evidence until replaced", () => {
  const downloadOnly = makeEvidence({ operations: ["download"] });
  const loadOnly = makeEvidence({ operations: ["load"] });
  const correctedBoth = makeEvidence({ operations: ["download", "load"] });
  const steps = makeCoverageSteps();

  const recordsWithMissing = [downloadOnly, undefined, loadOnly];
  const approvalRequiredPattern = freezeDeep({
    label: "both-approval-required",
    outcomes: {
      download: "approval-required",
      load: "approval-required",
    },
  });
  const allAllowedPattern = freezeDeep({
    label: "both-allowed",
    outcomes: {
      download: "allowed",
      load: "allowed",
    },
  });

  const beforeCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: recordsWithMissing,
    patterns: [allAllowedPattern, approvalRequiredPattern],
  });
  assertCoverageMatchesDecideApproval(
    beforeCoverage,
    steps,
    recordsWithMissing,
  );

  // Explicit undefined matches noEvidence for both operations.
  assert.deepEqual(beforeCoverage.patterns[0].matchingRecordPositions, []);
  assert.deepEqual(beforeCoverage.patterns[1].matchingRecordPositions, [1]);
  assert.deepEqual(
    beforeCoverage.patterns[1].indistinguishableSteps,
    JOINT_OPERATIONS,
  );
  assert.equal(beforeCoverage.patterns[1].hasUnresolvedOutcome, true);

  const facts = freezeDeep([
    makeFact("download", { evidence: undefined }),
    makeFact("load", { evidence: undefined }),
    makeFact("download", {
      scope: OTHER_SCOPE,
      scopeId: OTHER_SCOPE_ID,
      itemId: OTHER_ITEM,
      currentVersion: SHARED_VERSION,
      evidence: undefined,
    }),
  ]);
  const detailed = previewApprovalOperationCorrectionDetailed({
    facts,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    identity: ITEM,
    evidence: correctedBoth,
  });
  const expected = deriveDetailedChanges(
    facts,
    SCOPE,
    SCOPE_ID,
    ITEM,
    correctedBoth,
  );
  assert.deepEqual(detailed, expected);
  assert.deepEqual(
    detailed.map(
      ({ inputIndex, operation, previousOutcome, proposedOutcome }) => ({
        inputIndex,
        operation,
        previousOutcome,
        proposedOutcome,
      }),
    ),
    [
      {
        inputIndex: 0,
        operation: "download",
        previousOutcome: "approval-required",
        proposedOutcome: "allowed",
      },
      {
        inputIndex: 1,
        operation: "load",
        previousOutcome: "approval-required",
        proposedOutcome: "allowed",
      },
    ],
  );

  const afterRecords = [correctedBoth, undefined, loadOnly];
  const afterCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: afterRecords,
    patterns: [allAllowedPattern, approvalRequiredPattern],
  });
  assertCoverageMatchesDecideApproval(afterCoverage, steps, afterRecords);
  assert.deepEqual(afterCoverage.patterns[0].matchingRecordPositions, [0]);
  assert.deepEqual(afterCoverage.patterns[1].matchingRecordPositions, [1]);
});

test("failed scan remains paused with no detailed correction change and matches no-evidence", () => {
  const downloadOnly = makeEvidence({ operations: ["download"] });
  const loadOnly = makeEvidence({ operations: ["load"] });
  const correctedBoth = makeEvidence({ operations: ["download", "load"] });

  const failedSteps = makeCoverageSteps({
    load: { scan: "failed" },
  });
  const patterns = freezeDeep([
    {
      label: "both-allowed",
      outcomes: { download: "allowed", load: "allowed" },
    },
    {
      label: "download-allowed-load-paused",
      outcomes: { download: "allowed", load: "paused" },
    },
  ]);

  const beforeRecords = freezeDeep([downloadOnly, loadOnly]);
  const beforeCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: failedSteps,
    records: beforeRecords,
    patterns,
  });
  assertCoverageMatchesDecideApproval(
    beforeCoverage,
    failedSteps,
    beforeRecords,
  );
  assert.equal(beforeCoverage.steps[1].allRecordsMatchNoEvidence, true);
  assert.deepEqual(beforeCoverage.patterns[0].matchingRecordPositions, []);
  assert.deepEqual(beforeCoverage.patterns[1].matchingRecordPositions, [0]);
  assert.deepEqual(beforeCoverage.patterns[1].indistinguishableSteps, ["load"]);
  assert.equal(beforeCoverage.patterns[1].hasUnresolvedOutcome, true);

  const afterRecords = freezeDeep([correctedBoth, loadOnly]);
  const afterCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: failedSteps,
    records: afterRecords,
    patterns,
  });
  assertCoverageMatchesDecideApproval(afterCoverage, failedSteps, afterRecords);
  assert.equal(afterCoverage.steps[1].allRecordsMatchNoEvidence, true);
  assert.deepEqual(afterCoverage.patterns[0].matchingRecordPositions, []);
  assert.deepEqual(afterCoverage.patterns[1].matchingRecordPositions, [0]);

  const facts = freezeDeep([
    makeFact("download", { evidence: downloadOnly }),
    makeFact("load", { scan: "failed", evidence: downloadOnly }),
    makeFact("load", {
      scope: OTHER_SCOPE,
      scopeId: OTHER_SCOPE_ID,
      itemId: OTHER_ITEM,
      currentVersion: SHARED_VERSION,
      scan: "failed",
      evidence: undefined,
    }),
  ]);
  const detailed = previewApprovalOperationCorrectionDetailed({
    facts,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    identity: ITEM,
    evidence: correctedBoth,
  });
  const expected = deriveDetailedChanges(
    facts,
    SCOPE,
    SCOPE_ID,
    ITEM,
    correctedBoth,
  );
  assert.deepEqual(detailed, expected);
  assert.deepEqual(detailed, []);
  assert.deepEqual(
    decideApproval(facts[1]),
    decideApproval({ ...facts[1], evidence: correctedBoth }),
  );
  assert.equal(decideApproval(facts[1]).outcome, "paused");
  assert.equal(decideApproval(facts[1]).requiresHumanApproval, true);
});
