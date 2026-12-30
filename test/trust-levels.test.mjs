import test from "node:test";
import assert from "node:assert/strict";
import {
  decideByTrust,
  trustWarning,
} from "../packages/core/src/trust-levels.ts";

const item = Object.freeze({
  itemId: "skill:writer",
  version: "v1",
  operation: "load",
  isNewItem: false,
  scan: "passed",
  source: "skills.example",
  publisher: Object.freeze({ status: "official", providerId: "writer-org" }),
  commitOnDefaultBranch: true,
});

function grant(scope, scopeId, overrides = {}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting: "one-time",
    operations: ["download", "load"],
    itemId: item.itemId,
    approvedVersion: item.version,
    ...overrides,
  };
}

test("trust warnings name the provider and explain source listing risk", () => {
  assert.deepEqual(trustWarning("skill", "writer"), {
    level: "none",
    text: null,
  });
  assert.deepEqual(trustWarning("provider", "writer-org"), {
    level: "confirm",
    text: "Confirm that you trust provider writer-org.",
  });
  assert.deepEqual(trustWarning("source", "skills.example"), {
    level: "strong",
    text: "Anyone can be listed on skills.example.",
  });
});

test("skill grants apply only to their item and source grants only to that source", () => {
  assert.equal(
    decideByTrust(item, [grant("skill", item.itemId)])?.outcome,
    "allowed",
  );
  assert.equal(decideByTrust(item, [grant("skill", "skill:other")]), null);
  assert.equal(
    decideByTrust(item, [grant("source", "skills.example")])?.outcome,
    "allowed",
  );
  assert.equal(decideByTrust(item, [grant("source", "other.example")]), null);
  assert.equal(
    decideByTrust({ ...item, source: null }, [
      grant("source", "skills.example"),
    ]),
    null,
  );
});

test("provider grants require an official publisher and default branch commit", () => {
  const approval = grant("provider", "writer-org");
  assert.equal(decideByTrust(item, [approval])?.outcome, "allowed");
  for (const publisher of [
    { status: "unofficial" },
    { status: "unknown" },
    { status: "official", providerId: "writer-org-evil" },
  ]) {
    assert.equal(decideByTrust({ ...item, publisher }, [approval]), null);
  }
  assert.equal(
    decideByTrust({ ...item, commitOnDefaultBranch: false }, [approval]),
    null,
  );
});

test("belt and organization grants are ignored", () => {
  assert.equal(
    decideByTrust(item, [
      grant("belt", "belt:one"),
      grant("organization", "writer-org"),
    ]),
    null,
  );
});

test("failed scans pause with every grant level and without grants", () => {
  const failed = { ...item, scan: "failed" };
  const grants = [
    grant("skill", item.itemId),
    grant("provider", "writer-org"),
    grant("source", "skills.example"),
    grant("belt", "belt:one"),
    grant("organization", "writer-org"),
  ];
  for (const grantLevel of [grants, [], ...grants.map((entry) => [entry])]) {
    assert.equal(decideByTrust(failed, grantLevel)?.outcome, "paused");
  }
  assert.equal(
    decideByTrust({ ...failed, isNewItem: true }, [
      grant("source", "skills.example", { setting: "never-ask" }),
    ])?.outcome,
    "paused",
  );
});

test("disabled scans need exact approval even under never-ask for a new version", () => {
  const newUnscanned = {
    ...item,
    version: "v2",
    isNewItem: true,
    scan: "disabled",
  };
  assert.equal(
    decideByTrust(newUnscanned, [
      grant("source", "skills.example", {
        itemId: undefined,
        approvedVersion: undefined,
      }),
    ])?.outcome,
    "approval-required",
  );
});

test("the best applicable outcome wins and inputs stay unchanged", () => {
  const grants = Object.freeze([
    Object.freeze(
      grant("skill", item.itemId, {
        setting: "one-time",
        itemId: "skill:other",
        approvedVersion: "v1",
      }),
    ),
    Object.freeze(
      grant("source", "skills.example", {
        setting: "one-time-plus-updates",
        itemId: item.itemId,
        approvedVersion: "v0",
      }),
    ),
  ]);
  const before = structuredClone(grants);
  assert.equal(decideByTrust(item, grants)?.outcome, "soft-warning");
  assert.deepEqual(grants, before);
});

test("no applicable grant returns null", () => {
  assert.equal(decideByTrust(item, []), null);
});
