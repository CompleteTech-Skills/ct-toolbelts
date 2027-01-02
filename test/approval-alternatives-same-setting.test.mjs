import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";

function freezeDeep(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const key of Object.keys(value)) {
    freezeDeep(value[key]);
  }
  return Object.freeze(value);
}

function evidence({
  scope = "belt",
  scopeId = "belt:writing",
  setting,
  itemId,
  approvedVersion,
  observedVersions,
  operations = ["load"],
}) {
  return freezeDeep({
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  });
}

function alternative(id, setting, snapshots) {
  return freezeDeep({
    id,
    setting,
    evidence: snapshots.map(([operationId, approval]) => ({
      operationId,
      ...(approval === undefined ? {} : { evidence: approval }),
    })),
  });
}

function directDecision(scope, scopeId, alternativeEntry, operation) {
  const snapshot = alternativeEntry.evidence.find(
    (entry) => entry.operationId === operation.id,
  );
  const common = {
    scope,
    scopeId,
    setting: alternativeEntry.setting,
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
  return decideApproval(freezeDeep(facts));
}

function assertMatchesDirect(scope, scopeId, operations, alternatives, grid) {
  assert.equal(grid.cells.length, alternatives.length);
  for (let altIndex = 0; altIndex < alternatives.length; altIndex += 1) {
    const alt = alternatives[altIndex];
    const cell = grid.cells[altIndex];
    assert.equal(cell.alternativeId, alt.id);
    assert.equal(cell.setting, alt.setting);
    assert.equal(cell.results.length, operations.length);
    for (let opIndex = 0; opIndex < operations.length; opIndex += 1) {
      const op = operations[opIndex];
      const row = cell.results[opIndex];
      assert.equal(row.operationId, op.id);
      assert.equal(row.revisionId, op.revisionId);
      assert.equal(row.operation, op.operation);
      assert.deepEqual(row.decision, directDecision(scope, scopeId, alt, op));
    }
  }
}

function indexByAlternative(items, key) {
  return new Map(items.map((item) => [item[key], item]));
}

test("same one-time setting keeps questions separate across shared-revision histories and order swap", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = freezeDeep([
    {
      id: "load-alpha",
      revisionId: "rev-shared",
      operation: "load",
      itemId: "skill:alpha",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "download-alpha",
      revisionId: "rev-shared",
      operation: "download",
      itemId: "skill:alpha",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-beta",
      revisionId: "rev-shared",
      operation: "load",
      itemId: "skill:beta",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ]);

  const historyOld = alternative("history-old", "one-time", [
    [
      "load-alpha",
      evidence({
        setting: "one-time",
        itemId: "skill:alpha",
        approvedVersion: "v1",
        operations: ["load"],
      }),
    ],
    [
      "download-alpha",
      evidence({
        setting: "one-time",
        itemId: "skill:alpha",
        approvedVersion: "v2",
        operations: ["download"],
      }),
    ],
    // load-beta intentionally left unanswered
  ]);

  const historyCurrent = alternative("history-current", "one-time", [
    [
      "load-alpha",
      evidence({
        setting: "one-time",
        itemId: "skill:alpha",
        approvedVersion: "v2",
        operations: ["load"],
      }),
    ],
    // download-alpha intentionally left unanswered
    [
      "load-beta",
      evidence({
        setting: "one-time",
        itemId: "skill:beta",
        approvedVersion: "v2",
        operations: ["load"],
      }),
    ],
  ]);

  const forwardAlts = freezeDeep([historyOld, historyCurrent]);
  const forward = compareApprovalSettingImpact(
    freezeDeep({ scope, scopeId, operations, alternatives: forwardAlts }),
  );
  assertMatchesDirect(scope, scopeId, operations, forwardAlts, forward);

  assert.deepEqual(
    forward.cells.map((cell) => [
      cell.alternativeId,
      cell.results.map((row) => row.decision.outcome),
    ]),
    [
      ["history-old", ["approval-required", "allowed", "approval-required"]],
      ["history-current", ["allowed", "approval-required", "allowed"]],
    ],
  );
  assert.deepEqual(forward.summaries, [
    {
      id: "history-old",
      setting: "one-time",
      questions: 2,
      warnings: 0,
      pauses: 0,
      unverified: 0,
    },
    {
      id: "history-current",
      setting: "one-time",
      questions: 1,
      warnings: 0,
      pauses: 0,
      unverified: 0,
    },
  ]);
  assert.deepEqual(forward.firstDivergence, {
    operationId: "load-alpha",
    revisionId: "rev-shared",
    operation: "load",
    outcomes: [
      { alternativeId: "history-old", outcome: "approval-required" },
      { alternativeId: "history-current", outcome: "allowed" },
    ],
  });

  const reversedAlts = freezeDeep([historyCurrent, historyOld]);
  const reversed = compareApprovalSettingImpact(
    freezeDeep({ scope, scopeId, operations, alternatives: reversedAlts }),
  );
  assertMatchesDirect(scope, scopeId, operations, reversedAlts, reversed);

  const forwardSummaries = indexByAlternative(forward.summaries, "id");
  const reversedSummaries = indexByAlternative(reversed.summaries, "id");
  assert.deepEqual(
    reversedSummaries.get("history-old"),
    forwardSummaries.get("history-old"),
  );
  assert.deepEqual(
    reversedSummaries.get("history-current"),
    forwardSummaries.get("history-current"),
  );
  assert.deepEqual(reversed.firstDivergence, {
    operationId: "load-alpha",
    revisionId: "rev-shared",
    operation: "load",
    outcomes: [
      { alternativeId: "history-current", outcome: "allowed" },
      { alternativeId: "history-old", outcome: "approval-required" },
    ],
  });
});

test("same one-time-plus-updates setting keeps warnings and questions separate when order is exchanged", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = freezeDeep([
    {
      id: "update-load-alpha",
      revisionId: "rev-2",
      operation: "load",
      itemId: "skill:alpha",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "update-download-alpha",
      revisionId: "rev-2",
      operation: "download",
      itemId: "skill:alpha",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "update-load-beta",
      revisionId: "rev-2",
      operation: "load",
      itemId: "skill:beta",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ]);

  const oldHistory = alternative("updates-old", "one-time-plus-updates", [
    [
      "update-load-alpha",
      evidence({
        setting: "one-time-plus-updates",
        itemId: "skill:alpha",
        approvedVersion: "v1",
        operations: ["load"],
      }),
    ],
    [
      "update-download-alpha",
      evidence({
        setting: "one-time-plus-updates",
        itemId: "skill:alpha",
        approvedVersion: "v2",
        operations: ["download"],
      }),
    ],
    // update-load-beta intentionally left unanswered
  ]);

  const currentHistory = alternative(
    "updates-current",
    "one-time-plus-updates",
    [
      [
        "update-load-alpha",
        evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:alpha",
          approvedVersion: "v2",
          operations: ["load"],
        }),
      ],
      // update-download-alpha intentionally left unanswered
      [
        "update-load-beta",
        evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:beta",
          approvedVersion: "v1",
          operations: ["load"],
        }),
      ],
    ],
  );

  const forwardAlts = freezeDeep([oldHistory, currentHistory]);
  const forward = compareApprovalSettingImpact(
    freezeDeep({ scope, scopeId, operations, alternatives: forwardAlts }),
  );
  assertMatchesDirect(scope, scopeId, operations, forwardAlts, forward);

  assert.deepEqual(
    forward.cells.map((cell) => [
      cell.alternativeId,
      cell.results.map((row) => row.decision.outcome),
    ]),
    [
      ["updates-old", ["soft-warning", "allowed", "approval-required"]],
      ["updates-current", ["allowed", "approval-required", "soft-warning"]],
    ],
  );
  assert.deepEqual(forward.summaries, [
    {
      id: "updates-old",
      setting: "one-time-plus-updates",
      questions: 1,
      warnings: 1,
      pauses: 0,
      unverified: 0,
    },
    {
      id: "updates-current",
      setting: "one-time-plus-updates",
      questions: 1,
      warnings: 1,
      pauses: 0,
      unverified: 0,
    },
  ]);
  assert.deepEqual(forward.firstDivergence, {
    operationId: "update-load-alpha",
    revisionId: "rev-2",
    operation: "load",
    outcomes: [
      { alternativeId: "updates-old", outcome: "soft-warning" },
      { alternativeId: "updates-current", outcome: "allowed" },
    ],
  });

  const reversedAlts = freezeDeep([currentHistory, oldHistory]);
  const reversed = compareApprovalSettingImpact(
    freezeDeep({ scope, scopeId, operations, alternatives: reversedAlts }),
  );
  assertMatchesDirect(scope, scopeId, operations, reversedAlts, reversed);

  const forwardCells = indexByAlternative(forward.cells, "alternativeId");
  const reversedCells = indexByAlternative(reversed.cells, "alternativeId");
  assert.deepEqual(
    reversedCells.get("updates-old"),
    forwardCells.get("updates-old"),
  );
  assert.deepEqual(
    reversedCells.get("updates-current"),
    forwardCells.get("updates-current"),
  );
  assert.deepEqual(reversed.firstDivergence, {
    operationId: "update-load-alpha",
    revisionId: "rev-2",
    operation: "load",
    outcomes: [
      { alternativeId: "updates-current", outcome: "allowed" },
      { alternativeId: "updates-old", outcome: "soft-warning" },
    ],
  });
});

