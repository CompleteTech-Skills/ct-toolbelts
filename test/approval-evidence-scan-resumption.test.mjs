import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function evidence({
  scope = "skill",
  scopeId = "skill:writer",
  setting = "one-time",
  itemId = "skill:writer",
  approvedVersion = "v1",
  operations = ["load"],
  observedVersions,
} = {}) {
  return freeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  });
}

function loadFacts({
  label,
  scope = "skill",
  scopeId = "skill:writer",
  itemId = "skill:writer",
  setting = "one-time",
  currentVersion = "v1",
  scan = "passed",
  approval,
}) {
  return freeze({
    label,
    facts: {
      operation: "load",
      scope,
      scopeId,
      itemId,
      setting,
      currentVersion,
      isNewItem: false,
      scan,
      ...(approval === undefined ? {} : { evidence: approval }),
    },
  });
}

function resultSnapshot(facts) {
  const decision = decideApproval(facts);
  return freeze({ ...decision });
}

function expect(facts, outcome, requiresHumanApproval, label) {
  const decision = decideApproval(facts);
  assert.equal(decision.outcome, outcome, label);
  assert.equal(decision.requiresHumanApproval, requiresHumanApproval, label);
  assert.ok(decision.reason.length > 0, label);
  return resultSnapshot(facts);
}

test("skill approval resumes from supplied evidence without learning permission during gaps", () => {
  const explicit = evidence();
  const original = loadFacts({ label: "skill-v1-passed", approval: explicit });
  const noScan = loadFacts({
    label: "skill-v1-missing",
    scan: "missing",
    approval: explicit,
  });
  const disabledExact = loadFacts({
    label: "skill-v1-disabled-exact",
    scan: "disabled",
    approval: explicit,
  });
  const disabledWrongVersion = loadFacts({
    label: "skill-v2-disabled-explicit-v1",
    currentVersion: "v2",
    scan: "disabled",
    approval: explicit,
  });
  const disabledWrongOperation = loadFacts({
    label: "skill-v1-disabled-download-only",
    scan: "disabled",
    approval: evidence({ operations: ["download"] }),
  });
  const updatedDuringGap = loadFacts({
    label: "skill-v2-reported-after-gap",
    currentVersion: "v2",
    approval: explicit,
  });

  const originalResult = expect(
    original.facts,
    "allowed",
    false,
    original.label,
  );
  expect(noScan.facts, "unverified", true, noScan.label);
  expect(disabledExact.facts, "allowed", false, disabledExact.label);
  expect(
    disabledWrongVersion.facts,
    "approval-required",
    true,
    disabledWrongVersion.label,
  );
  expect(
    disabledWrongOperation.facts,
    "approval-required",
    true,
    disabledWrongOperation.label,
  );
  expect(
    updatedDuringGap.facts,
    "approval-required",
    true,
    updatedDuringGap.label,
  );

  assert.deepEqual(
    resultSnapshot(original.facts),
    originalResult,
    "replaying the original skill decision is stable",
  );
  assert.equal(Object.isFrozen(original.facts), true);
  assert.equal(Object.isFrozen(explicit), true);
});

