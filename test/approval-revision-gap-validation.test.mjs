import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalRevisionGapValidation } from "../packages/core/src/approval-revision-gap-validation.ts";

const itemId = "tool:server-a:read";
const operations = ["search", "download", "load", "unload"];
const baseEvidence = {
  valid: true,
  scope: "belt",
  scopeId: "belt:alpha",
  setting: "one-time-plus-updates",
  operations,
  itemId,
  approvedVersion: "v1",
};

function step(operation, overrides = {}) {
  const facts = {
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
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

test("malformed entries on either side report original positions and withhold resolution claims", () => {
  const previous = journey([
    step("search"),
    { operation: "download" },
    step("load"),
    null,
    step("unload"),
  ]);
  const next = journey([
    step("search"),
    step("download"),
    { operation: "load", facts: { operation: "download" } },
    step("unload"),
  ]);

  const result = compareApprovalRevisionGapValidation(previous, next);
  assert.deepEqual(result.review, { previous: [1, 3], next: [2] });
  assert.equal(result.revision, null);
  assert.equal(result.earlierQuestionResolved, null);
});

test("valid histories compare first unresolved movement, versions, and every direct operation decision", () => {
  const before = journey([
    step("search"),
    step("download"),
    step("load"),
    step("load"),
  ]);
  const after = journey([
    step("search"),
    step("download", {
      currentVersion: "v2",
      setting: "one-time",
      evidence: { ...baseEvidence, setting: "one-time" },
    }),
    step("load", {
      currentVersion: "v2",
      setting: "one-time",
      evidence: { ...baseEvidence, setting: "one-time" },
    }),
    step("load", { currentVersion: "v2" }),
  ]);

  const result = compareApprovalRevisionGapValidation(before, after);
  assert.deepEqual(result.review, { previous: [], next: [] });
  assert.ok(result.revision);
  assert.equal(result.revision.firstUnresolved.previousIndex, null);
  assert.equal(result.revision.firstUnresolved.nextIndex, 1);
  assert.equal(result.earlierQuestionResolved, false);
  for (const report of [result.previous, result.next]) {
    assert.deepEqual(
      report.gaps.steps.map((decision, index) => [
        decision.outcome,
        decision.reason,
      ]),
      report.gaps.steps.map((_, index) => {
        const facts =
          report === result.previous
            ? before.steps[index].facts
            : after.steps[index].facts;
        return [decideApproval(facts).outcome, decideApproval(facts).reason];
      }),
    );
  }
  assert.equal(result.next.gaps.steps[2].status, "hypothetical");
  assert.equal(result.next.gaps.steps[3].operation, "load");
  assert.equal(result.next.gaps.steps[3].status, "hypothetical");
});

test("a corrected side can compare with an unchanged valid side", () => {
  const malformed = journey([
    step("search"),
    { operation: "download" },
    step("load"),
  ]);
  const corrected = journey([step("search"), step("download"), step("load")]);
  const result = compareApprovalRevisionGapValidation(malformed, corrected);
  assert.deepEqual(result.review, { previous: [1], next: [] });
  assert.equal(result.revision, null);
  assert.equal(result.earlierQuestionResolved, null);

  const fullyValid = compareApprovalRevisionGapValidation(corrected, corrected);
  assert.deepEqual(fullyValid.review, { previous: [], next: [] });
  assert.equal(fullyValid.earlierQuestionResolved, false);
  assert.equal(fullyValid.revision.firstUnresolved.movement, "unchanged");
});

test("different item identities are rejected even when a side is incomplete", () => {
  assert.throws(
    () =>
      compareApprovalRevisionGapValidation(
        journey([{ operation: "load" }]),
        journey([], "tool:server-b:read"),
      ),
    { name: "TypeError", message: /different items/i },
  );
});

test("failed scans remain paused for every approval setting", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const id = setting === "one-time" ? "skill:writer" : itemId;
    const failed = journey(
      [
        step("download", {
          itemId: id,
          setting,
          scan: "failed",
          evidence: { ...baseEvidence, itemId: id, setting },
        }),
        step("load", {
          itemId: id,
          setting,
          evidence: { ...baseEvidence, itemId: id, setting },
        }),
      ],
      id,
    );
    const result = compareApprovalRevisionGapValidation(failed, failed);
    assert.equal(result.previous.gaps.steps[0].outcome, "paused", setting);
    assert.equal(result.next.gaps.steps[0].outcome, "paused", setting);
    assert.equal(result.previous.gaps.steps[1].status, "hypothetical", setting);
    assert.equal(result.next.gaps.steps[1].status, "hypothetical", setting);
  }
});
