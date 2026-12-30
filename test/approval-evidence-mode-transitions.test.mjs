import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const itemId = "skill:writer";
const siblingId = "skill:reviewer";
const operation = "load";
const version1 = "v1";
const version2 = "v2";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function approval(setting, overrides = {}) {
  return deepFreeze({
    valid: true,
    scope: setting === "never-ask" ? "belt" : "skill",
    scopeId: setting === "never-ask" ? "belt:writing" : itemId,
    setting,
    operations: ["download", operation],
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version: version1 }] }
      : { itemId, approvedVersion: version1 }),
    ...overrides,
  });
}

function facts(setting, overrides = {}) {
  const broad = setting === "never-ask";
  return deepFreeze({
    operation,
    scope: broad ? "belt" : "skill",
    scopeId: broad ? "belt:writing" : itemId,
    setting,
    itemId,
    currentVersion: version1,
    isNewItem: false,
    scan: "passed",
    evidence: approval(setting),
    ...overrides,
  });
}

function expectDecision(input, outcome, requiresHumanApproval, label) {
  const decision = decideApproval(input);
  assert.equal(decision.outcome, outcome, label);
  assert.equal(decision.requiresHumanApproval, requiresHumanApproval, label);
}

test("same observed item and operation follow passed, disabled, unavailable, and failed evidence", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const initial = facts(setting);
    const identity = [
      initial.scope,
      initial.scopeId,
      initial.itemId,
      initial.operation,
    ];

    expectDecision(
      initial,
      "allowed",
      false,
      `${setting}: passed exact observed version`,
    );
    expectDecision(
      deepFreeze({ ...initial, scan: "disabled" }),
      setting === "never-ask" ? "approval-required" : "allowed",
      setting === "never-ask",
      `${setting}: disabled evidence uses exact approval only`,
    );
    expectDecision(
      deepFreeze({ ...initial, scan: "missing" }),
      "unverified",
      true,
      `${setting}: unavailable evidence pauses for review`,
    );
    expectDecision(
      deepFreeze({ ...initial, scan: "failed" }),
      "paused",
      true,
      `${setting}: failed evidence pauses`,
    );

    const exactDisabledApproval = facts(setting, {
      scan: "disabled",
      evidence: approval(setting, {
        itemId,
        approvedVersion: version1,
        operations: [operation],
      }),
    });
    expectDecision(
      exactDisabledApproval,
      "allowed",
      false,
      `${setting}: exact explicit approval covers disabled version`,
    );
    assert.deepEqual(
      [initial.scope, initial.scopeId, initial.itemId, initial.operation],
      identity,
      "the transition facts retain identity and operation",
    );
  }
});

test("updated versions and a new sibling retain setting-specific approval boundaries", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const updated = facts(setting, { currentVersion: version2 });
    expectDecision(
      updated,
      setting === "one-time" ? "approval-required" : "soft-warning",
      setting === "one-time",
      `${setting}: passed update follows the ordinary rule`,
    );
    expectDecision(
      deepFreeze({ ...updated, scan: "disabled" }),
      "approval-required",
      true,
      `${setting}: disabled update needs explicit current-version approval`,
    );
    expectDecision(
      deepFreeze({ ...updated, scan: "missing" }),
      "unverified",
      true,
      `${setting}: unavailable update has no permission`,
    );
    expectDecision(
      deepFreeze({ ...updated, scan: "failed" }),
      "paused",
      true,
      `${setting}: failed update pauses`,
    );

    const sibling = facts(setting, {
      itemId: siblingId,
      scope: setting === "never-ask" ? "belt" : "skill",
      scopeId: setting === "never-ask" ? "belt:writing" : siblingId,
      isNewItem: true,
      currentVersion: version1,
    });
    expectDecision(
      sibling,
      setting === "never-ask" ? "allowed" : "approval-required",
      setting !== "never-ask",
      `${setting}: passed new sibling`,
    );
    expectDecision(
      deepFreeze({ ...sibling, scan: "disabled" }),
      "approval-required",
      true,
      `${setting}: disabled new sibling requires its own exact approval`,
    );
    expectDecision(
      deepFreeze({ ...sibling, scan: "missing" }),
      "unverified",
      true,
      `${setting}: unavailable new sibling has no permission`,
    );
    expectDecision(
      deepFreeze({ ...sibling, scan: "failed" }),
      "paused",
      true,
      `${setting}: failed new sibling pauses`,
    );
  }
});

test("missing approval facts never confer permission", () => {
  const base = facts("one-time-plus-updates");
  for (const incomplete of [
    { evidence: undefined },
    { currentVersion: "" },
    { itemId: "" },
    { scopeId: "" },
    { isNewItem: undefined },
  ]) {
    const decision = decideApproval(deepFreeze({ ...base, ...incomplete }));
    assert.notEqual(decision.outcome, "allowed");
    assert.equal(decision.requiresHumanApproval, true);
  }
});
