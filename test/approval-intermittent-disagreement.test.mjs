import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { deriveApprovalDisagreementRuns } from "../packages/core/src/approval-disagreement-runs.ts";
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

function assertEndpointsMatchDirectDecisions(
  scope,
  scopeId,
  operations,
  leftAlt,
  rightAlt,
  report,
) {
  const leftByOp = new Map(leftAlt.evidence.map((e) => [e.operationId, e]));
  const rightByOp = new Map(rightAlt.evidence.map((e) => [e.operationId, e]));
  const opById = new Map(operations.map((op) => [op.id, op]));

  for (const point of report.points) {
    const op = opById.get(point.operationId);
    assert.ok(op, `missing operation ${point.operationId}`);
    const expectedLeft = directDecision(
      scope,
      scopeId,
      leftAlt.setting,
      op,
      leftByOp.get(point.operationId),
    );
    const expectedRight = directDecision(
      scope,
      scopeId,
      rightAlt.setting,
      op,
      rightByOp.get(point.operationId),
    );
    assert.equal(point.outcomes.left, expectedLeft.outcome);
    assert.equal(point.outcomes.right, expectedRight.outcome);
    assert.equal(point.revisionId, op.revisionId);
    assert.equal(point.operation, op.operation);
  }

  for (const trace of report.operations) {
    for (const run of trace.runs) {
      const startOp = opById.get(run.startOperationId);
      const endOp = opById.get(run.endOperationId);
      assert.equal(run.startRevisionId, startOp.revisionId);
      assert.equal(run.endRevisionId, endOp.revisionId);
      const firstPoint = run.points[0];
      const lastPoint = run.points[run.points.length - 1];
      assert.deepEqual(firstPoint.outcomes, {
        left: directDecision(
          scope,
          scopeId,
          leftAlt.setting,
          startOp,
          leftByOp.get(startOp.id),
        ).outcome,
        right: directDecision(
          scope,
          scopeId,
          rightAlt.setting,
          startOp,
          rightByOp.get(startOp.id),
        ).outcome,
      });
      assert.deepEqual(lastPoint.outcomes, {
        left: directDecision(
          scope,
          scopeId,
          leftAlt.setting,
          endOp,
          leftByOp.get(endOp.id),
        ).outcome,
        right: directDecision(
          scope,
          scopeId,
          rightAlt.setting,
          endOp,
          rightByOp.get(endOp.id),
        ).outcome,
      });
    }
  }
}

