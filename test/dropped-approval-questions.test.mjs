import test from "node:test";
import assert from "node:assert/strict";
import { compareApprovalRevisionGapValidation } from "../packages/core/src/approval-revision-gap-validation.ts";

const itemId = "tool:server-a:read";
const operations = ["search", "download", "load", "unload"];
const baseEvidence = {
  valid: true,
  scope: "belt",
  scopeId: "belt:alpha",
  setting: "one-time",
  operations,
  itemId,
  approvedVersion: "v1",
};

function step(operation, overrides = {}) {
  const facts = {
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time",
    operation,
    ...(operation === "search" ? {} : { itemId }),
    ...(operation === "search"
      ? {}
      : { currentVersion: "v1", isNewItem: false, scan: "passed" }),
    evidence: baseEvidence,
    ...overrides,
  };
  return { operation, facts };
}

function journey(steps, journeyItemId = itemId) {
  return { itemId: journeyItemId, steps };
}

test("deleting a pending download withholds resolution claim and keeps hypothetical steps visible", () => {
  const previous = journey([
    step("search"),
    step("download", { currentVersion: "v2" }),
    step("load", { currentVersion: "v1" }),
  ]);
  const next = journey([
    step("search"),
    step("load", { currentVersion: "v1" }),
  ]);

  const result = compareApprovalRevisionGapValidation(previous, next);
  assert.ok(result.revision);
  assert.equal(result.revision.firstUnresolved.previousIndex, 1);
  assert.equal(result.revision.firstUnresolved.nextIndex, null);
  assert.equal(result.revision.firstUnresolved.movement, "resolved");
  assert.equal(result.earlierQuestionResolved, null);
  assert.equal(result.previous.gaps.steps[2].status, "hypothetical");
});

test("replacing a pending download with a completed search withholds resolution claim", () => {
  const previous = journey([
    step("download", { currentVersion: "v2" }),
    step("load", { currentVersion: "v2" }),
  ]);
  const next = journey([
    step("search"),
    step("load", { currentVersion: "v1" }),
  ]);

  const result = compareApprovalRevisionGapValidation(previous, next);
  assert.ok(result.revision);
  assert.equal(result.revision.firstUnresolved.movement, "resolved");
  assert.equal(result.earlierQuestionResolved, null);
  assert.equal(result.previous.gaps.steps[1].status, "hypothetical");
});

test("truncating away the pending question withholds resolution claim", () => {
  const previous = journey([
    step("search"),
    step("download", { currentVersion: "v2" }),
    step("load", { currentVersion: "v2" }),
  ]);
  const next = journey([step("search")]);

  const result = compareApprovalRevisionGapValidation(previous, next);
  assert.ok(result.revision);
  assert.equal(result.revision.firstUnresolved.previousIndex, 1);
  assert.equal(result.revision.firstUnresolved.nextIndex, null);
  assert.equal(result.revision.firstUnresolved.movement, "resolved");
  assert.equal(result.earlierQuestionResolved, null);
  assert.equal(result.revision.steps[1].presence, "removed");
  assert.equal(result.previous.gaps.steps[2].status, "hypothetical");
});

test("reordering retries across operation or version positions withholds resolution claim", () => {
  const prevOpOrder = journey([
    step("download", { currentVersion: "v2" }),
    step("load", { currentVersion: "v1" }),
  ]);
  const nextOpOrder = journey([
    step("load", { currentVersion: "v1" }),
    step("download", {
      currentVersion: "v2",
      evidence: { ...baseEvidence, approvedVersion: "v2" },
    }),
  ]);

  const opResult = compareApprovalRevisionGapValidation(
    prevOpOrder,
    nextOpOrder,
  );
  assert.equal(opResult.revision.firstUnresolved.movement, "resolved");
  assert.equal(opResult.earlierQuestionResolved, null);

  const prevVerOrder = journey([
    step("download", { currentVersion: "v1" }),
    step("download", { currentVersion: "v2" }),
  ]);
  const nextVerOrder = journey([
    step("download", {
      currentVersion: "v2",
      evidence: { ...baseEvidence, approvedVersion: "v2" },
    }),
    step("download", { currentVersion: "v1" }),
  ]);

  const verResult = compareApprovalRevisionGapValidation(
    prevVerOrder,
    nextVerOrder,
  );
  assert.equal(verResult.revision.firstUnresolved.movement, "resolved");
  assert.equal(verResult.earlierQuestionResolved, null);
});

