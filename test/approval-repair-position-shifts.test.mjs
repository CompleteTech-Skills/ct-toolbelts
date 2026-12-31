import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalIncompleteStepReport } from "../packages/core/src/approval-incomplete-step-report.ts";
import { compareApprovalFirstUnresolvedRevision } from "../packages/core/src/approval-first-unresolved-revision.ts";

const itemId = "skill:writer";
const common = {
  scope: "belt",
  scopeId: "belt:alpha",
  setting: "one-time-plus-updates",
  itemId,
  currentVersion: "v1",
  isNewItem: false,
  scan: "passed",
  evidence: {
    valid: true,
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    operations: ["search", "download", "load", "unload"],
    itemId,
    approvedVersion: "v1",
  },
};

function facts(operation, overrides = {}) {
  return { ...common, operation, ...overrides };
}

function step(operation, overrides = {}) {
  return { operation, facts: facts(operation, overrides) };
}

test("repairing malformed positions restores full evaluation and preserves index alignment", () => {
  const malformed = [
    { operation: "search", facts: facts("search", { itemId: undefined }) },
    { operation: "download" },
    step("load"),
    { operation: "unload", facts: facts("load") },
  ];
  const initial = explainApprovalIncompleteStepReport({
    itemId,
    steps: malformed,
  });

  assert.deepEqual(initial.invalidPositions, [1, 3]);
  assert.equal(initial.unresolved, true);
  assert.equal(initial.gaps, null);

  const firstRepair = [...malformed];
  firstRepair[1] = step("download");
  const firstRepairReport = explainApprovalIncompleteStepReport({
    itemId,
    steps: firstRepair,
  });
  assert.deepEqual(firstRepairReport.invalidPositions, [3]);
  assert.equal(firstRepairReport.unresolved, true);
  assert.equal(firstRepairReport.gaps, null);

  const secondRepair = [...malformed];
  secondRepair[3] = step("unload");
  const secondRepairReport = explainApprovalIncompleteStepReport({
    itemId,
    steps: secondRepair,
  });
  assert.deepEqual(secondRepairReport.invalidPositions, [1]);
  assert.equal(secondRepairReport.unresolved, true);
  assert.equal(secondRepairReport.gaps, null);

  const repairedSteps = [...firstRepair];
  repairedSteps[3] = step("unload");
  const repaired = explainApprovalIncompleteStepReport({
    itemId,
    steps: repairedSteps,
  });
  assert.deepEqual(repaired.invalidPositions, []);
  assert.equal(repaired.unresolved, false);
  assert.deepEqual(
    repaired.gaps.steps.map(({ index, operation, status }) => [
      index,
      operation,
      status,
    ]),
    [
      [0, "search", "completed"],
      [1, "download", "completed"],
      [2, "load", "completed"],
      [3, "unload", "completed"],
    ],
  );

  const shorter = {
    itemId,
    steps: [step("search"), step("load"), step("unload")],
  };
  const revision = compareApprovalFirstUnresolvedRevision(shorter, {
    itemId,
    steps: repairedSteps,
  });
  assert.equal(revision.firstUnresolved.previousIndex, null);
  assert.equal(revision.firstUnresolved.nextIndex, null);
  assert.equal(revision.firstUnresolved.movement, "unchanged");
  assert.deepEqual(
    revision.steps.map(
      ({ index, presence, previous, next, operationChanged }) => [
        index,
        presence,
        previous?.operation ?? null,
        next?.operation ?? null,
        operationChanged,
      ],
    ),
    [
      [0, "paired", "search", "search", false],
      [1, "paired", "load", "download", true],
      [2, "paired", "unload", "load", true],
      [3, "added", null, "unload", false],
    ],
  );

  for (const journeyStep of repaired.gaps.steps) {
    assert.deepEqual(
      {
        outcome: journeyStep.outcome,
        reason: journeyStep.reason,
        requiresHumanApproval: journeyStep.requiresHumanApproval,
      },
      decideApproval(repairedSteps[journeyStep.index].facts),
    );
  }
});

test("unresolved download makes repeated loads hypothetical until its facts are repaired", () => {
  const missingDownloadApproval = {
    ...common.evidence,
    operations: ["search", "load", "unload"],
  };
  const before = {
    itemId,
    steps: [
      step("search", { itemId: undefined }),
      step("download", { evidence: missingDownloadApproval }),
      step("load"),
      step("load", { currentVersion: "v2" }),
      step("unload"),
    ],
  };
  const after = {
    itemId,
    steps: [
      step("search", { itemId: undefined }),
      step("download"),
      step("load"),
      step("load", { currentVersion: "v2" }),
      step("unload"),
    ],
  };

  const revision = compareApprovalFirstUnresolvedRevision(before, after);
  assert.equal(revision.firstUnresolved.previousIndex, 1);
  assert.equal(revision.firstUnresolved.nextIndex, null);
  assert.equal(revision.firstUnresolved.movement, "resolved");
  assert.match(
    revision.firstUnresolved.previousStep.reason,
    /approval evidence/i,
  );
  assert.deepEqual(
    revision.stoppedBeingHypothetical.map(({ index, previous, next }) => [
      index,
      previous.operation,
      previous.status,
      next.status,
    ]),
    [
      [2, "load", "hypothetical", "completed"],
      [3, "load", "hypothetical", "completed"],
      [4, "unload", "hypothetical", "completed"],
    ],
  );
  assert.deepEqual(revision.becameHypothetical, []);
  assert.deepEqual(
    revision.next.steps.map(
      ({ reason }, index) =>
        reason === decideApproval(after.steps[index].facts).reason,
    ),
    [true, true, true, true, true],
  );
});

test("search may omit an item and unload rejects facts for a different item", () => {
  const report = explainApprovalIncompleteStepReport({
    itemId,
    steps: [
      { operation: "search", facts: facts("search", { itemId: undefined }) },
      step("unload", { itemId: "skill:other" }),
    ],
  });

  assert.deepEqual(report.invalidPositions, []);
  assert.equal(
    report.gaps.steps[0].outcome,
    decideApproval(facts("search", { itemId: undefined })).outcome,
  );
  assert.equal(
    report.gaps.steps[0].reason,
    decideApproval(facts("search", { itemId: undefined })).reason,
  );
  assert.equal(report.gaps.steps[1].outcome, "unverified");
  assert.equal(
    report.gaps.steps[1].reason,
    "Supplied facts identify a different item.",
  );
  assert.equal(report.gaps.firstUnresolvedStep, 1);
});
