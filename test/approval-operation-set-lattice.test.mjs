import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const ALL_OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);
const SCOPES = Object.freeze([
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
]);
const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

const ITEM_ID = "github.com/example-org/skills/writer";
const VERSION_V1 = "1111111111111111111111111111111111111111";
const VERSION_V2 = "2222222222222222222222222222222222222222";

const NO_EVIDENCE_REASON =
  "No valid approval evidence matches this operation and scope.";
const UNVERIFIED_SKILL_NEVER_ASK_REASON =
  "Never ask is not an available setting for an individual skill.";
const EXACT_VERSION_REASON = "The exact approved version matches.";
const UPDATED_SOFT_WARNING_REASON =
  "The approved item changed; updates remain covered with a soft warning.";
const UPDATED_ONE_TIME_REASON =
  "This version differs from the exact approved version.";
const NEW_ITEM_SCOPE_REASON =
  "The matching scope approval covers this new item.";
const NEW_ITEM_NEEDS_APPROVAL_REASON =
  "A new item needs approval under this setting.";
const PAUSED_REASON = "The security scan failed; the item is paused.";

const HISTORY_STATES = Object.freeze([
  Object.freeze({
    name: "unchanged",
    isNewItem: false,
    currentVersion: VERSION_V1,
    scan: "passed",
  }),
  Object.freeze({
    name: "updated",
    isNewItem: false,
    currentVersion: VERSION_V2,
    scan: "passed",
  }),
  Object.freeze({
    name: "new",
    isNewItem: true,
    currentVersion: VERSION_V2,
    scan: "passed",
  }),
]);

const APPLICABLE_SCOPE_SETTINGS = Object.freeze([
  Object.freeze({ scope: "skill", setting: "one-time" }),
  Object.freeze({ scope: "skill", setting: "one-time-plus-updates" }),
  ...SCOPES.filter((scope) => scope !== "skill").flatMap((scope) =>
    SETTINGS.map((setting) => Object.freeze({ scope, setting })),
  ),
]);

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function enumerateOperationSubsets() {
  const subsets = [];
  for (let mask = 0; mask < 1 << ALL_OPERATIONS.length; mask += 1) {
    const ops = [];
    for (let bit = 0; bit < ALL_OPERATIONS.length; bit += 1) {
      if ((mask & (1 << bit)) !== 0) ops.push(ALL_OPERATIONS[bit]);
    }
    subsets.push(Object.freeze({ mask, operations: Object.freeze(ops) }));
  }
  return Object.freeze(subsets);
}

function enumerateAdjacentPairs(subsets) {
  const byMask = new Map(subsets.map((subset) => [subset.mask, subset]));
  const pairs = [];
  for (const subset of subsets) {
    for (let bit = 0; bit < ALL_OPERATIONS.length; bit += 1) {
      if ((subset.mask & (1 << bit)) === 0) {
        const nextMask = subset.mask | (1 << bit);
        pairs.push(
          Object.freeze({
            before: subset,
            after: byMask.get(nextMask),
            added: ALL_OPERATIONS[bit],
          }),
        );
      }
    }
  }
  return Object.freeze(pairs);
}

const SUBSETS = enumerateOperationSubsets();
const ADJACENT_PAIRS = enumerateAdjacentPairs(SUBSETS);

function scopeIdFor(scope) {
  return scope === "skill" ? ITEM_ID : `${scope}:example-alpha`;
}

function differentScopeIdFor(scope) {
  return scope === "skill"
    ? "github.com/example-org/skills/other"
    : `${scope}:example-beta`;
}

function makeEvidence(scope, setting, operations, overrides = {}) {
  const base = {
    valid: true,
    scope,
    scopeId: scopeIdFor(scope),
    setting,
    operations: [...operations],
    ...(setting === "never-ask"
      ? {
          observedVersions: [{ itemId: ITEM_ID, version: VERSION_V1 }],
        }
      : {
          itemId: ITEM_ID,
          approvedVersion: VERSION_V1,
        }),
    ...overrides,
  };
  return deepFreeze(base);
}

