import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalFirstUnresolvedRevision } from "../packages/core/src/approval-first-unresolved-revision.ts";
import { explainApprovalJourneyVersionDiscontinuity } from "../packages/core/src/approval-journey-version-discontinuity.ts";

const itemId = "skill:writer";
const otherItemId = "skill:reviewer";
const versionA = "1111111111111111111111111111111111111111";
const versionB = "2222222222222222222222222222222222222222";
const versionC = "3333333333333333333333333333333333333333";

function makeEvidence(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    operations: ["search", "download", "load", "unload"],
    itemId,
    approvedVersion: versionA,
    ...overrides,
  };
}

function makeFacts(operation, overrides = {}) {
  const { evidence: evidenceOverrides, ...rest } = overrides;
  const setting = rest.setting ?? "one-time-plus-updates";
  const resolvedItemId = rest.itemId ?? itemId;
  return {
    scope: "belt",
    scopeId: "belt:alpha",
    setting,
    operation,
    itemId: resolvedItemId,
    currentVersion: versionA,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    evidence: makeEvidence({
      setting,
      itemId: resolvedItemId,
      ...evidenceOverrides,
    }),
    ...rest,
  };
}

function step(operation, overrides = {}) {
  return { operation, facts: makeFacts(operation, overrides) };
}

function assertStepsMatchPureDecisions(journey, report) {
  assert.equal(report.steps.length, journey.steps.length);
  for (let index = 0; index < journey.steps.length; index += 1) {
    const inputStep = journey.steps[index];
    const reported = report.steps[index];
    assert.equal(reported.index, index);
    assert.equal(reported.operation, inputStep.operation);

    if (
      inputStep.facts &&
      inputStep.facts.operation === inputStep.operation &&
      (inputStep.facts.operation === "search"
        ? inputStep.facts.itemId === undefined ||
          inputStep.facts.itemId === journey.itemId
        : inputStep.facts.itemId === journey.itemId)
    ) {
      const pure = decideApproval(inputStep.facts);
      assert.equal(reported.outcome, pure.outcome);
      assert.equal(reported.reason, pure.reason);
      assert.equal(reported.requiresHumanApproval, pure.requiresHumanApproval);
    } else {
      assert.equal(reported.outcome, "unverified");
      assert.equal(reported.requiresHumanApproval, true);
    }
  }
}

function assertRevisionMatchesDiscontinuity(
  beforeJourney,
  afterJourney,
  revision,
  beforeReport,
  afterReport,
) {
  assert.equal(revision.itemId, beforeReport.itemId);
  assert.equal(revision.itemId, afterReport.itemId);
  assert.deepEqual(revision.previous.steps, beforeReport.steps);
  assert.deepEqual(revision.next.steps, afterReport.steps);
  assert.equal(
    revision.firstUnresolved.previousIndex,
    beforeReport.firstUnresolvedStep,
  );
  assert.equal(
    revision.firstUnresolved.nextIndex,
    afterReport.firstUnresolvedStep,
  );
  assertStepsMatchPureDecisions(beforeJourney, beforeReport);
  assertStepsMatchPureDecisions(afterJourney, afterReport);
}

