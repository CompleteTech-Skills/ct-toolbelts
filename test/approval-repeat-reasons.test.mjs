import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { summarizeApprovalRepeatReasons } from "../packages/core/src/approval-repeat-reasons.ts";

const VERSION_A = `sha256:${"a".repeat(64)}`;
const VERSION_B = `sha256:${"b".repeat(64)}`;

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function attempt(operation, options = {}) {
  const scope = options.scope ?? "provider";
  const scopeId = options.scopeId ?? "server-a";
  const itemId = options.itemId ?? "run";
  const version = options.version ?? VERSION_A;
  const setting = options.setting ?? "one-time";
  const evidence =
    options.evidence === "missing"
      ? undefined
      : options.evidence === "stale"
        ? {
            valid: true,
            scope,
            scopeId,
            setting,
            operations: [operation],
            itemId,
            approvedVersion: VERSION_B,
          }
        : {
            valid: true,
            scope,
            scopeId,
            setting,
            operations: [operation],
            itemId,
            approvedVersion: version,
          };
  const facts = deepFreeze({
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan: options.scan ?? "passed",
    evidence,
  });
  return deepFreeze({
    kind: options.kind ?? "tool",
    itemId,
    version,
    facts,
    decision: decideApproval(facts),
  });
}

function findGroup(groups, options = {}) {
  return groups.find(
    (group) =>
      group.operation === (options.operation ?? "load") &&
      group.scopeId === (options.scopeId ?? "server-a") &&
      group.itemId === (options.itemId ?? "run") &&
      group.version === (options.version ?? VERSION_A),
  );
}

test("same outcomes retain distinct explanations and original positions", () => {
  const lists = deepFreeze({
    download: [],
    load: [
      attempt("load", { evidence: "missing" }),
      attempt("load", { evidence: "stale" }),
      attempt("load", { evidence: "missing" }),
    ],
  });
  const group = findGroup(summarizeApprovalRepeatReasons(lists));

  assert.deepEqual(group.outcomeCounts, [
    { outcome: "approval-required", attempts: 3 },
  ]);
  assert.equal(group.reasons.length, 2);
  assert.deepEqual(
    group.reasons.map(({ reason, attempts }) => ({
      reason,
      positions: attempts.map(({ position }) => position),
    })),
    [
      {
        reason: "No valid approval evidence matches this operation and scope.",
        positions: [0, 2],
      },
      {
        reason: "This version differs from the exact approved version.",
        positions: [1],
      },
    ],
  );
  assert.equal(group.reasons[0].requiresHumanApproval, true);
  assert.equal(Object.isFrozen(group.reasons[0].attempts), true);
});

test("repeated version changes stay in separate exact-version groups", () => {
  const groups = summarizeApprovalRepeatReasons({
    download: [],
    load: [
      attempt("load"),
      attempt("load"),
      attempt("load", { version: VERSION_B, evidence: "stale" }),
      attempt("load", { version: VERSION_B, evidence: "stale" }),
    ],
  });
  assert.equal(groups.length, 2);
  assert.deepEqual(
    groups.map((group) => [group.version, group.reasons[0].attempts.length]),
    [
      [VERSION_A, 2],
      [VERSION_B, 2],
    ],
  );
});

test("operation and server scope distinguish mixed operations and same named tools", () => {
  const groups = summarizeApprovalRepeatReasons({
    download: [
      attempt("download"),
      attempt("download", { scopeId: "server-b" }),
    ],
    load: [attempt("load"), attempt("load", { scopeId: "server-b" })],
  });
  assert.equal(groups.length, 4);
  assert.deepEqual(
    groups.map(({ operation, scopeId, itemId }) => [
      operation,
      scopeId,
      itemId,
    ]),
    [
      ["download", "server-a", "run"],
      ["download", "server-b", "run"],
      ["load", "server-a", "run"],
      ["load", "server-b", "run"],
    ],
  );
});

test("failed evidence is re-evaluated as paused and keeps its review requirement", () => {
  const failed = attempt("load", { scan: "failed" });
  const groups = summarizeApprovalRepeatReasons({
    download: [],
    load: [failed, failed],
  });
  const group = findGroup(groups);

  assert.deepEqual(group.outcomeCounts, [{ outcome: "paused", attempts: 2 }]);
  assert.equal(group.reasons.length, 1);
  assert.equal(
    group.reasons[0].reason,
    "The security scan failed; the item is paused.",
  );
  assert.equal(group.reasons[0].requiresHumanApproval, true);
  assert.deepEqual(
    group.reasons[0].attempts.map(({ position, decision }) => ({
      position,
      decision,
    })),
    [
      { position: 0, decision: decideApproval(failed.facts) },
      { position: 1, decision: decideApproval(failed.facts) },
    ],
  );
});
