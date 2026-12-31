import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const scopeId = "belt:synthetic-choice";
const firstItem = "skill:synthetic-first";
const secondItem = "skill:synthetic-second";
const firstVersion = "version:first";
const secondVersion = "version:second";
const convergedVersion = "version:converged";

function evidence(observedVersions, overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting: "never-ask",
    operations: ["download", "load"],
    observedVersions,
    ...overrides,
  };
}

function facts(itemId, currentVersion, approval, overrides = {}) {
  return {
    operation: "load",
    scope: "belt",
    scopeId,
    setting: "never-ask",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: approval,
    ...overrides,
  };
}

function summary(result) {
  return {
    outcome: result.outcome,
    reason: result.reason,
    requiresHumanApproval: result.requiresHumanApproval,
  };
}

test("broad approval decisions stay tied to item IDs as versions trade and converge", () => {
  const distinctEvidence = evidence([
    { itemId: firstItem, version: firstVersion },
    { itemId: secondItem, version: secondVersion },
  ]);

  const unchangedFirst = decideApproval(
    facts(firstItem, firstVersion, distinctEvidence),
  );
  const unchangedSecond = decideApproval(
    facts(secondItem, secondVersion, distinctEvidence),
  );
  assert.deepEqual(summary(unchangedFirst), {
    outcome: "allowed",
    reason: "The exact approved version matches.",
    requiresHumanApproval: false,
  });
  assert.deepEqual(summary(unchangedSecond), summary(unchangedFirst));

  const swappedFirst = decideApproval(
    facts(firstItem, secondVersion, distinctEvidence),
  );
  const swappedSecond = decideApproval(
    facts(secondItem, firstVersion, distinctEvidence),
  );
  const swappedExpected = {
    outcome: "soft-warning",
    reason:
      "The approved item changed; updates remain covered with a soft warning.",
    requiresHumanApproval: false,
  };
  assert.deepEqual(summary(swappedFirst), swappedExpected);
  assert.deepEqual(summary(swappedSecond), swappedExpected);
  assert.notDeepEqual(summary(swappedFirst), summary(unchangedFirst));
  assert.notDeepEqual(summary(swappedSecond), summary(unchangedSecond));

  const convergedEvidence = evidence([
    { itemId: firstItem, version: convergedVersion },
    { itemId: secondItem, version: convergedVersion },
  ]);
  const convergedFirst = decideApproval(
    facts(firstItem, convergedVersion, convergedEvidence),
  );
  const convergedSecond = decideApproval(
    facts(secondItem, convergedVersion, convergedEvidence),
  );
  assert.deepEqual(summary(convergedFirst), summary(unchangedFirst));
  assert.deepEqual(summary(convergedSecond), summary(unchangedSecond));

  const siblingOnlyEvidence = evidence([
    { itemId: secondItem, version: secondVersion },
  ]);
  assert.deepEqual(
    summary(
      decideApproval(facts(firstItem, secondVersion, siblingOnlyEvidence)),
    ),
    {
      outcome: "unverified",
      reason: "The current or approved version is missing or blank.",
      requiresHumanApproval: true,
    },
    "a sibling version cannot supply missing evidence for the requested item",
  );
});

test("operation changes and one-time approval remain explicit controls", () => {
  const broadEvidence = evidence([
    { itemId: firstItem, version: firstVersion },
  ]);
  assert.deepEqual(
    summary(
      decideApproval(
        facts(firstItem, firstVersion, broadEvidence, {
          operation: "unload",
        }),
      ),
    ),
    {
      outcome: "approval-required",
      reason: "No valid approval evidence matches this operation and scope.",
      requiresHumanApproval: true,
    },
  );

  const oneTimeEvidence = {
    valid: true,
    scope: "belt",
    scopeId,
    setting: "one-time",
    operations: ["load"],
    itemId: firstItem,
    approvedVersion: firstVersion,
  };
  assert.deepEqual(
    summary(
      decideApproval(
        facts(firstItem, secondVersion, oneTimeEvidence, {
          setting: "one-time",
        }),
      ),
    ),
    {
      outcome: "approval-required",
      reason: "This version differs from the exact approved version.",
      requiresHumanApproval: true,
    },
  );
});
