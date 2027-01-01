import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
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

function directDecision(scope, scopeId, setting, operation, snapshot) {
  const common = {
    scope,
    scopeId,
    setting,
    evidence: snapshot?.evidence,
  };
  const facts =
    operation.operation === "search"
      ? {
          ...common,
          operation: "search",
          ...(operation.itemId === undefined
            ? {}
            : { itemId: operation.itemId }),
          ...(operation.currentVersion === undefined
            ? {}
            : { currentVersion: operation.currentVersion }),
          ...(operation.isNewItem === undefined
            ? {}
            : { isNewItem: operation.isNewItem }),
          ...(operation.scan === undefined ? {} : { scan: operation.scan }),
        }
      : {
          ...common,
          operation: operation.operation,
          itemId: operation.itemId ?? "",
          currentVersion: operation.currentVersion ?? "",
          isNewItem: operation.isNewItem,
          scan: operation.scan ?? "missing",
        };
  return decideApproval(facts);
}

test("ordinary four-operation comparison matches direct decideApproval results", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = [
    {
      id: "op-search",
      revisionId: "rev-1",
      operation: "search",
    },
    {
      id: "op-download",
      revisionId: "rev-1",
      operation: "download",
      itemId: "skill:draft",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "op-load",
      revisionId: "rev-2",
      operation: "load",
      itemId: "skill:draft",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "op-unload",
      revisionId: "rev-2",
      operation: "unload",
      itemId: "skill:draft",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const alternatives = [
    {
      id: "once",
      setting: "one-time",
      evidence: [
        {
          operationId: "op-search",
          evidence: evidence({
            setting: "one-time",
            operations: ["search"],
          }),
        },
        {
          operationId: "op-download",
          evidence: evidence({
            setting: "one-time",
            itemId: "skill:draft",
            approvedVersion: "v1",
            operations: ["download"],
          }),
        },
        {
          operationId: "op-load",
          evidence: evidence({
            setting: "one-time",
            itemId: "skill:draft",
            approvedVersion: "v1",
            operations: ["load"],
          }),
        },
        {
          operationId: "op-unload",
          evidence: evidence({
            setting: "one-time",
            itemId: "skill:draft",
            approvedVersion: "v2",
            operations: ["unload"],
          }),
        },
      ],
    },
    {
      id: "updates",
      setting: "one-time-plus-updates",
      evidence: [
        {
          operationId: "op-search",
          evidence: evidence({
            setting: "one-time-plus-updates",
            operations: ["search"],
          }),
        },
        {
          operationId: "op-download",
          evidence: evidence({
            setting: "one-time-plus-updates",
            itemId: "skill:draft",
            approvedVersion: "v1",
            operations: ["download"],
          }),
        },
        {
          operationId: "op-load",
          evidence: evidence({
            setting: "one-time-plus-updates",
            itemId: "skill:draft",
            approvedVersion: "v1",
            operations: ["load"],
          }),
        },
        {
          operationId: "op-unload",
          evidence: evidence({
            setting: "one-time-plus-updates",
            itemId: "skill:draft",
            approvedVersion: "v2",
            operations: ["unload"],
          }),
        },
      ],
    },
    {
      id: "never",
      setting: "never-ask",
      evidence: [
        {
          operationId: "op-search",
          evidence: evidence({
            setting: "never-ask",
            operations: ["search"],
          }),
        },
        {
          operationId: "op-download",
          evidence: evidence({
            setting: "never-ask",
            observedVersions: [{ itemId: "skill:draft", version: "v1" }],
            operations: ["download"],
          }),
        },
        {
          operationId: "op-load",
          evidence: evidence({
            setting: "never-ask",
            observedVersions: [{ itemId: "skill:draft", version: "v1" }],
            operations: ["load"],
          }),
        },
        {
          operationId: "op-unload",
          evidence: evidence({
            setting: "never-ask",
            operations: ["unload"],
          }),
        },
      ],
    },
  ];

  const grid = compareApprovalSettingImpact({
    scope,
    scopeId,
    operations,
    alternatives,
  });

  for (const [altIndex, alt] of alternatives.entries()) {
    const cell = grid.cells[altIndex];
    assert.equal(cell.alternativeId, alt.id);
    assert.equal(cell.setting, alt.setting);
    for (const [opIndex, op] of operations.entries()) {
      const snapshot = alt.evidence.find((e) => e.operationId === op.id);
      assert.deepEqual(
        cell.results[opIndex].decision,
        directDecision(scope, scopeId, alt.setting, op, snapshot),
      );
      assert.equal(cell.results[opIndex].revisionId, op.revisionId);
    }
  }

  assert.deepEqual(grid.firstDivergence, {
    operationId: "op-load",
    revisionId: "rev-2",
    operation: "load",
    outcomes: [
      { alternativeId: "once", outcome: "approval-required" },
      { alternativeId: "updates", outcome: "soft-warning" },
      { alternativeId: "never", outcome: "soft-warning" },
    ],
  });

  // Reversing distinct snapshot arrays produces the exact same grid.
  const reversedSnapshotsGrid = compareApprovalSettingImpact({
    scope,
    scopeId,
    operations,
    alternatives: alternatives.map((alt) => ({
      ...alt,
      evidence: [...alt.evidence].reverse(),
    })),
  });
  assert.deepEqual(reversedSnapshotsGrid, grid);
});

test("rejects conflicting duplicate evidence snapshots in both input orders", () => {
  const operations = [
    {
      id: "load-skill",
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:draft",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const snapV1 = {
    operationId: "load-skill",
    evidence: evidence({
      setting: "one-time",
      itemId: "skill:draft",
      approvedVersion: "v1",
    }),
  };
  const snapV2 = {
    operationId: "load-skill",
    evidence: evidence({
      setting: "one-time",
      itemId: "skill:draft",
      approvedVersion: "v2",
    }),
  };

  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:writing",
        operations,
        alternatives: [
          { id: "once", setting: "one-time", evidence: [snapV1, snapV2] },
        ],
      }),
    /ambiguous evidence snapshot.*"once".*"load-skill"/i,
  );

  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:writing",
        operations,
        alternatives: [
          { id: "once", setting: "one-time", evidence: [snapV2, snapV1] },
        ],
      }),
    /ambiguous evidence snapshot.*"once".*"load-skill"/i,
  );
});

