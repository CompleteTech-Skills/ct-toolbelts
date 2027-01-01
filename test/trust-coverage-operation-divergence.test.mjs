import test from "node:test";
import assert from "node:assert/strict";
import { trustWarning } from "../packages/core/src/trust-levels.ts";
import { compareTrustOperationDivergence } from "../packages/core/src/trust-coverage-operation-divergence.ts";

const baseItem = Object.freeze({
  itemId: "skill:writer",
  version: "v2",
  isNewItem: false,
  scan: "passed",
  source: "skills.example",
  publisher: Object.freeze({ status: "official", providerId: "writer-org" }),
  commitOnDefaultBranch: true,
});

function grant(scope, scopeId, overrides = {}) {
  return Object.freeze({
    valid: true,
    scope,
    scopeId,
    setting: "one-time",
    operations: Object.freeze(["download", "load"]),
    itemId: baseItem.itemId,
    approvedVersion: baseItem.version,
    ...overrides,
  });
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const result = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of permutations(rest)) {
      result.push([items[i], ...perm]);
    }
  }
  return result;
}

test("source granting one operation alongside provider covering the other", () => {
  const sourceDownloadOnly = grant("source", "skills.example", {
    operations: Object.freeze(["download"]),
  });
  const providerLoadOnly = grant("provider", "writer-org", {
    operations: Object.freeze(["load"]),
  });

  // Both covered with the same outcome ("allowed")
  const bothAllowed = compareTrustOperationDivergence(baseItem, [
    sourceDownloadOnly,
    providerLoadOnly,
  ]);
  assert.equal(bothAllowed.download?.outcome, "allowed");
  assert.equal(bothAllowed.load?.outcome, "allowed");
  assert.equal(bothAllowed.diverges, false);
  assert.equal(bothAllowed.divergenceKind, "none");
  assert.equal(bothAllowed.noMatchingScope, false);
  assert.deepEqual(bothAllowed.scopeWarnings, [
    {
      scope: "provider",
      scopeId: "writer-org",
      warning: trustWarning("provider", "writer-org"),
    },
    {
      scope: "source",
      scopeId: "skills.example",
      warning: trustWarning("source", "skills.example"),
    },
  ]);

  // Different outcomes across download and load
  const sourceDownloadUpdate = grant("source", "skills.example", {
    setting: "one-time-plus-updates",
    operations: Object.freeze(["download"]),
    approvedVersion: "v1",
  });
  const divergent = compareTrustOperationDivergence(baseItem, [
    sourceDownloadUpdate,
    providerLoadOnly,
  ]);
  assert.equal(divergent.download?.outcome, "soft-warning");
  assert.equal(divergent.load?.outcome, "allowed");
  assert.equal(divergent.diverges, true);
  assert.equal(divergent.divergenceKind, "outcome-differs");
  assert.equal(divergent.noMatchingScope, false);

  // Reverse: source allows load only (one-time), provider allows download only
  const sourceLoadOnly = grant("source", "skills.example", {
    operations: Object.freeze(["load"]),
  });
  const providerDownloadMissingUpdate = grant("provider", "writer-org", {
    setting: "one-time-plus-updates",
    operations: Object.freeze(["download"]),
    approvedVersion: "v1",
  });
  const reversed = compareTrustOperationDivergence(baseItem, [
    sourceLoadOnly,
    providerDownloadMissingUpdate,
  ]);
  assert.equal(reversed.download?.outcome, "soft-warning");
  assert.equal(reversed.load?.outcome, "allowed");
  assert.equal(reversed.diverges, true);
  assert.equal(reversed.divergenceKind, "outcome-differs");

  // never-ask load grant on source also covers download, avoiding divergence
  const sourceNeverAskLoad = grant("source", "skills.example", {
    setting: "never-ask",
    operations: Object.freeze(["load"]),
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: Object.freeze([
      Object.freeze({ itemId: baseItem.itemId, version: baseItem.version }),
    ]),
  });
  const neverAskResult = compareTrustOperationDivergence(baseItem, [
    sourceNeverAskLoad,
  ]);
  assert.equal(neverAskResult.download?.outcome, "allowed");
  assert.equal(neverAskResult.load?.outcome, "allowed");
  assert.equal(neverAskResult.diverges, false);
});

