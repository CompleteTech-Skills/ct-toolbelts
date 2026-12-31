import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  markOrganization,
  noOrganizations,
  unmarkOrganization,
} from "../packages/core/src/own-organization.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const item = {
  repository: "github.com/north-lab/example-skill",
  setting: "never-ask",
  evidence: {
    valid: true,
    scope: "organization",
    scopeId: "north-lab",
    setting: "never-ask",
    operations: ["download", "load"],
  },
  itemId: "skill:example-skill",
  version: "1.0.0",
  operation: "download",
  isNewItem: true,
  scan: "passed",
};

function organizationDecision(organizations, overrides = {}) {
  return decideForOwnOrganization(organizations, { ...item, ...overrides });
}

test("removing an organization clears membership confirmation before it is remarked", async () => {
  assert.deepEqual(noOrganizations, []);
  assert.equal(
    decideForOwnOrganization(noOrganizations, {
      ...item,
      repository: "github.com/CompleteTech-Skills/example-skill",
    }),
    null,
  );
  assert.equal(
    decideApproval({
      scope: "provider",
      scopeId: "completetech-skills",
      setting: "never-ask",
      operation: "download",
      itemId: "skill:example-skill",
      currentVersion: "1.0.0",
      isNewItem: true,
      scan: "passed",
    }).outcome,
    "approval-required",
  );

  const initialLookup = async (login) => {
    assert.equal(login, "north-lab");
    return "member";
  };
  const firstMark = await markOrganization(
    noOrganizations,
    "North-Lab",
    initialLookup,
    false,
  );
  assert.equal(firstMark.status, "marked");
  if (firstMark.status !== "marked") return;
  assert.deepEqual(firstMark.organizations, [
    { login: "north-lab", membership: "confirmed" },
  ]);
  assert.equal(
    organizationDecision(firstMark.organizations)?.outcome,
    "allowed",
  );

  const secondMark = await markOrganization(
    firstMark.organizations,
    "NORTH-LAB",
    async (login) => {
      assert.equal(login, "north-lab");
      return "unavailable";
    },
    true,
  );
  assert.equal(secondMark.status, "marked");
  if (secondMark.status !== "marked") return;
  assert.equal(secondMark.organizations[0].membership, "confirmed");
  assert.match(secondMark.warning, /previously confirmed membership/i);

  const secondOrganization = await markOrganization(
    secondMark.organizations,
    "South-Lab",
    async (login) => {
      assert.equal(login, "south-lab");
      return "member";
    },
    false,
  );
  assert.equal(secondOrganization.status, "marked");
  if (secondOrganization.status !== "marked") return;
  const removed = unmarkOrganization(
    secondOrganization.organizations,
    "north-lab",
  );
  assert.deepEqual(removed, [{ login: "south-lab", membership: "confirmed" }]);
  assert.equal(organizationDecision(removed), null);

  const remarked = await markOrganization(
    removed,
    "North-Lab",
    async (login) => {
      assert.equal(login, "north-lab");
      return "unavailable";
    },
    true,
  );
  assert.equal(remarked.status, "marked");
  if (remarked.status !== "marked") return;
  assert.deepEqual(remarked.organizations, [
    { login: "south-lab", membership: "confirmed" },
    { login: "north-lab", membership: "unchecked" },
  ]);
  assert.match(remarked.warning, /marked without confirmed membership/i);
  assert.equal(
    organizationDecision(remarked.organizations)?.outcome,
    "allowed",
  );
  assert.equal(
    organizationDecision(remarked.organizations, { scan: "failed" })?.outcome,
    "paused",
  );
  assert.equal(
    decideForOwnOrganization(remarked.organizations, {
      ...item,
      evidence: { ...item.evidence, scopeId: "south-lab" },
      repository: "github.com/south-lab/other-skill",
    })?.outcome,
    "allowed",
  );

  const refused = await markOrganization(
    remarked.organizations,
    "North-Lab",
    async (login) => {
      assert.equal(login, "north-lab");
      return "not-member";
    },
    true,
  );
  assert.equal(refused.status, "refused");
  assert.deepEqual(remarked.organizations, [
    { login: "south-lab", membership: "confirmed" },
    { login: "north-lab", membership: "unchecked" },
  ]);
});