test("gap repair clears the missing download question but reveals a download-to-load version break across settings", async (t) => {
  const settings = [
    {
      setting: "one-time",
      expectedMovement: "moved-later",
      expectedNextFirstUnresolved: 2,
      expectedLoadOutcome: "approval-required",
      expectedLoadStatus: "unresolved",
      expectedUnloadStatus: "hypothetical",
      expectedStopped: [2],
    },
    {
      setting: "one-time-plus-updates",
      expectedMovement: "resolved",
      expectedNextFirstUnresolved: null,
      expectedLoadOutcome: "soft-warning",
      expectedLoadStatus: "completed",
      expectedUnloadStatus: "completed",
      expectedStopped: [2, 3],
    },
    {
      setting: "never-ask",
      expectedMovement: "resolved",
      expectedNextFirstUnresolved: null,
      expectedLoadOutcome: "soft-warning",
      expectedLoadStatus: "completed",
      expectedUnloadStatus: "completed",
      expectedStopped: [2, 3],
    },
  ];

  for (const scenario of settings) {
    await t.test(scenario.setting, () => {
      const before = {
        itemId,
        steps: [
          step("search", { setting: scenario.setting }),
          { operation: "download" },
          step("load", { setting: scenario.setting, currentVersion: versionB }),
          step("unload", {
            setting: scenario.setting,
            currentVersion: versionB,
          }),
        ],
      };
      const after = {
        itemId,
        steps: [
          step("search", { setting: scenario.setting }),
          step("download", {
            setting: scenario.setting,
            currentVersion: versionA,
          }),
          step("load", { setting: scenario.setting, currentVersion: versionB }),
          step("unload", {
            setting: scenario.setting,
            currentVersion: versionB,
          }),
        ],
      };

      const snapshot = structuredClone({ before, after });
      const revision = compareApprovalFirstUnresolvedRevision(before, after);
      const beforeReport = explainApprovalJourneyVersionDiscontinuity(before);
      const afterReport = explainApprovalJourneyVersionDiscontinuity(after);

      assertRevisionMatchesDiscontinuity(
        before,
        after,
        revision,
        beforeReport,
        afterReport,
      );

      assert.equal(revision.firstUnresolved.previousIndex, 1);
      assert.equal(
        revision.firstUnresolved.nextIndex,
        scenario.expectedNextFirstUnresolved,
      );
      assert.equal(
        revision.firstUnresolved.movement,
        scenario.expectedMovement,
      );
      assert.equal(revision.steps[1].previous.outcome, "unverified");
      assert.equal(revision.steps[1].next.outcome, "allowed");
      assert.equal(
        revision.steps[2].next.outcome,
        scenario.expectedLoadOutcome,
      );
      assert.equal(revision.steps[2].next.status, scenario.expectedLoadStatus);
      assert.equal(
        revision.steps[3].next.status,
        scenario.expectedUnloadStatus,
      );
      assert.deepEqual(
        revision.stoppedBeingHypothetical.map((entry) => entry.index),
        scenario.expectedStopped,
      );

      assert.equal(beforeReport.hasDiscontinuity, false);
      assert.equal(beforeReport.hasUnresolvedComparison, true);
      assert.equal(beforeReport.comparisons[0].status, "unresolved");
      assert.equal(beforeReport.comparisons[0].downloadVersion, null);
      assert.equal(beforeReport.comparisons[0].loadVersion, versionB);
      assert.equal(beforeReport.comparisons[0].differs, null);

      assert.equal(afterReport.hasDiscontinuity, true);
      assert.equal(afterReport.hasUnresolvedComparison, false);
      assert.deepEqual(afterReport.comparisons[0], {
        itemId,
        downloadStepIndex: 1,
        loadStepIndex: 2,
        downloadStatus: "completed",
        loadStatus: scenario.expectedLoadStatus,
        downloadVersion: versionA,
        loadVersion: versionB,
        downloadOutcome: "allowed",
        loadOutcome: scenario.expectedLoadOutcome,
        status: "discontinuous",
        differs: true,
        interveningUnload: false,
        reason: `Load version ${versionB} differs from download version ${versionA}.`,
      });

      assert.deepEqual({ before, after }, snapshot);
      assert.equal(Object.isFrozen(revision), true);
      assert.equal(Object.isFrozen(afterReport), true);
      assert.equal(Object.isFrozen(afterReport.comparisons[0]), true);
    });
  }
});

