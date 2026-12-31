import test from "node:test";
import assert from "node:assert/strict";
import { explainApprovalIncompleteStepReport } from "../packages/core/src/approval-incomplete-step-report.ts";

const itemId = "skill:writer";
const operations = ["search", "download", "load", "unload"];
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
    operations,
    itemId,
    approvedVersion: "v1",
  },
};

function facts(operation, overrides = {}) {
  return {
    ...common,
    operation,
    ...(operation === "search" ? { itemId } : {}),
    ...overrides,
  };
}

function step(operation, overrides = {}) {
  return { operation, facts: facts(operation, overrides) };
}

test("reports every omitted, null, and facts-free position without evaluating a partial history", () => {
  const steps = [step("search"), undefined, null, { operation: "load" }];
  const report = explainApprovalIncompleteStepReport({ itemId, steps });

  assert.deepEqual(report.invalidPositions, [1, 2, 3]);
  assert.equal(report.unresolved, true);
  assert.equal(report.gaps, null);
});

test("reports sparse array holes by position without evaluating present steps", () => {
  const steps = new Array(4);
  steps[0] = step("search");
  steps[2] = step("load");
  steps[3] = step("unload");

  const report = explainApprovalIncompleteStepReport({ itemId, steps });

  assert.deepEqual(report.invalidPositions, [1]);
  assert.equal(report.unresolved, true);
  assert.equal(report.gaps, null);
});

test("valid histories retain all operation decisions, version changes, paused outcomes, and hypothetical continuation", () => {
  const report = explainApprovalIncompleteStepReport({
    itemId,
    steps: [
      step("search"),
      step("download", {
        evidence: { ...common.evidence, operations: ["search"] },
      }),
      step("load", { currentVersion: "v2" }),
      step("unload", { scan: "failed" }),
    ],
  });

  assert.deepEqual(report.invalidPositions, []);
  assert.equal(report.unresolved, true);
  assert.deepEqual(
    report.gaps.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["search", "allowed", "completed"],
      ["download", "approval-required", "unresolved"],
      ["load", "soft-warning", "hypothetical"],
      ["unload", "allowed", "hypothetical"],
    ],
  );
  assert.equal(report.gaps.itemId, itemId);
});

test("valid histories preserve paused outcomes without granting permission", () => {
  const report = explainApprovalIncompleteStepReport({
    itemId,
    steps: [step("download", { scan: "failed" }), step("load")],
  });

  assert.deepEqual(report.invalidPositions, []);
  assert.equal(report.unresolved, true);
  assert.deepEqual(
    report.gaps.steps.map(({ outcome, requiresHumanApproval, status }) => [
      outcome,
      requiresHumanApproval,
      status,
    ]),
    [
      ["paused", true, "unresolved"],
      ["allowed", false, "hypothetical"],
    ],
  );
});
