import assert from "node:assert/strict";
import test from "node:test";
import { previewApprovalOperationCorrection } from "../packages/core/src/approval-operation-correction-preview.ts";

const scope = "belt";
const scopeId = "belt:synthetic";
const skillId = "github.com/example/skills/alpha";
const toolId = "server-a/lookup";

function evidence({
  id,
  operations,
  version = "v1",
  scopeValue = scope,
  scopeIdValue = scopeId,
}) {
  return {
    valid: true,
    scope: scopeValue,
    scopeId: scopeIdValue,
    setting: "one-time",
    operations,
    itemId: id,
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
    evidence: evidence({ id: itemId, operations: [] }),
    ...overrides,
  };
}

test("previews only matching scope and identity rows across mixed skills and named tools", () => {
  const facts = [
    row("load", skillId),
    row("load", toolId),
    row("load", "server-b/lookup"),
  ];
  const result = previewApprovalOperationCorrection({
    facts,
    scope,
    scopeId,
    identity: skillId,
    evidence: evidence({ id: skillId, operations: ["load"] }),
  });

  assert.deepEqual(result, [
    {
      operation: "load",
      itemId: skillId,
      previousOutcome: "approval-required",
      proposedOutcome: "allowed",
      previousRequiresHumanApproval: true,
      proposedRequiresHumanApproval: false,
    },
  ]);
});

test("updated versions and same-label items from another provider remain distinct", () => {
  const providerOne = "github.com/one/skills/shared";
  const providerTwo = "github.com/two/skills/shared";
  const facts = [
    row("load", providerOne, { currentVersion: "v2" }),
    row("load", providerTwo),
  ];
  const result = previewApprovalOperationCorrection({
    facts,
    scope,
    scopeId,
    identity: providerOne,
    evidence: evidence({
      id: providerOne,
      operations: ["load"],
      version: "v2",
    }),
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].itemId, providerOne);
  assert.equal(result[0].proposedOutcome, "allowed");
});

test("never-ask correction previews every item in the matching scope", () => {
  const otherItemId = "github.com/example/skills/beta";
  const neverAskRow = (itemId) => ({
    ...row("load", itemId, {
      setting: "never-ask",
      evidence: undefined,
    }),
  });
  const replacement = {
    valid: true,
    scope,
    scopeId,
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [
      { itemId: skillId, version: "v1" },
      { itemId: otherItemId, version: "v1" },
    ],
  };

  const result = previewApprovalOperationCorrection({
    facts: [neverAskRow(skillId), neverAskRow(otherItemId)],
    scope,
    scopeId,
    identity: skillId,
    evidence: replacement,
  });

  assert.deepEqual(
    result.map(({ itemId, previousOutcome, proposedOutcome }) => ({
      itemId,
      previousOutcome,
      proposedOutcome,
    })),
    [
      {
        itemId: skillId,
        previousOutcome: "approval-required",
        proposedOutcome: "allowed",
      },
      {
        itemId: otherItemId,
        previousOutcome: "approval-required",
        proposedOutcome: "allowed",
      },
    ],
  );
});

test("search, download, load, and unload are compared separately in input order", () => {
  const facts = [
    {
      operation: "search",
      scope,
      scopeId,
      setting: "one-time",
      itemId: skillId,
      evidence: evidence({ id: skillId, operations: [] }),
    },
    row("download", skillId),
    row("load", skillId, {
      evidence: evidence({ id: skillId, operations: ["load"] }),
    }),
    row("unload", skillId),
  ];
  const result = previewApprovalOperationCorrection({
    facts,
    scope,
    scopeId,
    identity: skillId,
    evidence: evidence({
      id: skillId,
      operations: ["search", "download", "load", "unload"],
    }),
  });
  assert.deepEqual(
    result.map(({ operation }) => operation),
    ["search", "download", "unload"],
  );
  assert.ok(result.every((item) => item.proposedOutcome === "allowed"));
});

test("unchanged outcomes are omitted and malformed or inconsistent evidence fails closed", () => {
  const alreadyAllowed = row("load", skillId, {
    evidence: evidence({ id: skillId, operations: ["load"] }),
  });
  assert.deepEqual(
    previewApprovalOperationCorrection({
      facts: [alreadyAllowed],
      scope,
      scopeId,
      identity: skillId,
      evidence: evidence({ id: skillId, operations: ["load"] }),
    }),
    [],
  );

  for (const badEvidence of [
    evidence({ id: skillId, operations: ["load"], scopeIdValue: "other" }),
    evidence({ id: toolId, operations: ["load"] }),
    {
      ...evidence({ id: skillId, operations: ["load"] }),
      operations: ["execute"],
    },
  ]) {
    assert.throws(
      () =>
        previewApprovalOperationCorrection({
          facts: [row("load", skillId)],
          scope,
          scopeId,
          identity: skillId,
          evidence: badEvidence,
        }),
      TypeError,
    );
  }
});