function makeFacts(
  scope,
  setting,
  operation,
  history,
  evidence,
  overrides = {},
) {
  const base = {
    operation,
    scope,
    scopeId: scopeIdFor(scope),
    setting,
    ...(operation === "search"
      ? {}
      : {
          itemId: ITEM_ID,
          currentVersion: history.currentVersion,
          isNewItem: history.isNewItem,
          scan: history.scan,
        }),
    ...(evidence !== undefined ? { evidence } : {}),
    ...overrides,
  };
  return deepFreeze(base);
}

function expectedDecisionRow(setting, historyName, operation, coveredOps) {
  const isCovered =
    coveredOps.includes(operation) ||
    (setting === "never-ask" &&
      operation === "download" &&
      coveredOps.includes("load"));

  if (!isCovered) {
    return Object.freeze({
      outcome: "approval-required",
      reason: NO_EVIDENCE_REASON,
      requiresHumanApproval: true,
    });
  }

  if (operation === "search" || operation === "unload") {
    return Object.freeze({
      outcome: "allowed",
      reason: `The approval covers this ${operation} operation.`,
      requiresHumanApproval: false,
    });
  }

  if (historyName === "new") {
    if (setting === "never-ask") {
      return Object.freeze({
        outcome: "allowed",
        reason: NEW_ITEM_SCOPE_REASON,
        requiresHumanApproval: false,
      });
    }
    return Object.freeze({
      outcome: "approval-required",
      reason: NEW_ITEM_NEEDS_APPROVAL_REASON,
      requiresHumanApproval: true,
    });
  }

  if (historyName === "unchanged") {
    return Object.freeze({
      outcome: "allowed",
      reason: EXACT_VERSION_REASON,
      requiresHumanApproval: false,
    });
  }

  if (setting === "one-time") {
    return Object.freeze({
      outcome: "approval-required",
      reason: UPDATED_ONE_TIME_REASON,
      requiresHumanApproval: true,
    });
  }

  return Object.freeze({
    outcome: "soft-warning",
    reason: UPDATED_SOFT_WARNING_REASON,
    requiresHumanApproval: false,
  });
}

function expectedChangedOperations(setting, beforeOps, added) {
  if (added === "load" && setting === "never-ask") {
    return beforeOps.includes("download") ? ["load"] : ["download", "load"];
  }
  if (added === "download" && setting === "never-ask") {
    return beforeOps.includes("load") ? [] : ["download"];
  }
  return [added];
}

test("operation subset lattice has 16 subsets and 32 single-operation covering edges", () => {
  assert.equal(SUBSETS.length, 16);
  assert.equal(ADJACENT_PAIRS.length, 32);
  for (const pair of ADJACENT_PAIRS) {
    assert.equal(
      pair.after.operations.length,
      pair.before.operations.length + 1,
    );
    assert.equal(pair.before.operations.includes(pair.added), false);
    assert.equal(pair.after.operations.includes(pair.added), true);
  }
});

