import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const SCOPES = ["belt", "provider", "source", "organization"];
const COVERAGE = [
  ["download"],
  ["load"],
  ["download", "load"],
  ["download", "load", "unload"],
];
const V1 = "a".repeat(40);
const V2 = "b".repeat(40);
const TARGET = "server-a/shared";
const SIBLING = "server-b/shared";
const NEW_MEMBER = "server-c/shared";
const KNOWN_MISSING = "server-d/shared";

const REASONS = {
  allowed: "The exact approved version matches.",
  operationAllowed: "The approval covers this unload operation.",
  approvalRequired:
    "No valid approval evidence matches this operation and scope.",
  missing: "The current or approved version is missing or blank.",
  update:
    "The approved item changed; updates remain covered with a soft warning.",
  newItem: "The matching scope approval covers this new item.",
};

function facts({
  scope,
  operation,
  operations,
  itemId,
  currentVersion,
  isNewItem,
  observedVersions,
}) {
  return {
    operation,
    scope,
    scopeId: `${scope}:synthetic-scope`,
    setting: "never-ask",
    itemId,
    currentVersion,
    isNewItem,
    scan: "passed",
    evidence: {
      valid: true,
      scope,
      scopeId: `${scope}:synthetic-scope`,
      setting: "never-ask",
      operations,
      observedVersions,
    },
  };
}

function expectDecision(input, outcome, requiresHumanApproval, reason) {
  assert.deepEqual(decideApproval(input), {
    outcome,
    requiresHumanApproval,
    reason,
  });
}

test("pruning a scope observation cannot transfer a sibling's version to a returning item", async (t) => {
  for (const scope of SCOPES) {
    await t.test(scope, async (scopeTest) => {
      for (const operations of COVERAGE) {
        await scopeTest.test(`coverage ${operations.join("+")}`, () => {
          for (const operation of ["download", "load", "unload"]) {
            const covered =
              operations.includes(operation) ||
              (operation === "download" && operations.includes("load"));
            const snapshots = [
              {
                label: "initial observation",
                observedVersions: [
                  { itemId: TARGET, version: V1 },
                  { itemId: SIBLING, version: V1 },
                ],
                version: V1,
                expected: ["allowed", false, REASONS.allowed],
              },
              {
                label: "target observation pruned while sibling remains",
                observedVersions: [{ itemId: SIBLING, version: V1 }],
                version: V1,
                expected: ["unverified", true, REASONS.missing],
              },
              {
                label: "target returns at original version",
                observedVersions: [
                  { itemId: TARGET, version: V1 },
                  { itemId: SIBLING, version: V1 },
                ],
                version: V1,
                expected: ["allowed", false, REASONS.allowed],
              },
              {
                label: "target returns at revised version",
                observedVersions: [
                  { itemId: TARGET, version: V2 },
                  { itemId: SIBLING, version: V1 },
                ],
                version: V1,
                expected: ["soft-warning", false, REASONS.update],
              },
            ];

            for (const step of snapshots) {
              const targetExpected =
                covered && operation !== "unload"
                  ? step.expected
                  : covered
                    ? ["allowed", false, REASONS.operationAllowed]
                    : ["approval-required", true, REASONS.approvalRequired];
              expectDecision(
                facts({
                  scope,
                  operation,
                  operations,
                  itemId: TARGET,
                  currentVersion: step.version,
                  isNewItem: false,
                  observedVersions: step.observedVersions,
                }),
                ...targetExpected,
              );

              expectDecision(
                facts({
                  scope,
                  operation,
                  operations,
                  itemId: NEW_MEMBER,
                  currentVersion: V1,
                  isNewItem: true,
                  observedVersions: step.observedVersions,
                }),
                ...(covered && operation !== "unload"
                  ? ["allowed", false, REASONS.newItem]
                  : covered
                    ? ["allowed", false, REASONS.operationAllowed]
                    : ["approval-required", true, REASONS.approvalRequired]),
              );

              expectDecision(
                facts({
                  scope,
                  operation,
                  operations,
                  itemId: KNOWN_MISSING,
                  currentVersion: V1,
                  isNewItem: false,
                  observedVersions: step.observedVersions,
                }),
                ...(covered && operation !== "unload"
                  ? ["unverified", true, REASONS.missing]
                  : covered
                    ? ["allowed", false, REASONS.operationAllowed]
                    : ["approval-required", true, REASONS.approvalRequired]),
              );

              expectDecision(
                facts({
                  scope,
                  operation,
                  operations,
                  itemId: SIBLING,
                  currentVersion: V1,
                  isNewItem: false,
                  observedVersions: step.observedVersions,
                }),
                ...(covered && operation !== "unload"
                  ? ["allowed", false, REASONS.allowed]
                  : covered
                    ? ["allowed", false, REASONS.operationAllowed]
                    : ["approval-required", true, REASONS.approvalRequired]),
              );
            }
          }
        });
      }
    });
  }
});
