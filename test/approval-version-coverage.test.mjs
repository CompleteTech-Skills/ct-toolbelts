import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";

const ITEM = "github.com/example-org/skills/example";
const OTHER_ITEM = "github.com/example-org/skills/other";
const CURRENT = "a".repeat(40);
const HISTORY = "b".repeat(40);

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function facts(overrides = {}) {
  return freeze({
    operation: "load",
    scope: "belt",
    scopeId: "belt:example",
    setting: "never-ask",
    itemId: ITEM,
    currentVersion: CURRENT,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:example",
      setting: "never-ask",
      operations: ["load"],
      observedVersions: [{ itemId: ITEM, version: HISTORY }],
    },
    ...overrides,
  });
}

test("explains a new belt member without treating history as explicit permission", () => {
  const input = facts({
    isNewItem: true,
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:example",
      setting: "never-ask",
      operations: ["load"],
      observedVersions: [{ itemId: OTHER_ITEM, version: HISTORY }],
    },
  });
  const result = explainApprovalVersionCoverage(input);
  assert.equal(result.decision.outcome, "allowed");
  assert.equal(result.explicitApprovalVersion, null);
  assert.deepEqual(result.matchingHistoryVersions, []);
  assert.equal(result.currentVersion, CURRENT);
  assert.equal(result.operationExplicitlyListed, true);
});

test("shows a matching history version separately on an updated item", () => {
  const result = explainApprovalVersionCoverage(facts());
  assert.equal(result.decision.outcome, "soft-warning");
  assert.equal(result.explicitApprovalVersion, null);
  assert.deepEqual(result.matchingHistoryVersions, [HISTORY]);
  assert.equal(result.currentVersion, CURRENT);
});

test("does not report explicit approval when observed history takes precedence", () => {
  const input = facts({
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:example",
      setting: "never-ask",
      operations: ["load"],
      itemId: ITEM,
      approvedVersion: CURRENT,
      observedVersions: [{ itemId: ITEM, version: HISTORY }],
    },
  });
  const result = explainApprovalVersionCoverage(input);
  assert.equal(result.decision.outcome, "soft-warning");
  assert.equal(result.explicitApprovalVersion, null);
  assert.deepEqual(result.matchingHistoryVersions, [HISTORY]);
});

test("keeps exact explicit approval when scanning is disabled despite history", () => {
  const input = facts({
    operation: "download",
    scan: "disabled",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:example",
      setting: "never-ask",
      operations: ["download"],
      itemId: ITEM,
      approvedVersion: CURRENT,
      observedVersions: [{ itemId: ITEM, version: HISTORY }],
    },
  });
  const result = explainApprovalVersionCoverage(input);
  assert.equal(result.decision.outcome, "allowed");
  assert.equal(
    result.decision.reason,
    "The unscanned version was explicitly approved.",
  );
  assert.equal(result.explicitApprovalVersion, CURRENT);
  assert.deepEqual(result.matchingHistoryVersions, [HISTORY]);
});

test("retains conflicting explicit, history, and current observations", () => {
  const input = facts({
    setting: "one-time-plus-updates",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:example",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId: ITEM,
      approvedVersion: HISTORY,
      observedVersions: [{ itemId: ITEM, version: "c".repeat(40) }],
    },
  });
  const result = explainApprovalVersionCoverage(input);
  assert.equal(result.decision.outcome, "soft-warning");
  assert.equal(result.explicitApprovalVersion, HISTORY);
  assert.deepEqual(result.matchingHistoryVersions, []);
  assert.equal(result.currentVersion, CURRENT);
});

test("reports missing evidence with the exact decision unchanged", () => {
  const input = facts({ evidence: undefined });
  const result = explainApprovalVersionCoverage(input);
  assert.deepEqual(result.decision, decideApproval(input));
  assert.equal(result.decision.outcome, "approval-required");
  assert.equal(result.explicitApprovalVersion, null);
  assert.deepEqual(result.matchingHistoryVersions, []);
});

test("does not report an explicit version when evidence omits the operation", () => {
  const input = facts({
    setting: "one-time",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:example",
      setting: "one-time",
      operations: ["search"],
      itemId: ITEM,
      approvedVersion: CURRENT,
    },
  });
  const result = explainApprovalVersionCoverage(input);
  assert.equal(result.decision.outcome, "approval-required");
  assert.equal(result.operationExplicitlyListed, false);
  assert.equal(result.explicitApprovalVersion, null);
});

test("marks download as indirectly covered when only load is listed", () => {
  const input = facts({
    operation: "download",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:example",
      setting: "never-ask",
      operations: ["load"],
      itemId: ITEM,
      approvedVersion: HISTORY,
      observedVersions: [{ itemId: ITEM, version: HISTORY }],
    },
  });
  const result = explainApprovalVersionCoverage(input);
  assert.equal(result.decision.outcome, "soft-warning");
  assert.equal(result.operationExplicitlyListed, false);
  assert.equal(result.explicitApprovalVersion, HISTORY);
  assert.deepEqual(result.matchingHistoryVersions, [HISTORY]);
});

test("requires download to be listed when its scanner is disabled", () => {
  const input = facts({
    operation: "download",
    scan: "disabled",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:example",
      setting: "never-ask",
      operations: ["load"],
      itemId: ITEM,
      approvedVersion: CURRENT,
    },
  });
  const result = explainApprovalVersionCoverage(input);
  assert.equal(result.decision.outcome, "approval-required");
  assert.equal(result.operationExplicitlyListed, false);
  assert.equal(result.explicitApprovalVersion, null);
});
