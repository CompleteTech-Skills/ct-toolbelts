import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const targetItem = "skill:synthetic-member";
const otherItem = "skill:synthetic-other";
const newItem = "skill:synthetic-new";

const approvedVersion = "v1";
const updatedVersion = "v2";
const otherVersion = "o1";

const scopes = Object.freeze([
  Object.freeze({ scope: "belt", scopeId: "belt:synthetic" }),
  Object.freeze({ scope: "provider", scopeId: "provider:synthetic" }),
  Object.freeze({ scope: "source", scopeId: "source:synthetic" }),
  Object.freeze({ scope: "organization", scopeId: "org:synthetic" }),
]);

const operations = Object.freeze(["search", "download", "load", "unload"]);
const versionedOperations = Object.freeze(["download", "load"]);

function missingOperationFor(operation) {
  // Under never-ask, load implies download, so exclude both load and download
  // when testing missing download coverage.
  if (operation === "download") return ["search", "unload"];
  if (operation === "load") return ["search", "download", "unload"];
  if (operation === "search") return ["download", "load", "unload"];
  return ["search", "download", "load"];
}

function makeEvidence(scope, ops, representation, historyMode) {
  const otherEntry = { itemId: otherItem, version: otherVersion };
  const targetEntry = { itemId: targetItem, version: approvedVersion };

  const base = {
    valid: true,
    scope: scope.scope,
    scopeId: scope.scopeId,
    setting: "never-ask",
    operations: [...ops],
  };

  if (representation === "exact-field") {
    return {
      ...base,
      itemId: targetItem,
      approvedVersion,
      ...(historyMode === "with-other"
        ? { observedVersions: [otherEntry] }
        : {}),
    };
  }

  if (representation === "observed-only") {
    return {
      ...base,
      observedVersions:
        historyMode === "with-other"
          ? [otherEntry, targetEntry]
          : [targetEntry],
    };
  }

  // representation === "both-agree"
  return {
    ...base,
    itemId: targetItem,
    approvedVersion,
    observedVersions:
      historyMode === "with-other" ? [otherEntry, targetEntry] : [targetEntry],
  };
}

function makeFacts(
  scope,
  operation,
  evidence,
  {
    itemId = targetItem,
    currentVersion = approvedVersion,
    isNewItem = false,
    scan = "passed",
  } = {},
) {
  if (operation === "search") {
    return {
      operation,
      scope: scope.scope,
      scopeId: scope.scopeId,
      setting: "never-ask",
      evidence,
    };
  }
  return {
    operation,
    scope: scope.scope,
    scopeId: scope.scopeId,
    setting: "never-ask",
    itemId,
    currentVersion,
    isNewItem,
    scan,
    evidence,
  };
}

function decideWithoutMutation(facts, context) {
  const beforeEvidence = structuredClone(facts.evidence);
  const decision = decideApproval(facts);
  assert.deepStrictEqual(
    facts.evidence,
    beforeEvidence,
    `${context}: evidence must not be mutated`,
  );
  return decision;
}

const representations = Object.freeze([
  "exact-field",
  "observed-only",
  "both-agree",
]);
const historyModes = Object.freeze(["target-only", "with-other"]);

test("matching broad approval agrees across exact, observed, and combined representations", async (t) => {
  for (const scope of scopes) {
    await t.test(scope.scope, () => {
      for (const operation of operations) {
        for (const historyMode of historyModes) {
          const unchangedDecisions = [];
          const updatedDecisions = [];

          for (const representation of representations) {
            const evidence = makeEvidence(
              scope,
              [operation],
              representation,
              historyMode,
            );
            const label = `${scope.scope}/${operation}/${historyMode}/${representation}`;

            const unchanged = decideWithoutMutation(
              makeFacts(scope, operation, evidence, {
                itemId: targetItem,
                currentVersion: approvedVersion,
                isNewItem: false,
                scan: "passed",
              }),
              `${label}/unchanged`,
            );
            assert.equal(unchanged.outcome, "allowed", `${label}/unchanged`);
            assert.equal(
              unchanged.requiresHumanApproval,
              false,
              `${label}/unchanged`,
            );
            unchangedDecisions.push(unchanged);

            const updated = decideWithoutMutation(
              makeFacts(scope, operation, evidence, {
                itemId: targetItem,
                currentVersion: updatedVersion,
                isNewItem: false,
                scan: "passed",
              }),
              `${label}/updated`,
            );
            if (versionedOperations.includes(operation)) {
              assert.equal(updated.outcome, "soft-warning", `${label}/updated`);
            } else {
              assert.equal(updated.outcome, "allowed", `${label}/updated`);
            }
            assert.equal(
              updated.requiresHumanApproval,
              false,
              `${label}/updated`,
            );
            updatedDecisions.push(updated);
          }

          assert.deepStrictEqual(
            unchangedDecisions[1],
            unchangedDecisions[0],
            `${scope.scope}/${operation}/${historyMode}: observed-only matches exact-field (unchanged)`,
          );
          assert.deepStrictEqual(
            unchangedDecisions[2],
            unchangedDecisions[0],
            `${scope.scope}/${operation}/${historyMode}: both-agree matches exact-field (unchanged)`,
          );
          assert.deepStrictEqual(
            updatedDecisions[1],
            updatedDecisions[0],
            `${scope.scope}/${operation}/${historyMode}: observed-only matches exact-field (updated)`,
          );
          assert.deepStrictEqual(
            updatedDecisions[2],
            updatedDecisions[0],
            `${scope.scope}/${operation}/${historyMode}: both-agree matches exact-field (updated)`,
          );
        }
      }
    });
  }
});

