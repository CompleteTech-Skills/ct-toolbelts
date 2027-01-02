import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCOPE_OMISSION_QUERIES,
  INDEX_REBUILD_SCOPE_OMISSION_ENTRY_COUNT,
  buildScopeOmissionFixture,
  measureIndexRebuildScopeOmissionCost,
} from "../packages/core/src/index-rebuild-scope-omission-cost.ts";

function makeEntry(overrides = {}) {
  return {
    id: overrides.id ?? "skill:alpha",
    name: overrides.name ?? "Alpha Skill",
    description: overrides.description ?? "SECRET-DESC-DO-NOT-LEAK",
    version: overrides.version ?? "1.0.0",
    kind: overrides.kind ?? { value: "skill", origin: "stated" },
    category: overrides.category ?? {
      value: "testing-and-quality",
      origin: "stated",
    },
    tasks: overrides.tasks ?? {
      value: [{ verb: "measure", object: "local index" }],
      origin: "worked-out",
    },
    useCases: overrides.useCases ?? {
      value: ["offline measurement"],
      origin: "stated",
    },
    sources: overrides.sources ?? { value: ["site-a"], origin: "stated" },
    sourceTags: overrides.sourceTags ?? ["synthetic"],
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
  };
}

function assertNoDescriptions(report) {
  const serialized = JSON.stringify(report);
  assert.ok(
    !serialized.includes("description"),
    "report must not contain description keys",
  );
  assert.ok(
    !serialized.includes("SECRET-DESC-DO-NOT-LEAK"),
    "report must not reproduce description text",
  );
}

