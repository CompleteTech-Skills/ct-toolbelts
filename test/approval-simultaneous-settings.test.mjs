import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const operations = ["download", "load"];
const itemId = "skill:shared-item";
const secondItemId = "skill:new-member";
const v1 = "version-1";
const v2 = "version-2";
const scopes = [
  { scope: "skill", scopeId: itemId, setting: "one-time" },
  { scope: "belt", scopeId: "belt:team", setting: "one-time-plus-updates" },
  { scope: "provider", scopeId: "provider:team", setting: "never-ask" },
  { scope: "source", scopeId: "source:team", setting: "one-time" },
  {
    scope: "organization",
    scopeId: "organization:team",
    setting: "one-time-plus-updates",
  },
];

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function evidenceFor(scope, observedVersion = v1) {
  return freeze({
    valid: true,
    scope: scope.scope,
    scopeId: scope.scopeId,
    setting: scope.setting,
    operations: [...operations],
    ...(scope.setting === "never-ask"
      ? { observedVersions: [{ itemId, version: observedVersion }] }
      : { itemId, approvedVersion: v1 }),
  });
}

function factsFor(scope, operation, overrides = {}) {
  return freeze({
    operation,
    ...scope,
    itemId,
    currentVersion: v1,
    isNewItem: false,
    scan: "passed",
    evidence: evidenceFor(scope),
    ...overrides,
  });
}

function assertDecision(input, outcome, reason, human, label) {
  assert.deepEqual(
    decideApproval(input),
    { outcome, reason, requiresHumanApproval: human },
    label,
  );
}

test("interleaved settings keep scope evidence independent across replay and membership", () => {
  const originals = scopes.flatMap((scope) =>
    operations.map((operation) => factsFor(scope, operation)),
  );

  // Alternate scope and operation order so no scope can rely on prior calls.
  for (const input of [...originals].reverse()) {
    const label = `${input.scope}/${input.operation}: original facts`;
    assertDecision(
      input,
      "allowed",
      "The exact approved version matches.",
      false,
      label,
    );
  }

  const changed = scopes.flatMap((scope) =>
    operations.map((operation) => {
      const observedVersion = scope.scope === "provider" ? v2 : v1;
      return factsFor(scope, operation, {
        currentVersion: v2,
        evidence: evidenceFor(scope, observedVersion),
      });
    }),
  );
  const changedByScope = new Map();
  for (const input of changed.toSpliced(3).concat(changed.slice(3).reverse())) {
    const observedNewVersion = input.scope === "provider";
    const outcome = observedNewVersion
      ? "allowed"
      : input.setting === "one-time"
        ? "approval-required"
        : "soft-warning";
    const reason = observedNewVersion
      ? "The exact approved version matches."
      : input.setting === "one-time"
        ? "This version differs from the exact approved version."
        : "The approved item changed; updates remain covered with a soft warning.";
    assertDecision(
      input,
      outcome,
      reason,
      outcome === "approval-required",
      `${input.scope}/${input.operation}: selectively observed version`,
    );
    changedByScope.set(`${input.scope}/${input.operation}`, input);
  }

  // A second member is covered by scope grants only; item approvals stay bound
  // to their original member, and no prior decision is carried forward.
  for (const scope of scopes) {
    for (const operation of operations) {
      const input = factsFor(scope, operation, {
        ...(scope.scope === "skill" ? { scopeId: secondItemId } : {}),
        itemId: secondItemId,
        currentVersion: v2,
        isNewItem: true,
      });
      const allowedByScope = scope.setting === "never-ask";
      assertDecision(
        input,
        allowedByScope ? "allowed" : "approval-required",
        allowedByScope
          ? "The matching scope approval covers this new item."
          : "No valid approval evidence matches this operation and scope.",
        !allowedByScope,
        `${scope.scope}/${operation}: second member`,
      );
    }
  }

  for (const input of changed) {
    const failed = freeze({ ...input, scan: "failed" });
    assertDecision(
      failed,
      "paused",
      "The security scan failed; the item is paused.",
      true,
      `${input.scope}/${input.operation}: failed scan`,
    );
  }

  // Replaying the exact frozen original objects cannot inherit later facts.
  for (const input of originals) {
    assertDecision(
      input,
      "allowed",
      "The exact approved version matches.",
      false,
      `${input.scope}/${input.operation}: replay original facts`,
    );
  }
  assert.ok(originals.every(Object.isFrozen));
  assert.ok(changed.every(Object.isFrozen));
  assert.equal(changedByScope.size, scopes.length * operations.length);
});