test("every adjacent pair matches independent expected rows across all applicable scope/setting pairs and item histories", () => {
  for (const { scope, setting } of APPLICABLE_SCOPE_SETTINGS) {
    for (const history of HISTORY_STATES) {
      for (const pair of ADJACENT_PAIRS) {
        const beforeEvidence = makeEvidence(
          scope,
          setting,
          pair.before.operations,
        );
        const afterEvidence = makeEvidence(
          scope,
          setting,
          pair.after.operations,
        );
        const beforeEvidenceSnapshot = structuredClone(beforeEvidence);
        const afterEvidenceSnapshot = structuredClone(afterEvidence);

        const changedOps = expectedChangedOperations(
          setting,
          pair.before.operations,
          pair.added,
        );

        for (const operation of ALL_OPERATIONS) {
          const label = `${scope}/${setting}/${history.name} [${pair.before.operations.join(",")}]->+[${pair.added}] query=${operation}`;
          const beforeFacts = makeFacts(
            scope,
            setting,
            operation,
            history,
            beforeEvidence,
          );
          const afterFacts = makeFacts(
            scope,
            setting,
            operation,
            history,
            afterEvidence,
          );
          const beforeFactsSnapshot = structuredClone(beforeFacts);
          const afterFactsSnapshot = structuredClone(afterFacts);

          const beforeActual = decideApproval(beforeFacts);
          const afterActual = decideApproval(afterFacts);

          const beforeExpected = expectedDecisionRow(
            setting,
            history.name,
            operation,
            pair.before.operations,
          );
          const afterExpected = expectedDecisionRow(
            setting,
            history.name,
            operation,
            pair.after.operations,
          );

          assert.deepEqual(beforeActual, beforeExpected, `${label} before`);
          assert.deepEqual(afterActual, afterExpected, `${label} after`);
          assert.equal(Object.isFrozen(beforeActual), true, `${label} frozen`);
          assert.equal(Object.isFrozen(afterActual), true, `${label} frozen`);

          if (changedOps.includes(operation)) {
            assert.notDeepEqual(
              afterActual,
              beforeActual,
              `${label} should transition`,
            );
          } else {
            assert.deepEqual(
              afterActual,
              beforeActual,
              `${label} unrelated operation must not change`,
            );
          }

          assert.deepEqual(beforeFacts, beforeFactsSnapshot, `${label} pure`);
          assert.deepEqual(afterFacts, afterFactsSnapshot, `${label} pure`);
        }

        assert.deepEqual(beforeEvidence, beforeEvidenceSnapshot);
        assert.deepEqual(afterEvidence, afterEvidenceSnapshot);
      }
    }
  }
});

test("skill with never-ask stays unverified across every subset and history state", () => {
  const expected = Object.freeze({
    outcome: "unverified",
    reason: UNVERIFIED_SKILL_NEVER_ASK_REASON,
    requiresHumanApproval: true,
  });

  for (const history of HISTORY_STATES) {
    for (const pair of ADJACENT_PAIRS) {
      const beforeEvidence = makeEvidence(
        "skill",
        "never-ask",
        pair.before.operations,
      );
      const afterEvidence = makeEvidence(
        "skill",
        "never-ask",
        pair.after.operations,
      );
      for (const operation of ALL_OPERATIONS) {
        const beforeActual = decideApproval(
          makeFacts("skill", "never-ask", operation, history, beforeEvidence),
        );
        const afterActual = decideApproval(
          makeFacts("skill", "never-ask", operation, history, afterEvidence),
        );
        assert.deepEqual(beforeActual, expected);
        assert.deepEqual(afterActual, expected);
      }
    }
  }
});

test("download before retrieval with missing scan follows the same lattice transitions", () => {
  for (const { scope, setting } of APPLICABLE_SCOPE_SETTINGS) {
    for (const history of HISTORY_STATES) {
      const downloadHistory = deepFreeze({ ...history, scan: "missing" });
      for (const pair of ADJACENT_PAIRS) {
        const beforeEvidence = makeEvidence(
          scope,
          setting,
          pair.before.operations,
        );
        const afterEvidence = makeEvidence(
          scope,
          setting,
          pair.after.operations,
        );
        const label = `${scope}/${setting}/${history.name}/missing-scan [${pair.before.operations.join(",")}]->+[${pair.added}]`;
        const beforeActual = decideApproval(
          makeFacts(
            scope,
            setting,
            "download",
            downloadHistory,
            beforeEvidence,
          ),
        );
        const afterActual = decideApproval(
          makeFacts(scope, setting, "download", downloadHistory, afterEvidence),
        );
        assert.deepEqual(
          beforeActual,
          expectedDecisionRow(
            setting,
            history.name,
            "download",
            pair.before.operations,
          ),
          `${label} before`,
        );
        assert.deepEqual(
          afterActual,
          expectedDecisionRow(
            setting,
            history.name,
            "download",
            pair.after.operations,
          ),
          `${label} after`,
        );
      }
    }
  }
});

