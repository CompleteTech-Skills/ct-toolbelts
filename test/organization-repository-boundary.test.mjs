import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  noOrganizations,
  unmarkOrganization,
} from "../packages/core/src/own-organization.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const organizations = Object.freeze([
  Object.freeze({ login: "complete-tech", membership: "confirmed" }),
  Object.freeze({ login: "other-org", membership: "unchecked" }),
]);

const repositories = [
  { repository: "github.com/complete-tech/first", owner: "complete-tech" },
  { repository: "github.com/complete-tech/second", owner: "complete-tech" },
  { repository: "github.com/first/complete-tech", owner: "first" },
  {
    repository: "github.com/complete-tech-tools/third",
    owner: "complete-tech-tools",
  },
  { repository: "github.com/other-org/fourth", owner: "other-org" },
];

function operationEvidence(scopeId, operation) {
  return {
    valid: true,
    scope: "organization",
    scopeId,
    setting: "never-ask",
    operations: [operation],
  };
}

function directOrganizationDecision(owner, operation, scan = "passed") {
  return decideApproval({
    operation,
    scope: "organization",
    scopeId: owner,
    setting: "never-ask",
    tableRowDisclosed: true,
    evidence: operationEvidence(owner, operation),
    itemId: "skill:sample",
    currentVersion: "v1",
    isNewItem: true,
    scan,
  });
}

function ownOrganizationDecision(
  list,
  { repository, owner },
  operation,
  scan = "passed",
) {
  return decideForOwnOrganization(list, {
    repository,
    itemId: "skill:sample",
    version: "v1",
    operation,
    isNewItem: true,
    scan,
    setting: "never-ask",
    evidence: operationEvidence(owner, operation),
  });
}

test("own organization decisions follow exact repository owners for each operation", async (t) => {
  assert.ok(Object.isFrozen(organizations));
  for (const operation of ["download", "load"]) {
    await t.test(`${operation} respects exact owners and unmarking`, () => {
      for (const item of repositories) {
        const ownDecision = ownOrganizationDecision(
          organizations,
          item,
          operation,
        );
        const directDecision = directOrganizationDecision(
          item.owner,
          operation,
        );
        const marked = ["complete-tech", "other-org"].includes(item.owner);

        if (marked) {
          assert.equal(
            ownDecision?.outcome,
            directDecision.outcome,
            item.repository,
          );
          assert.equal(ownDecision?.outcome, "allowed", item.repository);
        } else {
          assert.equal(ownDecision, null, item.repository);
          assert.equal(directDecision.outcome, "allowed", item.repository);
        }
      }

      for (const item of repositories.filter(({ owner }) =>
        ["complete-tech", "other-org"].includes(owner),
      )) {
        assert.equal(
          ownOrganizationDecision(organizations, item, operation, "failed")
            ?.outcome,
          "paused",
          `${item.repository} ${operation} with a failed scan`,
        );
        assert.equal(
          directOrganizationDecision(item.owner, operation, "failed").outcome,
          "paused",
          `${item.repository} direct ${operation} with a failed scan`,
        );
      }

      const afterUnmark = unmarkOrganization(organizations, "complete-tech");
      assert.deepEqual(afterUnmark, [
        { login: "other-org", membership: "unchecked" },
      ]);
      for (const item of repositories) {
        const ownDecision = ownOrganizationDecision(
          afterUnmark,
          item,
          operation,
        );
        if (item.owner === "other-org") {
          assert.equal(ownDecision?.outcome, "allowed", item.repository);
        } else {
          assert.equal(ownDecision, null, item.repository);
        }
      }

      const defaultCandidate = {
        repository: "github.com/CompleteTech-Skills/example",
        owner: "completetech-skills",
      };
      assert.equal(noOrganizations.length, 0);
      assert.equal(
        ownOrganizationDecision(noOrganizations, defaultCandidate, operation),
        null,
      );
      assert.equal(
        directOrganizationDecision(defaultCandidate.owner, operation).outcome,
        "allowed",
      );
    });
  }
});
