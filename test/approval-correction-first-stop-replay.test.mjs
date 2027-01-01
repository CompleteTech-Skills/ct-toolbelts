import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { previewApprovalOperationCorrectionDetailed } from "../packages/core/src/approval-operation-correction-preview.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

const scope = "belt";
const scopeId = "belt:first-stop";
const itemId = "server-a/report";
const otherScope = "source";
const otherScopeId = "source:unrelated";
const pausedItemId = "server-a/paused";

function makeEvidence({
  targetScope = scope,
  targetScopeId = scopeId,
  setting = "one-time",
  targetItemId = itemId,
  operations = ["search", "download", "load"],
  approvedVersion = "v1",
  observedVersions,
  valid = true,
} = {}) {
  const evidence = {
    valid,
    scope: targetScope,
    scopeId: targetScopeId,
    setting,
    operations,
  };
  if (setting !== "never-ask" || targetItemId !== undefined) {
    evidence.itemId = targetItemId;
  }
  if (approvedVersion !== undefined) {
    evidence.approvedVersion = approvedVersion;
  }
  if (observedVersions !== undefined) {
    evidence.observedVersions = observedVersions;
  }
  return evidence;
}

function makeFacts(operation, overrides = {}) {
  const base = {
    operation,
    scope,
    scopeId,
    setting: "one-time",
    itemId,
    currentVersion: "v1",
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    evidence: undefined,
    ...overrides,
  };
  if (operation === "search" && overrides.currentVersion === undefined) {
    delete base.currentVersion;
  }
  return base;
}

function applyPreviewCorrection(facts, input) {
  return facts.map((row) => {
    const matches =
      row.scope === input.scope &&
      row.scopeId === input.scopeId &&
      (input.evidence.setting === "never-ask" || row.itemId === input.identity);
    return matches ? { ...row, evidence: input.evidence } : row;
  });
}

function toJourneyInput(targetItemId, facts) {
  return {
    itemId: targetItemId,
    steps: facts.map((row) => ({
      operation: row.operation,
      facts: row,
    })),
  };
}

function assertReplayMatchesDecisions(report, facts) {
  assert.equal(report.steps.length, facts.length);
  for (let index = 0; index < facts.length; index += 1) {
    const expected = decideApproval(facts[index]);
    const actual = report.steps[index];
    assert.equal(actual.index, index);
    assert.equal(actual.operation, facts[index].operation);
    assert.deepEqual(
      {
        outcome: actual.outcome,
        reason: actual.reason,
        requiresHumanApproval: actual.requiresHumanApproval,
      },
      expected,
    );
  }
}

function assertDetailedMatchesFacts(detailed, originalFacts, correctedFacts) {
  const seenIndices = new Set();
  for (const change of detailed) {
    assert.ok(!seenIndices.has(change.inputIndex), "inputIndex must be unique");
    seenIndices.add(change.inputIndex);

    const before = decideApproval(originalFacts[change.inputIndex]);
    const after = decideApproval(correctedFacts[change.inputIndex]);
    assert.equal(change.operation, originalFacts[change.inputIndex].operation);
    assert.equal(
      change.currentVersion,
      originalFacts[change.inputIndex].currentVersion,
    );
    assert.equal(change.itemId, originalFacts[change.inputIndex].itemId);
    assert.equal(change.previousOutcome, before.outcome);
    assert.equal(change.proposedOutcome, after.outcome);
    assert.equal(
      change.previousRequiresHumanApproval,
      before.requiresHumanApproval,
    );
    assert.equal(
      change.proposedRequiresHumanApproval,
      after.requiresHumanApproval,
    );
  }

  for (let index = 0; index < originalFacts.length; index += 1) {
    const before = decideApproval(originalFacts[index]);
    const after = decideApproval(correctedFacts[index]);
    const changed =
      before.outcome !== after.outcome ||
      before.requiresHumanApproval !== after.requiresHumanApproval;
    assert.equal(
      seenIndices.has(index),
      changed,
      `row ${index} presence in detailed preview`,
    );
  }
}