test("same skill found on two sources is evaluated separately", () => {
  const sourceAGrant = grant("source", "alpha.example", {
    operations: Object.freeze(["download", "load"]),
  });
  const onAlpha = compareTrustOperationDivergence(
    { ...baseItem, source: "alpha.example" },
    [sourceAGrant],
  );
  const onBeta = compareTrustOperationDivergence(
    { ...baseItem, source: "beta.example" },
    [sourceAGrant],
  );

  assert.equal(onAlpha.source, "alpha.example");
  assert.equal(onAlpha.download?.outcome, "allowed");
  assert.equal(onAlpha.load?.outcome, "allowed");
  assert.equal(onAlpha.noMatchingScope, false);
  assert.equal(onAlpha.diverges, false);

  assert.equal(onBeta.source, "beta.example");
  assert.equal(onBeta.download, null);
  assert.equal(onBeta.load, null);
  assert.equal(onBeta.noMatchingScope, true);
  assert.equal(onBeta.diverges, false);
  assert.equal(onBeta.divergenceKind, "none");
  assert.deepEqual(onBeta.scopeWarnings, [
    {
      scope: "source",
      scopeId: "alpha.example",
      warning: trustWarning("source", "alpha.example"),
    },
  ]);
});

test("changed publisher under every scope", () => {
  const changedPublishers = [
    Object.freeze({ status: "unofficial" }),
    Object.freeze({ status: "unknown" }),
    Object.freeze({ status: "official", providerId: "other-org" }),
  ];

  const scopedCases = [
    {
      scope: "skill",
      scopeId: baseItem.itemId,
      expectedOutcome: "allowed",
      expectedWarning: trustWarning("skill", baseItem.itemId),
    },
    {
      scope: "provider",
      scopeId: "writer-org",
      expectedOutcome: null,
      expectedWarning: trustWarning("provider", "writer-org"),
    },
    {
      scope: "source",
      scopeId: "skills.example",
      expectedOutcome: "allowed",
      expectedWarning: trustWarning("source", "skills.example"),
    },
    {
      scope: "belt",
      scopeId: "belt:one",
      expectedOutcome: null,
      expectedWarning: null,
    },
    {
      scope: "organization",
      scopeId: "writer-org",
      expectedOutcome: null,
      expectedWarning: null,
    },
  ];

  for (const publisher of changedPublishers) {
    for (const entry of scopedCases) {
      const result = compareTrustOperationDivergence(
        { ...baseItem, publisher },
        [grant(entry.scope, entry.scopeId)],
      );
      assert.equal(result.download?.outcome ?? null, entry.expectedOutcome);
      assert.equal(result.load?.outcome ?? null, entry.expectedOutcome);
      assert.equal(result.noMatchingScope, entry.expectedOutcome === null);
      assert.equal(result.diverges, false);
      assert.deepEqual(result.scopeWarnings, [
        {
          scope: entry.scope,
          scopeId: entry.scopeId,
          warning: entry.expectedWarning,
        },
      ]);
    }
  }

  // Publisher change removes provider load coverage while source keeps download allowed
  const sourceDownloadOnly = grant("source", "skills.example", {
    operations: Object.freeze(["download"]),
  });
  const providerLoadOnly = grant("provider", "writer-org", {
    operations: Object.freeze(["load"]),
  });
  const droppedProvider = compareTrustOperationDivergence(
    { ...baseItem, publisher: Object.freeze({ status: "unofficial" }) },
    [sourceDownloadOnly, providerLoadOnly],
  );
  assert.equal(droppedProvider.download?.outcome, "allowed");
  assert.equal(droppedProvider.load?.outcome, "approval-required");
  assert.equal(droppedProvider.diverges, true);
  assert.equal(droppedProvider.divergenceKind, "outcome-differs");
  assert.equal(droppedProvider.noMatchingScope, false);
});

test("failed scan pauses both operations under every scope and without grants", () => {
  const failedItem = { ...baseItem, scan: "failed" };
  const scopeGrants = [
    grant("skill", baseItem.itemId),
    grant("provider", "writer-org"),
    grant("source", "skills.example"),
    grant("belt", "belt:one"),
    grant("organization", "writer-org"),
  ];

  const noGrantsResult = compareTrustOperationDivergence(failedItem, []);
  assert.equal(noGrantsResult.download?.outcome, "paused");
  assert.equal(noGrantsResult.load?.outcome, "paused");
  assert.equal(noGrantsResult.download?.requiresHumanApproval, true);
  assert.equal(noGrantsResult.load?.requiresHumanApproval, true);
  assert.equal(noGrantsResult.diverges, false);
  assert.equal(noGrantsResult.noMatchingScope, false);
  assert.deepEqual(noGrantsResult.scopeWarnings, []);

  for (const entry of scopeGrants) {
    const result = compareTrustOperationDivergence(failedItem, [entry]);
    assert.equal(result.download?.outcome, "paused");
    assert.equal(result.load?.outcome, "paused");
    assert.equal(result.diverges, false);
    assert.equal(result.noMatchingScope, false);
    const expectedWarning =
      entry.scope === "skill" ||
      entry.scope === "provider" ||
      entry.scope === "source"
        ? trustWarning(entry.scope, entry.scopeId)
        : null;
    assert.deepEqual(result.scopeWarnings, [
      {
        scope: entry.scope,
        scopeId: entry.scopeId,
        warning: expectedWarning,
      },
    ]);
  }

  // Even a new item with never-ask source trust pauses on failed scan
  const failedNew = compareTrustOperationDivergence(
    { ...failedItem, isNewItem: true },
    [grant("source", "skills.example", { setting: "never-ask" })],
  );
  assert.equal(failedNew.download?.outcome, "paused");
  assert.equal(failedNew.load?.outcome, "paused");
  assert.equal(failedNew.diverges, false);
});