test("missing evidence and different scope ID never grant authority across the lattice", () => {
  const denied = Object.freeze({
    outcome: "approval-required",
    reason: NO_EVIDENCE_REASON,
    requiresHumanApproval: true,
  });

  for (const { scope, setting } of APPLICABLE_SCOPE_SETTINGS) {
    for (const history of HISTORY_STATES) {
      for (const operation of ALL_OPERATIONS) {
        const missingEvidenceDecision = decideApproval(
          makeFacts(scope, setting, operation, history, undefined),
        );
        assert.deepEqual(
          missingEvidenceDecision,
          denied,
          `${scope}/${setting}/${history.name}/${operation} missing evidence`,
        );
      }

      for (const pair of ADJACENT_PAIRS) {
        const mismatchedBefore = makeEvidence(
          scope,
          setting,
          pair.before.operations,
          { scopeId: differentScopeIdFor(scope) },
        );
        const mismatchedAfter = makeEvidence(
          scope,
          setting,
          pair.after.operations,
          { scopeId: differentScopeIdFor(scope) },
        );

        for (const operation of ALL_OPERATIONS) {
          const label = `${scope}/${setting}/${history.name}/other-scope [${pair.before.operations.join(",")}]->+[${pair.added}] query=${operation}`;
          const beforeActual = decideApproval(
            makeFacts(scope, setting, operation, history, mismatchedBefore),
          );
          const afterActual = decideApproval(
            makeFacts(scope, setting, operation, history, mismatchedAfter),
          );
          assert.deepEqual(beforeActual, denied, `${label} before`);
          assert.deepEqual(afterActual, denied, `${label} after`);
        }
      }
    }
  }
});

test("incomplete facts and failed scans never become authority when operations are added", () => {
  const fullEvidence = (scope, setting) =>
    makeEvidence(scope, setting, ALL_OPERATIONS);
  const emptyEvidence = (scope, setting) => makeEvidence(scope, setting, []);

  for (const { scope, setting } of APPLICABLE_SCOPE_SETTINGS) {
    const unchanged = HISTORY_STATES[0];
    const incompleteCases = [
      {
        name: "blank-scopeId",
        operation: "load",
        overrides: { scopeId: "   " },
        expected: {
          outcome: "unverified",
          reason: "The scope or item identity is missing or inconsistent.",
          requiresHumanApproval: true,
        },
      },
      {
        name: "missing-load-scan",
        operation: "load",
        overrides: { scan: "missing" },
        expected: {
          outcome: "unverified",
          reason: "Scan evidence is missing, ambiguous, or invalid.",
          requiresHumanApproval: true,
        },
      },
      {
        name: "missing-currentVersion",
        operation: "load",
        overrides: { currentVersion: "  " },
        expected: {
          outcome: "unverified",
          reason: "The current version is missing or blank.",
          requiresHumanApproval: true,
        },
      },
      {
        name: "missing-isNewItem",
        operation: "load",
        overrides: { isNewItem: undefined },
        expected: {
          outcome: "unverified",
          reason: "The item status is missing or invalid.",
          requiresHumanApproval: true,
        },
      },
      {
        name: "failed-scan-download",
        operation: "download",
        overrides: { scan: "failed" },
        expected: {
          outcome: "paused",
          reason: PAUSED_REASON,
          requiresHumanApproval: true,
        },
      },
      {
        name: "failed-scan-load",
        operation: "load",
        overrides: { scan: "failed" },
        expected: {
          outcome: "paused",
          reason: PAUSED_REASON,
          requiresHumanApproval: true,
        },
      },
    ];

    for (const item of incompleteCases) {
      const before = decideApproval(
        makeFacts(
          scope,
          setting,
          item.operation,
          unchanged,
          emptyEvidence(scope, setting),
          item.overrides,
        ),
      );
      const after = decideApproval(
        makeFacts(
          scope,
          setting,
          item.operation,
          unchanged,
          fullEvidence(scope, setting),
          item.overrides,
        ),
      );
      const label = `${scope}/${setting}/${item.name}`;
      if (item.name === "missing-currentVersion") {
        assert.deepEqual(
          before,
          {
            outcome: "approval-required",
            reason: NO_EVIDENCE_REASON,
            requiresHumanApproval: true,
          },
          `${label} before`,
        );
        assert.deepEqual(after, item.expected, `${label} after`);
      } else {
        assert.deepEqual(before, item.expected, `${label} before`);
        assert.deepEqual(after, item.expected, `${label} after`);
      }
      assert.equal(after.requiresHumanApproval, true, `${label} requiresHuman`);
    }
  }
});