test("same never-ask setting preserves distinct observed histories and keeps missing evidence unresolved", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = freezeDeep([
    {
      id: "scope-load-x",
      revisionId: "rev-scope",
      operation: "load",
      itemId: "skill:x",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "scope-download-x",
      revisionId: "rev-scope",
      operation: "download",
      itemId: "skill:x",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "scope-load-y",
      revisionId: "rev-scope",
      operation: "load",
      itemId: "skill:y",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "scope-load-z",
      revisionId: "rev-scope",
      operation: "load",
      itemId: "skill:z",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ]);

  const scopeOld = alternative("scope-old", "never-ask", [
    [
      "scope-load-x",
      evidence({
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId: "skill:x", version: "v1" }],
      }),
    ],
    [
      "scope-download-x",
      evidence({
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId: "skill:x", version: "v2" }],
      }),
    ],
    // scope-load-y intentionally left unanswered
    [
      "scope-load-z",
      evidence({
        setting: "never-ask",
        operations: ["load"],
        // observedVersions intentionally omitted for existing item
      }),
    ],
  ]);

  const scopeCurrent = alternative("scope-current", "never-ask", [
    [
      "scope-load-x",
      evidence({
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId: "skill:x", version: "v2" }],
      }),
    ],
    // scope-download-x intentionally left unanswered
    [
      "scope-load-y",
      evidence({
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId: "skill:y", version: "v1" }],
      }),
    ],
    [
      "scope-load-z",
      evidence({
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId: "skill:z", version: "v2" }],
      }),
    ],
  ]);

  const forwardAlts = freezeDeep([scopeOld, scopeCurrent]);
  const forward = compareApprovalSettingImpact(
    freezeDeep({ scope, scopeId, operations, alternatives: forwardAlts }),
  );
  assertMatchesDirect(scope, scopeId, operations, forwardAlts, forward);

  assert.deepEqual(
    forward.cells.map((cell) => [
      cell.alternativeId,
      cell.results.map((row) => row.decision.outcome),
    ]),
    [
      [
        "scope-old",
        ["soft-warning", "allowed", "approval-required", "unverified"],
      ],
      [
        "scope-current",
        ["allowed", "approval-required", "soft-warning", "allowed"],
      ],
    ],
  );
  assert.deepEqual(forward.summaries, [
    {
      id: "scope-old",
      setting: "never-ask",
      questions: 1,
      warnings: 1,
      pauses: 0,
      unverified: 1,
    },
    {
      id: "scope-current",
      setting: "never-ask",
      questions: 1,
      warnings: 1,
      pauses: 0,
      unverified: 0,
    },
  ]);

  const reversedAlts = freezeDeep([scopeCurrent, scopeOld]);
  const reversed = compareApprovalSettingImpact(
    freezeDeep({ scope, scopeId, operations, alternatives: reversedAlts }),
  );
  assertMatchesDirect(scope, scopeId, operations, reversedAlts, reversed);

  assert.deepEqual(forward.firstDivergence, {
    operationId: "scope-load-x",
    revisionId: "rev-scope",
    operation: "load",
    outcomes: [
      { alternativeId: "scope-old", outcome: "soft-warning" },
      { alternativeId: "scope-current", outcome: "allowed" },
    ],
  });
  assert.deepEqual(reversed.firstDivergence, {
    operationId: "scope-load-x",
    revisionId: "rev-scope",
    operation: "load",
    outcomes: [
      { alternativeId: "scope-current", outcome: "allowed" },
      { alternativeId: "scope-old", outcome: "soft-warning" },
    ],
  });
});

