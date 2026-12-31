import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalOperationCorrection } from "../packages/core/src/approval-correction-reason-changes.ts";
import { previewApprovalOperationCorrectionDetailed } from "../packages/core/src/approval-operation-correction-preview.ts";

const scope = "belt";
const scopeId = "belt:synthetic";
const alpha = "server-a/lookup";
const beta = "server-b/lookup";

function evidence(itemId, operations, version = "v1") {
  return {
    valid: true,
    scope,
    scopeId,
    setting: "one-time",
    operations,
    itemId,
    approvedVersion: version,
  };
}

function row(operation, itemId, overrides = {}) {
  return {
    operation,
    scope,
    scopeId,
    setting: "one-time",
    itemId,
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function correction(facts, replacement = evidence(alpha, ["load"])) {
  return explainApprovalOperationCorrection({
    facts,
    scope,
    scopeId,
    identity: alpha,
    evidence: replacement,
  });
}

test("explains reason changes when an absent record is replaced with the wrong version", () => {
  const facts = [row("load", alpha, { evidence: undefined })];
  const explanation = correction(facts, evidence(alpha, ["load"], "v0"));
  assert.equal(explanation.length, 1);
  assert.deepEqual(explanation[0], {
    inputIndex: 0,
    scope,
    scopeId,
    operation: "load",
    itemId: alpha,
    currentVersion: "v1",
    previousReason:
      "No valid approval evidence matches this operation and scope.",
    proposedReason: "This version differs from the exact approved version.",
  });
  assert.deepEqual(
    previewApprovalOperationCorrectionDetailed({
      facts,
      scope,
      scopeId,
      identity: alpha,
      evidence: evidence(alpha, ["load"], "v0"),
    }),
    [],
  );
});

test("retains missing operation coverage even when the decision stays approval-required", () => {
  const result = correction(
    [row("load", alpha, { evidence: evidence(alpha, ["load"], "v0") })],
    evidence(alpha, []),
  );
  assert.equal(result.length, 1);
  assert.notEqual(result[0].previousReason, result[0].proposedReason);
  assert.match(result[0].previousReason, /version differs/);
  assert.match(result[0].proposedReason, /No valid approval evidence/);
  assert.equal(result[0].operation, "load");
  assert.equal(
    decideApproval({
      ...row("load", alpha, { evidence: evidence(alpha, ["load"], "v0") }),
    }).outcome,
    "approval-required",
  );
  assert.equal(
    decideApproval({
      ...row("load", alpha, { evidence: evidence(alpha, []) }),
    }).outcome,
    "approval-required",
  );
});

test("reports unversioned search reason changes with its input position", () => {
  const facts = [
    {
      operation: "search",
      scope,
      scopeId,
      setting: "one-time",
      itemId: alpha,
      evidence: undefined,
    },
  ];
  const result = correction(facts, evidence(alpha, ["search"]));
  assert.deepEqual(
    result.map(
      ({
        operation,
        itemId,
        currentVersion,
        previousReason,
        proposedReason,
      }) => ({
        operation,
        itemId,
        currentVersion,
        previousReason,
        proposedReason,
      }),
    ),
    [
      {
        operation: "search",
        itemId: alpha,
        currentVersion: undefined,
        previousReason:
          "No valid approval evidence matches this operation and scope.",
        proposedReason: "The approval covers this search operation.",
      },
    ],
  );
});

test("keeps repeated tool names under distinct servers and ignores unrelated scopes", () => {
  const otherScope = row("load", alpha, {
    scope: "source",
    scopeId: "source:synthetic",
    evidence: undefined,
  });
  const facts = [
    row("load", alpha, { evidence: evidence(alpha, []) }),
    row("load", beta, { evidence: evidence(beta, []) }),
    otherScope,
  ];
  const result = correction(facts);
  assert.equal(result.length, 1);
  assert.equal(result[0].inputIndex, 0);
  assert.equal(result[0].itemId, alpha);
  assert.equal(result[0].scope, scope);
});

test("invalid replacement evidence throws and never produces an affirmative decision", () => {
  const facts = [row("load", alpha, { evidence: undefined })];
  const invalid = { ...evidence(alpha, ["load"]), valid: false };
  assert.throws(() => correction(facts, invalid), TypeError);
  assert.notEqual(
    decideApproval({ ...facts[0], evidence: invalid }).outcome,
    "allowed",
  );
});