test("repeated download, intervening unload, and a later matching version preserve step provenance", () => {
  const before = {
    itemId,
    steps: [
      step("download", { currentVersion: versionA }),
      { operation: "download" },
      step("unload", { currentVersion: versionB }),
      step("load", { currentVersion: versionC }),
      step("download", { currentVersion: versionC }),
      step("load", { currentVersion: versionC }),
    ],
  };
  const after = {
    itemId,
    steps: [
      step("download", { currentVersion: versionA }),
      step("download", { currentVersion: versionB }),
      step("unload", { currentVersion: versionB }),
      step("load", { currentVersion: versionC }),
      step("download", { currentVersion: versionC }),
      step("load", { currentVersion: versionC }),
    ],
  };

  const revision = compareApprovalFirstUnresolvedRevision(before, after);
  const beforeReport = explainApprovalJourneyVersionDiscontinuity(before);
  const afterReport = explainApprovalJourneyVersionDiscontinuity(after);

  assertRevisionMatchesDiscontinuity(
    before,
    after,
    revision,
    beforeReport,
    afterReport,
  );

  assert.equal(revision.firstUnresolved.previousIndex, 1);
  assert.equal(revision.firstUnresolved.nextIndex, null);
  assert.equal(revision.firstUnresolved.movement, "resolved");
  assert.deepEqual(
    revision.stoppedBeingHypothetical.map((entry) => entry.index),
    [2, 3, 4, 5],
  );

  assert.equal(beforeReport.hasUnresolvedComparison, true);
  assert.equal(beforeReport.hasDiscontinuity, false);
  assert.equal(beforeReport.comparisons.length, 2);
  assert.equal(beforeReport.comparisons[0].downloadStepIndex, 1);
  assert.equal(beforeReport.comparisons[0].downloadVersion, null);
  assert.equal(beforeReport.comparisons[0].status, "unresolved");
  assert.equal(beforeReport.comparisons[0].interveningUnload, true);
  assert.equal(beforeReport.comparisons[1].downloadStepIndex, 4);
  assert.equal(beforeReport.comparisons[1].loadStepIndex, 5);
  assert.equal(beforeReport.comparisons[1].status, "matches");
  assert.equal(beforeReport.comparisons[1].downloadStatus, "hypothetical");
  assert.equal(beforeReport.comparisons[1].loadStatus, "hypothetical");

  assert.equal(afterReport.hasDiscontinuity, true);
  assert.equal(afterReport.hasUnresolvedComparison, false);
  assert.equal(afterReport.comparisons.length, 2);
  assert.deepEqual(afterReport.comparisons[0], {
    itemId,
    downloadStepIndex: 1,
    loadStepIndex: 3,
    downloadStatus: "completed",
    loadStatus: "completed",
    downloadVersion: versionB,
    loadVersion: versionC,
    downloadOutcome: "soft-warning",
    loadOutcome: "soft-warning",
    status: "discontinuous",
    differs: true,
    interveningUnload: true,
    reason: `Load version ${versionC} differs from download version ${versionB}.`,
  });
  assert.deepEqual(afterReport.comparisons[1], {
    itemId,
    downloadStepIndex: 4,
    loadStepIndex: 5,
    downloadStatus: "completed",
    loadStatus: "completed",
    downloadVersion: versionC,
    loadVersion: versionC,
    downloadOutcome: "soft-warning",
    loadOutcome: "soft-warning",
    status: "matches",
    differs: false,
    interveningUnload: false,
    reason: `Load version ${versionC} matches download version.`,
  });
});

test("identical version labels on another item cannot satisfy or compare across items", () => {
  const writerJourney = {
    itemId,
    steps: [
      step("download", { itemId, currentVersion: versionA }),
      step("load", { itemId, currentVersion: versionA }),
    ],
  };
  const reviewerJourney = {
    itemId: otherItemId,
    steps: [
      step("download", {
        itemId: otherItemId,
        currentVersion: versionA,
        evidence: { itemId: otherItemId, approvedVersion: versionA },
      }),
      step("load", {
        itemId: otherItemId,
        currentVersion: versionA,
        evidence: { itemId: otherItemId, approvedVersion: versionA },
      }),
    ],
  };

  assert.throws(
    () =>
      compareApprovalFirstUnresolvedRevision(writerJourney, reviewerJourney),
    { name: "TypeError", message: /different items/i },
  );

  const foreignDownload = {
    itemId,
    steps: [
      step("download", {
        itemId: otherItemId,
        currentVersion: versionA,
        evidence: { itemId: otherItemId, approvedVersion: versionA },
      }),
      step("load", { itemId, currentVersion: versionA }),
    ],
  };

  const revision = compareApprovalFirstUnresolvedRevision(
    foreignDownload,
    writerJourney,
  );
  const foreignReport =
    explainApprovalJourneyVersionDiscontinuity(foreignDownload);
  const writerReport =
    explainApprovalJourneyVersionDiscontinuity(writerJourney);

  assertRevisionMatchesDiscontinuity(
    foreignDownload,
    writerJourney,
    revision,
    foreignReport,
    writerReport,
  );

  assert.equal(revision.firstUnresolved.previousIndex, 0);
  assert.equal(revision.firstUnresolved.nextIndex, null);
  assert.equal(revision.firstUnresolved.movement, "resolved");
  assert.equal(foreignReport.hasUnresolvedComparison, true);
  assert.equal(foreignReport.comparisons[0].status, "unresolved");
  assert.equal(foreignReport.comparisons[0].downloadVersion, null);
  assert.match(foreignReport.comparisons[0].reason, /different item/i);
  assert.equal(writerReport.hasDiscontinuity, false);
  assert.equal(writerReport.hasUnresolvedComparison, false);
  assert.equal(writerReport.comparisons[0].status, "matches");
});

