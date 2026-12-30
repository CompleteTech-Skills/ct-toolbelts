import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const SCOPES = Object.freeze(["provider", "source", "organization", "belt"]);
const OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);
const VERSIONED_OPERATIONS = Object.freeze(["download", "load"]);
const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

const SHARED_LABEL = "shared-label";
const SHARED_ITEM = "skill:shared-item";
const INITIAL_VERSION = "1.0.0";
const UPDATED_VERSION = "2.0.0";

function makeEvidence(scope, setting, operations, overrides = {}) {
  return Object.freeze({
    valid: true,
    scope,
    scopeId: SHARED_LABEL,
    setting,
    operations: Object.freeze([...operations]),
    itemId: SHARED_ITEM,
    approvedVersion: INITIAL_VERSION,
    ...overrides,
  });
}

function makeFacts(scope, setting, operation, evidence, overrides = {}) {
  if (operation === "search") {
    return Object.freeze({
      operation,
      scope,
      scopeId: SHARED_LABEL,
      setting,
      itemId: SHARED_ITEM,
      currentVersion: INITIAL_VERSION,
      evidence,
      ...overrides,
    });
  }
  return Object.freeze({
    operation,
    scope,
    scopeId: SHARED_LABEL,
    setting,
    itemId: SHARED_ITEM,
    currentVersion: INITIAL_VERSION,
    isNewItem: false,
    scan: "passed",
    evidence,
    ...overrides,
  });
}

function assertDecision(actual, expectedOutcome, expectedHumanAction, label) {
  assert.equal(actual.outcome, expectedOutcome, `${label}: outcome`);
  assert.equal(
    actual.requiresHumanApproval,
    expectedHumanAction,
    `${label}: requiresHumanApproval`,
  );
}

test("switching scope with a shared label never transfers coverage across operations and settings", () => {
  for (const setting of SETTINGS) {
    for (const operation of OPERATIONS) {
      for (const originalScope of SCOPES) {
        const originalEvidence = makeEvidence(originalScope, setting, [
          operation,
        ]);
        const originalFacts = makeFacts(
          originalScope,
          setting,
          operation,
          originalEvidence,
        );
        const firstOriginal = decideApproval(originalFacts);
        assertDecision(
          firstOriginal,
          "allowed",
          false,
          `${setting}/${operation}/${originalScope} initial`,
        );

        for (const nextScope of SCOPES) {
          if (nextScope === originalScope) continue;

          // Switch scope while retaining the earlier scope's evidence.
          const retainedFacts = makeFacts(
            nextScope,
            setting,
            operation,
            originalEvidence,
          );
          const mismatched = decideApproval(retainedFacts);
          assertDecision(
            mismatched,
            "approval-required",
            true,
            `${setting}/${operation}/${originalScope}->${nextScope} retained`,
          );

          // Supply matching evidence for the new scope.
          const nextEvidence = makeEvidence(nextScope, setting, [operation]);
          const nextFacts = makeFacts(
            nextScope,
            setting,
            operation,
            nextEvidence,
          );
          const matched = decideApproval(nextFacts);
          assertDecision(
            matched,
            "allowed",
            false,
            `${setting}/${operation}/${nextScope} matched`,
          );

          // Repeat both the original and mismatched calls to rule out remembered decisions.
          assert.deepEqual(
            decideApproval(originalFacts),
            firstOriginal,
            `${setting}/${operation}/${originalScope} repeated`,
          );
          assert.deepEqual(
            decideApproval(retainedFacts),
            mismatched,
            `${setting}/${operation}/${originalScope}->${nextScope} repeated mismatch`,
          );
        }
      }
    }
  }
});

test("sequential scope switching across all four scopes requires fresh evidence at each boundary", () => {
  for (const setting of SETTINGS) {
    let retainedEvidence = makeEvidence(SCOPES[0], setting, ["load"]);
    const snapshots = [];

    for (let index = 0; index < SCOPES.length; index += 1) {
      const scope = SCOPES[index];

      if (index > 0) {
        const staleFacts = makeFacts(scope, setting, "load", retainedEvidence);
        const staleDecision = decideApproval(staleFacts);
        assertDecision(
          staleDecision,
          "approval-required",
          true,
          `${setting} stale ${SCOPES[index - 1]}->${scope}`,
        );
        snapshots.push({ facts: staleFacts, expected: staleDecision });
      }

      const freshEvidence = makeEvidence(scope, setting, ["load"]);
      const freshFacts = makeFacts(scope, setting, "load", freshEvidence);
      const freshDecision = decideApproval(freshFacts);
      assertDecision(
        freshDecision,
        "allowed",
        false,
        `${setting} fresh ${scope}`,
      );
      snapshots.push({ facts: freshFacts, expected: freshDecision });

      retainedEvidence = freshEvidence;
    }

    // Wrap back to provider while retaining belt evidence.
    const wrapFacts = makeFacts(SCOPES[0], setting, "load", retainedEvidence);
    const wrapDecision = decideApproval(wrapFacts);
    assertDecision(
      wrapDecision,
      "approval-required",
      true,
      `${setting} stale ${SCOPES[SCOPES.length - 1]}->${SCOPES[0]}`,
    );
    snapshots.push({ facts: wrapFacts, expected: wrapDecision });

    // Re-run every recorded call in order to confirm stateless evaluation.
    for (const { facts, expected } of snapshots) {
      assert.deepEqual(decideApproval(facts), expected);
    }
  }
});

