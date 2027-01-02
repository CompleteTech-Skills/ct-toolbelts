import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";

function buildFacts(scope, scopeId, setting, operation, evidence) {
  const common = { scope, scopeId, setting, evidence };
  if (operation.operation === "search") {
    return {
      ...common,
      operation: "search",
      ...(operation.itemId === undefined ? {} : { itemId: operation.itemId }),
      ...(operation.currentVersion === undefined
        ? {}
        : { currentVersion: operation.currentVersion }),
      ...(operation.isNewItem === undefined
        ? {}
        : { isNewItem: operation.isNewItem }),
      ...(operation.scan === undefined ? {} : { scan: operation.scan }),
    };
  }
  return {
    ...common,
    operation: operation.operation,
    itemId: operation.itemId ?? "",
    currentVersion: operation.currentVersion ?? "",
    isNewItem: operation.isNewItem,
    scan: operation.scan ?? "missing",
  };
}

function assertMatchesIndividualDecisions(input, grid) {
  assert.equal(grid.cells.length, input.alternatives.length);
  for (let altIndex = 0; altIndex < input.alternatives.length; altIndex += 1) {
    const alternative = input.alternatives[altIndex];
    const cell = grid.cells[altIndex];
    assert.equal(cell.alternativeId, alternative.id);
    assert.equal(cell.setting, alternative.setting);
    assert.equal(cell.results.length, input.operations.length);

    const byOpId = new Map(
      alternative.evidence.map((snapshot) => [
        snapshot.operationId,
        snapshot.evidence,
      ]),
    );

    for (let opIndex = 0; opIndex < input.operations.length; opIndex += 1) {
      const operation = input.operations[opIndex];
      const row = cell.results[opIndex];
      const expected = decideApproval(
        buildFacts(
          input.scope,
          input.scopeId,
          alternative.setting,
          operation,
          byOpId.get(operation.id),
        ),
      );
      assert.equal(row.operationId, operation.id);
      assert.equal(row.revisionId, operation.revisionId);
      assert.equal(row.operation, operation.operation);
      assert.deepEqual(row.decision, expected);
    }
  }
}

