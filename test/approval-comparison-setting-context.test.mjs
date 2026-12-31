import assert from "node:assert/strict";
import test from "node:test";
import {
  compareApprovalScopes,
  compareApprovalScopesDetailed,
} from "../packages/core/src/approval-scope-disagreement.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const itemId = "skill:writer";
const currentVersion = "v2";

function facts(overrides = {}) {
  return {
    scope: "belt",
    scopeId: "belt-a",
    operation: "load",
    setting: "one-time",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function grant(input, overrides = {}) {
  return {
    valid: true,
    scope: input.scope,
    scopeId: input.scopeId,
    setting: input.setting,
    operations: [input.operation],
    itemId: input.itemId,
    approvedVersion: input.currentVersion,
    ...overrides,
  };
}

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations(values.filter((_, candidate) => candidate !== index)).map(
      (tail) => [value, ...tail],
    ),
  );
}

test("detailed comparison preserves setting and reason for additions and updates", () => {
  const added = facts({ isNewItem: true });
  const addedGranted = facts({
    setting: "never-ask",
    isNewItem: true,
    evidence: grant(facts({ setting: "never-ask", isNewItem: true })),
  });
  const updated = facts({ currentVersion: "v3" });
  const updatedApproved = facts({
    setting: "one-time-plus-updates",
    currentVersion: "v3",
    evidence: grant(
      facts({
        setting: "one-time-plus-updates",
        currentVersion: "v3",
      }),
      { approvedVersion: "v2" },
    ),
  });

  for (const rows of [
    [added, addedGranted],
    [updated, updatedApproved],
  ]) {
    const expected = compareApprovalScopesDetailed(rows);
    assert.equal(expected[0].status, "disagreement");
    for (const ordering of permutations(rows)) {
      const actual = compareApprovalScopesDetailed(ordering);
      assert.deepEqual(actual, expected);
      for (const row of actual[0].records) {
        const source = ordering.find(
          (entry) =>
            entry.setting === row.setting && entry.scopeId === row.scopeId,
        );
        const decision = decideApproval(source);
        assert.equal(row.outcome, decision.outcome);
        assert.equal(row.reason, decision.reason);
      }
    }
  }
});

test("download and load retain their own evidence and report failed scans", () => {
  const download = facts({
    operation: "download",
    setting: "never-ask",
    isNewItem: true,
    evidence: {
      ...grant(
        facts({ operation: "download", setting: "never-ask", isNewItem: true }),
      ),
      operations: ["download"],
    },
  });
  const load = facts({
    operation: "load",
    setting: "one-time",
    isNewItem: true,
    scan: "failed",
    evidence: grant(
      facts({ operation: "load", setting: "one-time", isNewItem: true }),
    ),
  });
  for (const ordering of permutations([download, load])) {
    const result = compareApprovalScopesDetailed(ordering);
    assert.deepEqual(
      result.map((group) => group.operation),
      ["download", "load"],
    );
    for (const group of result) {
      const row = group.records[0];
      const source = ordering.find(
        (entry) => entry.operation === row.operation,
      );
      assert.equal(row.outcome, decideApproval(source).outcome);
      assert.equal(row.reason, decideApproval(source).reason);
    }
    assert.equal(result[1].records[0].outcome, "paused");
  }
});

test("summary shape stays intact and unresolved identity exposes no evidence", () => {
  const incomplete = facts({ itemId: "", evidence: { privateHistory: ["x"] } });
  const summary = compareApprovalScopes([incomplete]);
  const detailed = compareApprovalScopesDetailed([incomplete]);
  assert.deepEqual(Object.keys(detailed[0]), Object.keys(summary[0]));
  assert.deepEqual(Object.keys(detailed[0].records[0]), [
    "scope",
    "scopeId",
    "operation",
    "outcome",
    "requiresHumanApproval",
    "setting",
    "reason",
  ]);
  assert.equal(detailed[0].status, "unresolved");
  assert.equal("evidence" in detailed[0].records[0], false);
  assert.deepEqual(compareApprovalScopes([facts()])[0], {
    itemId,
    operation: "load",
    currentVersion,
    status: "agreement",
    records: [
      {
        scope: "belt",
        scopeId: "belt-a",
        operation: "load",
        outcome: "approval-required",
        requiresHumanApproval: true,
      },
    ],
  });
});

test("otherwise identical rows sort deterministically by setting and reason", () => {
  const oneTime = facts({ setting: "one-time" });
  const neverAsk = facts({ setting: "never-ask" });
  const outputs = permutations([oneTime, neverAsk]).map((rows) =>
    compareApprovalScopesDetailed(rows),
  );
  assert.deepEqual(outputs[0], outputs[1]);
  assert.deepEqual(
    outputs[0][0].records.map((row) => row.setting),
    ["never-ask", "one-time"],
  );
});