test("distinguishes missing IDs from version, provenance, and private changes without descriptions", async () => {
  const batches = [
    {
      scope: "site:public",
      entries: [
        makeEntry({
          id: "skill:exclusive-public",
          description: "SECRET-DESC-DO-NOT-LEAK exclusive public",
          sources: { value: ["site-public"], origin: "stated" },
        }),
        makeEntry({
          id: "skill:version-shared",
          description: "SECRET-DESC-DO-NOT-LEAK version v1",
          version: "1.0.0",
          sources: { value: ["site-public"], origin: "worked-out" },
          category: { value: "testing-and-quality", origin: "worked-out" },
        }),
        makeEntry({
          id: "skill:private-overlay",
          description: "SECRET-DESC-DO-NOT-LEAK public copy",
          private: false,
          sources: { value: ["site-public"], origin: "stated" },
        }),
        makeEntry({
          id: "skill:stable-shared",
          description: "SECRET-DESC-DO-NOT-LEAK stable",
          sources: { value: ["shared-source"], origin: "stated" },
        }),
      ],
    },
    {
      scope: "site:override",
      entries: [
        makeEntry({
          id: "skill:exclusive-override",
          description: "SECRET-DESC-DO-NOT-LEAK exclusive override",
          sources: { value: ["site-override"], origin: "stated" },
        }),
        makeEntry({
          id: "skill:version-shared",
          description: "SECRET-DESC-DO-NOT-LEAK version v2",
          version: "2.0.0",
          sources: { value: ["site-override"], origin: "stated" },
          category: { value: "testing-and-quality", origin: "stated" },
        }),
        makeEntry({
          id: "skill:private-overlay",
          description: "SECRET-DESC-DO-NOT-LEAK private copy",
          private: true,
          version: "1.0.0",
          sources: { value: ["site-override"], origin: "stated" },
        }),
        makeEntry({
          id: "skill:stable-shared",
          description: "SECRET-DESC-DO-NOT-LEAK stable",
          sources: { value: ["shared-source"], origin: "stated" },
        }),
      ],
    },
    {
      scope: "memory:ephemeral",
      entries: [
        makeEntry({
          id: "skill:memory-only",
          description: "SECRET-DESC-DO-NOT-LEAK memory only",
          mayBeSaved: false,
          private: false,
          sources: { value: ["memory"], origin: "worked-out" },
        }),
      ],
    },
  ];

  let tick = 0;
  const report = await measureIndexRebuildScopeOmissionCost(batches, {
    clock: () => tick++ * 3,
  });

  assertNoDescriptions(report);
  assert.deepEqual(report.scopes, [
    "site:public",
    "site:override",
    "memory:ephemeral",
  ]);
  assert.equal(report.reference.distinctEntries, 6);
  assert.equal(report.reference.shareableEntries, 5);
  assert.equal(report.reference.memoryOnlyEntries, 1);
  assert.ok(report.reference.serializedBytes > 0);
  assert.equal(report.reference.savedRecords, 7);
  assert.equal(
    report.reference.searchTiming.length,
    DEFAULT_SCOPE_OMISSION_QUERIES.length,
  );

  const omitOverride = report.omissions.find(
    (entry) => entry.omittedScope === "site:override",
  );
  assert.ok(omitOverride);
  assert.deepEqual(omitOverride.missingIds, ["skill:exclusive-override"]);
  assert.deepEqual(omitOverride.shareableMissingIds, [
    "skill:exclusive-override",
  ]);
  assert.deepEqual(omitOverride.changedVersionIds, ["skill:version-shared"]);
  assert.deepEqual(omitOverride.changedProvenanceIds, [
    "skill:private-overlay",
    "skill:version-shared",
  ]);
  assert.deepEqual(omitOverride.changedPrivateIds, ["skill:private-overlay"]);
  assert.deepEqual(omitOverride.newlyShareableIds, ["skill:private-overlay"]);
  assert.deepEqual(omitOverride.noLongerShareableIds, []);
  assert.deepEqual(omitOverride.changedIds, [
    "skill:private-overlay",
    "skill:version-shared",
  ]);
  assert.equal(omitOverride.unchangedCount, 3);
  assert.equal(omitOverride.counts.missing, 1);
  assert.equal(omitOverride.counts.surviving, 5);
  assert.equal(omitOverride.counts.changed, 2);
  assert.equal(omitOverride.counts.changedVersion, 1);
  assert.equal(omitOverride.counts.changedProvenance, 2);
  assert.equal(omitOverride.counts.changedPrivate, 1);
  assert.equal(omitOverride.counts.newlyShareable, 1);

  const privateChange = omitOverride.changedEntries.find(
    (entry) => entry.id === "skill:private-overlay",
  );
  assert.ok(privateChange);
  assert.deepEqual(privateChange.private, { before: true, after: false });
  assert.equal(privateChange.shareableBefore, false);
  assert.equal(privateChange.shareableAfter, true);

  const versionChange = omitOverride.changedEntries.find(
    (entry) => entry.id === "skill:version-shared",
  );
  assert.ok(versionChange);
  assert.deepEqual(versionChange.version, { before: "2.0.0", after: "1.0.0" });
  assert.deepEqual(versionChange.provenanceOrigins?.category, {
    from: "stated",
    to: "worked-out",
  });
  assert.deepEqual(versionChange.lostSources, ["site-override"]);

  const omitMemory = report.omissions.find(
    (entry) => entry.omittedScope === "memory:ephemeral",
  );
  assert.ok(omitMemory);
  assert.deepEqual(omitMemory.missingIds, ["skill:memory-only"]);
  assert.equal(omitMemory.memoryOnlyEntries, 0);
  assert.equal(omitMemory.serializedBytes, report.reference.serializedBytes);

  assert.deepEqual(report.restored, {
    restoredAllIdsMatch: true,
    restoredShareableIdsMatch: true,
    restoredEntriesMatch: true,
    restoredShareableMatch: true,
    restoredSerializedBytes: report.reference.serializedBytes,
    restoredSavedRecords: report.reference.savedRecords,
    missingAfterRestoreIds: [],
    extraAfterRestoreIds: [],
    changedAfterRestoreIds: [],
  });
});

test("handles a single scope omission and restores the reference completely", async () => {
  const batches = [
    {
      scope: "only-scope",
      entries: [
        makeEntry({
          id: "skill:solo",
          description: "SECRET-DESC-DO-NOT-LEAK solo",
        }),
      ],
    },
  ];

  const report = await measureIndexRebuildScopeOmissionCost(batches);
  assertNoDescriptions(report);
  assert.equal(report.omissions.length, 1);
  assert.deepEqual(report.omissions[0].missingIds, ["skill:solo"]);
  assert.equal(report.omissions[0].distinctEntries, 0);
  assert.equal(report.omissions[0].shareableEntries, 0);
  assert.equal(report.restored.restoredAllIdsMatch, true);
  assert.equal(report.restored.restoredShareableIdsMatch, true);
  assert.equal(report.restored.restoredEntriesMatch, true);
  assert.equal(report.restored.restoredShareableMatch, true);
});