test("evidence for one operation cannot answer another and missing facts stay unresolved", () => {
  const before = {
    itemId,
    steps: [
      step("download", {
        currentVersion: versionA,
        evidence: { operations: ["search", "download", "unload"] },
      }),
      step("load", {
        currentVersion: versionB,
        evidence: { operations: ["search", "download", "unload"] },
      }),
    ],
  };
  const mismatchedLoadFacts = {
    itemId,
    steps: [
      step("download", { currentVersion: versionA }),
      {
        operation: "load",
        facts: makeFacts("download", { currentVersion: versionB }),
      },
    ],
  };
  const blankLoadVersion = {
    itemId,
    steps: [
      step("download", { currentVersion: versionA }),
      step("load", { currentVersion: "   " }),
    ],
  };

  const beforeReport = explainApprovalJourneyVersionDiscontinuity(before);
  assertStepsMatchPureDecisions(before, beforeReport);
  assert.equal(beforeReport.firstUnresolvedStep, 1);
  assert.equal(beforeReport.steps[0].outcome, "allowed");
  assert.equal(beforeReport.steps[1].outcome, "approval-required");
  assert.equal(beforeReport.steps[1].status, "unresolved");
  assert.equal(beforeReport.comparisons[0].status, "discontinuous");

  const mismatchedRevision = compareApprovalFirstUnresolvedRevision(
    before,
    mismatchedLoadFacts,
  );
  const mismatchedReport =
    explainApprovalJourneyVersionDiscontinuity(mismatchedLoadFacts);
  assertRevisionMatchesDiscontinuity(
    before,
    mismatchedLoadFacts,
    mismatchedRevision,
    beforeReport,
    mismatchedReport,
  );
  assert.equal(mismatchedRevision.firstUnresolved.movement, "unchanged");
  assert.equal(mismatchedReport.steps[1].outcome, "unverified");
  assert.match(mismatchedReport.steps[1].reason, /do not match/i);
  assert.equal(mismatchedReport.comparisons[0].status, "unresolved");
  assert.equal(mismatchedReport.comparisons[0].differs, null);

  const blankReport =
    explainApprovalJourneyVersionDiscontinuity(blankLoadVersion);
  assertStepsMatchPureDecisions(blankLoadVersion, blankReport);
  assert.equal(blankReport.firstUnresolvedStep, 1);
  assert.equal(blankReport.steps[1].outcome, "unverified");
  assert.equal(blankReport.comparisons[0].status, "unresolved");
  assert.equal(blankReport.comparisons[0].differs, null);
});

test("supplying a failed scan stays paused under every setting while still exposing the version break", async (t) => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    await t.test(setting, () => {
      const before = {
        itemId,
        steps: [
          { operation: "download" },
          step("load", { setting, currentVersion: versionB, scan: "passed" }),
        ],
      };
      const after = {
        itemId,
        steps: [
          step("download", {
            setting,
            currentVersion: versionA,
            scan: "failed",
          }),
          step("load", { setting, currentVersion: versionB, scan: "passed" }),
        ],
      };

      const revision = compareApprovalFirstUnresolvedRevision(before, after);
      const beforeReport = explainApprovalJourneyVersionDiscontinuity(before);
      const afterReport = explainApprovalJourneyVersionDiscontinuity(after);

      assertRevisionMatchesDiscontinuity(
        before,
        after,
        revision,
        beforeReport,
        afterReport,
      );

      assert.equal(revision.firstUnresolved.previousIndex, 0);
      assert.equal(revision.firstUnresolved.nextIndex, 0);
      assert.equal(revision.firstUnresolved.movement, "unchanged");
      assert.equal(revision.steps[0].previous.outcome, "unverified");
      assert.equal(revision.steps[0].next.outcome, "paused");
      assert.equal(revision.steps[0].next.requiresHumanApproval, true);
      assert.match(revision.steps[0].next.reason, /scan failed/i);
      assert.equal(revision.steps[1].next.status, "hypothetical");

      assert.equal(beforeReport.hasUnresolvedComparison, true);
      assert.equal(beforeReport.hasDiscontinuity, false);
      assert.equal(afterReport.hasDiscontinuity, true);
      assert.equal(afterReport.hasUnresolvedComparison, false);
      assert.equal(afterReport.comparisons[0].downloadOutcome, "paused");
      assert.equal(afterReport.comparisons[0].downloadStatus, "unresolved");
      assert.equal(afterReport.comparisons[0].loadStatus, "hypothetical");
      assert.equal(afterReport.comparisons[0].status, "discontinuous");
      assert.equal(afterReport.comparisons[0].differs, true);
    });
  }
});