test("correcting one piece of evidence moves firstUnresolvedStep only to the next unanswered question", () => {
  const originalFacts = [
    makeFacts("search", {
      evidence: makeEvidence({ operations: ["search"] }),
    }),
    makeFacts("download", {
      currentVersion: "v1",
      scan: "missing",
      evidence: undefined,
    }),
    makeFacts("download", {
      currentVersion: "v2",
      scan: "missing",
      evidence: undefined,
    }),
    makeFacts("load", {
      currentVersion: "v2",
      scan: "passed",
      evidence: undefined,
    }),
  ];
  const snapshot = structuredClone(originalFacts);

  const replacement = makeEvidence({
    setting: "one-time",
    operations: ["search", "download", "load"],
    approvedVersion: "v1",
  });
  const previewInput = {
    facts: originalFacts,
    scope,
    scopeId,
    identity: itemId,
    evidence: replacement,
  };

  const detailed = previewApprovalOperationCorrectionDetailed(previewInput);
  const correctedFacts = applyPreviewCorrection(originalFacts, previewInput);

  assert.deepEqual(
    detailed.map(
      ({ inputIndex, operation, currentVersion, proposedOutcome }) => ({
        inputIndex,
        operation,
        currentVersion,
        proposedOutcome,
      }),
    ),
    [
      {
        inputIndex: 1,
        operation: "download",
        currentVersion: "v1",
        proposedOutcome: "allowed",
      },
    ],
  );
  assertDetailedMatchesFacts(detailed, originalFacts, correctedFacts);

  const beforeReplay = explainApprovalOperationGaps(
    toJourneyInput(itemId, originalFacts),
  );
  const afterReplay = explainApprovalOperationGaps(
    toJourneyInput(itemId, correctedFacts),
  );

  assertReplayMatchesDecisions(beforeReplay, originalFacts);
  assertReplayMatchesDecisions(afterReplay, correctedFacts);

  assert.equal(beforeReplay.firstUnresolvedStep, 1);
  assert.deepEqual(
    beforeReplay.steps.map(({ outcome, status }) => [outcome, status]),
    [
      ["allowed", "completed"],
      ["approval-required", "unresolved"],
      ["approval-required", "hypothetical"],
      ["approval-required", "hypothetical"],
    ],
  );

  assert.equal(afterReplay.firstUnresolvedStep, 2);
  assert.deepEqual(
    afterReplay.steps.map(({ outcome, status }) => [outcome, status]),
    [
      ["allowed", "completed"],
      ["allowed", "completed"],
      ["approval-required", "unresolved"],
      ["approval-required", "hypothetical"],
    ],
  );

  assert.deepEqual(originalFacts, snapshot);
});

test("an unchanged blocked step ahead of corrected rows keeps hypothetical improvements from implying completion", () => {
  const originalFacts = [
    makeFacts("search", {
      evidence: makeEvidence({ operations: ["search"] }),
    }),
    makeFacts("download", {
      currentVersion: "v1",
      scan: "failed",
      evidence: makeEvidence({
        operations: ["download"],
        approvedVersion: "v1",
      }),
    }),
    makeFacts("download", {
      currentVersion: "v2",
      scan: "missing",
      evidence: undefined,
    }),
    makeFacts("load", {
      currentVersion: "v2",
      scan: "passed",
      evidence: undefined,
    }),
  ];
  const snapshot = structuredClone(originalFacts);

  const replacement = makeEvidence({
    setting: "one-time",
    operations: ["search", "download", "load"],
    approvedVersion: "v2",
  });
  const previewInput = {
    facts: originalFacts,
    scope,
    scopeId,
    identity: itemId,
    evidence: replacement,
  };

  const detailed = previewApprovalOperationCorrectionDetailed(previewInput);
  const correctedFacts = applyPreviewCorrection(originalFacts, previewInput);

  assert.deepEqual(
    detailed.map(
      ({
        inputIndex,
        operation,
        currentVersion,
        previousOutcome,
        proposedOutcome,
      }) => ({
        inputIndex,
        operation,
        currentVersion,
        previousOutcome,
        proposedOutcome,
      }),
    ),
    [
      {
        inputIndex: 2,
        operation: "download",
        currentVersion: "v2",
        previousOutcome: "approval-required",
        proposedOutcome: "allowed",
      },
      {
        inputIndex: 3,
        operation: "load",
        currentVersion: "v2",
        previousOutcome: "approval-required",
        proposedOutcome: "allowed",
      },
    ],
  );
  assertDetailedMatchesFacts(detailed, originalFacts, correctedFacts);

  const beforeReplay = explainApprovalOperationGaps(
    toJourneyInput(itemId, originalFacts),
  );
  const afterReplay = explainApprovalOperationGaps(
    toJourneyInput(itemId, correctedFacts),
  );

  assertReplayMatchesDecisions(beforeReplay, originalFacts);
  assertReplayMatchesDecisions(afterReplay, correctedFacts);

  assert.equal(beforeReplay.firstUnresolvedStep, 1);
  assert.deepEqual(
    beforeReplay.steps.map(({ outcome, status }) => [outcome, status]),
    [
      ["allowed", "completed"],
      ["paused", "unresolved"],
      ["approval-required", "hypothetical"],
      ["approval-required", "hypothetical"],
    ],
  );

  assert.equal(afterReplay.firstUnresolvedStep, 1);
  assert.deepEqual(
    afterReplay.steps.map(({ outcome, status }) => [outcome, status]),
    [
      ["allowed", "completed"],
      ["paused", "unresolved"],
      ["allowed", "hypothetical"],
      ["allowed", "hypothetical"],
    ],
  );

  assert.deepEqual(originalFacts, snapshot);
});