test("runs the deterministic 10,000-entry fixture with overlapping scopes, memory-only items, and a changed private copy", async () => {
  const fixture = buildScopeOmissionFixture();
  const report = await measureIndexRebuildScopeOmissionCost(fixture);

  assertNoDescriptions(report);
  assert.equal(
    report.reference.distinctEntries,
    INDEX_REBUILD_SCOPE_OMISSION_ENTRY_COUNT,
  );
  assert.ok(report.reference.memoryOnlyEntries > 0);
  assert.ok(report.reference.serializedBytes > 0);
  assert.ok(report.reference.savedRecords > 0);
  assert.equal(report.scopes.length, 4);
  assert.equal(report.omissions.length, 4);

  for (const omission of report.omissions) {
    assert.ok(omission.counts.missing > 0);
    assert.ok(omission.counts.surviving > 0);
    assert.equal(
      omission.counts.missing + omission.counts.surviving,
      report.reference.distinctEntries,
    );
    assert.ok(omission.serializedBytes >= 0);
    assert.equal(
      omission.searchTiming.length,
      DEFAULT_SCOPE_OMISSION_QUERIES.length,
    );
    for (const timing of omission.searchTiming) {
      assert.ok(Number.isFinite(timing.elapsedMs) && timing.elapsedMs >= 0);
      assert.ok(
        Number.isSafeInteger(timing.totalHits) && timing.totalHits >= 0,
      );
      assert.ok(
        Number.isSafeInteger(timing.shareableHits) && timing.shareableHits >= 0,
      );
    }
  }

  // Omitting the private-overlay scope must reveal the changed private copy.
  const omitPrivateScope = report.omissions.find((entry) =>
    entry.omittedScope.includes("private"),
  );
  assert.ok(omitPrivateScope);
  assert.ok(omitPrivateScope.counts.changedPrivate > 0);
  assert.ok(omitPrivateScope.counts.newlyShareable > 0);

  // Omitting the memory-only scope must drop memory-only items without losing saved records.
  const omitMemoryScope = report.omissions.find((entry) =>
    entry.omittedScope.includes("memory"),
  );
  assert.ok(omitMemoryScope);
  assert.ok(omitMemoryScope.counts.missing > 0);
  assert.equal(omitMemoryScope.memoryOnlyEntries, 0);

  // Full rebuild must restore exact reference results.
  assert.equal(report.restored.restoredAllIdsMatch, true);
  assert.equal(report.restored.restoredShareableIdsMatch, true);
  assert.equal(report.restored.restoredEntriesMatch, true);
  assert.equal(report.restored.restoredShareableMatch, true);
  assert.equal(
    report.restored.restoredSerializedBytes,
    report.reference.serializedBytes,
  );
  assert.equal(
    report.restored.restoredSavedRecords,
    report.reference.savedRecords,
  );
  assert.deepEqual(report.restored.missingAfterRestoreIds, []);
  assert.deepEqual(report.restored.extraAfterRestoreIds, []);
  assert.deepEqual(report.restored.changedAfterRestoreIds, []);
});

test("rejects invalid batches and fixture counts without side effects", async () => {
  await assert.rejects(
    () => measureIndexRebuildScopeOmissionCost([]),
    TypeError,
  );
  await assert.rejects(
    () =>
      measureIndexRebuildScopeOmissionCost([
        { scope: "dup", entries: [makeEntry()] },
        { scope: "dup", entries: [makeEntry({ id: "skill:two" })] },
      ]),
    TypeError,
  );
  await assert.rejects(
    () =>
      measureIndexRebuildScopeOmissionCost([
        { scope: "   ", entries: [makeEntry()] },
      ]),
    TypeError,
  );
  assert.throws(() => buildScopeOmissionFixture({ entryCount: 9 }), RangeError);
  assert.throws(
    () => buildScopeOmissionFixture({ entryCount: 10.5 }),
    RangeError,
  );
});
