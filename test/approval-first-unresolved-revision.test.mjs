import test from "node:test";
import assert from "node:assert/strict";
import { compareApprovalFirstUnresolvedRevision } from "../packages/core/src/approval-first-unresolved-revision.ts";

const skillId = "skill:writer";
const baseEvidence = {
  valid: true,
  scope: "belt",
  scopeId: "belt:alpha",
  setting: "one-time-plus-updates",
  operations: ["search", "download", "load", "unload"],
  itemId: skillId,
  approvedVersion: "v1",
};

function makeFacts(operation, overrides = {}) {
  const itemId = overrides.itemId ?? skillId;
  return {
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    operation,
    itemId,
    currentVersion: "v1",
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    evidence: {
      ...baseEvidence,
      itemId,
    },
    ...overrides,
  };
}

function makeStep(operation, overrides = {}) {
  return { operation, facts: makeFacts(operation, overrides) };
}

test("missing download before an otherwise covered load makes load hypothetical and resolving it clears it", () => {
  const missingDownload = {
    itemId: skillId,
    steps: [
      makeStep("search"),
      { operation: "download" },
      makeStep("load"),
      makeStep("unload"),
    ],
  };
  const coveredDownload = {
    itemId: skillId,
    steps: [
      makeStep("search"),
      makeStep("download"),
      makeStep("load"),
      makeStep("unload"),
    ],
  };

  const resolved = compareApprovalFirstUnresolvedRevision(
    missingDownload,
    coveredDownload,
  );
  assert.equal(resolved.itemId, skillId);
  assert.equal(resolved.firstUnresolved.previousIndex, 1);
  assert.equal(resolved.firstUnresolved.nextIndex, null);
  assert.equal(resolved.firstUnresolved.movement, "resolved");
  assert.equal(resolved.firstUnresolved.previousStep.outcome, "unverified");
  assert.equal(resolved.firstUnresolved.previousStep.status, "unresolved");
  assert.match(resolved.firstUnresolved.previousStep.reason, /missing/i);
  assert.equal(resolved.firstUnresolved.nextStep, null);
  assert.deepEqual(
    resolved.stoppedBeingHypothetical.map((entry) => [
      entry.index,
      entry.next.operation,
      entry.previous.status,
      entry.next.status,
    ]),
    [
      [2, "load", "hypothetical", "completed"],
      [3, "unload", "hypothetical", "completed"],
    ],
  );
  assert.equal(resolved.becameHypothetical.length, 0);

  const introduced = compareApprovalFirstUnresolvedRevision(
    coveredDownload,
    missingDownload,
  );
  assert.equal(introduced.firstUnresolved.previousIndex, null);
  assert.equal(introduced.firstUnresolved.nextIndex, 1);
  assert.equal(introduced.firstUnresolved.movement, "introduced");
  assert.equal(introduced.firstUnresolved.previousStep, null);
  assert.equal(introduced.firstUnresolved.nextStep.outcome, "unverified");
  assert.deepEqual(
    introduced.becameHypothetical.map((entry) => [
      entry.index,
      entry.next.operation,
      entry.previous.status,
      entry.next.status,
    ]),
    [
      [2, "load", "completed", "hypothetical"],
      [3, "unload", "completed", "hypothetical"],
    ],
  );
  assert.equal(introduced.stoppedBeingHypothetical.length, 0);
});

test("first unresolved step moving earlier and later updates hypothetical classifications", () => {
  const unresolvedAtTwo = {
    itemId: skillId,
    steps: [
      makeStep("search"),
      makeStep("download"),
      { operation: "load" },
      makeStep("unload"),
    ],
  };
  const unresolvedAtOne = {
    itemId: skillId,
    steps: [
      makeStep("search"),
      { operation: "download" },
      { operation: "load" },
      makeStep("unload"),
    ],
  };

  const earlier = compareApprovalFirstUnresolvedRevision(
    unresolvedAtTwo,
    unresolvedAtOne,
  );
  assert.equal(earlier.firstUnresolved.previousIndex, 2);
  assert.equal(earlier.firstUnresolved.nextIndex, 1);
  assert.equal(earlier.firstUnresolved.movement, "moved-earlier");
  assert.deepEqual(
    earlier.becameHypothetical.map((entry) => entry.index),
    [2],
  );
  assert.equal(earlier.steps[3].previous.status, "hypothetical");
  assert.equal(earlier.steps[3].next.status, "hypothetical");
  assert.equal(earlier.steps[3].hypotheticalTransition, "unchanged");

  const later = compareApprovalFirstUnresolvedRevision(
    unresolvedAtOne,
    unresolvedAtTwo,
  );
  assert.equal(later.firstUnresolved.previousIndex, 1);
  assert.equal(later.firstUnresolved.nextIndex, 2);
  assert.equal(later.firstUnresolved.movement, "moved-later");
  assert.deepEqual(
    later.stoppedBeingHypothetical.map((entry) => entry.index),
    [2],
  );
});