test("version change followed by restored agreement and later divergence on load", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = [
    {
      id: "load-r1",
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:writer",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-r2",
      revisionId: "rev-2",
      operation: "load",
      itemId: "skill:writer",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-r3",
      revisionId: "rev-3",
      operation: "load",
      itemId: "skill:writer",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-r4",
      revisionId: "rev-4",
      operation: "load",
      itemId: "skill:writer",
      currentVersion: "v3",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const once = {
    id: "once",
    setting: "one-time",
    evidence: [
      {
        operationId: "load-r1",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:writer",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "load-r2",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:writer",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "load-r3",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:writer",
          approvedVersion: "v2",
        }),
      },
      {
        operationId: "load-r4",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:writer",
          approvedVersion: "v2",
        }),
      },
    ],
  };
  const updates = {
    id: "updates",
    setting: "one-time-plus-updates",
    evidence: [
      {
        operationId: "load-r1",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:writer",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "load-r2",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:writer",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "load-r3",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:writer",
          approvedVersion: "v2",
        }),
      },
      {
        operationId: "load-r4",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:writer",
          approvedVersion: "v2",
        }),
      },
    ],
  };

  const grid = compareApprovalSettingImpact({
    scope,
    scopeId,
    operations,
    alternatives: [once, updates],
  });
  const report = deriveApprovalDisagreementRuns(grid, "once", "updates");

  assertEndpointsMatchDirectDecisions(
    scope,
    scopeId,
    operations,
    once,
    updates,
    report,
  );
  assert.equal(report.operations.length, 1);

  const loadTrace = report.operations[0];
  assert.equal(loadTrace.operation, "load");
  assert.deepEqual(
    loadTrace.runs.map((run) => ({
      status: run.status,
      startRevisionId: run.startRevisionId,
      endRevisionId: run.endRevisionId,
      startOperationId: run.startOperationId,
      endOperationId: run.endOperationId,
      outcomes: run.points.map((point) => point.outcomes),
    })),
    [
      {
        status: "agreement",
        startRevisionId: "rev-1",
        endRevisionId: "rev-1",
        startOperationId: "load-r1",
        endOperationId: "load-r1",
        outcomes: [{ left: "allowed", right: "allowed" }],
      },
      {
        status: "disagreement",
        startRevisionId: "rev-2",
        endRevisionId: "rev-2",
        startOperationId: "load-r2",
        endOperationId: "load-r2",
        outcomes: [{ left: "approval-required", right: "soft-warning" }],
      },
      {
        status: "agreement",
        startRevisionId: "rev-3",
        endRevisionId: "rev-3",
        startOperationId: "load-r3",
        endOperationId: "load-r3",
        outcomes: [{ left: "allowed", right: "allowed" }],
      },
      {
        status: "disagreement",
        startRevisionId: "rev-4",
        endRevisionId: "rev-4",
        startOperationId: "load-r4",
        endOperationId: "load-r4",
        outcomes: [{ left: "approval-required", right: "soft-warning" }],
      },
    ],
  );
  assert.equal(loadTrace.firstDivergence.operationId, "load-r2");
  assert.equal(loadTrace.firstRestoredAgreement.operationId, "load-r3");
  assert.equal(loadTrace.laterDivergence.operationId, "load-r4");
  assert.equal(
    grid.firstDivergence.operationId,
    loadTrace.firstDivergence.operationId,
  );
});

test("new belt member diverges between updates and never-ask, agrees when approved, and diverges again on update", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = [
    {
      id: "new-member-r1",
      revisionId: "belt-v2",
      operation: "load",
      itemId: "skill:new",
      currentVersion: "v1",
      isNewItem: true,
      scan: "passed",
    },
    {
      id: "approved-member-r2",
      revisionId: "belt-v2-approved",
      operation: "load",
      itemId: "skill:new",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "updated-member-r3",
      revisionId: "belt-v3",
      operation: "load",
      itemId: "skill:new",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const updates = {
    id: "updates",
    setting: "one-time-plus-updates",
    evidence: [
      {
        operationId: "new-member-r1",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:existing",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "approved-member-r2",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:new",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "updated-member-r3",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:new",
          approvedVersion: "v1",
        }),
      },
    ],
  };
  const never = {
    id: "never",
    setting: "never-ask",
    evidence: [
      {
        operationId: "new-member-r1",
        evidence: evidence({ setting: "never-ask" }),
      },
      {
        operationId: "approved-member-r2",
        evidence: evidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:new", version: "v1" }],
        }),
      },
      {
        operationId: "updated-member-r3",
        evidence: evidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:new", version: "v1" }],
        }),
      },
    ],
  };

  const grid = compareApprovalSettingImpact({
    scope,
    scopeId,
    operations,
    alternatives: [updates, never],
  });
  const report = deriveApprovalDisagreementRuns(grid, "updates", "never");

  assertEndpointsMatchDirectDecisions(
    scope,
    scopeId,
    operations,
    updates,
    never,
    report,
  );
  const loadTrace = report.operations[0];
  assert.deepEqual(
    loadTrace.runs.map((run) => [
      run.status,
      run.startOperationId,
      run.endOperationId,
    ]),
    [
      ["disagreement", "new-member-r1", "new-member-r1"],
      ["agreement", "approved-member-r2", "updated-member-r3"],
    ],
  );
  assert.deepEqual(loadTrace.firstDivergence.outcomes, {
    left: "approval-required",
    right: "allowed",
  });
  assert.deepEqual(loadTrace.firstRestoredAgreement.outcomes, {
    left: "allowed",
    right: "allowed",
  });
  assert.equal(loadTrace.laterDivergence, undefined);

  // Also compare one-time vs never-ask across the same grid.
  const once = {
    id: "once",
    setting: "one-time",
    evidence: [
      {
        operationId: "new-member-r1",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:existing",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "approved-member-r2",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:new",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "updated-member-r3",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:new",
          approvedVersion: "v1",
        }),
      },
    ],
  };
  const threeWayGrid = compareApprovalSettingImpact({
    scope,
    scopeId,
    operations,
    alternatives: [once, updates, never],
  });
  const onceVsNever = deriveApprovalDisagreementRuns(
    threeWayGrid,
    "once",
    "never",
  );
  assertEndpointsMatchDirectDecisions(
    scope,
    scopeId,
    operations,
    once,
    never,
    onceVsNever,
  );
  assert.deepEqual(
    onceVsNever.operations[0].runs.map((run) => [
      run.status,
      run.startOperationId,
      run.endOperationId,
    ]),
    [
      ["disagreement", "new-member-r1", "new-member-r1"],
      ["agreement", "approved-member-r2", "approved-member-r2"],
      ["disagreement", "updated-member-r3", "updated-member-r3"],
    ],
  );
  assert.equal(
    onceVsNever.operations[0].laterDivergence.operationId,
    "updated-member-r3",
  );
});