test("no matching scope cases report null outcomes and preserve warnings", () => {
  const empty = compareTrustOperationDivergence(baseItem, []);
  assert.equal(empty.download, null);
  assert.equal(empty.load, null);
  assert.equal(empty.diverges, false);
  assert.equal(empty.divergenceKind, "none");
  assert.equal(empty.noMatchingScope, true);
  assert.deepEqual(empty.scopeWarnings, []);

  const missingSource = compareTrustOperationDivergence(
    { ...baseItem, source: null },
    [grant("source", "skills.example")],
  );
  assert.equal(missingSource.download, null);
  assert.equal(missingSource.load, null);
  assert.equal(missingSource.noMatchingScope, true);
  assert.deepEqual(missingSource.scopeWarnings, [
    {
      scope: "source",
      scopeId: "skills.example",
      warning: trustWarning("source", "skills.example"),
    },
  ]);

  const offDefaultBranch = compareTrustOperationDivergence(
    { ...baseItem, commitOnDefaultBranch: false },
    [grant("provider", "writer-org")],
  );
  assert.equal(offDefaultBranch.download, null);
  assert.equal(offDefaultBranch.load, null);
  assert.equal(offDefaultBranch.noMatchingScope, true);
  assert.deepEqual(offDefaultBranch.scopeWarnings, [
    {
      scope: "provider",
      scopeId: "writer-org",
      warning: trustWarning("provider", "writer-org"),
    },
  ]);
});

test("missing scan before download diverges from load when both scopes match", () => {
  const beforeScan = compareTrustOperationDivergence(
    { ...baseItem, scan: "missing" },
    [grant("source", "skills.example")],
  );
  assert.equal(beforeScan.download?.outcome, "allowed");
  assert.equal(beforeScan.load?.outcome, "unverified");
  assert.equal(beforeScan.diverges, true);
  assert.equal(beforeScan.divergenceKind, "outcome-differs");
  assert.equal(beforeScan.noMatchingScope, false);
});

test("order independence for distinct outcomes and deterministic warnings", () => {
  const grants = [
    // approval-required for download, approval-required for load (version mismatch)
    grant("skill", baseItem.itemId, {
      setting: "one-time",
      approvedVersion: "v1",
    }),
    // soft-warning for download only (update covered), approval-required for load
    grant("provider", "writer-org", {
      setting: "one-time-plus-updates",
      operations: Object.freeze(["download"]),
      approvedVersion: "v1",
    }),
    // allowed for download only (exact version)
    grant("source", "skills.example", {
      setting: "one-time",
      operations: Object.freeze(["download"]),
      approvedVersion: "v2",
    }),
  ];

  const allOrders = permutations(grants);
  const baseline = compareTrustOperationDivergence(baseItem, allOrders[0]);
  assert.equal(baseline.download?.outcome, "allowed");
  assert.equal(baseline.load?.outcome, "approval-required");
  assert.equal(baseline.diverges, true);
  assert.equal(baseline.divergenceKind, "outcome-differs");

  for (const order of allOrders.slice(1)) {
    const current = compareTrustOperationDivergence(baseItem, order);
    assert.equal(current.download?.outcome, baseline.download?.outcome);
    assert.equal(current.load?.outcome, baseline.load?.outcome);
    assert.equal(current.diverges, baseline.diverges);
    assert.equal(current.divergenceKind, baseline.divergenceKind);
    assert.equal(current.noMatchingScope, baseline.noMatchingScope);
    assert.deepEqual(current.scopeWarnings, baseline.scopeWarnings);
  }
});

test("result is read-only and deduplicates identical scope warnings", () => {
  const duplicateGrants = Object.freeze([
    grant("source", "skills.example", {
      operations: Object.freeze(["download"]),
    }),
    grant("source", "skills.example", {
      operations: Object.freeze(["load"]),
    }),
  ]);
  const before = structuredClone(duplicateGrants);
  const result = compareTrustOperationDivergence(baseItem, duplicateGrants);

  assert.deepEqual(duplicateGrants, before);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.scopeWarnings), true);
  assert.equal(result.scopeWarnings.length, 1);
  assert.deepEqual(result.scopeWarnings[0], {
    scope: "source",
    scopeId: "skills.example",
    warning: trustWarning("source", "skills.example"),
  });
});