test("repeated attempts at the same operation stay distinguishable by supplied position on retry at a new version", () => {
  const before = {
    itemId: skillId,
    steps: [
      makeStep("load", { currentVersion: "v1" }),
      makeStep("load", { currentVersion: "v2", scan: "ambiguous" }),
      makeStep("unload", { currentVersion: "v2" }),
    ],
  };
  const after = {
    itemId: skillId,
    steps: [
      makeStep("load", { currentVersion: "v1" }),
      makeStep("load", { currentVersion: "v2", scan: "passed" }),
      makeStep("unload", { currentVersion: "v2" }),
    ],
  };

  const revision = compareApprovalFirstUnresolvedRevision(before, after);
  assert.equal(revision.steps.length, 3);
  assert.equal(revision.firstUnresolved.previousIndex, 1);
  assert.equal(revision.firstUnresolved.nextIndex, null);
  assert.equal(revision.firstUnresolved.movement, "resolved");
  assert.equal(revision.steps[0].index, 0);
  assert.equal(revision.steps[0].previous.outcome, "allowed");
  assert.equal(revision.steps[0].next.outcome, "allowed");
  assert.equal(revision.steps[0].outcomeChanged, false);
  assert.equal(revision.steps[1].index, 1);
  assert.equal(revision.steps[1].previous.outcome, "unverified");
  assert.equal(revision.steps[1].previous.status, "unresolved");
  assert.equal(revision.steps[1].next.outcome, "soft-warning");
  assert.equal(revision.steps[1].next.status, "completed");
  assert.equal(revision.steps[1].outcomeChanged, true);
  assert.equal(revision.steps[1].requiresHumanApprovalChanged, true);
  assert.deepEqual(
    revision.stoppedBeingHypothetical.map((entry) => entry.index),
    [2],
  );
});

test("separate named tools are rejected across items and compared cleanly within one tool", () => {
  const toolA = "tool:alpha:read";
  const toolB = "tool:alpha:write";
  const journeyA = {
    itemId: toolA,
    steps: [makeStep("load", { itemId: toolA })],
  };
  const journeyB = {
    itemId: toolB,
    steps: [makeStep("load", { itemId: toolB })],
  };

  assert.throws(
    () => compareApprovalFirstUnresolvedRevision(journeyA, journeyB),
    {
      name: "TypeError",
      message: /different items/i,
    },
  );

  const toolARevision = compareApprovalFirstUnresolvedRevision(
    {
      itemId: toolA,
      steps: [
        makeStep("load", {
          itemId: toolA,
          evidence: { ...baseEvidence, itemId: toolA, operations: ["search"] },
        }),
        makeStep("unload", { itemId: toolA }),
      ],
    },
    {
      itemId: toolA,
      steps: [
        makeStep("load", { itemId: toolA }),
        makeStep("unload", { itemId: toolA }),
      ],
    },
  );

  assert.equal(toolARevision.itemId, toolA);
  assert.equal(toolARevision.firstUnresolved.previousIndex, 0);
  assert.equal(toolARevision.firstUnresolved.nextIndex, null);
  assert.equal(toolARevision.firstUnresolved.movement, "resolved");
  assert.deepEqual(
    toolARevision.stoppedBeingHypothetical.map((entry) => entry.index),
    [1],
  );
});

test("new belt members differ between one-time-plus-updates and never-ask", () => {
  const newItemId = "skill:new-member";
  const buildJourney = (setting) => ({
    itemId: newItemId,
    steps: [
      makeStep("load", {
        itemId: newItemId,
        setting,
        isNewItem: true,
        evidence: {
          ...baseEvidence,
          itemId: "skill:existing-member",
          setting,
        },
      }),
      makeStep("unload", {
        itemId: newItemId,
        setting,
        isNewItem: true,
        evidence: {
          ...baseEvidence,
          itemId: "skill:existing-member",
          setting,
        },
      }),
    ],
  });

  const revision = compareApprovalFirstUnresolvedRevision(
    buildJourney("one-time-plus-updates"),
    buildJourney("never-ask"),
  );
  assert.equal(revision.firstUnresolved.previousIndex, 0);
  assert.equal(revision.firstUnresolved.nextIndex, null);
  assert.equal(revision.firstUnresolved.movement, "resolved");
  assert.equal(revision.steps[0].previous.outcome, "approval-required");
  assert.equal(revision.steps[0].previous.status, "unresolved");
  assert.equal(revision.steps[0].next.outcome, "allowed");
  assert.equal(revision.steps[0].next.status, "completed");
  assert.deepEqual(
    revision.stoppedBeingHypothetical.map((entry) => [
      entry.index,
      entry.previous.status,
      entry.next.status,
    ]),
    [[1, "hypothetical", "completed"]],
  );
});