test("interleaved downloads and loads keep separate runs per operation", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = [
    {
      id: "dl-1",
      revisionId: "rev-1",
      operation: "download",
      itemId: "skill:a",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "ld-1",
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "dl-2",
      revisionId: "rev-2",
      operation: "download",
      itemId: "skill:a",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "ld-2",
      revisionId: "rev-2",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "dl-3",
      revisionId: "rev-3",
      operation: "download",
      itemId: "skill:a",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const once = {
    id: "once",
    setting: "one-time",
    evidence: [
      {
        operationId: "dl-1",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
      {
        operationId: "ld-1",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v1",
          operations: ["load"],
        }),
      },
      {
        operationId: "dl-2",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
      {
        operationId: "ld-2",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v2",
          operations: ["load"],
        }),
      },
      {
        operationId: "dl-3",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
    ],
  };
  const updates = {
    id: "updates",
    setting: "one-time-plus-updates",
    evidence: [
      {
        operationId: "dl-1",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
      {
        operationId: "ld-1",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v1",
          operations: ["load"],
        }),
      },
      {
        operationId: "dl-2",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
      {
        operationId: "ld-2",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v2",
          operations: ["load"],
        }),
      },
      {
        operationId: "dl-3",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
    ],
  };

  const grid = compareApprovalSettingImpact({
    scope,
    scopeId,
    operations,
    alternatives: [once, updates],
  });
  const report = deriveApprovalDisagreementRuns(grid, "once", "updates");

  assertEndpointsMatchDirectDecisions(
    scope,
    scopeId,
    operations,
    once,
    updates,
    report,
  );
  assert.deepEqual(
    report.operations.map((trace) => trace.operation),
    ["download", "load"],
  );

  const [downloadTrace, loadTrace] = report.operations;
  assert.deepEqual(
    downloadTrace.runs.map((run) => ({
      status: run.status,
      startOperationId: run.startOperationId,
      endOperationId: run.endOperationId,
      count: run.points.length,
    })),
    [
      {
        status: "agreement",
        startOperationId: "dl-1",
        endOperationId: "dl-2",
        count: 2,
      },
      {
        status: "disagreement",
        startOperationId: "dl-3",
        endOperationId: "dl-3",
        count: 1,
      },
    ],
  );
  assert.deepEqual(
    loadTrace.runs.map((run) => ({
      status: run.status,
      startOperationId: run.startOperationId,
      endOperationId: run.endOperationId,
      count: run.points.length,
    })),
    [
      {
        status: "disagreement",
        startOperationId: "ld-1",
        endOperationId: "ld-1",
        count: 1,
      },
      {
        status: "agreement",
        startOperationId: "ld-2",
        endOperationId: "ld-2",
        count: 1,
      },
    ],
  );
});

