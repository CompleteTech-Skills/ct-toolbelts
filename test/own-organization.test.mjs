import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  markOrganization,
  noOrganizations,
  unmarkOrganization,
} from "../packages/core/src/own-organization.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

test("fresh install has no own organizations and treats CompleteTech-Skills normally", () => {
  assert.deepEqual(noOrganizations, []);
  assert.ok(Object.isFrozen(noOrganizations));
  assert.equal(
    decideForOwnOrganization(noOrganizations, {
      repository: "CompleteTech-Skills/example",
      itemId: "skill:example",
      version: "v1",
      operation: "download",
      isNewItem: true,
      scan: "missing",
    }),
    null,
  );
});

test("membership confirmation marks once and later confirmation upgrades unchecked", async () => {
  const original = noOrganizations;
  const unchecked = await markOrganization(
    original,
    "My-Org",
    async () => "unavailable",
    true,
  );
  assert.equal(unchecked.status, "marked");
  if (unchecked.status !== "marked") return;
  assert.equal(unchecked.organizations[0].login, "my-org");
  assert.equal(unchecked.organizations[0].membership, "unchecked");
  assert.ok(unchecked.warning);
  const upgraded = await markOrganization(
    unchecked.organizations,
    "MY-ORG",
    async () => "member",
    false,
  );
  assert.equal(upgraded.status, "marked");
  if (upgraded.status !== "marked") return;
  assert.deepEqual(upgraded.organizations, [
    { login: "my-org", membership: "confirmed" },
  ]);
  assert.equal(original.length, 0);
});

test("new downloads are allowed while changed updates get a soft warning", () => {
  const marked = [{ login: "my-org", membership: "confirmed" }];
  const decide = (overrides = {}) =>
    decideForOwnOrganization(marked, {
      repository: "my-org/example",
      itemId: "skill:example",
      version: "v2",
      operation: "download",
      isNewItem: true,
      scan: "passed",
      ...overrides,
    });
  assert.equal(decide()?.outcome, "allowed");
  assert.equal(
    decide({
      operation: "load",
      isNewItem: false,
      observedVersions: [{ itemId: "skill:example", version: "v1" }],
    })?.outcome,
    "soft-warning",
  );
});

test("failed scans pause and disabled scans ask for approval", () => {
  const marked = [{ login: "my-org", membership: "confirmed" }];
  const input = {
    repository: "my-org/example",
    itemId: "skill:example",
    version: "v1",
    operation: "download",
    isNewItem: true,
  };
  assert.equal(
    decideForOwnOrganization(marked, { ...input, scan: "failed" })?.outcome,
    "paused",
  );
  assert.equal(
    decideForOwnOrganization(marked, { ...input, scan: "disabled" })?.outcome,
    "approval-required",
  );
});

test("owner matching is exact and unmarked organizations use ordinary approval", () => {
  const marked = [{ login: "my-org", membership: "confirmed" }];
  const input = {
    repository: "my-org-evil/example",
    itemId: "skill:example",
    version: "v1",
    operation: "download",
    isNewItem: true,
    scan: "passed",
  };
  assert.equal(decideForOwnOrganization(marked, input), null);
  const unmarked = unmarkOrganization(marked, "MY-ORG");
  assert.equal(unmarked.length, 0);
  assert.equal(decideForOwnOrganization(unmarked, input), null);
  assert.equal(
    decideApproval({
      scope: "organization",
      scopeId: "my-org",
      setting: "never-ask",
      tableRowDisclosed: true,
      operation: "download",
      itemId: "skill:example",
      currentVersion: "v1",
      isNewItem: true,
      scan: "passed",
    }).outcome,
    "approval-required",
  );
  assert.equal(unmarkOrganization(marked, "elsewhere"), marked);
});

test("non-members are refused; unavailable and thrown checks require confirmation", async () => {
  assert.equal(
    (
      await markOrganization(
        noOrganizations,
        "valid-org",
        async () => "not-member",
        true,
      )
    ).status,
    "refused",
  );
  for (const check of [
    async () => "unavailable",
    async () => "unexpected",
    async () => {
      throw new Error("offline");
    },
  ]) {
    const result = await markOrganization(
      noOrganizations,
      "valid-org",
      check,
      false,
    );
    assert.equal(result.status, "needs-confirmation");
    if (result.status === "needs-confirmation") assert.ok(result.warning);
    const accepted = await markOrganization(
      noOrganizations,
      "valid-org",
      check,
      true,
    );
    assert.equal(accepted.status, "marked");
    if (accepted.status === "marked") {
      assert.equal(accepted.organizations[0].membership, "unchecked");
      assert.ok(accepted.warning);
    }
  }
});

test("invalid and look-alike logins are refused without checking membership", async () => {
  let checks = 0;
  for (const login of [
    "",
    "a".repeat(40),
    "my org",
    "my--org",
    "my-org-",
    "mу-org",
    "https://example.com",
  ]) {
    const result = await markOrganization(
      noOrganizations,
      login,
      async () => {
        checks += 1;
        return "member";
      },
      false,
    );
    assert.equal(result.status, "refused", login);
  }
  assert.equal(checks, 0);
});