test("rejects identical duplicate, undefined duplicate, and unreferenced duplicate snapshots", () => {
  const operations = [
    {
      id: "load-skill",
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:draft",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const snap = {
    operationId: "load-skill",
    evidence: evidence({
      setting: "one-time",
      itemId: "skill:draft",
      approvedVersion: "v1",
    }),
  };

  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:writing",
        operations,
        alternatives: [
          { id: "once", setting: "one-time", evidence: [snap, snap] },
        ],
      }),
    /ambiguous evidence snapshot/i,
  );

  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:writing",
        operations,
        alternatives: [
          {
            id: "once",
            setting: "one-time",
            evidence: [snap, { operationId: "load-skill" }],
          },
        ],
      }),
    /ambiguous evidence snapshot/i,
  );

  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:writing",
        operations,
        alternatives: [
          {
            id: "once",
            setting: "one-time",
            evidence: [
              { operationId: "other-op" },
              { operationId: "other-op" },
            ],
          },
        ],
      }),
    /ambiguous evidence snapshot.*"other-op"/i,
  );
});

test("rejects duplicate operation identifiers and repeated alternative identifiers", () => {
  const opA = {
    id: "same-op",
    revisionId: "rev-1",
    operation: "load",
    itemId: "skill:a",
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
  };
  const opB = {
    id: "same-op",
    revisionId: "rev-2",
    operation: "load",
    itemId: "skill:b",
    currentVersion: "v2",
    isNewItem: false,
    scan: "passed",
  };

  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:writing",
        operations: [opA, opB],
        alternatives: [{ id: "once", setting: "one-time", evidence: [] }],
      }),
    /duplicate operation identifier.*"same-op"/i,
  );

  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:writing",
        operations: [opB, opA],
        alternatives: [{ id: "once", setting: "one-time", evidence: [] }],
      }),
    /duplicate operation identifier.*"same-op"/i,
  );

  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:writing",
        operations: [opA],
        alternatives: [
          { id: "dup-alt", setting: "one-time", evidence: [] },
          { id: "dup-alt", setting: "never-ask", evidence: [] },
        ],
      }),
    /duplicate alternative identifier.*"dup-alt"/i,
  );
});

test("missing evidence still follows decideApproval", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = [
    {
      id: "op-search",
      revisionId: "rev-1",
      operation: "search",
    },
    {
      id: "op-load",
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:draft",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const alternatives = [
    { id: "omitted", setting: "one-time", evidence: [] },
    {
      id: "explicit-undefined",
      setting: "one-time-plus-updates",
      evidence: [
        { operationId: "op-search", evidence: undefined },
        { operationId: "op-load", evidence: undefined },
      ],
    },
  ];

  const grid = compareApprovalSettingImpact({
    scope,
    scopeId,
    operations,
    alternatives,
  });

  for (const [altIndex, alt] of alternatives.entries()) {
    for (const [opIndex, op] of operations.entries()) {
      assert.deepEqual(
        grid.cells[altIndex].results[opIndex].decision,
        directDecision(scope, scopeId, alt.setting, op, undefined),
      );
    }
  }
});

test("explicit failed scans pause under every setting even with missing evidence", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = [
    {
      id: "op-download",
      revisionId: "rev-1",
      operation: "download",
      itemId: "skill:bad",
      currentVersion: "v1",
      isNewItem: true,
      scan: "failed",
    },
    {
      id: "op-load",
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:bad",
      currentVersion: "v1",
      isNewItem: true,
      scan: "failed",
    },
  ];
  const alternatives = [
    { id: "once", setting: "one-time", evidence: [] },
    { id: "updates", setting: "one-time-plus-updates", evidence: [] },
    { id: "never", setting: "never-ask", evidence: [] },
  ];

  const grid = compareApprovalSettingImpact({
    scope,
    scopeId,
    operations,
    alternatives,
  });

  for (const [altIndex, alt] of alternatives.entries()) {
    const cell = grid.cells[altIndex];
    assert.equal(grid.summaries[altIndex].pauses, 2);
    for (const [opIndex, op] of operations.entries()) {
      const expected = directDecision(
        scope,
        scopeId,
        alt.setting,
        op,
        undefined,
      );
      assert.equal(expected.outcome, "paused");
      assert.deepEqual(cell.results[opIndex].decision, expected);
    }
  }
  assert.equal(grid.firstDivergence, undefined);
});
