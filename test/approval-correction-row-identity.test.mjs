import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  previewApprovalOperationCorrection,
  previewApprovalOperationCorrectionDetailed,
} from "../packages/core/src/approval-operation-correction-preview.ts";

const scope = "belt";
const scopeId = "belt:row-identity";
const item = "server-a/lookup";

function evidence({
  setting = "one-time",
  itemId = item,
  operations = [],
  version = "v1",
} = {}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    itemId,
    approvedVersion: version,
  };
}

function row(operation, itemId = item, overrides = {}) {
  return {
    operation,
    scope,
    scopeId,
    setting: "one-time",
    itemId,
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    evidence: evidence({ itemId }),
    ...overrides,
  };
}

function replacement({
  setting = "one-time",
  itemId = item,
  operations = ["load"],
  version = "v1",
} = {}) {
  return evidence({ setting, itemId, operations, version });
}

test("detailed changes retain input positions and versions for repeated rows", () => {
  const facts = [
    row("load", item, { currentVersion: "v1" }),
    row("load", item, {
      currentVersion: "v2",
      evidence: evidence({ itemId: item, version: "v2", operations: ["load"] }),
    }),
    row("load", item, { currentVersion: "v3" }),
  ];
  const detailed = previewApprovalOperationCorrectionDetailed({
    facts,
    scope,
    scopeId,
    identity: item,
    evidence: replacement(),
  });

  assert.deepEqual(
    detailed.map(({ inputIndex, currentVersion }) => ({
      inputIndex,
      currentVersion,
    })),
    [
      { inputIndex: 0, currentVersion: "v1" },
      { inputIndex: 1, currentVersion: "v2" },
    ],
  );
  assert.deepEqual(
    previewApprovalOperationCorrection({
      facts,
      scope,
      scopeId,
      identity: item,
      evidence: replacement(),
    }),
    detailed.map(
      ({ inputIndex: _inputIndex, currentVersion: _version, ...change }) =>
        change,
    ),
  );
  assert.deepEqual(
    detailed.map(
      ({
        previousOutcome,
        proposedOutcome,
        previousRequiresHumanApproval,
        proposedRequiresHumanApproval,
      }) => ({
        previousOutcome,
        proposedOutcome,
        previousRequiresHumanApproval,
        proposedRequiresHumanApproval,
      }),
    ),
    facts.flatMap((factsRow, index) => {
      if (index === 2) return [];
      const before = decideApproval(factsRow);
      const after = decideApproval({ ...factsRow, evidence: replacement() });
      return [
        {
          previousOutcome: before.outcome,
          proposedOutcome: after.outcome,
          previousRequiresHumanApproval: before.requiresHumanApproval,
          proposedRequiresHumanApproval: after.requiresHumanApproval,
        },
      ];
    }),
  );
});

test("server-qualified names remain distinct and unchanged rows stay omitted", () => {
  const facts = [
    row("load", "server-a/lookup"),
    row("load", "server-b/lookup"),
    row("unload", "server-a/lookup", {
      evidence: undefined,
    }),
  ];
  const detailed = previewApprovalOperationCorrectionDetailed({
    facts,
    scope,
    scopeId,
    identity: "server-a/lookup",
    evidence: replacement({ itemId: "server-a/lookup" }),
  });

  assert.deepEqual(
    detailed.map(({ inputIndex, itemId }) => ({ inputIndex, itemId })),
    [{ inputIndex: 0, itemId: "server-a/lookup" }],
  );
});

test("scope-wide correction reports each changed item and distinguishes unversioned search", () => {
  const facts = [
    {
      ...row("search", "server-a/lookup", {
        setting: "never-ask",
        evidence: undefined,
      }),
      currentVersion: undefined,
    },
    row("load", "server-a/lookup", {
      setting: "never-ask",
      evidence: undefined,
    }),
    row("load", "server-b/lookup", {
      setting: "never-ask",
      evidence: undefined,
    }),
  ];
  const grant = {
    valid: true,
    scope,
    scopeId,
    setting: "never-ask",
    operations: ["search", "load"],
    observedVersions: [
      { itemId: "server-a/lookup", version: "v1" },
      { itemId: "server-b/lookup", version: "v2" },
    ],
  };
  const detailed = previewApprovalOperationCorrectionDetailed({
    facts,
    scope,
    scopeId,
    identity: "server-a/lookup",
    evidence: grant,
  });

  assert.deepEqual(
    detailed.map(({ inputIndex, itemId, currentVersion }) => ({
      inputIndex,
      itemId,
      currentVersion,
    })),
    [
      { inputIndex: 0, itemId: "server-a/lookup", currentVersion: undefined },
      { inputIndex: 1, itemId: "server-a/lookup", currentVersion: "v1" },
      { inputIndex: 2, itemId: "server-b/lookup", currentVersion: "v1" },
    ],
  );
  for (const change of detailed) {
    const original = facts[change.inputIndex];
    const before = decideApproval(original);
    const after = decideApproval({ ...original, evidence: grant });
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
});

test("missing, malformed, and conflicting matching evidence fail closed", () => {
  const badFacts = [
    row("load", item, { evidence: undefined }),
    row("load", item, {
      setting: "never-ask",
      evidence: {
        ...evidence({
          setting: "never-ask",
          itemId: item,
          operations: ["load"],
        }),
        observedVersions: [
          { itemId: item, version: "v1" },
          { itemId: item, version: "v2" },
        ],
      },
    }),
  ];
  const detailed = previewApprovalOperationCorrectionDetailed({
    facts: [badFacts[0]],
    scope,
    scopeId,
    identity: item,
    evidence: replacement(),
  });
  assert.deepEqual(
    detailed.map(({ proposedOutcome }) => proposedOutcome),
    ["allowed"],
  );
  assert.equal(
    decideApproval({ ...badFacts[0], evidence: undefined }).outcome,
    "approval-required",
  );
  assert.equal(
    decideApproval({ ...badFacts[1], currentVersion: "v3" }).outcome,
    "unverified",
  );
  assert.deepEqual(
    previewApprovalOperationCorrectionDetailed({
      facts: [badFacts[1]],
      scope,
      scopeId,
      identity: item,
      evidence: {
        valid: true,
        scope,
        scopeId,
        setting: "never-ask",
        operations: ["load"],
      },
    }),
    [],
  );

  assert.throws(
    () =>
      previewApprovalOperationCorrectionDetailed({
        facts: [row("load", item, { setting: "one-time-plus-updates" })],
        scope,
        scopeId,
        identity: item,
        evidence: replacement(),
      }),
    TypeError,
  );
});
