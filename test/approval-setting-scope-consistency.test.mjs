import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalScopesDetailed } from "../packages/core/src/approval-scope-disagreement.ts";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";

const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["download", "load"];
const SCOPES = [
  { scope: "belt", scopeId: "belt:synthetic-history" },
  { scope: "provider", scopeId: "provider:synthetic-history" },
];
const OLD = "0123456789abcdef0123456789abcdef01234567";
const NEW = "1123456789abcdef0123456789abcdef01234567";
const FP_OLD = `sha256:${"a".repeat(64)}`;
const FP_NEW = `sha256:${"b".repeat(64)}`;

// Both grids are built from this small, entirely synthetic revision history.
const revisions = [
  {
    id: "revision-1",
    members: [
      { itemId: "skill:changed", version: OLD },
      { itemId: "tool:server:search", version: FP_OLD },
      { itemId: "tool:server:publish", version: FP_OLD },
    ],
  },
  {
    id: "revision-2",
    members: [
      { itemId: "skill:changed", version: NEW },
      { itemId: "skill:new", version: NEW },
      { itemId: "tool:server:search", version: FP_NEW },
      { itemId: "tool:server:publish", version: FP_OLD },
    ],
  },
];
const previousByItem = new Map(
  revisions[0].members.map((member) => [member.itemId, member.version]),
);
const currentMembers = revisions[1].members.map((member) => ({
  ...member,
  priorVersion: previousByItem.get(member.itemId),
  isNewItem: !previousByItem.has(member.itemId),
}));

function evidence(scopeRecord, setting, operation, member) {
  return {
    valid: true,
    ...scopeRecord,
    setting,
    operations: [operation],
    ...(setting === "never-ask"
      ? {
          observedVersions: currentMembers
            .filter((candidate) => !candidate.isNewItem)
            .map((candidate) => ({
              itemId: candidate.itemId,
              version: candidate.priorVersion,
            })),
        }
      : {
          itemId: member.itemId,
          approvedVersion: member.priorVersion,
        }),
  };
}

function operationRows(scopeRecord) {
  return currentMembers.flatMap((member) =>
    OPERATIONS.map((operation) => ({
      id: `${scopeRecord.scope}:${operation}:${member.itemId}`,
      revisionId: revisions[1].id,
      operation,
      itemId: member.itemId,
      currentVersion: member.version,
      isNewItem: member.isNewItem,
      scan: "passed",
    })),
  );
}

function impactFor(scopeRecord, settings = SETTINGS, { incompleteId } = {}) {
  const operations = operationRows(scopeRecord);
  return compareApprovalSettingImpact({
    ...scopeRecord,
    operations: incompleteId
      ? operations.map((row) =>
          row.id === incompleteId ? { ...row, currentVersion: undefined } : row,
        )
      : operations,
    alternatives: settings.map((setting) => ({
      id: `${scopeRecord.scope}:${setting}`,
      setting,
      evidence: operations.map((row) => {
        const member = currentMembers.find((candidate) =>
          row.id.endsWith(candidate.itemId),
        );
        return {
          operationId: row.id,
          evidence: evidence(scopeRecord, setting, row.operation, member),
        };
      }),
    })),
  });
}

function detailedFacts(scopeRecord, setting, { incompleteId, failedId } = {}) {
  return operationRows(scopeRecord).map((row) => {
    const member = currentMembers.find((candidate) =>
      row.id.endsWith(candidate.itemId),
    );
    return {
      ...scopeRecord,
      setting,
      operation: row.operation,
      itemId: row.itemId,
      ...(row.id === incompleteId
        ? { currentVersion: "" }
        : { currentVersion: row.currentVersion }),
      isNewItem: row.isNewItem,
      scan: row.id === failedId ? "failed" : "passed",
      evidence: evidence(scopeRecord, setting, row.operation, member),
    };
  });
}

function rowKey(itemId, version, operation, scopeRecord, setting) {
  return JSON.stringify([
    itemId,
    version,
    operation,
    scopeRecord.scope,
    scopeRecord.scopeId,
    setting,
  ]);
}

