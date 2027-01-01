import assert from "node:assert/strict";
import test from "node:test";
import {
  compareApprovalScopes,
  compareApprovalScopesDetailed,
} from "../packages/core/src/approval-scope-disagreement.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

function facts(overrides = {}) {
  return {
    scope: "belt",
    scopeId: "belt:authoring",
    operation: "search",
    setting: "one-time",
    itemId: "tool:shared-server:format",
    currentVersion: "search-label-a",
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

function expectedRecord(input) {
  const decision = decideApproval(input);
  return {
    scope: input.scope,
    scopeId: input.scopeId,
    operation: input.operation,
    outcome: decision.outcome,
    requiresHumanApproval: decision.requiresHumanApproval,
    setting: input.setting,
    reason: decision.reason,
  };
}

function compactRecords(rows) {
  return rows.map(({ setting, reason, ...record }) => record);
}

function multiset(values) {
  const counts = new Map();
  for (const value of values) {
    const key = JSON.stringify(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b));
}

function assertParity(batch) {
  const detailed = compareApprovalScopesDetailed(batch);
  const compact = compareApprovalScopes(batch);
  const expected = batch.map(expectedRecord);
  const detailRows = detailed.flatMap((group) => group.records);
  const compactRows = compact.flatMap((group) => group.records);

  assert.deepEqual(multiset(detailRows), multiset(expected));
  assert.deepEqual(
    multiset(compactRows),
    multiset(expected.map(({ setting, reason, ...row }) => row)),
  );
  assert.deepEqual(multiset(compactRows), multiset(compactRecords(detailRows)));
  assert.equal(detailRows.length, batch.length);
  assert.equal(compactRows.length, batch.length);
  return { detailed, compact };
}

test("search version labels do not change detailed or compact projection parity", () => {
  const searchOneTime = facts({ currentVersion: "search-label-a" });
  const searchUpdates = facts({
    currentVersion: "search-label-b",
    setting: "one-time-plus-updates",
  });
  const searchNewMember = facts({
    currentVersion: "search-label-c",
    scopeId: "belt:new-member",
    setting: "never-ask",
    isNewItem: true,
    evidence: grant(
      facts({
        scopeId: "belt:new-member",
        setting: "never-ask",
        isNewItem: true,
      }),
    ),
  });
  const downloadV1 = facts({
    operation: "download",
    setting: "one-time",
    currentVersion: "v1",
    scan: "missing",
    evidence: grant(
      facts({ operation: "download", currentVersion: "v1", scan: "missing" }),
    ),
  });
  const loadV1 = facts({
    operation: "load",
    setting: "one-time-plus-updates",
    currentVersion: "v1",
    scan: "passed",
    evidence: grant(
      facts({
        operation: "load",
        setting: "one-time-plus-updates",
        currentVersion: "v1",
        scan: "passed",
      }),
    ),
  });
  const unloadV2 = facts({
    operation: "unload",
    setting: "one-time",
    currentVersion: "v2",
    scan: "passed",
    evidence: grant(
      facts({ operation: "unload", currentVersion: "v2", scan: "passed" }),
    ),
  });
  const otherNamedTool = facts({
    operation: "load",
    itemId: "tool:shared-server:lint",
    currentVersion: "v1",
    scopeId: "belt:authoring",
    evidence: grant(
      facts({
        operation: "load",
        itemId: "tool:shared-server:lint",
        currentVersion: "v1",
        scan: "passed",
      }),
    ),
  });
  const updatedExisting = facts({
    operation: "load",
    itemId: "skill:formatter",
    currentVersion: "v2",
    setting: "one-time-plus-updates",
    scan: "passed",
    evidence: grant(
      facts({
        operation: "load",
        itemId: "skill:formatter",
        currentVersion: "v2",
        setting: "one-time-plus-updates",
        scan: "passed",
      }),
      { approvedVersion: "v1" },
    ),
  });
  const newMemberNeedsChoice = facts({
    operation: "load",
    itemId: "tool:shared-server:new-member",
    currentVersion: "v1",
    setting: "one-time-plus-updates",
    isNewItem: true,
    scan: "passed",
  });
  const newMemberCovered = facts({
    ...newMemberNeedsChoice,
    setting: "never-ask",
    evidence: grant({
      ...newMemberNeedsChoice,
      setting: "never-ask",
    }),
  });
  const unresolved = facts({
    operation: "load",
    itemId: "skill:missing-evidence",
    currentVersion: "v7",
    setting: "one-time",
    scan: "passed",
  });
  const missingIdentity = facts({
    operation: "load",
    itemId: "",
    currentVersion: "v7",
    setting: "one-time",
    scan: "passed",
  });

  const batch = [
    searchOneTime,
    searchUpdates,
    searchNewMember,
    downloadV1,
    loadV1,
    unloadV2,
    otherNamedTool,
    updatedExisting,
    newMemberNeedsChoice,
    newMemberCovered,
    unresolved,
    missingIdentity,
  ];
  const baseline = assertParity(batch);

  assert.deepEqual(
    baseline.detailed
      .filter((group) => group.operation === "search")
      .map((group) => group.records.length),
    [3],
  );
  assert.equal(
    baseline.detailed.find((group) => group.itemId === "skill:missing-evidence")
      .records[0].outcome,
    "approval-required",
  );
  assert.equal(
    baseline.detailed.find(
      (group) =>
        group.operation === "load" &&
        group.itemId === undefined &&
        group.records.some((row) => row.scopeId === missingIdentity.scopeId),
    ).status,
    "unresolved",
  );
  const newMemberGroup = baseline.detailed.find(
    (group) => group.itemId === "tool:shared-server:new-member",
  );
  assert.equal(
    newMemberGroup.records.find(
      (row) => row.setting === "one-time-plus-updates",
    ).outcome,
    "approval-required",
  );
  assert.equal(
    newMemberGroup.records.find((row) => row.setting === "never-ask").outcome,
    "allowed",
  );
  assert.equal(
    baseline.detailed.find((group) => group.itemId === "skill:formatter")
      .records[0].outcome,
    "soft-warning",
  );
  assert.equal(
    baseline.detailed.find(
      (group) => group.itemId === "tool:shared-server:lint",
    ).records[0].outcome,
    "allowed",
  );

  for (const row of [searchOneTime, searchUpdates, searchNewMember]) {
    const changedVersion = {
      ...row,
      currentVersion: `incidental-${row.scopeId}`,
    };
    assert.deepEqual(
      compareApprovalScopesDetailed([row]),
      compareApprovalScopesDetailed([changedVersion]),
    );
    assert.deepEqual(
      compareApprovalScopes([row]),
      compareApprovalScopes([changedVersion]),
    );
  }

  assertParity([...batch].reverse());
});

test("different non-search versions stay separate and disagreement stays unresolved as a grant", () => {
  const allowed = facts({
    operation: "load",
    itemId: "tool:shared-server:fetch",
    currentVersion: "v1",
    setting: "one-time",
    scan: "passed",
    evidence: grant(
      facts({
        operation: "load",
        itemId: "tool:shared-server:fetch",
        currentVersion: "v1",
        scan: "passed",
      }),
    ),
  });
  const changedVersion = {
    ...allowed,
    currentVersion: "v2",
    evidence: grant({ ...allowed, currentVersion: "v2" }),
  };
  const disagreed = {
    ...allowed,
    scopeId: "belt:other-choice",
    setting: "never-ask",
    evidence: undefined,
  };
  const rows = [allowed, changedVersion, disagreed];
  const { detailed, compact } = assertParity(rows);

  assert.deepEqual(
    detailed.map(({ currentVersion, status }) => [currentVersion, status]),
    [
      ["v1", "disagreement"],
      ["v2", "agreement"],
    ],
  );
  assert.equal(detailed[0].records.length, 2);
  assert.deepEqual(detailed[0].records.map((row) => row.outcome).sort(), [
    "allowed",
    "approval-required",
  ]);
  assert.equal(detailed[0].status, "disagreement");
  assert.deepEqual(
    compact.map((group) => group.currentVersion),
    ["v1", "v2"],
  );
  assertParity([disagreed, changedVersion, allowed]);
});