test("named tool compares explicit approval with wider observed-version evidence across a gap", () => {
  const toolId = "tool:server-a/check_links";
  const scopeId = "belt:site-review";
  const scopeEvidence = evidence({
    scope: "belt",
    scopeId,
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    operations: ["load"],
    observedVersions: [{ itemId: toolId, version: "sha256:v1" }],
  });
  const explicit = evidence({
    scope: "belt",
    scopeId,
    setting: "never-ask",
    itemId: toolId,
    approvedVersion: "sha256:v2",
    operations: ["load"],
  });
  const original = loadFacts({
    label: "tool-observed-v1-passed",
    scope: "belt",
    scopeId,
    itemId: toolId,
    setting: "never-ask",
    currentVersion: "sha256:v1",
    approval: scopeEvidence,
  });
  const missing = loadFacts({
    label: "tool-evidence-missing-at-v1",
    scope: "belt",
    scopeId,
    itemId: toolId,
    setting: "never-ask",
    currentVersion: "sha256:v1",
    scan: "missing",
    approval: scopeEvidence,
  });
  const disabledObservedOnly = loadFacts({
    label: "tool-disabled-observed-version-is-not-explicit",
    scope: "belt",
    scopeId,
    itemId: toolId,
    setting: "never-ask",
    currentVersion: "sha256:v1",
    scan: "disabled",
    approval: scopeEvidence,
  });
  const updatedDuringGap = loadFacts({
    label: "tool-updated-during-gap",
    scope: "belt",
    scopeId,
    itemId: toolId,
    setting: "never-ask",
    currentVersion: "sha256:v2",
    scan: "missing",
    approval: scopeEvidence,
  });
  const returned = loadFacts({
    label: "tool-v2-reported-after-gap",
    scope: "belt",
    scopeId,
    itemId: toolId,
    setting: "never-ask",
    currentVersion: "sha256:v2",
    approval: scopeEvidence,
  });
  const disabledExplicitExact = loadFacts({
    label: "tool-v2-disabled-explicit-item-version-operation",
    scope: "belt",
    scopeId,
    itemId: toolId,
    setting: "never-ask",
    currentVersion: "sha256:v2",
    scan: "disabled",
    approval: explicit,
  });
  const disabledExplicitWrongOperation = loadFacts({
    label: "tool-v2-disabled-explicit-wrong-operation",
    scope: "belt",
    scopeId,
    itemId: toolId,
    setting: "never-ask",
    currentVersion: "sha256:v2",
    scan: "disabled",
    approval: evidence({
      scope: "belt",
      scopeId,
      setting: "never-ask",
      itemId: toolId,
      approvedVersion: "sha256:v2",
      operations: ["download"],
    }),
  });

  const originalResult = expect(
    original.facts,
    "allowed",
    false,
    original.label,
  );
  expect(missing.facts, "unverified", true, missing.label);
  expect(
    disabledObservedOnly.facts,
    "approval-required",
    true,
    disabledObservedOnly.label,
  );
  expect(updatedDuringGap.facts, "unverified", true, updatedDuringGap.label);
  expect(returned.facts, "soft-warning", false, returned.label);
  expect(
    disabledExplicitExact.facts,
    "allowed",
    false,
    disabledExplicitExact.label,
  );
  expect(
    disabledExplicitWrongOperation.facts,
    "approval-required",
    true,
    disabledExplicitWrongOperation.label,
  );

  assert.deepEqual(
    resultSnapshot(original.facts),
    originalResult,
    "replaying the original named-tool decision is stable",
  );
});

test("a reported failed load pauses every available approval setting", () => {
  const cases = [
    {
      scope: "skill",
      scopeId: "skill:writer",
      itemId: "skill:writer",
      setting: "one-time",
    },
    {
      scope: "skill",
      scopeId: "skill:writer",
      itemId: "skill:writer",
      setting: "one-time-plus-updates",
    },
    {
      scope: "belt",
      scopeId: "belt:site-review",
      itemId: "tool:server-a/check_links",
      setting: "one-time",
    },
    {
      scope: "belt",
      scopeId: "belt:site-review",
      itemId: "tool:server-a/check_links",
      setting: "one-time-plus-updates",
    },
    {
      scope: "belt",
      scopeId: "belt:site-review",
      itemId: "tool:server-a/check_links",
      setting: "never-ask",
    },
  ];

  for (const options of cases) {
    const snapshot = loadFacts({
      label: `failed/${options.scope}/${options.setting}`,
      ...options,
      scan: "failed",
      approval: evidence({
        scope: options.scope,
        scopeId: options.scopeId,
        setting: options.setting,
        itemId: options.itemId,
        approvedVersion: "v1",
      }),
    });
    expect(snapshot.facts, "paused", true, snapshot.label);
  }
});
