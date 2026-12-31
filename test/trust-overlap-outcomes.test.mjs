import test from "node:test";
import assert from "node:assert/strict";
import {
  decideByTrust,
  trustWarning,
} from "../packages/core/src/trust-levels.ts";

const item = Object.freeze({
  itemId: "skill:cedar",
  version: "2.0.0",
  operation: "load",
  isNewItem: false,
  scan: "passed",
  source: "catalog:birch",
  publisher: Object.freeze({
    status: "official",
    providerId: "publisher:maple",
  }),
  commitOnDefaultBranch: true,
});

function grant(scope, scopeId, overrides = {}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting: "one-time",
    operations: ["load"],
    itemId: item.itemId,
    approvedVersion: "1.0.0",
    ...overrides,
  };
}

const skillGrant = grant("skill", item.itemId, {
  approvedVersion: item.version,
});
const providerGrant = grant("provider", "publisher:maple", {
  setting: "one-time",
  observedVersions: [{ itemId: item.itemId, version: "1.0.0" }],
});
const sourceGrant = grant("source", "catalog:birch", {
  setting: "never-ask",
  observedVersions: [{ itemId: item.itemId, version: "1.0.0" }],
});
const grants = [skillGrant, providerGrant, sourceGrant];

test("overlapping skill, provider, and source evidence keeps each outcome and order stable", () => {
  const individual = grants.map(
    (evidence) => decideByTrust(item, [evidence])?.outcome,
  );
  assert.deepEqual(individual, [
    "allowed",
    "approval-required",
    "soft-warning",
  ]);

  for (const ordered of [
    grants,
    [providerGrant, sourceGrant, skillGrant],
    [sourceGrant, skillGrant, providerGrant],
    [...grants].reverse(),
  ]) {
    assert.equal(decideByTrust(item, ordered)?.outcome, "allowed");
  }
  assert.deepEqual(
    grants.map((evidence) => decideByTrust(item, [evidence])?.outcome),
    individual,
  );

  assert.deepEqual(trustWarning("skill", "Cedar helper"), {
    level: "none",
    text: null,
  });
  assert.deepEqual(trustWarning("provider", "Maple publisher"), {
    level: "confirm",
    text: "Confirm that you trust provider Maple publisher.",
  });
  assert.deepEqual(trustWarning("source", "Birch catalog"), {
    level: "strong",
    text: "Anyone can be listed on Birch catalog.",
  });
});

test("changing listing source keeps repository identity but removes only source coverage", () => {
  const fromAnotherSource = { ...item, source: "catalog:willow" };
  assert.equal(decideByTrust(fromAnotherSource, [sourceGrant]), null);
  assert.equal(
    decideByTrust(fromAnotherSource, [providerGrant])?.outcome,
    "approval-required",
  );
  assert.equal(
    decideByTrust(fromAnotherSource, [skillGrant])?.outcome,
    "allowed",
  );
  assert.equal(decideByTrust(fromAnotherSource, grants)?.outcome, "allowed");
});

test("publisher changes and unavailable branch evidence exclude provider coverage", () => {
  for (const changed of [
    { ...item, publisher: { status: "unofficial" } },
    { ...item, publisher: { status: "unknown" } },
    { ...item, commitOnDefaultBranch: false },
  ]) {
    assert.equal(decideByTrust(changed, [providerGrant]), null);
    assert.equal(
      decideByTrust(changed, [providerGrant, sourceGrant])?.outcome,
      "soft-warning",
    );
    assert.equal(
      decideByTrust(changed, [skillGrant, providerGrant])?.outcome,
      "allowed",
    );
  }
});

test("only matching scopes contribute and a failed check always pauses", () => {
  const inapplicable = [
    grant("skill", "skill:other", { approvedVersion: item.version }),
    grant("provider", "publisher:other"),
    grant("source", "catalog:other"),
    grant("belt", "belt:cedar"),
    grant("organization", "org:maple"),
  ];
  assert.equal(decideByTrust(item, inapplicable), null);

  const failed = { ...item, scan: "failed" };
  for (const evidence of [[], grants, ...grants.map((entry) => [entry])]) {
    assert.equal(decideByTrust(failed, evidence)?.outcome, "paused");
  }
});
