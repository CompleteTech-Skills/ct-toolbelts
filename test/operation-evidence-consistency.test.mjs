import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const SCOPES = ["skill", "belt", "provider", "source", "organization"];
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["search", "download", "load", "unload"];

const REASONS = Object.freeze({
  noEvidence: "No valid approval evidence matches this operation and scope.",
  paused: "The security scan failed; the item is paused.",
  skillNeverAsk:
    "Never ask is not an available setting for an individual skill.",
  exactVersion: "The exact approved version matches.",
  newItemNeverAsk: "The matching scope approval covers this new item.",
  allowedOperation: (operation) =>
    `The approval covers this ${operation} operation.`,
});

function scopeIdFor(scope) {
  return scope === "skill" ? "skill:writer" : `${scope}:alpha`;
}

function makeSparse(length, entries) {
  const list = new Array(length);
  for (const [index, value] of entries) {
    list[index] = value;
  }
  return list;
}

function makeFacts(scope, setting, operation, overrides = {}) {
  const scopeId = scopeIdFor(scope);
  return Object.freeze({
    operation,
    scope,
    scopeId,
    setting,
    itemId: "skill:writer",
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeEvidence(scope, setting, operations, overrides = {}) {
  const scopeId = scopeIdFor(scope);
  return Object.freeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    itemId: setting === "never-ask" ? undefined : "skill:writer",
    approvedVersion: setting === "never-ask" ? undefined : "v1",
    observedVersions:
      setting === "never-ask"
        ? Object.freeze([
            Object.freeze({ itemId: "skill:writer", version: "v1" }),
          ])
        : undefined,
    ...overrides,
  });
}

function expectedAllowedReason(operation) {
  if (operation === "search" || operation === "unload") {
    return REASONS.allowedOperation(operation);
  }
  return REASONS.exactVersion;
}

function operationCasesFor(operation) {
  const other = OPERATIONS.find((item) => item !== operation);
  return [
    {
      name: "leading hole",
      operations: makeSparse(2, [[1, operation]]),
      allowed: false,
    },
    {
      name: "middle hole",
      operations: makeSparse(3, [
        [0, other],
        [2, operation],
      ]),
      allowed: false,
    },
    {
      name: "trailing hole",
      operations: makeSparse(2, [[0, operation]]),
      allowed: false,
    },
    {
      name: "allocated sparse tail",
      operations: makeSparse(4, [
        [0, operation],
        [1, other],
      ]),
      allowed: false,
    },
    {
      name: "explicit undefined element",
      operations: [undefined, operation],
      allowed: false,
    },
    {
      name: "unsupported element alongside valid operation",
      operations: [operation, "unsupported"],
      allowed: false,
    },
    {
      name: "empty list",
      operations: [],
      allowed: false,
    },
    {
      name: "absent evidence",
      absent: true,
      allowed: false,
    },
    {
      name: "multi-operation list with target",
      operations: Object.freeze([other, operation]),
      allowed: true,
    },
    {
      name: "full supported operations list",
      operations: Object.freeze([...OPERATIONS]),
      allowed: true,
    },
    {
      name: "multi-operation list without target",
      operations: Object.freeze(
        OPERATIONS.filter((item) => item !== operation),
      ),
      allowed: false,
    },
  ];
}

test("operations list validation is consistent across every scope, setting, and operation", async (t) => {
  for (const scope of SCOPES) {
    for (const setting of SETTINGS) {
      if (scope === "skill" && setting === "never-ask") continue;
      for (const operation of OPERATIONS) {
        const cases = operationCasesFor(operation);
        await t.test(`${scope} / ${setting} / ${operation}`, async () => {
          for (const row of cases) {
            const evidence = row.absent
              ? undefined
              : makeEvidence(scope, setting, row.operations);
            const facts = makeFacts(scope, setting, operation, { evidence });
            const result = decideApproval(facts);

            const neverAskDownloadFromLoad =
              !row.absent &&
              setting === "never-ask" &&
              operation === "download" &&
              row.name === "multi-operation list without target";

            const shouldAllow = row.allowed || neverAskDownloadFromLoad;
            assert.deepEqual(result, {
              outcome: shouldAllow ? "allowed" : "approval-required",
              reason: shouldAllow
                ? expectedAllowedReason(operation)
                : REASONS.noEvidence,
              requiresHumanApproval: !shouldAllow,
            });
          }
        });
      }
    }
  }
});

test("never-ask download rule preserves valid load-only grants and rejects incomplete lists", async (t) => {
  const table = [
    {
      name: "load only",
      operations: Object.freeze(["load"]),
      outcome: "allowed",
      reason: REASONS.newItemNeverAsk,
      requiresHumanApproval: false,
    },
    {
      name: "search and load",
      operations: Object.freeze(["search", "load"]),
      outcome: "allowed",
      reason: REASONS.newItemNeverAsk,
      requiresHumanApproval: false,
    },
    {
      name: "leading hole before load",
      operations: makeSparse(2, [[1, "load"]]),
      outcome: "approval-required",
      reason: REASONS.noEvidence,
      requiresHumanApproval: true,
    },
    {
      name: "middle hole between search and load",
      operations: makeSparse(3, [
        [0, "search"],
        [2, "load"],
      ]),
      outcome: "approval-required",
      reason: REASONS.noEvidence,
      requiresHumanApproval: true,
    },
    {
      name: "trailing hole after load",
      operations: makeSparse(2, [[0, "load"]]),
      outcome: "approval-required",
      reason: REASONS.noEvidence,
      requiresHumanApproval: true,
    },
    {
      name: "absent evidence",
      absent: true,
      outcome: "approval-required",
      reason: REASONS.noEvidence,
      requiresHumanApproval: true,
    },
  ];

  for (const scope of ["belt", "provider", "source", "organization"]) {
    await t.test(scope, async () => {
      for (const row of table) {
        const evidence = row.absent
          ? undefined
          : makeEvidence(scope, "never-ask", row.operations, {
              observedVersions: undefined,
            });
        const facts = makeFacts(scope, "never-ask", "download", {
          isNewItem: true,
          scan: "missing",
          evidence,
        });
        assert.deepEqual(decideApproval(facts), {
          outcome: row.outcome,
          reason: row.reason,
          requiresHumanApproval: row.requiresHumanApproval,
        });
      }
    });
  }
});

test("failed scans keep precedence over sparse operations and absent evidence", () => {
  const invalidEntries = [
    { name: "absent evidence", evidence: undefined },
    { name: "leading hole", operations: makeSparse(2, [[1, "load"]]) },
    {
      name: "middle hole",
      operations: makeSparse(3, [
        [0, "download"],
        [2, "load"],
      ]),
    },
    { name: "trailing hole", operations: makeSparse(2, [[0, "download"]]) },
  ];

  for (const scope of SCOPES) {
    for (const setting of SETTINGS) {
      for (const operation of ["download", "load"]) {
        for (const entry of invalidEntries) {
          const evidence =
            "evidence" in entry
              ? entry.evidence
              : makeEvidence(scope, setting, entry.operations);
          const facts = makeFacts(scope, setting, operation, {
            scan: "failed",
            evidence,
          });
          assert.deepEqual(
            decideApproval(facts),
            {
              outcome: "paused",
              reason: REASONS.paused,
              requiresHumanApproval: true,
            },
            `${scope}/${setting}/${operation}/${entry.name}`,
          );
        }
      }
    }
  }
});

test("skill never-ask remains unverified with sparse or absent operations evidence", () => {
  for (const operation of OPERATIONS) {
    for (const operations of [
      undefined,
      makeSparse(2, [[1, operation]]),
      Object.freeze([operation]),
    ]) {
      const evidence =
        operations === undefined
          ? undefined
          : makeEvidence("skill", "never-ask", operations);
      const facts = makeFacts("skill", "never-ask", operation, { evidence });
      assert.deepEqual(decideApproval(facts), {
        outcome: "unverified",
        reason: REASONS.skillNeverAsk,
        requiresHumanApproval: true,
      });
    }
  }
});

test("valid frozen inputs remain immutable during evaluation", () => {
  const ops = Object.freeze(["search", "download", "load", "unload"]);
  const observedVersions = Object.freeze([
    Object.freeze({ itemId: "skill:writer", version: "v1" }),
  ]);
  const evidence = Object.freeze({
    valid: true,
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    operations: ops,
    observedVersions,
  });
  const facts = Object.freeze({
    operation: "load",
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    itemId: "skill:writer",
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    evidence,
  });
  const before = structuredClone(facts);

  const result = decideApproval(facts);

  assert.deepEqual(result, {
    outcome: "allowed",
    reason: REASONS.exactVersion,
    requiresHumanApproval: false,
  });
  assert.deepEqual(facts, before);
  assert.equal(Object.isFrozen(facts), true);
  assert.equal(Object.isFrozen(evidence), true);
  assert.equal(Object.isFrozen(ops), true);
  assert.equal(Object.isFrozen(observedVersions), true);
});