function createCountedEvidence(baseEvidence, observedEntries) {
  let propertyReads = 0;
  let itemIdReads = 0;
  let versionReads = 0;
  let elementReads = 0;

  const countedEntries = observedEntries.map((entry) => {
    if (entry === null || typeof entry !== "object") {
      return entry;
    }
    return {
      get itemId() {
        itemIdReads += 1;
        return entry.itemId;
      },
      get version() {
        versionReads += 1;
        return entry.version;
      },
    };
  });

  const observedArray = new Proxy(countedEntries, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        elementReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const evidence = {
    ...baseEvidence,
    get observedVersions() {
      propertyReads += 1;
      return observedArray;
    },
  };

  return {
    evidence,
    counts: () => ({
      propertyReads,
      elementReads,
      itemIdReads,
      versionReads,
    }),
    replaceEntries(nextEntries) {
      countedEntries.length = 0;
      for (const entry of nextEntries) {
        if (entry === null || typeof entry !== "object") {
          countedEntries.push(entry);
        } else {
          countedEntries.push({
            get itemId() {
              itemIdReads += 1;
              return entry.itemId;
            },
            get version() {
              versionReads += 1;
              return entry.version;
            },
          });
        }
      }
    },
  };
}

test("shared observedVersions list is read once per evidence object across many operations", () => {
  const entries = [
    { itemId: "skill:alpha", version: "1.0.0" },
    { itemId: "skill:beta", version: "2.0.0" },
    { itemId: "skill:gamma", version: "3.0.0" },
    { itemId: "skill:delta", version: "4.0.0" },
    { itemId: "skill:epsilon", version: "5.0.0" },
  ];
  const counted = createCountedEvidence(
    {
      valid: true,
      scope: "belt",
      scopeId: "belt:core",
      setting: "never-ask",
      operations: ["search", "download", "load", "unload"],
    },
    entries,
  );

  const operations = [
    {
      id: "op-search",
      revisionId: "r1",
      operation: "search",
      itemId: "skill:alpha",
    },
    {
      id: "op-download-alpha",
      revisionId: "r1",
      operation: "download",
      itemId: "skill:alpha",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "op-load-alpha",
      revisionId: "r1",
      operation: "load",
      itemId: "skill:alpha",
      currentVersion: "1.0.1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "op-load-beta",
      revisionId: "r2",
      operation: "load",
      itemId: "skill:beta",
      currentVersion: "2.0.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "op-load-new",
      revisionId: "r2",
      operation: "load",
      itemId: "skill:new",
      currentVersion: "1.0.0",
      isNewItem: true,
      scan: "passed",
    },
    {
      id: "op-load-missing",
      revisionId: "r2",
      operation: "load",
      itemId: "skill:unknown",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "op-load-failed",
      revisionId: "r3",
      operation: "load",
      itemId: "skill:gamma",
      currentVersion: "3.0.0",
      isNewItem: false,
      scan: "failed",
    },
    {
      id: "op-unload-gamma",
      revisionId: "r3",
      operation: "unload",
      itemId: "skill:gamma",
      currentVersion: "3.0.0",
      isNewItem: false,
      scan: "passed",
    },
  ];

  const input = {
    scope: "belt",
    scopeId: "belt:core",
    operations,
    alternatives: [
      {
        id: "scope-never-ask",
        setting: "never-ask",
        evidence: operations.map((op) => ({
          operationId: op.id,
          evidence: counted.evidence,
        })),
      },
    ],
  };

  const grid = compareApprovalSettingImpact(input);
  const after = counted.counts();

  assert.equal(after.propertyReads, 1);
  assert.equal(after.elementReads, entries.length);
  assert.equal(after.itemIdReads, entries.length);
  assert.equal(after.versionReads, entries.length);

  assert.deepEqual(
    grid.cells[0].results.map((r) => r.decision.outcome),
    [
      "allowed",
      "allowed",
      "soft-warning",
      "allowed",
      "allowed",
      "unverified",
      "paused",
      "allowed",
    ],
  );
  assertMatchesIndividualDecisions(input, grid);
});

test("observedVersions lookup is lazy and never read when earlier checks decide", () => {
  const counted = createCountedEvidence(
    {
      valid: true,
      scope: "provider",
      scopeId: "provider:example",
      setting: "never-ask",
      operations: ["search", "download", "load", "unload"],
    },
    [{ itemId: "skill:bad", version: "   " }],
  );

  const operations = [
    { id: "search", revisionId: "r1", operation: "search" },
    {
      id: "unload",
      revisionId: "r1",
      operation: "unload",
      itemId: "skill:bad",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "failed",
      revisionId: "r1",
      operation: "load",
      itemId: "skill:bad",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "failed",
    },
    {
      id: "disabled",
      revisionId: "r1",
      operation: "load",
      itemId: "skill:bad",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "disabled",
    },
    {
      id: "new-item",
      revisionId: "r1",
      operation: "load",
      itemId: "skill:new",
      currentVersion: "1.0.0",
      isNewItem: true,
      scan: "passed",
    },
  ];

  const input = {
    scope: "provider",
    scopeId: "provider:example",
    operations,
    alternatives: [
      {
        id: "never",
        setting: "never-ask",
        evidence: operations.map((op) => ({
          operationId: op.id,
          evidence: counted.evidence,
        })),
      },
    ],
  };

  const grid = compareApprovalSettingImpact(input);
  assert.deepEqual(counted.counts(), {
    propertyReads: 0,
    elementReads: 0,
    itemIdReads: 0,
    versionReads: 0,
  });
  assert.deepEqual(
    grid.cells[0].results.map((r) => r.decision.outcome),
    ["allowed", "allowed", "paused", "approval-required", "allowed"],
  );
  assertMatchesIndividualDecisions(input, grid);
});

test("preserves duplicate ambiguity for queried item and allows unaffected items", () => {
  const sharedEvidence = {
    valid: true,
    scope: "source",
    scopeId: "source:registry",
    setting: "never-ask",
    operations: ["download", "load"],
    observedVersions: [
      { itemId: "skill:dup", version: "1.0.0" },
      { itemId: "skill:dup", version: "1.0.0" },
      { itemId: "skill:clean", version: "2.0.0" },
    ],
  };

  const operations = [
    {
      id: "dup-load",
      revisionId: "r1",
      operation: "load",
      itemId: "skill:dup",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "dup-download",
      revisionId: "r1",
      operation: "download",
      itemId: "skill:dup",
      currentVersion: "2.0.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "clean-load",
      revisionId: "r1",
      operation: "load",
      itemId: "skill:clean",
      currentVersion: "2.0.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "clean-update",
      revisionId: "r2",
      operation: "load",
      itemId: "skill:clean",
      currentVersion: "2.1.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "dup-new",
      revisionId: "r2",
      operation: "load",
      itemId: "skill:dup",
      currentVersion: "3.0.0",
      isNewItem: true,
      scan: "passed",
    },
  ];

  const input = {
    scope: "source",
    scopeId: "source:registry",
    operations,
    alternatives: [
      {
        id: "never",
        setting: "never-ask",
        evidence: operations.map((op) => ({
          operationId: op.id,
          evidence: sharedEvidence,
        })),
      },
    ],
  };

  const grid = compareApprovalSettingImpact(input);
  assert.deepEqual(
    grid.cells[0].results.map((r) => r.decision.outcome),
    ["unverified", "unverified", "allowed", "soft-warning", "allowed"],
  );
  assert.equal(
    grid.cells[0].results[0].decision.reason,
    "Observed item versions are ambiguous.",
  );
  assertMatchesIndividualDecisions(input, grid);
});

test("invalid observations elsewhere still fail, except failed scans pause first", () => {
  const withBlankEntry = {
    valid: true,
    scope: "organization",
    scopeId: "org:acme",
    setting: "never-ask",
    operations: ["download", "load"],
    observedVersions: [
      { itemId: "skill:dup", version: "1.0.0" },
      { itemId: "skill:dup", version: "2.0.0" },
      { itemId: "skill:other", version: "   " },
    ],
  };

  const sparse = [];
  sparse[0] = { itemId: "skill:ok", version: "1.0.0" };
  sparse.length = 2;
  const withSparseArray = {
    valid: true,
    scope: "organization",
    scopeId: "org:acme",
    setting: "never-ask",
    operations: ["download", "load"],
    observedVersions: sparse,
  };

  const operations = [
    {
      id: "blank-check",
      revisionId: "r1",
      operation: "load",
      itemId: "skill:dup",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "blank-failed-scan",
      revisionId: "r1",
      operation: "load",
      itemId: "skill:dup",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "failed",
    },
    {
      id: "sparse-check",
      revisionId: "r1",
      operation: "load",
      itemId: "skill:ok",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    },
  ];

  const input = {
    scope: "organization",
    scopeId: "org:acme",
    operations,
    alternatives: [
      {
        id: "never",
        setting: "never-ask",
        evidence: [
          { operationId: "blank-check", evidence: withBlankEntry },
          { operationId: "blank-failed-scan", evidence: withBlankEntry },
          { operationId: "sparse-check", evidence: withSparseArray },
        ],
      },
    ],
  };

  const grid = compareApprovalSettingImpact(input);
  assert.deepEqual(
    grid.cells[0].results.map((r) => [r.decision.outcome, r.decision.reason]),
    [
      ["unverified", "Observed item versions are invalid."],
      ["paused", "The security scan failed; the item is paused."],
      ["unverified", "Observed item versions are invalid."],
    ],
  );
  assertMatchesIndividualDecisions(input, grid);
});

test("never shares cached lookups across separate calls when evidence changes", () => {
  const counted = createCountedEvidence(
    {
      valid: true,
      scope: "belt",
      scopeId: "belt:docs",
      setting: "never-ask",
      operations: ["load"],
    },
    [{ itemId: "skill:guide", version: "1.0.0" }],
  );

  const input = {
    scope: "belt",
    scopeId: "belt:docs",
    operations: [
      {
        id: "op1",
        revisionId: "r1",
        operation: "load",
        itemId: "skill:guide",
        currentVersion: "1.0.0",
        isNewItem: false,
        scan: "passed",
      },
      {
        id: "op2",
        revisionId: "r2",
        operation: "load",
        itemId: "skill:guide",
        currentVersion: "1.0.0",
        isNewItem: false,
        scan: "passed",
      },
    ],
    alternatives: [
      {
        id: "never",
        setting: "never-ask",
        evidence: [
          { operationId: "op1", evidence: counted.evidence },
          { operationId: "op2", evidence: counted.evidence },
        ],
      },
    ],
  };

  const first = compareApprovalSettingImpact(input);
  assert.deepEqual(
    first.cells[0].results.map((r) => r.decision.outcome),
    ["allowed", "allowed"],
  );
  assert.equal(counted.counts().propertyReads, 1);

  counted.replaceEntries([{ itemId: "skill:guide", version: "2.0.0" }]);
  const second = compareApprovalSettingImpact(input);
  assert.deepEqual(
    second.cells[0].results.map((r) => r.decision.outcome),
    ["soft-warning", "soft-warning"],
  );
  assert.equal(counted.counts().propertyReads, 2);
  assertMatchesIndividualDecisions(input, second);
});

test("matches individual decisions across all four operations and overlapping names in different scopes", () => {
  const scopes = ["skill", "belt", "provider", "source", "organization"];
  const sharedName = "shared-name";

  for (const scope of scopes) {
    const operations = [
      { id: "search", revisionId: "r1", operation: "search" },
      {
        id: "download",
        revisionId: "r1",
        operation: "download",
        itemId: sharedName,
        currentVersion: "1.0.0",
        isNewItem: false,
        scan: "passed",
      },
      {
        id: "load",
        revisionId: "r1",
        operation: "load",
        itemId: sharedName,
        currentVersion: "1.1.0",
        isNewItem: false,
        scan: "passed",
      },
      {
        id: "unload",
        revisionId: "r1",
        operation: "unload",
        itemId: sharedName,
        currentVersion: "1.1.0",
        isNewItem: false,
        scan: "passed",
      },
    ];

    const wrongScope = scope === "belt" ? "provider" : "belt";
    const neverAskEvidence = {
      valid: true,
      scope,
      scopeId: sharedName,
      setting: "never-ask",
      operations: ["load"],
      observedVersions: [{ itemId: sharedName, version: "1.0.0" }],
    };
    const wrongScopeEvidence = {
      valid: true,
      scope: wrongScope,
      scopeId: sharedName,
      setting: "one-time",
      operations: ["search", "download", "load", "unload"],
      itemId: sharedName,
      approvedVersion: "1.0.0",
    };

    const input = {
      scope,
      scopeId: sharedName,
      operations,
      alternatives: [
        {
          id: "wrong-scope",
          setting: "one-time",
          evidence: operations.map((op) => ({
            operationId: op.id,
            evidence: wrongScopeEvidence,
          })),
        },
        {
          id: "updates",
          setting: "one-time-plus-updates",
          evidence: [
            {
              operationId: "load",
              evidence: {
                valid: true,
                scope,
                scopeId: sharedName,
                setting: "one-time-plus-updates",
                operations: ["load"],
                itemId: sharedName,
                approvedVersion: "1.0.0",
              },
            },
          ],
        },
        {
          id: "never",
          setting: "never-ask",
          evidence: operations.map((op) => ({
            operationId: op.id,
            evidence: neverAskEvidence,
          })),
        },
      ],
    };

    const grid = compareApprovalSettingImpact(input);
    assertMatchesIndividualDecisions(input, grid);
  }
});
