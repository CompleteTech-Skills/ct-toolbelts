import assert from "node:assert/strict";
import test from "node:test";
import { compareApprovalScopes } from "../packages/core/src/approval-scope-disagreement.ts";

const ITEM = "skill:writer";
const VERSION = "v2";

function facts({
  scope = "belt",
  scopeId = "shared-name",
  operation = "load",
  setting = "one-time",
  itemId = ITEM,
  currentVersion = VERSION,
  isNewItem = false,
  scan = "passed",
  evidence,
} = {}) {
  return {
    scope,
    scopeId,
    operation,
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan,
    ...(evidence === undefined ? {} : { evidence }),
  };
}

function evidence({
  scope,
  scopeId,
  setting = "never-ask",
  operations = ["load"],
}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    observedVersions: [{ itemId: ITEM, version: "v1" }],
  };
}

function onlyGroup(records) {
  const [group] = compareApprovalScopes(records);
  assert.ok(group);
  return group;
}

test("compares each belt and provider decision and surfaces update disagreement", () => {
  const belt = facts({
    scope: "belt",
    setting: "never-ask",
    evidence: evidence({ scope: "belt", scopeId: "shared-name" }),
  });
  const provider = facts({
    scope: "provider",
    evidence: {
      valid: true,
      scope: "provider",
      scopeId: "shared-name",
      setting: "one-time",
      operations: ["load"],
      itemId: ITEM,
      approvedVersion: VERSION,
    },
  });
  assert.deepEqual(onlyGroup([provider, belt]), {
    itemId: ITEM,
    operation: "load",
    currentVersion: VERSION,
    status: "disagreement",
    records: [
      {
        scope: "belt",
        scopeId: "shared-name",
        operation: "load",
        outcome: "soft-warning",
        requiresHumanApproval: false,
      },
      {
        scope: "provider",
        scopeId: "shared-name",
        operation: "load",
        outcome: "allowed",
        requiresHumanApproval: false,
      },
    ],
  });
});

test("compares new items, missing history, and operation-specific records", () => {
  const belt = facts({
    scope: "belt",
    scopeId: "belt-x",
    setting: "never-ask",
    isNewItem: true,
    evidence: evidence({ scope: "belt", scopeId: "belt-x" }),
  });
  const provider = facts({
    scope: "provider",
    scopeId: "provider-x",
    setting: "one-time-plus-updates",
    isNewItem: true,
  });
  const missingHistory = facts({
    scope: "provider",
    scopeId: "no-history",
    itemId: "skill:without-history",
  });
  const missingOperation = facts({ scope: "provider", scopeId: "no-load" });
  delete missingOperation.operation;

  const results = compareApprovalScopes([
    belt,
    provider,
    missingHistory,
    missingOperation,
  ]);
  const newGroup = results.find((group) =>
    group.records.some((r) => r.scopeId === "belt-x"),
  );
  assert.equal(newGroup.status, "disagreement");
  assert.deepEqual(
    newGroup.records.map((r) => r.outcome),
    ["allowed", "approval-required"],
  );
  const noHistory = results.find((group) =>
    group.records.some((r) => r.scopeId === "no-history"),
  );
  assert.equal(noHistory.status, "agreement");
  assert.equal(noHistory.records[0].outcome, "approval-required");
  const absent = results.find((group) =>
    group.records.some((r) => r.scopeId === "no-load"),
  );
  assert.equal(absent.status, "unresolved");
  assert.equal(absent.records[0].outcome, "unverified");
  assert.equal(absent.records[0].requiresHumanApproval, true);
});

test("keeps equal scope names of different kinds and distinct versions separate", () => {
  const belt = facts({ scope: "belt", scopeId: "same" });
  const provider = facts({ scope: "provider", scopeId: "same" });
  const newer = facts({
    scope: "provider",
    scopeId: "same",
    currentVersion: "v3",
  });
  const groups = compareApprovalScopes([newer, provider, belt]);
  assert.equal(groups.length, 2);
  assert.deepEqual(
    groups.map((group) => group.records.map((r) => [r.scope, r.scopeId])),
    [
      [
        ["belt", "same"],
        ["provider", "same"],
      ],
      [["provider", "same"]],
    ],
  );
  assert.deepEqual(
    groups.map((group) => group.currentVersion),
    ["v2", "v3"],
  );
});

test("input order does not affect agreement or comparison output", () => {
  const first = facts({ scope: "belt", scopeId: "b" });
  const second = facts({ scope: "provider", scopeId: "a" });
  assert.deepEqual(
    compareApprovalScopes([first, second]),
    compareApprovalScopes([second, first]),
  );
  assert.equal(onlyGroup([first, second]).status, "agreement");

  const conflicting = facts({
    scope: "belt",
    scopeId: "duplicate-scope",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "duplicate-scope",
      setting: "one-time",
      operations: ["load"],
      itemId: ITEM,
      approvedVersion: VERSION,
    },
  });
  const noHistory = facts({ scope: "belt", scopeId: "duplicate-scope" });
  assert.deepEqual(
    compareApprovalScopes([conflicting, noHistory]),
    compareApprovalScopes([noHistory, conflicting]),
  );
});

test("incomplete item and version facts remain unresolved", () => {
  const missingItem = facts({ itemId: "" });
  const missingVersion = facts({ currentVersion: "" });
  const groups = compareApprovalScopes([missingVersion, missingItem]);
  assert.equal(groups.length, 2);
  assert.ok(groups.every((group) => group.status === "unresolved"));
});

test("compares search decisions without requiring an item version", () => {
  const belt = facts({
    scope: "belt",
    scopeId: "search-belt",
    operation: "search",
    setting: "never-ask",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "search-belt",
      setting: "never-ask",
      operations: ["search"],
    },
  });
  delete belt.itemId;
  delete belt.currentVersion;
  const provider = facts({
    scope: "provider",
    scopeId: "search-provider",
    operation: "search",
  });
  delete provider.itemId;
  delete provider.currentVersion;

  assert.deepEqual(onlyGroup([provider, belt]), {
    operation: "search",
    status: "disagreement",
    records: [
      {
        scope: "belt",
        scopeId: "search-belt",
        operation: "search",
        outcome: "allowed",
        requiresHumanApproval: false,
      },
      {
        scope: "provider",
        scopeId: "search-provider",
        operation: "search",
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
    ],
  });
});

test("search grouping ignores a supplied current version", () => {
  const belt = facts({
    scope: "belt",
    scopeId: "search-belt",
    operation: "search",
    setting: "never-ask",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "search-belt",
      setting: "never-ask",
      operations: ["search"],
    },
  });
  const provider = facts({
    scope: "provider",
    scopeId: "search-provider",
    operation: "search",
    currentVersion: "v3",
  });
  delete belt.currentVersion;

  const group = onlyGroup([provider, belt]);
  assert.equal(group.status, "disagreement");
  assert.equal(group.itemId, ITEM);
  assert.equal(group.operation, "search");
  assert.equal("currentVersion" in group, false);
  assert.deepEqual(
    group.records.map((record) => [record.scope, record.outcome]),
    [
      ["belt", "allowed"],
      ["provider", "approval-required"],
    ],
  );
});
