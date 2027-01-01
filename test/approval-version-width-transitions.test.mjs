import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const PREFIX = "0123456789abcdef0123456789abcdef01234567";
const SHORT = PREFIX;
const LONG = `${PREFIX}${"a".repeat(24)}`;
const ITEM_ID = "github.com/example/skills/width-check";
const SIBLING_ID = `${ITEM_ID}-sibling`;
const SCOPE_ID = "belt:width-check";
const VERSIONED_OPERATIONS = Object.freeze(["download", "load"]);

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function explicitEvidence(setting, operation, pin) {
  return freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    itemId: ITEM_ID,
    approvedVersion: pin,
  });
}

function scopeEvidence() {
  return freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    // A load grant also covers download under the documented rule.
    operations: ["load", "unload"],
    observedVersions: [
      { itemId: ITEM_ID, version: SHORT },
      { itemId: SIBLING_ID, version: SHORT },
    ],
  });
}

function facts(operation, setting, evidence, currentVersion, overrides = {}) {
  return freeze({
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    itemId: ITEM_ID,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence,
    ...overrides,
  });
}

function expectDecision(input, outcome) {
  const result = decideApproval(input);
  assert.equal(result.outcome, outcome);
  assert.equal(
    result.requiresHumanApproval,
    outcome === "approval-required" ||
      outcome === "paused" ||
      outcome === "unverified",
  );
  assert.equal(Object.isFrozen(result), true);
}

test("explicit pins distinguish both commit widths and return to the original pin across operations", () => {
  assert.equal(SHORT.length, 40);
  assert.equal(LONG.length, 64);
  assert.equal(LONG.slice(0, 40), SHORT);

  for (const operation of VERSIONED_OPERATIONS) {
    for (const setting of ["one-time", "one-time-plus-updates"]) {
      for (const [original, changed] of [
        [SHORT, LONG],
        [LONG, SHORT],
      ]) {
        const evidence = explicitEvidence(setting, operation, original);
        const changedOutcome =
          setting === "one-time" ? "approval-required" : "soft-warning";

        expectDecision(
          facts(operation, setting, evidence, original),
          "allowed",
        );
        expectDecision(
          facts(operation, setting, evidence, changed),
          changedOutcome,
        );
        expectDecision(
          facts(operation, setting, evidence, original),
          "allowed",
        );
      }

      const otherOperation = operation === "download" ? "load" : "download";
      expectDecision(
        facts(
          otherOperation,
          setting,
          explicitEvidence(setting, operation, SHORT),
          SHORT,
        ),
        "approval-required",
      );
    }
  }
});

test("scope history tracks the exact item through widths and applies load coverage to download", () => {
  const evidence = scopeEvidence();
  for (const operation of VERSIONED_OPERATIONS) {
    expectDecision(facts(operation, "never-ask", evidence, SHORT), "allowed");
    expectDecision(
      facts(operation, "never-ask", evidence, LONG),
      "soft-warning",
    );
    expectDecision(facts(operation, "never-ask", evidence, SHORT), "allowed");
  }
});

test("missing, ambiguous, and paused evidence never grants permission", () => {
  const ambiguous = freeze({
    ...scopeEvidence(),
    observedVersions: [
      { itemId: ITEM_ID, version: SHORT },
      { itemId: ITEM_ID, version: LONG },
      { itemId: SIBLING_ID, version: SHORT },
    ],
  });

  for (const operation of VERSIONED_OPERATIONS) {
    expectDecision(
      facts(operation, "one-time", undefined, SHORT, { evidence: undefined }),
      "approval-required",
    );
    expectDecision(
      facts(operation, "never-ask", ambiguous, SHORT),
      "unverified",
    );
    expectDecision(
      facts(operation, "never-ask", scopeEvidence(), LONG, { scan: "failed" }),
      "paused",
    );
  }
});
