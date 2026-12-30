import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  markOrganization,
  noOrganizations,
  unmarkOrganization,
} from "../packages/core/src/own-organization.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

function grant(overrides = {}) {
  return {
    valid: true,
    scope: "organization",
    scopeId: "my-org",
    setting: "never-ask",
    operations: ["download", "load"],
    ...overrides,
  };
}

test("fresh install has no own organizations and treats CompleteTech-Skills normally", () => {
  assert.deepEqual(noOrganizations, []);
  assert.ok(Object.isFrozen(noOrganizations));
  assert.equal(
    decideForOwnOrganization(noOrganizations, {
      repository: "github.com/completetech-skills/example",
      setting: "never-ask",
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
      repository: "github.com/my-org/example",
      setting: "never-ask",
      evidence: grant(),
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
      evidence: grant({
        observedVersions: [{ itemId: "skill:example", version: "v1" }],
      }),
    })?.outcome,
    "soft-warning",
  );
});

test("failed scans pause and disabled scans ask for approval", () => {
  const marked = [{ login: "my-org", membership: "confirmed" }];
  const input = {
    repository: "github.com/my-org/example",
    setting: "never-ask",
    evidence: grant(),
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
    repository: "github.com/my-org-evil/example",
    setting: "never-ask",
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
  assert.deepEqual(unmarkOrganization(marked, "elsewhere"), marked);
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

test("unavailable membership warnings describe the actual outcome", async () => {
  const pending = await markOrganization(
    noOrganizations,
    "my-org",
    async () => "unavailable",
    false,
  );
  assert.equal(pending.status, "needs-confirmation");
  assert.equal(
    pending.warning,
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
  );
  assert.deepEqual(noOrganizations, []);

  const unchecked = await markOrganization(
    noOrganizations,
    "my-org",
    async () => "unavailable",
    true,
  );
  assert.equal(unchecked.status, "marked");
  assert.equal(unchecked.organizations[0].membership, "unchecked");
  assert.equal(
    unchecked.warning,
    "GitHub membership could not be checked. This organization is marked without confirmed membership.",
  );

  const confirmed = await markOrganization(
    [{ login: "my-org", membership: "confirmed" }],
    "MY-ORG",
    async () => "unavailable",
    true,
  );
  assert.equal(confirmed.status, "marked");
  assert.deepEqual(confirmed.organizations, [
    { login: "my-org", membership: "confirmed" },
  ]);
  assert.equal(
    confirmed.warning,
    "GitHub membership could not be checked. This organization remains marked with previously confirmed membership.",
  );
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

test("matches only canonical complete GitHub repository identities", () => {
  const marked = [{ login: "example-org", membership: "confirmed" }];
  const input = {
    repository: "github.com/example-org/skills",
    setting: "never-ask",
    evidence: grant({ scopeId: "example-org" }),
    itemId: "skill:example",
    version: "v1",
    operation: "download",
    isNewItem: true,
    scan: "passed",
  };
  assert.equal(decideForOwnOrganization(marked, input)?.outcome, "allowed");
  for (const repository of [
    "example-org",
    "example-org/skills",
    "github.com/example-org",
    "github.com/example-org/",
    "github.com/example-org/skills/extra",
    "github.com/example-org/.",
    "github.com/example-org/..",
    "github.com/example-org/Skills",
    "github.com/example-org/skills\n",
    "github.com/example-org/" + "a".repeat(200),
  ]) {
    assert.equal(
      decideForOwnOrganization(marked, { ...input, repository }),
      null,
      repository,
    );
  }
});

test("organization choices and supplied approval evidence govern decisions", () => {
  const marked = [{ login: "my-org", membership: "confirmed" }];
  const input = {
    repository: "github.com/my-org/skills",
    itemId: "skill:example",
    version: "v1",
    operation: "download",
    isNewItem: true,
    scan: "passed",
  };
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const evidence = grant({
      setting,
      itemId: "skill:example",
      approvedVersion: "v1",
    });
    const decide = (changes = {}) =>
      decideForOwnOrganization(marked, {
        ...input,
        setting,
        evidence,
        ...changes,
      });
    assert.equal(decide({ evidence: undefined }).requiresHumanApproval, true);
    assert.equal(decide().outcome, "allowed");
    if (setting !== "never-ask")
      assert.equal(
        decide({ evidence: grant({ setting }) }).outcome,
        "approval-required",
      );
    assert.equal(
      decide({ isNewItem: false, version: "v2" }).outcome,
      setting === "one-time" ? "approval-required" : "soft-warning",
    );
    for (const bad of [
      { valid: false },
      { scopeId: "other" },
      { setting: "wrong" },
      { operations: ["load"] },
      { operations: ["download", "wrong"] },
    ]) {
      // A never-ask load grant covers download with scanning on; use disabled below for exact-operation validation.
      if (setting === "never-ask" && bad.operations?.[0] === "load") continue;
      assert.equal(
        decide({ evidence: { ...evidence, ...bad } }).requiresHumanApproval,
        true,
      );
    }
  }
});

test("disabled scans require exact item, version, operation and organization evidence", () => {
  const marked = [{ login: "my-org", membership: "confirmed" }];
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    for (const operation of ["download", "load"]) {
      const input = {
        repository: "github.com/my-org/skills",
        itemId: "skill:example",
        version: "v1",
        operation,
        isNewItem: true,
        scan: "disabled",
        setting,
      };
      const evidence = grant({
        setting,
        operations: [operation],
        itemId: "skill:example",
        approvedVersion: "v1",
      });
      assert.equal(
        decideForOwnOrganization(marked, { ...input, evidence }).outcome,
        "allowed",
      );
      for (const bad of [
        { itemId: "skill:other" },
        { approvedVersion: "v2" },
        { operations: [operation === "download" ? "load" : "download"] },
        { scopeId: "other" },
        { valid: false },
      ]) {
        assert.equal(
          decideForOwnOrganization(marked, {
            ...input,
            evidence: { ...evidence, ...bad },
          }).requiresHumanApproval,
          true,
        );
      }
      assert.equal(
        decideForOwnOrganization(marked, { ...input, version: "v2", evidence })
          .requiresHumanApproval,
        true,
      );
    }
  }
});

test("marking and unmarking copy and freeze restored entries", async () => {
  const restored = { login: "my-org", membership: "confirmed" };
  const marked = await markOrganization(
    [restored],
    "another",
    async () => "member",
    false,
  );
  assert.equal(marked.status, "marked");
  const unmarked = unmarkOrganization([restored], "another");
  restored.login = "attacker";
  for (const list of [marked.organizations, unmarked]) {
    assert.equal(list[0].login, "my-org");
    assert.ok(Object.isFrozen(list));
    assert.ok(Object.isFrozen(list[0]));
    assert.throws(() => {
      list[0].login = "attacker";
    }, TypeError);
    assert.equal(
      decideForOwnOrganization(list, {
        repository: "github.com/my-org/skills",
        itemId: "skill:example",
        version: "v1",
        operation: "download",
        isNewItem: true,
        scan: "passed",
        setting: "never-ask",
        evidence: grant(),
      }).outcome,
      "allowed",
    );
  }
});
