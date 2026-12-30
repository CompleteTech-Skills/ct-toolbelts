import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const TARGET = "github.com/example-org/synthetic/skills/target";
const MEMBER_B = "github.com/example-org/synthetic/skills/member-b";
const MEMBER_C = "github.com/example-org/synthetic/skills/member-c";
const NEW_MEMBER = "github.com/example-org/synthetic/skills/new-member";
const V1 = "a".repeat(40);
const V2 = "b".repeat(40);
const OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);
const SCOPES = Object.freeze([
  Object.freeze({ scope: "provider", scopeId: "provider:synthetic" }),
  Object.freeze({ scope: "belt", scopeId: "belt:synthetic" }),
]);

const initialHistory = deepFreeze([
  { itemId: TARGET, version: V1 },
  { itemId: MEMBER_B, version: V1 },
  { itemId: MEMBER_C, version: V1 },
]);
const advancedProviderHistory = deepFreeze([
  { itemId: TARGET, version: V2 },
  { itemId: MEMBER_B, version: V1 },
  { itemId: MEMBER_C, version: V1 },
]);
const removedProviderHistory = deepFreeze([
  { itemId: MEMBER_B, version: V1 },
  { itemId: MEMBER_C, version: V1 },
]);

function facts({
  scope,
  scopeId,
  operation,
  itemId = TARGET,
  currentVersion = V2,
  isNewItem = false,
  scan = "passed",
  observedVersions,
  includeEvidence = true,
}) {
  const common = {
    operation,
    scope,
    scopeId,
    setting: "never-ask",
  };
  const evidence = deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting: "never-ask",
    operations: OPERATIONS,
    observedVersions,
  });
  return deepFreeze({
    ...common,
    ...(operation === "search"
      ? { itemId, currentVersion, isNewItem, scan }
      : { itemId, currentVersion, isNewItem, scan }),
    ...(includeEvidence ? { evidence } : {}),
  });
}

function assertDecision(actual, outcome, requiresHumanApproval, label) {
  assert.equal(actual.outcome, outcome, `${label}: outcome`);
  assert.equal(
    actual.requiresHumanApproval,
    requiresHumanApproval,
    `${label}: requiresHumanApproval`,
  );
}

test("provider and belt histories stay partitioned after one member advances and disappears", () => {
  for (const scope of SCOPES) {
    const history =
      scope.scope === "provider" ? removedProviderHistory : initialHistory;
    const singletonControl = deepFreeze([{ itemId: TARGET, version: V1 }]);

    for (const operation of OPERATIONS) {
      const scopeDecision = decideApproval(
        facts({ ...scope, operation, observedVersions: history }),
      );
      const controlDecision = decideApproval(
        facts({ ...scope, operation, observedVersions: singletonControl }),
      );

      if (operation === "search") {
        assertDecision(
          scopeDecision,
          "allowed",
          false,
          `${scope.scope} search`,
        );
        assertDecision(
          controlDecision,
          "allowed",
          false,
          `${scope.scope} search control`,
        );
      } else if (operation === "unload") {
        assertDecision(
          scopeDecision,
          "allowed",
          false,
          `${scope.scope} unload`,
        );
        assertDecision(
          controlDecision,
          "allowed",
          false,
          `${scope.scope} unload control`,
        );
      } else if (scope.scope === "provider") {
        assertDecision(
          scopeDecision,
          "unverified",
          true,
          `provider ${operation} absent target`,
        );
        assertDecision(
          controlDecision,
          "soft-warning",
          false,
          `provider ${operation} singleton control`,
        );
      } else {
        assertDecision(
          scopeDecision,
          "soft-warning",
          false,
          `belt ${operation} retained target`,
        );
        assertDecision(
          controlDecision,
          "soft-warning",
          false,
          `belt ${operation} singleton control`,
        );
      }
    }
  }

  assert.deepEqual(initialHistory, [
    { itemId: TARGET, version: V1 },
    { itemId: MEMBER_B, version: V1 },
    { itemId: MEMBER_C, version: V1 },
  ]);
  assert.equal(advancedProviderHistory[0].version, V2);
  assert.equal(
    removedProviderHistory.some((entry) => entry.itemId === TARGET),
    false,
  );
});

test("scope histories admit new members, require missing evidence, and pause supplied failures", () => {
  for (const scope of SCOPES) {
    for (const operation of OPERATIONS) {
      const newMember = decideApproval(
        facts({
          ...scope,
          operation,
          itemId: NEW_MEMBER,
          isNewItem: true,
          currentVersion: V1,
          observedVersions: initialHistory,
        }),
      );
      assertDecision(
        newMember,
        "allowed",
        false,
        `${scope.scope} ${operation} new member`,
      );

      const missingEvidence = decideApproval(
        facts({
          ...scope,
          operation,
          observedVersions: initialHistory,
          includeEvidence: false,
        }),
      );
      assertDecision(
        missingEvidence,
        "approval-required",
        true,
        `${scope.scope} ${operation} missing evidence`,
      );
    }

    for (const operation of ["download", "load"]) {
      const failed = decideApproval(
        facts({
          ...scope,
          operation,
          scan: "failed",
          observedVersions: initialHistory,
        }),
      );
      assertDecision(
        failed,
        "paused",
        true,
        `${scope.scope} ${operation} failed scan`,
      );
    }
  }
});