test("correction ignores unrelated scope, preserves missing evidence and paused items, and matches decideApproval", () => {
  const originalFacts = [
    makeFacts("download", {
      currentVersion: "v1",
      scan: "missing",
      evidence: undefined,
    }),
    makeFacts("download", {
      currentVersion: "v2",
      scan: "missing",
      evidence: undefined,
    }),
    makeFacts("load", {
      currentVersion: "v2",
      scan: "passed",
      evidence: undefined,
    }),
    makeFacts("download", {
      scope: otherScope,
      scopeId: otherScopeId,
      itemId,
      currentVersion: "v1",
      scan: "missing",
      evidence: undefined,
    }),
    makeFacts("load", {
      itemId: pausedItemId,
      currentVersion: "v1",
      scan: "failed",
      evidence: makeEvidence({
        targetItemId: pausedItemId,
        operations: ["load"],
        approvedVersion: "v1",
      }),
    }),
  ];
  const snapshot = structuredClone(originalFacts);

  const replacement = makeEvidence({
    setting: "one-time",
    operations: ["download"],
    approvedVersion: "v1",
  });
  const previewInput = {
    facts: originalFacts,
    scope,
    scopeId,
    identity: itemId,
    evidence: replacement,
  };

  const detailed = previewApprovalOperationCorrectionDetailed(previewInput);
  const correctedFacts = applyPreviewCorrection(originalFacts, previewInput);

  assert.deepEqual(
    detailed.map(
      ({ inputIndex, operation, currentVersion, itemId: changedItemId }) => ({
        inputIndex,
        operation,
        currentVersion,
        itemId: changedItemId,
      }),
    ),
    [
      {
        inputIndex: 0,
        operation: "download",
        currentVersion: "v1",
        itemId,
      },
    ],
  );
  assertDetailedMatchesFacts(detailed, originalFacts, correctedFacts);

  const targetBefore = explainApprovalOperationGaps(
    toJourneyInput(itemId, originalFacts.slice(0, 3)),
  );
  const targetAfter = explainApprovalOperationGaps(
    toJourneyInput(itemId, correctedFacts.slice(0, 3)),
  );
  assertReplayMatchesDecisions(targetBefore, originalFacts.slice(0, 3));
  assertReplayMatchesDecisions(targetAfter, correctedFacts.slice(0, 3));
  assert.equal(targetBefore.firstUnresolvedStep, 0);
  assert.equal(targetAfter.firstUnresolvedStep, 1);

  const unrelatedBefore = explainApprovalOperationGaps(
    toJourneyInput(itemId, [originalFacts[3]]),
  );
  const unrelatedAfter = explainApprovalOperationGaps(
    toJourneyInput(itemId, [correctedFacts[3]]),
  );
  assertReplayMatchesDecisions(unrelatedBefore, [originalFacts[3]]);
  assertReplayMatchesDecisions(unrelatedAfter, [correctedFacts[3]]);
  assert.equal(unrelatedAfter.firstUnresolvedStep, 0);
  assert.equal(unrelatedAfter.steps[0].outcome, "approval-required");

  const pausedBefore = explainApprovalOperationGaps(
    toJourneyInput(pausedItemId, [originalFacts[4]]),
  );
  const pausedAfter = explainApprovalOperationGaps(
    toJourneyInput(pausedItemId, [correctedFacts[4]]),
  );
  assertReplayMatchesDecisions(pausedBefore, [originalFacts[4]]);
  assertReplayMatchesDecisions(pausedAfter, [correctedFacts[4]]);
  assert.equal(pausedAfter.firstUnresolvedStep, 0);
  assert.equal(pausedAfter.steps[0].outcome, "paused");

  assert.deepEqual(originalFacts, snapshot);
});