test("failed scan pauses all settings as paused agreement and unavailable evidence stays separate", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = [
    {
      id: "load-ok-r1",
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-div-r2",
      revisionId: "rev-2",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-unavail-r3",
      revisionId: "rev-3",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v2",
      isNewItem: false,
      scan: "ambiguous",
    },
    {
      id: "load-paused-r4",
      revisionId: "rev-4",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v2",
      isNewItem: false,
      scan: "failed",
    },
    {
      id: "load-div-r5",
      revisionId: "rev-5",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v3",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const once = {
    id: "once",
    setting: "one-time",
    evidence: [
      {
        operationId: "load-ok-r1",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "load-div-r2",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "load-unavail-r3",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v2",
        }),
      },
      {
        operationId: "load-paused-r4",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v2",
        }),
      },
      {
        operationId: "load-div-r5",
        evidence: evidence({
          setting: "one-time",
          itemId: "skill:a",
          approvedVersion: "v2",
        }),
      },
    ],
  };
  const updates = {
    id: "updates",
    setting: "one-time-plus-updates",
    evidence: [
      {
        operationId: "load-ok-r1",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "load-div-r2",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v1",
        }),
      },
      {
        operationId: "load-unavail-r3",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v2",
        }),
      },
      {
        operationId: "load-paused-r4",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v2",
        }),
      },
      {
        operationId: "load-div-r5",
        evidence: evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:a",
          approvedVersion: "v2",
        }),
      },
    ],
  };
  const never = {
    id: "never",
    setting: "never-ask",
    evidence: [
      {
        operationId: "load-ok-r1",
        evidence: evidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:a", version: "v1" }],
        }),
      },
      {
        operationId: "load-div-r2",
        evidence: evidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:a", version: "v1" }],
        }),
      },
      {
        operationId: "load-unavail-r3",
        evidence: evidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:a", version: "v2" }],
        }),
      },
      {
        operationId: "load-paused-r4",
        evidence: evidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:a", version: "v2" }],
        }),
      },
      {
        operationId: "load-div-r5",
        evidence: evidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:a", version: "v2" }],
        }),
      },
    ],
  };

  const grid = compareApprovalSettingImpact({
    scope,
    scopeId,
    operations,
    alternatives: [once, updates, never],
  });
  const onceVsUpdates = deriveApprovalDisagreementRuns(grid, "once", "updates");
  const onceVsNever = deriveApprovalDisagreementRuns(grid, "once", "never");

  assertEndpointsMatchDirectDecisions(
    scope,
    scopeId,
    operations,
    once,
    updates,
    onceVsUpdates,
  );
  assertEndpointsMatchDirectDecisions(
    scope,
    scopeId,
    operations,
    once,
    never,
    onceVsNever,
  );

  for (const report of [onceVsUpdates, onceVsNever]) {
    const loadTrace = report.operations[0];
    assert.deepEqual(
      loadTrace.runs.map((run) => ({
        status: run.status,
        startOperationId: run.startOperationId,
        outcomes: run.points[0].outcomes,
      })),
      [
        {
          status: "agreement",
          startOperationId: "load-ok-r1",
          outcomes: { left: "allowed", right: "allowed" },
        },
        {
          status: "disagreement",
          startOperationId: "load-div-r2",
          outcomes: { left: "approval-required", right: "soft-warning" },
        },
        {
          status: "unavailable",
          startOperationId: "load-unavail-r3",
          outcomes: { left: "unverified", right: "unverified" },
        },
        {
          status: "agreement",
          startOperationId: "load-paused-r4",
          outcomes: { left: "paused", right: "paused" },
        },
        {
          status: "disagreement",
          startOperationId: "load-div-r5",
          outcomes: { left: "approval-required", right: "soft-warning" },
        },
      ],
    );
    assert.equal(loadTrace.firstDivergence.operationId, "load-div-r2");
    assert.equal(
      loadTrace.firstRestoredAgreement.operationId,
      "load-paused-r4",
    );
    assert.equal(loadTrace.laterDivergence.operationId, "load-div-r5");
  }
});