test("genuinely new member stays allowed across all representations and history modes", async (t) => {
  for (const scope of scopes) {
    await t.test(scope.scope, () => {
      for (const operation of operations) {
        for (const historyMode of historyModes) {
          const results = [];
          for (const representation of representations) {
            const evidence = makeEvidence(
              scope,
              [operation],
              representation,
              historyMode,
            );
            const label = `${scope.scope}/${operation}/${historyMode}/${representation}/new`;
            const decision = decideWithoutMutation(
              makeFacts(scope, operation, evidence, {
                itemId: newItem,
                currentVersion: "n1",
                isNewItem: true,
                scan: "passed",
              }),
              label,
            );
            assert.equal(decision.outcome, "allowed", label);
            assert.equal(decision.requiresHumanApproval, false, label);
            results.push(decision);
          }
          assert.deepStrictEqual(results[1], results[0]);
          assert.deepStrictEqual(results[2], results[0]);
        }
      }
    });
  }
});

test("missing operation coverage requires approval for every representation", async (t) => {
  for (const scope of scopes) {
    await t.test(scope.scope, () => {
      for (const operation of operations) {
        const coveredOps = missingOperationFor(operation);
        for (const historyMode of historyModes) {
          const results = [];
          for (const representation of representations) {
            const evidence = makeEvidence(
              scope,
              coveredOps,
              representation,
              historyMode,
            );
            const label = `${scope.scope}/${operation}/${historyMode}/${representation}/missing-op`;
            const decision = decideWithoutMutation(
              makeFacts(scope, operation, evidence, {
                itemId: targetItem,
                currentVersion: approvedVersion,
                isNewItem: false,
                scan: "passed",
              }),
              label,
            );
            assert.equal(decision.outcome, "approval-required", label);
            assert.equal(decision.requiresHumanApproval, true, label);
            results.push(decision);
          }
          assert.deepStrictEqual(results[1], results[0]);
          assert.deepStrictEqual(results[2], results[0]);
        }
      }
    });
  }
});

test("ambiguous duplicate observations return unverified across versioned operations", async (t) => {
  for (const scope of scopes) {
    await t.test(scope.scope, () => {
      for (const operation of versionedOperations) {
        for (const withExact of [false, true]) {
          for (const duplicateVersion of [approvedVersion, "v1-dup"]) {
            const evidence = {
              valid: true,
              scope: scope.scope,
              scopeId: scope.scopeId,
              setting: "never-ask",
              operations: [operation],
              ...(withExact ? { itemId: targetItem, approvedVersion } : {}),
              observedVersions: [
                { itemId: otherItem, version: otherVersion },
                { itemId: targetItem, version: approvedVersion },
                { itemId: targetItem, version: duplicateVersion },
              ],
            };
            const label = `${scope.scope}/${operation}/exact=${withExact}/dup=${duplicateVersion}`;
            const decision = decideWithoutMutation(
              makeFacts(scope, operation, evidence, {
                itemId: targetItem,
                currentVersion: approvedVersion,
                isNewItem: false,
                scan: "passed",
              }),
              label,
            );
            assert.equal(decision.outcome, "unverified", label);
            assert.equal(decision.requiresHumanApproval, true, label);
          }
        }
      }
    });
  }
});

test("failed status pauses versioned operations regardless of representation or history", async (t) => {
  for (const scope of scopes) {
    await t.test(scope.scope, () => {
      for (const operation of versionedOperations) {
        for (const historyMode of historyModes) {
          for (const isNewItem of [false, true]) {
            const results = [];
            for (const representation of representations) {
              const evidence = makeEvidence(
                scope,
                [operation],
                representation,
                historyMode,
              );
              const label = `${scope.scope}/${operation}/${historyMode}/new=${isNewItem}/${representation}/failed`;
              const decision = decideWithoutMutation(
                makeFacts(scope, operation, evidence, {
                  itemId: isNewItem ? newItem : targetItem,
                  currentVersion: isNewItem ? "n1" : approvedVersion,
                  isNewItem,
                  scan: "failed",
                }),
                label,
              );
              assert.equal(decision.outcome, "paused", label);
              assert.equal(decision.requiresHumanApproval, true, label);
              results.push(decision);
            }
            assert.deepStrictEqual(results[1], results[0]);
            assert.deepStrictEqual(results[2], results[0]);
          }
        }
      }
    });
  }
});

test("reusing a single evidence object across sequential calls leaves it unchanged", () => {
  const scope = scopes[0];
  const evidence = makeEvidence(scope, ["load"], "both-agree", "with-other");
  const snapshot = structuredClone(evidence);

  assert.equal(
    decideApproval(
      makeFacts(scope, "load", evidence, {
        itemId: targetItem,
        currentVersion: approvedVersion,
        isNewItem: false,
        scan: "passed",
      }),
    ).outcome,
    "allowed",
  );
  assert.equal(
    decideApproval(
      makeFacts(scope, "load", evidence, {
        itemId: targetItem,
        currentVersion: updatedVersion,
        isNewItem: false,
        scan: "passed",
      }),
    ).outcome,
    "soft-warning",
  );
  assert.equal(
    decideApproval(
      makeFacts(scope, "load", evidence, {
        itemId: newItem,
        currentVersion: "n1",
        isNewItem: true,
        scan: "passed",
      }),
    ).outcome,
    "allowed",
  );
  assert.equal(
    decideApproval(
      makeFacts(scope, "load", evidence, {
        itemId: targetItem,
        currentVersion: approvedVersion,
        isNewItem: false,
        scan: "failed",
      }),
    ).outcome,
    "paused",
  );
  assert.equal(
    decideApproval(
      makeFacts(scope, "unload", evidence, {
        itemId: targetItem,
        currentVersion: approvedVersion,
        isNewItem: false,
        scan: "passed",
      }),
    ).outcome,
    "approval-required",
  );

  assert.deepStrictEqual(evidence, snapshot);
});
