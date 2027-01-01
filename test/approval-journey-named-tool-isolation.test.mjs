import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

const SCOPE_ID = "belt:tool-journey";
const SERVER_A = "server:alpha";
const SERVER_B = "server:beta";
const TOOL_NAME = "lookup";
const FINGERPRINT_1 = `sha256:${"1".repeat(64)}`;
const FINGERPRINT_2 = `sha256:${"2".repeat(64)}`;
const FINGERPRINT_3 = `sha256:${"3".repeat(64)}`;

function toolId(server) {
  return `tool:${server}/${TOOL_NAME}`;
}

function evidence(itemId, setting, operations, overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations,
    ...(setting === "never-ask" ? {} : { itemId }),
    approvedVersion: FINGERPRINT_1,
    ...overrides,
  };
}

function facts(itemId, operation, version, approvalEvidence, overrides = {}) {
  return {
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: approvalEvidence.setting,
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan: "passed",
    evidence: approvalEvidence,
    ...overrides,
  };
}

function journey(itemId, downloadVersion, loadVersion, approvalEvidence) {
  const downloadFacts = facts(
    itemId,
    "download",
    downloadVersion,
    approvalEvidence,
  );
  const loadFacts = facts(itemId, "load", loadVersion, approvalEvidence);
  return {
    itemId,
    downloadFacts,
    loadFacts,
    result: explainApprovalOperationGaps({
      itemId,
      steps: [
        { operation: "download", facts: downloadFacts },
        { operation: "load", facts: loadFacts },
      ],
    }),
  };
}

function assertStepsMatchOwnFacts(entry) {
  const { steps } = entry.result;
  assert.deepEqual(
    steps[0] && {
      outcome: steps[0].outcome,
      reason: steps[0].reason,
      requiresHumanApproval: steps[0].requiresHumanApproval,
    },
    decideApproval(entry.downloadFacts),
  );
  assert.deepEqual(
    steps[1] && {
      outcome: steps[1].outcome,
      reason: steps[1].reason,
      requiresHumanApproval: steps[1].requiresHumanApproval,
    },
    decideApproval(entry.loadFacts),
  );
}

test("same-named tools keep download and load evidence isolated by server identity", () => {
  const idA = toolId(SERVER_A);
  const idB = toolId(SERVER_B);
  const setting = "one-time-plus-updates";
  const serverA = journey(
    idA,
    FINGERPRINT_1,
    FINGERPRINT_2,
    evidence(idA, setting, ["download", "load"]),
  );
  const serverB = journey(
    idB,
    FINGERPRINT_1,
    FINGERPRINT_1,
    evidence(idB, setting, ["download"]),
  );

  for (const entry of [serverA, serverB]) assertStepsMatchOwnFacts(entry);
  assert.equal(serverA.result.steps[0].outcome, "allowed");
  assert.equal(serverA.result.steps[1].outcome, "soft-warning");
  assert.equal(serverB.result.steps[0].outcome, "allowed");
  assert.equal(serverB.result.steps[1].outcome, "approval-required");
  assert.equal(serverA.result.firstUnresolvedStep, null);
  assert.equal(serverB.result.firstUnresolvedStep, 1);

  for (const entries of [
    [serverA, serverB],
    [serverB, serverA],
  ]) {
    const firstUnresolvedOwner = entries.find(
      (entry) => entry.result.firstUnresolvedStep !== null,
    );
    assert.equal(firstUnresolvedOwner.itemId, idB);
    assert.equal(firstUnresolvedOwner.result.steps[1].status, "unresolved");
    assert.equal(
      firstUnresolvedOwner.result.steps[1].requiresHumanApproval,
      true,
    );
  }
});

test("missing, ambiguous, or mismatched named-tool facts never grant permission", () => {
  const idA = toolId(SERVER_A);
  const idB = toolId(SERVER_B);
  const setting = "one-time-plus-updates";
  const completeEvidence = evidence(idA, setting, ["download", "load"]);
  const cases = [
    {
      name: "missing facts",
      steps: [
        { operation: "download" },
        {
          operation: "load",
          facts: facts(idA, "load", FINGERPRINT_1, completeEvidence),
        },
      ],
      unresolvedIndex: 0,
    },
    {
      name: "ambiguous scan facts",
      steps: [
        {
          operation: "download",
          facts: facts(idA, "download", FINGERPRINT_1, completeEvidence, {
            scan: "ambiguous",
          }),
        },
        {
          operation: "load",
          facts: facts(idA, "load", FINGERPRINT_1, completeEvidence),
        },
      ],
      unresolvedIndex: 0,
    },
    {
      name: "facts for the other server",
      steps: [
        {
          operation: "download",
          facts: facts(idB, "download", FINGERPRINT_1, completeEvidence),
        },
      ],
      unresolvedIndex: 0,
    },
  ];

  for (const scenario of cases) {
    const result = explainApprovalOperationGaps({
      itemId: idA,
      steps: scenario.steps,
    });
    assert.equal(
      result.firstUnresolvedStep,
      scenario.unresolvedIndex,
      scenario.name,
    );
    assert.equal(
      result.steps[scenario.unresolvedIndex].outcome,
      "unverified",
      scenario.name,
    );
    assert.equal(
      result.steps[scenario.unresolvedIndex].requiresHumanApproval,
      true,
      scenario.name,
    );
    assert.notEqual(
      result.steps[scenario.unresolvedIndex].outcome,
      "allowed",
      scenario.name,
    );
  }
});

test("broader settings distinguish changed existing tools from newly added tools", () => {
  const idA = toolId(SERVER_A);
  const idB = toolId(SERVER_B);

  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    const existingEvidence = evidence(
      idA,
      setting,
      ["download", "load"],
      setting === "never-ask"
        ? { observedVersions: [{ itemId: idA, version: FINGERPRINT_1 }] }
        : {},
    );
    const existingFacts = facts(idA, "load", FINGERPRINT_2, existingEvidence);
    const existingDecision = decideApproval(existingFacts);
    assert.equal(existingDecision.outcome, "soft-warning", `${setting} update`);

    const newEvidence = evidence(idA, setting, ["download", "load"]);
    const newFacts = facts(idB, "load", FINGERPRINT_3, newEvidence, {
      isNewItem: true,
    });
    const newDecision = decideApproval(newFacts);
    assert.equal(
      newDecision.outcome,
      setting === "never-ask" ? "allowed" : "approval-required",
      `${setting} new member`,
    );
    assert.equal(
      newDecision.requiresHumanApproval,
      setting !== "never-ask",
      `${setting} new member approval requirement`,
    );
  }
});