test("impact grid matches detailed scope decisions by item, version, operation, and scope", () => {
  const impactRows = [];
  const detailedInputs = [];
  for (const scopeRecord of SCOPES) {
    const impact = impactFor(scopeRecord);
    for (const cell of impact.cells) {
      const setting = cell.setting;
      for (const result of cell.results) {
        const operation = operationRows(scopeRecord).find(
          (row) => row.id === result.operationId,
        );
        impactRows.push({
          key: rowKey(
            operation.itemId,
            operation.currentVersion,
            operation.operation,
            scopeRecord,
            setting,
          ),
          setting,
          decision: result.decision,
        });
      }
    }
    for (const setting of SETTINGS) {
      detailedInputs.push(...detailedFacts(scopeRecord, setting));
    }
  }

  const detailed = compareApprovalScopesDetailed(detailedInputs);
  const detailedByKey = new Map();
  for (const comparison of detailed) {
    for (const record of comparison.records) {
      detailedByKey.set(
        rowKey(
          comparison.itemId,
          comparison.currentVersion,
          comparison.operation,
          record,
          record.setting,
        ),
        {
          setting: record.setting,
          outcome: record.outcome,
          reason: record.reason,
        },
      );
    }
  }
  assert.equal(
    impactRows.length,
    currentMembers.length * OPERATIONS.length * SCOPES.length * SETTINGS.length,
  );
  for (const row of impactRows) {
    const expected = detailedByKey.get(row.key);
    assert.ok(expected, `detailed row for ${row.key}`);
    assert.equal(row.setting, expected.setting);
    assert.equal(row.decision.outcome, expected.outcome);
    assert.equal(row.decision.reason, expected.reason);
    const facts = detailedInputs.find(
      (candidate) =>
        rowKey(
          candidate.itemId,
          candidate.currentVersion,
          candidate.operation,
          candidate,
          candidate.setting,
        ) === row.key && candidate.setting === row.setting,
    );
    assert.ok(facts);
    assert.deepEqual(row.decision, decideApproval(facts));
  }
});

test("reversing scope and alternative order keeps every row paired by identity", () => {
  for (const scopeRecord of SCOPES) {
    const forward = impactFor(scopeRecord);
    const reversed = impactFor(scopeRecord, [...SETTINGS].reverse());
    const byIdentity = (grid) =>
      new Map(
        grid.cells.flatMap((cell) =>
          cell.results.map((result) => [
            JSON.stringify([cell.setting, result.operationId]),
            result.decision,
          ]),
        ),
      );
    assert.deepEqual(byIdentity(reversed), byIdentity(forward));
  }

  const forwardDetailed = compareApprovalScopesDetailed(
    SCOPES.flatMap((scopeRecord) =>
      SETTINGS.flatMap((setting) => detailedFacts(scopeRecord, setting)),
    ),
  );
  const reverseDetailed = compareApprovalScopesDetailed(
    [...SCOPES]
      .reverse()
      .flatMap((scopeRecord) =>
        [...SETTINGS]
          .reverse()
          .flatMap((setting) => detailedFacts(scopeRecord, setting)),
      ),
  );
  const normalize = (rows) =>
    rows.map((row) => ({
      itemId: row.itemId,
      currentVersion: row.currentVersion,
      operation: row.operation,
      status: row.status,
      records: row.records.map(
        ({ scope, scopeId, setting, outcome, reason }) => ({
          scope,
          scopeId,
          setting,
          outcome,
          reason,
        }),
      ),
    }));
  assert.deepEqual(normalize(reverseDetailed), normalize(forwardDetailed));
});

test("incomplete evidence stays unresolved and failed scans pause use", () => {
  const scopeRecord = SCOPES[0];
  const incompleteId = `${scopeRecord.scope}:load:skill:changed`;
  const impact = impactFor(scopeRecord, SETTINGS, { incompleteId });
  const incomplete = impact.cells
    .find((cell) => cell.setting === "one-time-plus-updates")
    .results.find((result) => result.operationId === incompleteId);
  assert.equal(incomplete.decision.outcome, "unverified");

  const unresolved = compareApprovalScopesDetailed(
    detailedFacts(scopeRecord, "one-time", { incompleteId }),
  ).find((row) => row.status === "unresolved");
  assert.ok(unresolved);
  assert.equal(unresolved.records[0].outcome, "unverified");

  for (const setting of SETTINGS) {
    const failedId = `${scopeRecord.scope}:load:tool:server:search`;
    const failedFacts = detailedFacts(scopeRecord, setting, { failedId });
    const failed = failedFacts.find(
      (facts) =>
        facts.itemId === "tool:server:search" && facts.operation === "load",
    );
    assert.equal(decideApproval(failed).outcome, "paused");
    const failedGrid = compareApprovalSettingImpact({
      ...scopeRecord,
      operations: operationRows(scopeRecord).map((row) =>
        row.id === failedId ? { ...row, scan: "failed" } : row,
      ),
      alternatives: [
        {
          id: setting,
          setting,
          evidence: operationRows(scopeRecord).map((row) => ({
            operationId: row.id,
            evidence: evidence(
              scopeRecord,
              setting,
              row.operation,
              currentMembers.find((member) => row.id.endsWith(member.itemId)),
            ),
          })),
        },
      ],
    });
    assert.equal(
      failedGrid.cells[0].results.find((row) => row.operationId === failedId)
        .decision.outcome,
      "paused",
    );
  }
});