test("new item coverage never transfers when switching scope under any setting", () => {
  for (const setting of SETTINGS) {
    for (const operation of VERSIONED_OPERATIONS) {
      for (const originalScope of SCOPES) {
        const evidenceOverrides =
          setting === "never-ask"
            ? { itemId: undefined, approvedVersion: undefined }
            : {};
        const originalEvidence = makeEvidence(
          originalScope,
          setting,
          [operation],
          evidenceOverrides,
        );
        const originalFacts = makeFacts(
          originalScope,
          setting,
          operation,
          originalEvidence,
          { isNewItem: true },
        );
        const firstOriginal = decideApproval(originalFacts);
        assertDecision(
          firstOriginal,
          "allowed",
          false,
          `${setting}/${operation}/${originalScope} new item initial`,
        );

        for (const nextScope of SCOPES) {
          if (nextScope === originalScope) continue;

          const retainedFacts = makeFacts(
            nextScope,
            setting,
            operation,
            originalEvidence,
            { isNewItem: true },
          );
          const mismatched = decideApproval(retainedFacts);
          assertDecision(
            mismatched,
            "approval-required",
            true,
            `${setting}/${operation}/${originalScope}->${nextScope} new item retained`,
          );

          const nextEvidence = makeEvidence(
            nextScope,
            setting,
            [operation],
            evidenceOverrides,
          );
          const nextFacts = makeFacts(
            nextScope,
            setting,
            operation,
            nextEvidence,
            { isNewItem: true },
          );
          const matched = decideApproval(nextFacts);
          assertDecision(
            matched,
            "allowed",
            false,
            `${setting}/${operation}/${nextScope} new item matched`,
          );

          assert.deepEqual(
            decideApproval(originalFacts),
            firstOriginal,
            `${setting}/${operation}/${originalScope} new item repeated`,
          );
          assert.deepEqual(
            decideApproval(retainedFacts),
            mismatched,
            `${setting}/${operation}/${originalScope}->${nextScope} new item repeated mismatch`,
          );
        }
      }
    }
  }
});

test("changed version decisions and soft warnings never transfer across scopes", () => {
  for (const setting of SETTINGS) {
    const expectedMatchedOutcome =
      setting === "one-time" ? "approval-required" : "soft-warning";
    const expectedMatchedHumanAction = setting === "one-time";

    for (const operation of VERSIONED_OPERATIONS) {
      for (const originalScope of SCOPES) {
        const evidenceOverrides =
          setting === "never-ask"
            ? {
                itemId: undefined,
                approvedVersion: undefined,
                observedVersions: Object.freeze([
                  Object.freeze({
                    itemId: SHARED_ITEM,
                    version: INITIAL_VERSION,
                  }),
                ]),
              }
            : {};
        const originalEvidence = makeEvidence(
          originalScope,
          setting,
          [operation],
          evidenceOverrides,
        );
        const originalFacts = makeFacts(
          originalScope,
          setting,
          operation,
          originalEvidence,
          { currentVersion: UPDATED_VERSION, isNewItem: false },
        );
        const firstOriginal = decideApproval(originalFacts);
        assertDecision(
          firstOriginal,
          expectedMatchedOutcome,
          expectedMatchedHumanAction,
          `${setting}/${operation}/${originalScope} changed version initial`,
        );

        for (const nextScope of SCOPES) {
          if (nextScope === originalScope) continue;

          const retainedFacts = makeFacts(
            nextScope,
            setting,
            operation,
            originalEvidence,
            { currentVersion: UPDATED_VERSION, isNewItem: false },
          );
          const mismatched = decideApproval(retainedFacts);
          assertDecision(
            mismatched,
            "approval-required",
            true,
            `${setting}/${operation}/${originalScope}->${nextScope} changed version retained`,
          );

          const nextEvidence = makeEvidence(
            nextScope,
            setting,
            [operation],
            evidenceOverrides,
          );
          const nextFacts = makeFacts(
            nextScope,
            setting,
            operation,
            nextEvidence,
            { currentVersion: UPDATED_VERSION, isNewItem: false },
          );
          const matched = decideApproval(nextFacts);
          assertDecision(
            matched,
            expectedMatchedOutcome,
            expectedMatchedHumanAction,
            `${setting}/${operation}/${nextScope} changed version matched`,
          );

          assert.deepEqual(
            decideApproval(originalFacts),
            firstOriginal,
            `${setting}/${operation}/${originalScope} changed version repeated`,
          );
          assert.deepEqual(
            decideApproval(retainedFacts),
            mismatched,
            `${setting}/${operation}/${originalScope}->${nextScope} changed version repeated mismatch`,
          );
        }
      }
    }
  }
});