test("rejects missing, duplicate, and misaligned grid cells", () => {
  const grid = compareApprovalSettingImpact({
    scope: "belt",
    scopeId: "belt:writing",
    operations: [
      {
        id: "load-1",
        revisionId: "rev-1",
        operation: "load",
        itemId: "skill:a",
        currentVersion: "v1",
        isNewItem: false,
        scan: "passed",
      },
    ],
    alternatives: [
      { id: "once", setting: "one-time", evidence: [] },
      { id: "updates", setting: "one-time-plus-updates", evidence: [] },
    ],
  });

  assert.throws(
    () => deriveApprovalDisagreementRuns(grid, "missing", "updates"),
    /not found/i,
  );
  assert.throws(
    () => deriveApprovalDisagreementRuns(grid, "once", "missing"),
    /not found/i,
  );

  const dupAltGrid = {
    ...grid,
    cells: [grid.cells[0], grid.cells[0]],
  };
  assert.throws(
    () => deriveApprovalDisagreementRuns(dupAltGrid, "once", "updates"),
    /duplicate alternative/i,
  );

  const misalignedGrid = {
    ...grid,
    cells: [
      grid.cells[0],
      {
        ...grid.cells[1],
        results: [
          {
            ...grid.cells[1].results[0],
            revisionId: "rev-other",
          },
        ],
      },
    ],
  };
  assert.throws(
    () => deriveApprovalDisagreementRuns(misalignedGrid, "once", "updates"),
    /mismatch/i,
  );

  const differentLengthGrid = {
    ...grid,
    cells: [
      grid.cells[0],
      {
        ...grid.cells[1],
        results: [],
      },
    ],
  };
  assert.throws(
    () =>
      deriveApprovalDisagreementRuns(differentLengthGrid, "once", "updates"),
    /different numbers of grid cells/i,
  );

  const dupOpGrid = {
    ...grid,
    cells: [
      {
        ...grid.cells[0],
        results: [grid.cells[0].results[0], grid.cells[0].results[0]],
      },
      {
        ...grid.cells[1],
        results: [grid.cells[1].results[0], grid.cells[1].results[0]],
      },
    ],
  };
  assert.throws(
    () => deriveApprovalDisagreementRuns(dupOpGrid, "once", "updates"),
    /duplicate operation/i,
  );
});

test("report objects are frozen and input grid is not mutated", () => {
  const grid = compareApprovalSettingImpact({
    scope: "belt",
    scopeId: "belt:writing",
    operations: [
      {
        id: "load-1",
        revisionId: "rev-1",
        operation: "load",
        itemId: "skill:a",
        currentVersion: "v1",
        isNewItem: false,
        scan: "passed",
      },
    ],
    alternatives: [
      { id: "once", setting: "one-time", evidence: [] },
      { id: "updates", setting: "one-time-plus-updates", evidence: [] },
    ],
  });
  const snapshot = structuredClone(grid);
  const report = deriveApprovalDisagreementRuns(grid, "once", "updates");

  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.points), true);
  assert.equal(Object.isFrozen(report.operations), true);
  assert.equal(Object.isFrozen(report.operations[0].runs), true);
  assert.equal(Object.isFrozen(report.operations[0].runs[0]), true);
  assert.equal(Object.isFrozen(report.operations[0].runs[0].points), true);
  assert.equal(Object.isFrozen(report.points[0].outcomes), true);
  assert.deepEqual(grid, snapshot);
});