test("a failed scan stays paused and unresolved under every setting", async (t) => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    await t.test(setting, () => {
      const passed = {
        itemId: skillId,
        steps: [
          makeStep("download", {
            setting,
            scan: "passed",
            evidence: { ...baseEvidence, setting },
          }),
          makeStep("load", {
            setting,
            scan: "passed",
            evidence: { ...baseEvidence, setting },
          }),
        ],
      };
      const failed = {
        itemId: skillId,
        steps: [
          makeStep("download", {
            setting,
            scan: "failed",
            evidence: { ...baseEvidence, setting },
          }),
          makeStep("load", {
            setting,
            scan: "passed",
            evidence: { ...baseEvidence, setting },
          }),
        ],
      };

      const revision = compareApprovalFirstUnresolvedRevision(passed, failed);
      assert.equal(revision.firstUnresolved.previousIndex, null);
      assert.equal(revision.firstUnresolved.nextIndex, 0);
      assert.equal(revision.firstUnresolved.movement, "introduced");
      assert.equal(revision.steps[0].next.outcome, "paused");
      assert.equal(revision.steps[0].next.status, "unresolved");
      assert.equal(revision.steps[0].next.requiresHumanApproval, true);
      assert.match(revision.steps[0].next.reason, /scan failed/i);
      assert.deepEqual(
        revision.becameHypothetical.map((entry) => entry.index),
        [1],
      );

      const unchanged = compareApprovalFirstUnresolvedRevision(failed, failed);
      assert.equal(unchanged.firstUnresolved.movement, "unchanged");
      assert.equal(unchanged.firstUnresolved.previousIndex, 0);
      assert.equal(unchanged.firstUnresolved.nextIndex, 0);
      assert.equal(unchanged.steps[0].next.outcome, "paused");
    });
  }
});

test("unresolved evidence from missing, mismatched, or ambiguous facts is preserved verbatim", () => {
  const before = {
    itemId: skillId,
    steps: [
      makeStep("load", { itemId: "skill:other" }),
      makeStep("download"),
      makeStep("load", { scan: "ambiguous" }),
    ],
  };
  const after = {
    itemId: skillId,
    steps: [
      makeStep("download"),
      { operation: "load" },
      makeStep("load", { scan: "ambiguous" }),
    ],
  };

  const revision = compareApprovalFirstUnresolvedRevision(before, after);
  assert.equal(revision.firstUnresolved.previousIndex, 0);
  assert.equal(revision.firstUnresolved.nextIndex, 1);
  assert.equal(revision.firstUnresolved.movement, "moved-later");
  assert.equal(revision.steps[0].previous.outcome, "unverified");
  assert.match(revision.steps[0].previous.reason, /different item/i);
  assert.equal(revision.steps[1].next.outcome, "unverified");
  assert.match(revision.steps[1].next.reason, /missing/i);
  assert.equal(revision.steps[2].previous.outcome, "unverified");
  assert.equal(revision.steps[2].next.outcome, "unverified");
  assert.equal(revision.steps[2].previous.status, "hypothetical");
  assert.equal(revision.steps[2].next.status, "hypothetical");
});

test("added and removed steps are tracked by position without false hypothetical transitions", () => {
  const shorter = {
    itemId: skillId,
    steps: [{ operation: "download" }, makeStep("load")],
  };
  const longer = {
    itemId: skillId,
    steps: [{ operation: "download" }, makeStep("load"), makeStep("unload")],
  };

  const added = compareApprovalFirstUnresolvedRevision(shorter, longer);
  assert.equal(added.steps.length, 3);
  assert.equal(added.steps[2].presence, "added");
  assert.equal(added.steps[2].previous, null);
  assert.equal(added.steps[2].next.status, "hypothetical");
  assert.equal(added.steps[2].hypotheticalTransition, "unchanged");
  assert.equal(added.becameHypothetical.length, 0);

  const removed = compareApprovalFirstUnresolvedRevision(longer, shorter);
  assert.equal(removed.steps.length, 3);
  assert.equal(removed.steps[2].presence, "removed");
  assert.equal(removed.steps[2].previous.status, "hypothetical");
  assert.equal(removed.steps[2].next, null);
  assert.equal(removed.steps[2].hypotheticalTransition, "unchanged");
  assert.equal(removed.stoppedBeingHypothetical.length, 0);
});

test("invalid inputs are rejected and returned structures are frozen without mutating inputs", () => {
  assert.throws(
    () =>
      compareApprovalFirstUnresolvedRevision(null, {
        itemId: skillId,
        steps: [],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      compareApprovalFirstUnresolvedRevision(
        { itemId: "   ", steps: [] },
        { itemId: "   ", steps: [] },
      ),
    TypeError,
  );

  const previous = { itemId: skillId, steps: [{ operation: "download" }] };
  const next = { itemId: skillId, steps: [makeStep("download")] };
  const snapshot = structuredClone({ previous, next });
  const result = compareApprovalFirstUnresolvedRevision(previous, next);

  assert.deepEqual({ previous, next }, snapshot);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.firstUnresolved), true);
  assert.equal(Object.isFrozen(result.steps), true);
  assert.equal(Object.isFrozen(result.steps[0]), true);
  assert.equal(Object.isFrozen(result.becameHypothetical), true);
  assert.equal(Object.isFrozen(result.stoppedBeingHypothetical), true);
});
