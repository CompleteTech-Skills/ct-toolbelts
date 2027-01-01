import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalConflictBetweenOperations } from "../packages/core/src/approval-conflict-between-operations.ts";

const ITEM = "github.com/example-org/skills/example";
const CURRENT = "a".repeat(40);
const PREVIOUS = "b".repeat(40);
const OPS = ["search", "download", "load"];
const EXPECTED = { search: "allowed", download: "allowed", load: "allowed" };

function facts(
  operation,
  version = CURRENT,
  setting = "one-time-plus-updates",
) {
  return operation === "search"
    ? { operation, scope: "belt", scopeId: "belt:example", setting }
    : {
        operation,
        scope: "belt",
        scopeId: "belt:example",
        setting,
        itemId: ITEM,
        currentVersion: version,
        isNewItem: false,
        scan: "passed",
      };
}

function record(operations, overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time-plus-updates",
    operations,
    itemId: ITEM,
    approvedVersion: CURRENT,
    ...overrides,
  };
}

function review(records, options = {}) {
  return reviewApprovalConflictBetweenOperations({
    itemId: ITEM,
    steps: OPS.map((operation) => ({
      operation,
      facts: facts(operation, options.version, options.setting),
    })),
    records,
    patterns: [{ label: "all-allowed", outcomes: EXPECTED }],
  });
}

test("finds the minimal three-operation conflict when every pair has a witness", () => {
  const report = review([
    record(["search", "download"]),
    record(["search", "load"]),
    record(["download", "load"]),
  ]);
  const pattern = report.patterns[0];
  assert.deepEqual(pattern.operationMatchingPositions, {
    search: [0, 1],
    download: [0, 2],
    load: [1, 2],
  });
  assert.equal(pattern.coverage.hasFullMatch, false);
  assert.deepEqual(pattern.minimalEmptyIntersections, [
    {
      operations: OPS,
      kind: "cross-operation-conflict",
      matchingRecordPositions: [],
    },
  ]);
  assert.deepEqual(pattern.missingMatchOperations, []);
  assert.equal(report.grantsPermission, false);
  assert.equal(report.combinesRecords, false);
  assert.equal(
    Object.isFrozen(pattern.minimalEmptyIntersections[0].operations),
    true,
  );
});

test("a single shared record witness means there is no conflict set", () => {
  const report = review([
    record(OPS),
    record(["search", "download"]),
    record(["load"]),
  ]);
  assert.deepEqual(report.patterns[0].coverage.matchingRecordPositions, [0]);
  assert.deepEqual(report.patterns[0].minimalEmptyIntersections, []);
});

test("reordered evidence keeps original positions in minimal conflicts", () => {
  const pairs = [
    record(["search", "download"]),
    record(["search", "load"]),
    record(["download", "load"]),
  ];
  const before = review(pairs).patterns[0];
  const after = review([pairs[2], pairs[0], pairs[1]]).patterns[0];
  assert.deepEqual(before.minimalEmptyIntersections[0].operations, OPS);
  assert.deepEqual(after.minimalEmptyIntersections[0].operations, OPS);
  assert.deepEqual(after.operationMatchingPositions, {
    search: [1, 2],
    download: [0, 1],
    load: [0, 2],
  });
  assert.deepEqual(
    after.coverage.perOperation.map((entry) => entry.matchingPositions),
    [
      [1, 2],
      [0, 1],
      [0, 2],
    ],
  );
});

test("reports a missing single-operation match apart from cross-operation conflicts", () => {
  const report = review([record(["search"]), record(["download"])]);
  const pattern = report.patterns[0];
  assert.deepEqual(pattern.missingMatchOperations, ["load"]);
  assert.deepEqual(
    pattern.minimalEmptyIntersections.map((entry) => ({
      operations: entry.operations,
      kind: entry.kind,
    })),
    [
      { operations: ["load"], kind: "missing-operation-match" },
      { operations: ["search", "download"], kind: "cross-operation-conflict" },
    ],
  );
});

test("keeps two versions of one item at distinct matching positions and reuses pure decisions", () => {
  const records = [
    record(["search", "download", "load"], {
      setting: "one-time",
      approvedVersion: PREVIOUS,
    }),
    record(["search", "download", "load"], {
      setting: "one-time",
      approvedVersion: CURRENT,
    }),
  ];
  const report = review(records, { setting: "one-time", version: CURRENT });
  const pattern = report.patterns[0];
  assert.deepEqual(pattern.operationMatchingPositions, {
    search: [0, 1],
    download: [1],
    load: [1],
  });
  assert.deepEqual(pattern.coverage.matchingRecordPositions, [1]);
  for (const step of report.steps) {
    for (let position = 0; position < records.length; position += 1) {
      const operationFacts = facts(step.operation, CURRENT, "one-time");
      assert.deepEqual(
        step.review.evaluations[position].decision,
        decideApproval({ ...operationFacts, evidence: records[position] }),
      );
    }
  }
});

test("keeps missing and mismatched operation facts visibly unresolved", () => {
  const report = reviewApprovalConflictBetweenOperations({
    itemId: ITEM,
    steps: [
      { operation: "search", facts: facts("search") },
      { operation: "download" },
      { operation: "load", facts: facts("download") },
    ],
    records: [record(OPS)],
    patterns: [
      {
        outcomes: {
          search: "allowed",
          download: "unverified",
          load: "unverified",
        },
      },
    ],
  });
  assert.deepEqual(
    report.steps.map((step) => step.identityStatus),
    ["matched", "unverified", "unverified"],
  );
  assert.deepEqual(report.steps[1].unresolvedPositions, [0]);
  assert.deepEqual(report.steps[2].unresolvedPositions, [0]);
  assert.deepEqual(report.patterns[0].operationMatchingPositions, {
    search: [0],
    download: [0],
    load: [0],
  });
  assert.equal(report.patterns[0].coverage.hasUnresolvedOutcome, true);
});
