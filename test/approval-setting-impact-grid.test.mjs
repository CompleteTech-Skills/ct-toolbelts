import assert from "node:assert/strict";
import test from "node:test";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";

function evidence({
  scope = "belt",
  scopeId = "belt:writing",
  setting,
  itemId,
  approvedVersion,
  observedVersions,
  operations = ["load"],
}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  };
}

function alternative(id, setting, snapshots) {
  return {
    id,
    setting,
    evidence: snapshots.map(([operationId, approval]) => ({
      operationId,
      evidence: approval,
    })),
  };
}

test("compares a new belt member and its update using each alternative's own snapshots", () => {
  const operations = [
    {
      id: "member-load",
      revisionId: "belt-v2",
      operation: "load",
      itemId: "skill:new",
      currentVersion: "v1",
      isNewItem: true,
      scan: "passed",
    },
    {
      id: "member-update",
      revisionId: "belt-v3",
      operation: "load",
      itemId: "skill:new",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const result = compareApprovalSettingImpact({
    scope: "belt",
    scopeId: "belt:writing",
    operations,
    alternatives: [
      alternative("once", "one-time", [
        [
          "member-load",
          evidence({
            setting: "one-time",
            itemId: "skill:new",
            approvedVersion: "v1",
          }),
        ],
        [
          "member-update",
          evidence({
            setting: "one-time",
            itemId: "skill:new",
            approvedVersion: "v1",
          }),
        ],
      ]),
      alternative("updates", "one-time-plus-updates", [
        [
          "member-load",
          evidence({
            setting: "one-time-plus-updates",
            itemId: "skill:new",
            approvedVersion: "v1",
          }),
        ],
        [
          "member-update",
          evidence({
            setting: "one-time-plus-updates",
            itemId: "skill:new",
            approvedVersion: "v1",
          }),
        ],
      ]),
      alternative("scope", "never-ask", [
        ["member-load", evidence({ setting: "never-ask" })],
        [
          "member-update",
          evidence({
            setting: "never-ask",
            observedVersions: [{ itemId: "skill:new", version: "v1" }],
          }),
        ],
      ]),
    ],
  });

  assert.deepEqual(
    result.cells.map((cell) => cell.results.map((row) => row.decision.outcome)),
    [
      ["allowed", "approval-required"],
      ["allowed", "soft-warning"],
      ["allowed", "soft-warning"],
    ],
  );
  assert.deepEqual(result.firstDivergence, {
    operationId: "member-update",
    revisionId: "belt-v3",
    operation: "load",
    outcomes: [
      { alternativeId: "once", outcome: "approval-required" },
      { alternativeId: "updates", outcome: "soft-warning" },
      { alternativeId: "scope", outcome: "soft-warning" },
    ],
  });
  assert.deepEqual(result.summaries, [
    {
      id: "once",
      setting: "one-time",
      questions: 1,
      warnings: 0,
      pauses: 0,
      unverified: 0,
    },
    {
      id: "updates",
      setting: "one-time-plus-updates",
      questions: 0,
      warnings: 1,
      pauses: 0,
      unverified: 0,
    },
    {
      id: "scope",
      setting: "never-ask",
      questions: 0,
      warnings: 1,
      pauses: 0,
      unverified: 0,
    },
  ]);
});

test("single skill alternatives contain the two available settings", () => {
  const result = compareApprovalSettingImpact({
    scope: "skill",
    scopeId: "skill:writer",
    operations: [
      {
        id: "load",
        revisionId: "r1",
        operation: "load",
        itemId: "skill:writer",
        currentVersion: "v1",
        isNewItem: false,
        scan: "passed",
      },
    ],
    alternatives: [
      alternative("once", "one-time", [
        [
          "load",
          evidence({
            scope: "skill",
            scopeId: "skill:writer",
            setting: "one-time",
            itemId: "skill:writer",
            approvedVersion: "v1",
          }),
        ],
      ]),
      alternative("updates", "one-time-plus-updates", [
        [
          "load",
          evidence({
            scope: "skill",
            scopeId: "skill:writer",
            setting: "one-time-plus-updates",
            itemId: "skill:writer",
            approvedVersion: "v1",
          }),
        ],
      ]),
    ],
  });
  assert.deepEqual(
    result.cells.map((cell) => cell.setting),
    ["one-time", "one-time-plus-updates"],
  );
  assert.equal(result.firstDivergence, undefined);
  assert.ok(
    result.cells.every(
      (cell) => cell.results[0].decision.outcome === "allowed",
    ),
  );
});

test("a missing operation snapshot remains a question and is not inferred", () => {
  const result = compareApprovalSettingImpact({
    scope: "belt",
    scopeId: "belt:writing",
    operations: [
      {
        id: "download",
        revisionId: "r1",
        operation: "download",
        itemId: "skill:writer",
        currentVersion: "v1",
        isNewItem: false,
        scan: "missing",
      },
    ],
    alternatives: [alternative("once", "one-time", [])],
  });
  assert.equal(
    result.cells[0].results[0].decision.outcome,
    "approval-required",
  );
  assert.equal(result.summaries[0].questions, 1);
});

test("incomplete evidence midstream stays unverified without reusing an earlier snapshot", () => {
  const result = compareApprovalSettingImpact({
    scope: "belt",
    scopeId: "belt:writing",
    operations: [
      {
        id: "first",
        revisionId: "r1",
        operation: "load",
        itemId: "skill:writer",
        currentVersion: "v1",
        isNewItem: false,
        scan: "passed",
      },
      {
        id: "second",
        revisionId: "r2",
        operation: "load",
        itemId: "skill:writer",
        currentVersion: "v2",
        isNewItem: false,
        scan: "ambiguous",
      },
    ],
    alternatives: [
      alternative("scope", "never-ask", [
        ["first", evidence({ setting: "never-ask", operations: ["load"] })],
      ]),
    ],
  });
  assert.deepEqual(
    result.cells[0].results.map((row) => row.decision.outcome),
    ["unverified", "unverified"],
  );
  assert.equal(result.summaries[0].unverified, 2);
  assert.equal(result.summaries[0].pauses, 0);
});
