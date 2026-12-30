import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  markOrganization,
  noOrganizations,
  unmarkOrganization,
} from "../packages/core/src/own-organization.ts";

function grant(scopeId) {
  return {
    valid: true,
    scope: "organization",
    scopeId,
    setting: "never-ask",
    operations: ["download", "load"],
  };
}

test("organization transfer keeps decisions tied to each owner and removal", async () => {
  const oldOwner = "old-owner";
  const currentOwner = "current-owner";
  const itemId = "skill:transferred-skill";
  const oldRepository = "github.com/old-owner/skills";
  const currentRepository = "github.com/current-owner/skills";
  const newOrganization = await markOrganization(
    noOrganizations,
    oldOwner,
    async (login) => {
      assert.equal(login, oldOwner);
      return "member";
    },
    false,
  );
  assert.equal(newOrganization.status, "marked");
  if (newOrganization.status !== "marked") return;
  const bothOrganizations = await markOrganization(
    newOrganization.organizations,
    currentOwner,
    async (login) => {
      assert.equal(login, currentOwner);
      return "member";
    },
    false,
  );
  assert.equal(bothOrganizations.status, "marked");
  if (bothOrganizations.status !== "marked") return;
  assert.deepEqual(bothOrganizations.organizations, [
    { login: oldOwner, membership: "confirmed" },
    { login: currentOwner, membership: "confirmed" },
  ]);

  const decide = (repository, evidence, scan = "passed") =>
    decideForOwnOrganization(bothOrganizations.organizations, {
      repository,
      itemId,
      version: "v2",
      operation: "load",
      isNewItem: true,
      scan,
      setting: "never-ask",
      evidence,
    });

  assert.equal(decide(oldRepository, grant(oldOwner))?.outcome, "allowed");
  assert.equal(
    decide(currentRepository, grant(currentOwner))?.outcome,
    "allowed",
  );
  assert.equal(
    decide(oldRepository, grant(currentOwner))?.outcome,
    "approval-required",
  );
  assert.equal(
    decide(currentRepository, grant(oldOwner))?.outcome,
    "approval-required",
  );
  assert.equal(
    decide(currentRepository, grant(currentOwner), "failed")?.outcome,
    "paused",
  );

  const remaining = unmarkOrganization(
    bothOrganizations.organizations,
    oldOwner,
  );
  assert.deepEqual(remaining, [
    { login: currentOwner, membership: "confirmed" },
  ]);
  assert.equal(
    decideForOwnOrganization(remaining, {
      repository: oldRepository,
      itemId,
      version: "v2",
      operation: "load",
      isNewItem: true,
      scan: "passed",
      setting: "never-ask",
      evidence: grant(oldOwner),
    }),
    null,
  );
  assert.equal(
    decideForOwnOrganization(remaining, {
      repository: currentRepository,
      itemId,
      version: "v2",
      operation: "load",
      isNewItem: true,
      scan: "passed",
      setting: "never-ask",
      evidence: grant(currentOwner),
    })?.outcome,
    "allowed",
  );
  assert.deepEqual(noOrganizations, []);
  assert.equal(noOrganizations.length, 0);
});