test("new member behaves per wider setting and a failed scan pauses every load regardless of evidence", () => {
  const scope = "belt";
  const scopeId = "belt:writing";
  const operations = freezeDeep([
    {
      id: "new-member-load",
      revisionId: "rev-member",
      operation: "load",
      itemId: "skill:new",
      currentVersion: "v1",
      isNewItem: true,
      scan: "passed",
    },
    {
      id: "new-member-failed-load",
      revisionId: "rev-member",
      operation: "load",
      itemId: "skill:new",
      currentVersion: "v1",
      isNewItem: true,
      scan: "failed",
    },
    {
      id: "existing-failed-load",
      revisionId: "rev-member",
      operation: "load",
      itemId: "skill:existing",
      currentVersion: "v2",
      isNewItem: false,
      scan: "failed",
    },
  ]);

  const updatesUnapproved = alternative(
    "updates-no-new-approval",
    "one-time-plus-updates",
    [
      // new-member-load intentionally left unanswered
      [
        "new-member-failed-load",
        evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:new",
          approvedVersion: "v1",
          operations: ["load"],
        }),
      ],
      [
        "existing-failed-load",
        evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:existing",
          approvedVersion: "v2",
          operations: ["load"],
        }),
      ],
    ],
  );

  const updatesApproved = alternative(
    "updates-approved-new",
    "one-time-plus-updates",
    [
      [
        "new-member-load",
        evidence({
          setting: "one-time-plus-updates",
          itemId: "skill:new",
          approvedVersion: "v1",
          operations: ["load"],
        }),
      ],
      // failed loads left unanswered to confirm failed scan pauses even without evidence
    ],
  );

  const scopeGrant = alternative("scope-covered", "never-ask", [
    [
      "new-member-load",
      evidence({
        setting: "never-ask",
        operations: ["load"],
      }),
    ],
    [
      "new-member-failed-load",
      evidence({
        setting: "never-ask",
        operations: ["load"],
      }),
    ],
    [
      "existing-failed-load",
      evidence({
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId: "skill:existing", version: "v2" }],
      }),
    ],
  ]);

  const scopeUnanswered = alternative("scope-missing-evidence", "never-ask", [
    // all snapshots intentionally omitted
  ]);

  const forwardAlts = freezeDeep([
    updatesUnapproved,
    updatesApproved,
    scopeGrant,
    scopeUnanswered,
  ]);
  const forward = compareApprovalSettingImpact(
    freezeDeep({ scope, scopeId, operations, alternatives: forwardAlts }),
  );
  assertMatchesDirect(scope, scopeId, operations, forwardAlts, forward);

  assert.deepEqual(
    forward.cells.map((cell) => [
      cell.alternativeId,
      cell.results.map((row) => row.decision.outcome),
    ]),
    [
      ["updates-no-new-approval", ["approval-required", "paused", "paused"]],
      ["updates-approved-new", ["allowed", "paused", "paused"]],
      ["scope-covered", ["allowed", "paused", "paused"]],
      ["scope-missing-evidence", ["approval-required", "paused", "paused"]],
    ],
  );
  for (const cell of forward.cells) {
    assert.equal(cell.results[1].decision.requiresHumanApproval, true);
    assert.equal(cell.results[2].decision.requiresHumanApproval, true);
  }
  assert.deepEqual(forward.summaries, [
    {
      id: "updates-no-new-approval",
      setting: "one-time-plus-updates",
      questions: 1,
      warnings: 0,
      pauses: 2,
      unverified: 0,
    },
    {
      id: "updates-approved-new",
      setting: "one-time-plus-updates",
      questions: 0,
      warnings: 0,
      pauses: 2,
      unverified: 0,
    },
    {
      id: "scope-covered",
      setting: "never-ask",
      questions: 0,
      warnings: 0,
      pauses: 2,
      unverified: 0,
    },
    {
      id: "scope-missing-evidence",
      setting: "never-ask",
      questions: 1,
      warnings: 0,
      pauses: 2,
      unverified: 0,
    },
  ]);

  const reversedAlts = freezeDeep([...forwardAlts].reverse());
  const reversed = compareApprovalSettingImpact(
    freezeDeep({ scope, scopeId, operations, alternatives: reversedAlts }),
  );
  assertMatchesDirect(scope, scopeId, operations, reversedAlts, reversed);

  assert.deepEqual(forward.firstDivergence, {
    operationId: "new-member-load",
    revisionId: "rev-member",
    operation: "load",
    outcomes: [
      {
        alternativeId: "updates-no-new-approval",
        outcome: "approval-required",
      },
      { alternativeId: "updates-approved-new", outcome: "allowed" },
      { alternativeId: "scope-covered", outcome: "allowed" },
      { alternativeId: "scope-missing-evidence", outcome: "approval-required" },
    ],
  });
  assert.deepEqual(reversed.firstDivergence, {
    operationId: "new-member-load",
    revisionId: "rev-member",
    operation: "load",
    outcomes: [
      { alternativeId: "scope-missing-evidence", outcome: "approval-required" },
      { alternativeId: "scope-covered", outcome: "allowed" },
      { alternativeId: "updates-approved-new", outcome: "allowed" },
      {
        alternativeId: "updates-no-new-approval",
        outcome: "approval-required",
      },
    ],
  });
});

test("duplicate alternative IDs are rejected even when settings match", () => {
  const operations = freezeDeep([
    {
      id: "load-1",
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:alpha",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
  ]);
  assert.throws(
    () =>
      compareApprovalSettingImpact(
        freezeDeep({
          scope: "belt",
          scopeId: "belt:writing",
          operations,
          alternatives: [
            alternative("same-id", "one-time-plus-updates", []),
            alternative("same-id", "one-time-plus-updates", []),
          ],
        }),
      ),
    TypeError,
  );
});