test("substituting a different named tool or scope withholds resolution claim", () => {
  const differentToolPrev = journey([
    step("download", { itemId: "tool:server-b:read" }),
    step("load"),
  ]);
  const differentToolNext = journey([step("download"), step("load")]);

  const toolResult = compareApprovalRevisionGapValidation(
    differentToolPrev,
    differentToolNext,
  );
  assert.equal(toolResult.revision.firstUnresolved.movement, "resolved");
  assert.equal(toolResult.earlierQuestionResolved, null);
  assert.equal(toolResult.previous.gaps.steps[1].status, "hypothetical");

  const differentScopePrev = journey([
    step("download", {
      scope: "provider",
      scopeId: "provider:other",
      evidence: {
        ...baseEvidence,
        scope: "belt",
        scopeId: "belt:alpha",
      },
    }),
  ]);
  const differentScopeNext = journey([
    step("download", {
      scope: "belt",
      scopeId: "belt:alpha",
    }),
  ]);

  const scopeResult = compareApprovalRevisionGapValidation(
    differentScopePrev,
    differentScopeNext,
  );
  assert.equal(scopeResult.revision.firstUnresolved.movement, "resolved");
  assert.equal(scopeResult.earlierQuestionResolved, null);

  const differentScopeIdPrev = journey([
    step("download", {
      scopeId: "belt:beta",
    }),
  ]);
  const differentScopeIdNext = journey([
    step("download", {
      scopeId: "belt:alpha",
    }),
  ]);

  const scopeIdResult = compareApprovalRevisionGapValidation(
    differentScopeIdPrev,
    differentScopeIdNext,
  );
  assert.equal(scopeIdResult.revision.firstUnresolved.movement, "resolved");
  assert.equal(scopeIdResult.earlierQuestionResolved, null);
});

test("substituting a different version withholds resolution claim", () => {
  const previous = journey([
    step("download", { currentVersion: "v2" }),
    step("load", { currentVersion: "v2" }),
  ]);
  const next = journey([
    step("download", { currentVersion: "v1" }),
    step("load", { currentVersion: "v1" }),
  ]);

  const result = compareApprovalRevisionGapValidation(previous, next);
  assert.equal(result.revision.firstUnresolved.movement, "resolved");
  assert.equal(result.earlierQuestionResolved, null);
  assert.equal(result.previous.gaps.steps[1].status, "hypothetical");
});

test("ambiguous optional or blank identity fields withhold resolution claim", () => {
  const blankVersionPrev = journey([
    step("download", { currentVersion: "   " }),
  ]);
  const blankVersionNext = journey([
    step("download", { currentVersion: "v1" }),
  ]);
  assert.equal(
    compareApprovalRevisionGapValidation(blankVersionPrev, blankVersionNext)
      .earlierQuestionResolved,
    null,
  );

  const searchItemOmittedPrev = journey([
    step("search", {
      itemId: "tool:server-b:read",
      evidence: undefined,
    }),
  ]);
  const searchItemOmittedNext = journey([step("search")]);
  const searchResult = compareApprovalRevisionGapValidation(
    searchItemOmittedPrev,
    searchItemOmittedNext,
  );
  assert.equal(searchResult.revision.firstUnresolved.movement, "resolved");
  assert.equal(searchResult.earlierQuestionResolved, null);
});

