import test from "node:test";
import assert from "node:assert/strict";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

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

test("a permitted search followed by an unanswered download leaves later steps hypothetical", () => {
  const result = explainApprovalOperationGaps({
    itemId,
    steps: [
      step("search"),
      { operation: "download" },
      step("load"),
      step("unload"),
    ],
  });

  assert.equal(result.firstUnresolvedStep, 1);
  assert.deepEqual(
    result.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["search", "allowed", "completed"],
      ["download", "unverified", "unresolved"],
      ["load", "allowed", "hypothetical"],
      ["unload", "allowed", "hypothetical"],
    ],
  );
  assert.match(result.steps[1].reason, /missing/i);
});

test("a version change between download and load is preserved as an update warning", () => {
  const result = explainApprovalOperationGaps({
    itemId,
    steps: [
      step("download", { scan: "missing" }),
      step("load", { currentVersion: "v2" }),
    ],
  });

  assert.deepEqual(
    result.steps.map(({ outcome, status }) => [outcome, status]),
    [
      ["allowed", "completed"],
      ["soft-warning", "completed"],
    ],
  );
  assert.equal(result.firstUnresolvedStep, null);
});

test("unload uses its own evidence and does not inherit load approval", () => {
  const noUnload = {
    ...common,
    evidence: { ...common.evidence, operations: ["load"] },
  };
  const result = explainApprovalOperationGaps({
    itemId,
    steps: [step("load"), step("unload", { evidence: noUnload.evidence })],
  });

  assert.deepEqual(
    result.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["load", "allowed", "completed"],
      ["unload", "approval-required", "unresolved"],
    ],
  );
  assert.equal(result.firstUnresolvedStep, 1);
});

test("new belt members differ under one-time-plus-updates and never-ask", async (t) => {
  for (const [setting, expected] of [
    ["one-time-plus-updates", "approval-required"],
    ["never-ask", "allowed"],
  ]) {
    await t.test(setting, () => {
      const newFacts = {
        ...facts("load", { isNewItem: true }),
        setting,
        evidence: {
          ...common.evidence,
          itemId: "skill:existing",
          setting,
          operations: ["load", "unload", "search", "download"],
        },
      };
      const result = explainApprovalOperationGaps({
        itemId,
        steps: [{ operation: "load", facts: newFacts }],
      });
      assert.equal(result.steps[0].outcome, expected);
      assert.equal(
        result.steps[0].status,
        expected === "allowed" ? "completed" : "unresolved",
      );
    });
  }
});

test("missing or mismatched requested facts leave the journey unresolved", () => {
  for (const supplied of [
    undefined,
    facts("load", { itemId: "skill:other" }),
    facts("download"),
  ]) {
    const result = explainApprovalOperationGaps({
      itemId,
      steps: [{ operation: "load", ...(supplied ? { facts: supplied } : {}) }],
    });
    assert.equal(result.steps[0].outcome, "unverified");
    assert.equal(result.steps[0].status, "unresolved");
    assert.equal(result.firstUnresolvedStep, 0);
  }
});

test("paused and unverified outcomes remain visible", () => {
  const result = explainApprovalOperationGaps({
    itemId,
    steps: [
      step("download", { scan: "failed" }),
      step("load", { scan: "ambiguous" }),
    ],
  });

  assert.deepEqual(
    result.steps.map(({ outcome, status }) => [outcome, status]),
    [
      ["paused", "unresolved"],
      ["unverified", "hypothetical"],
    ],
  );
  assert.match(result.steps[0].reason, /scan failed/i);
  assert.match(result.steps[1].reason, /scan evidence/i);
});