test("paused step stays first unresolved across all belt settings even when later rows improve", async (t) => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    await t.test(setting, () => {
      const originalFacts = [
        makeFacts("download", {
          setting,
          currentVersion: "v1",
          scan: "failed",
          evidence: undefined,
        }),
        makeFacts("download", {
          setting,
          currentVersion: "v2",
          scan: "missing",
          evidence: undefined,
        }),
        makeFacts("load", {
          setting,
          currentVersion: "v2",
          scan: "passed",
          evidence: undefined,
        }),
      ];
      const snapshot = structuredClone(originalFacts);

      const replacement = makeEvidence({
        setting,
        targetItemId: setting === "never-ask" ? undefined : itemId,
        operations: ["download", "load"],
        approvedVersion: setting === "never-ask" ? undefined : "v1",
        observedVersions:
          setting === "never-ask" ? [{ itemId, version: "v1" }] : undefined,
      });
      const previewInput = {
        facts: originalFacts,
        scope,
        scopeId,
        identity: itemId,
        evidence: replacement,
      };

      const detailed = previewApprovalOperationCorrectionDetailed(previewInput);
      const correctedFacts = applyPreviewCorrection(
        originalFacts,
        previewInput,
      );
      assertDetailedMatchesFacts(detailed, originalFacts, correctedFacts);

      const beforeReplay = explainApprovalOperationGaps(
        toJourneyInput(itemId, originalFacts),
      );
      const afterReplay = explainApprovalOperationGaps(
        toJourneyInput(itemId, correctedFacts),
      );
      assertReplayMatchesDecisions(beforeReplay, originalFacts);
      assertReplayMatchesDecisions(afterReplay, correctedFacts);

      assert.equal(beforeReplay.firstUnresolvedStep, 0);
      assert.equal(afterReplay.firstUnresolvedStep, 0);
      assert.equal(afterReplay.steps[0].outcome, "paused");
      assert.equal(afterReplay.steps[0].status, "unresolved");
      assert.equal(afterReplay.steps[1].status, "hypothetical");
      assert.equal(afterReplay.steps[2].status, "hypothetical");

      const expectedLaterOutcome =
        setting === "one-time" ? "approval-required" : "soft-warning";
      assert.equal(afterReplay.steps[1].outcome, expectedLaterOutcome);
      assert.equal(afterReplay.steps[2].outcome, expectedLaterOutcome);

      assert.deepEqual(originalFacts, snapshot);
    });
  }
});

test("invalid or mismatched replacement evidence is refused without mutating facts", () => {
  const originalFacts = [
    makeFacts("download", {
      currentVersion: "v1",
      scan: "missing",
      evidence: undefined,
    }),
  ];
  const snapshot = structuredClone(originalFacts);

  assert.throws(
    () =>
      previewApprovalOperationCorrectionDetailed({
        facts: originalFacts,
        scope,
        scopeId,
        identity: itemId,
        evidence: makeEvidence({ valid: false }),
      }),
    TypeError,
  );
  assert.throws(
    () =>
      previewApprovalOperationCorrectionDetailed({
        facts: originalFacts,
        scope,
        scopeId,
        identity: itemId,
        evidence: makeEvidence({ targetScope: otherScope }),
      }),
    TypeError,
  );
  assert.throws(
    () =>
      previewApprovalOperationCorrectionDetailed({
        facts: originalFacts,
        scope,
        scopeId,
        identity: itemId,
        evidence: makeEvidence({ setting: "one-time-plus-updates" }),
      }),
    TypeError,
  );

  assert.deepEqual(originalFacts, snapshot);
});