test("genuine correction at the same position reports resolved true", () => {
  const previous = journey([
    step("search"),
    step("download", { currentVersion: "v2" }),
    step("load", { currentVersion: "v2" }),
  ]);
  const next = journey([
    step("search"),
    step("download", {
      currentVersion: "v2",
      evidence: { ...baseEvidence, approvedVersion: "v2" },
    }),
    step("load", {
      currentVersion: "v2",
      evidence: { ...baseEvidence, approvedVersion: "v2" },
    }),
  ]);

  const result = compareApprovalRevisionGapValidation(previous, next);
  assert.equal(result.revision.firstUnresolved.previousIndex, 1);
  assert.equal(result.revision.firstUnresolved.nextIndex, null);
  assert.equal(result.revision.firstUnresolved.movement, "resolved");
  assert.equal(result.earlierQuestionResolved, true);
  assert.equal(result.previous.gaps.steps[2].status, "hypothetical");
  assert.equal(result.next.gaps.steps[2].status, "completed");
});

test("failed scan outcomes remain paused and visible while genuine recovery resolves true", () => {
  const failed = journey([
    step("download", { scan: "failed", currentVersion: "v1" }),
    step("load", { currentVersion: "v1" }),
  ]);
  const recovered = journey([
    step("download", { scan: "passed", currentVersion: "v1" }),
    step("load", { currentVersion: "v1" }),
  ]);

  const sameFailed = compareApprovalRevisionGapValidation(failed, failed);
  assert.equal(sameFailed.previous.gaps.steps[0].outcome, "paused");
  assert.equal(sameFailed.next.gaps.steps[0].outcome, "paused");
  assert.equal(sameFailed.previous.gaps.steps[1].status, "hypothetical");
  assert.equal(sameFailed.earlierQuestionResolved, false);

  const recovery = compareApprovalRevisionGapValidation(failed, recovered);
  assert.equal(recovery.previous.gaps.steps[0].outcome, "paused");
  assert.equal(recovery.previous.gaps.steps[1].status, "hypothetical");
  assert.equal(recovery.revision.firstUnresolved.movement, "resolved");
  assert.equal(recovery.earlierQuestionResolved, true);

  const replacedFailed = compareApprovalRevisionGapValidation(
    failed,
    journey([step("search"), step("load", { currentVersion: "v1" })]),
  );
  assert.equal(replacedFailed.previous.gaps.steps[0].outcome, "paused");
  assert.equal(replacedFailed.revision.firstUnresolved.movement, "resolved");
  assert.equal(replacedFailed.earlierQuestionResolved, null);
});

test("incomplete histories keep null and unresolved movements keep false", () => {
  const incomplete = journey([{ operation: "download" }]);
  const valid = journey([step("download")]);
  const incompleteResult = compareApprovalRevisionGapValidation(
    incomplete,
    valid,
  );
  assert.equal(incompleteResult.revision, null);
  assert.equal(incompleteResult.earlierQuestionResolved, null);

  const movedLaterPrev = journey([
    step("download", { currentVersion: "v2" }),
    step("load", { currentVersion: "v2" }),
  ]);
  const movedLaterNext = journey([
    step("download", {
      currentVersion: "v2",
      evidence: { ...baseEvidence, approvedVersion: "v2" },
    }),
    step("load", { currentVersion: "v2" }),
  ]);
  const movedResult = compareApprovalRevisionGapValidation(
    movedLaterPrev,
    movedLaterNext,
  );
  assert.equal(movedResult.revision.firstUnresolved.movement, "moved-later");
  assert.equal(movedResult.earlierQuestionResolved, false);

  const introducedResult = compareApprovalRevisionGapValidation(
    journey([step("download")]),
    journey([step("download", { currentVersion: "v2" })]),
  );
  assert.equal(
    introducedResult.revision.firstUnresolved.movement,
    "introduced",
  );
  assert.equal(introducedResult.earlierQuestionResolved, false);
});

test("comparison is read-only and does not mutate supplied histories", () => {
  const previous = journey([step("download", { currentVersion: "v2" })]);
  const next = journey([
    step("download", {
      currentVersion: "v2",
      evidence: { ...baseEvidence, approvedVersion: "v2" },
    }),
  ]);
  const prevSnapshot = JSON.stringify(previous);
  const nextSnapshot = JSON.stringify(next);

  const result = compareApprovalRevisionGapValidation(previous, next);
  assert.equal(result.earlierQuestionResolved, true);
  assert.equal(JSON.stringify(previous), prevSnapshot);
  assert.equal(JSON.stringify(next), nextSnapshot);
});
