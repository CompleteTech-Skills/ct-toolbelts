import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const SCOPES = [
  {
    scope: "scope-alpha",
    kind: "skill",
    category: "software-development",
    count: 2500,
    keyword: "alphaforge",
  },
  {
    scope: "scope-beta",
    kind: "skill",
    category: "testing-and-quality",
    count: 2500,
    keyword: "betacheck",
  },
  {
    scope: "scope-gamma",
    kind: "tool",
    category: "infrastructure",
    count: 2500,
    keyword: "gammaroute",
  },
  {
    scope: "scope-delta",
    kind: "belt",
    category: "documents-and-files",
    count: 2500,
    keyword: "deltadoc",
  },
];

const TOTAL_ENTRIES = SCOPES.reduce((sum, spec) => sum + spec.count, 0);
const REMOVED_SCOPE = SCOPES[2];
const LONG_PADDING =
  "Synthetic index churn measurement payload covering repeated scope replacement and storage recovery behavior across revisions. ".repeat(
    4,
  );

function buildScopeEntries(spec, revision, variant) {
  const isLong = variant === "long";
  const entries = [];
  for (let i = 0; i < spec.count; i += 1) {
    const padded = String(i).padStart(4, "0");
    const id = `${spec.kind}:synthetic:${spec.scope}:${padded}`;
    const entry = {
      id,
      name: `Synthetic ${spec.keyword} item ${padded}`,
      description: isLong
        ? `${spec.keyword} revision ${revision} long: ${LONG_PADDING}`
        : `${spec.keyword} rev ${revision}`,
      version: revision,
      kind: { value: spec.kind, origin: "stated" },
      category: { value: spec.category, origin: "stated" },
      sources: {
        value: isLong
          ? [`synthetic:${spec.scope}`, `synthetic:${spec.scope}:mirror`]
          : [`synthetic:${spec.scope}`],
        origin: "stated",
      },
      sourceTags: isLong
        ? [spec.keyword, "synthetic", "long-revision", `bucket-${i % 10}`]
        : [spec.keyword],
      useCases: {
        value: isLong
          ? [
              `Measure storage growth for ${spec.keyword}`,
              `Verify scope replacement recovery`,
            ]
          : [`Measure ${spec.keyword}`],
        origin: "stated",
      },
      private: false,
      mayBeSaved: true,
    };
    entries.push(entry);
  }
  return entries;
}

async function withTempFolder(prefix, run) {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function measureStoredState(filename) {
  const [info, raw] = await Promise.all([
    stat(filename),
    readFile(filename, "utf8"),
  ]);
  const parsed = JSON.parse(raw);
  const recordCount = Array.isArray(parsed.records) ? parsed.records.length : 0;
  return {
    storedBytes: info.size,
    recordCount,
  };
}

function runRepresentativeQueries(entries) {
  const queries = [
    { text: "alphaforge", limit: 10 },
    {
      text: "betacheck",
      filters: { category: "testing-and-quality" },
      limit: 10,
    },
    { text: "gammaroute", filters: { kind: "tool" }, limit: 10 },
    { text: "deltadoc", filters: { kind: "belt" }, limit: 10 },
    { text: "rev 4", filters: { category: "infrastructure" }, limit: 10 },
    { text: "bucket-3", limit: 5 },
    { text: "alphaforge", limit: 5, offset: 15 },
  ];
  return queries.map((query) => ({
    query,
    result: searchIndex(entries, query),
  }));
}

function wrapWithControlledFailure(baseFile) {
  let failNextReplace = false;
  return {
    file: {
      read: () => baseFile.read(),
      withLock: baseFile.withLock
        ? (operation) => baseFile.withLock(operation)
        : undefined,
      async replace(text) {
        if (failNextReplace) {
          failNextReplace = false;
          throw new Error("simulated replacement failure");
        }
        await baseFile.replace(text);
      },
    },
    armFailure() {
      failNextReplace = true;
    },
  };
}

test("index storage recovers after alternating revisions, scope removal, reopen, restore, and failed replacement", async (t) => {
  await withTempFolder("index-growth-churn-", async (folder) => {
    const churnedPath = path.join(folder, "churned-index.json");
    const rebuiltPath = path.join(folder, "rebuilt-index.json");

    const baseFile = nodeIndexFile(churnedPath);
    const controlled = wrapWithControlledFailure(baseFile);
    const measurements = [];

    const record = async (step, index) => {
      const liveEntries = index.all().length;
      const disk = await measureStoredState(churnedPath);
      const snapshot = {
        step,
        liveEntries,
        recordCount: disk.recordCount,
        storedBytes: disk.storedBytes,
      };
      measurements.push(snapshot);
      return snapshot;
    };

    let index = await openLocalIndex(controlled.file);

    // 1. Initial 10,000-entry short revision spanning 4 distinct scopes.
    await index.replaceScopes(
      SCOPES.map((spec) => ({
        scope: spec.scope,
        entries: buildScopeEntries(spec, "1.0.0-short", "short"),
      })),
    );
    const initialShort = await record("initial-short-r1", index);
    assert.equal(initialShort.liveEntries, TOTAL_ENTRIES);
    assert.equal(initialShort.recordCount, TOTAL_ENTRIES);

    // 2. Replace entire working set with a long revision.
    await index.replaceScopes(
      SCOPES.map((spec) => ({
        scope: spec.scope,
        entries: buildScopeEntries(spec, "2.0.0-long", "long"),
      })),
    );
    const longR2 = await record("long-r2", index);
    assert.equal(longR2.liveEntries, TOTAL_ENTRIES);
    assert.equal(longR2.recordCount, TOTAL_ENTRIES);
    assert.ok(longR2.storedBytes > initialShort.storedBytes);

    // 3. Replace back with a short revision and confirm storage shrinks.
    await index.replaceScopes(
      SCOPES.map((spec) => ({
        scope: spec.scope,
        entries: buildScopeEntries(spec, "3.0.0-short", "short"),
      })),
    );
    const shortR3 = await record("short-r3", index);
    assert.equal(shortR3.liveEntries, TOTAL_ENTRIES);
    assert.equal(shortR3.recordCount, TOTAL_ENTRIES);
    assert.ok(shortR3.storedBytes < longR2.storedBytes);

    // 4. Second alternating long revision.
    await index.replaceScopes(
      SCOPES.map((spec) => ({
        scope: spec.scope,
        entries: buildScopeEntries(spec, "4.0.0-long", "long"),
      })),
    );
    const longR4 = await record("long-r4", index);
    assert.equal(longR4.liveEntries, TOTAL_ENTRIES);
    assert.equal(longR4.recordCount, TOTAL_ENTRIES);
    assert.ok(longR4.storedBytes > shortR3.storedBytes);

    // 5. Final short revision across all scopes.
    const finalScopes = SCOPES.map((spec) => ({
      scope: spec.scope,
      entries: buildScopeEntries(spec, "5.0.0-short", "short"),
    }));
    await index.replaceScopes(finalScopes);
    const finalShortR5 = await record("short-r5", index);
    assert.equal(finalShortR5.liveEntries, TOTAL_ENTRIES);
    assert.equal(finalShortR5.recordCount, TOTAL_ENTRIES);
    assert.ok(finalShortR5.storedBytes < longR4.storedBytes);

    // 6. Remove a complete scope.
    await index.replaceScope(REMOVED_SCOPE.scope, []);
    const afterRemove = await record("remove-scope-gamma", index);
    const expectedAfterRemove = TOTAL_ENTRIES - REMOVED_SCOPE.count;
    assert.equal(afterRemove.liveEntries, expectedAfterRemove);
    assert.equal(afterRemove.recordCount, expectedAfterRemove);
    assert.ok(afterRemove.storedBytes < finalShortR5.storedBytes);

    // Verify removed scope entries are absent from search.
    const removedSearch = searchIndex(index.all(), {
      text: REMOVED_SCOPE.keyword,
      limit: 5,
    });
    assert.equal(removedSearch.total, 0);

    // 7. Reopen index from disk and confirm removed scope stays absent.
    index = await openLocalIndex(controlled.file);
    const afterReopen = await record("reopen-without-gamma", index);
    assert.equal(afterReopen.liveEntries, expectedAfterRemove);
    assert.equal(afterReopen.recordCount, expectedAfterRemove);
    assert.equal(afterReopen.storedBytes, afterRemove.storedBytes);

    // 8. Restore the removed scope using its final revision entries.
    const restoredGamma = finalScopes.find(
      (item) => item.scope === REMOVED_SCOPE.scope,
    );
    assert.ok(restoredGamma);
    await index.replaceScope(restoredGamma.scope, restoredGamma.entries);
    const afterRestore = await record("restore-scope-gamma", index);
    assert.equal(afterRestore.liveEntries, TOTAL_ENTRIES);
    assert.equal(afterRestore.recordCount, TOTAL_ENTRIES);
    assert.equal(afterRestore.storedBytes, finalShortR5.storedBytes);

    // 9. Inject a failed replacement and confirm the previous committed state remains readable.
    const beforeFailureEntries = index.all();
    const beforeFailureQueries = runRepresentativeQueries(beforeFailureEntries);
    controlled.armFailure();
    await assert.rejects(
      () =>
        index.replaceScope(
          REMOVED_SCOPE.scope,
          buildScopeEntries(REMOVED_SCOPE, "6.0.0-failed", "long"),
        ),
      /simulated replacement failure/,
    );
    const afterFailure = await record("after-failed-replace", index);
    assert.equal(afterFailure.liveEntries, TOTAL_ENTRIES);
    assert.equal(afterFailure.recordCount, TOTAL_ENTRIES);
    assert.equal(afterFailure.storedBytes, afterRestore.storedBytes);

    const reopenedAfterFailure = await openLocalIndex(
      nodeIndexFile(churnedPath),
    );
    assert.equal(reopenedAfterFailure.all().length, TOTAL_ENTRIES);
    assert.deepEqual(
      runRepresentativeQueries(reopenedAfterFailure.all()),
      beforeFailureQueries,
    );

    // 10. Clean rebuild from identical final inputs and compare search results and stored bytes.
    const rebuiltIndex = await openLocalIndex(nodeIndexFile(rebuiltPath));
    await rebuiltIndex.replaceScopes(finalScopes);
    const rebuiltDisk = await measureStoredState(rebuiltPath);

    assert.equal(rebuiltIndex.all().length, TOTAL_ENTRIES);
    assert.equal(rebuiltDisk.recordCount, TOTAL_ENTRIES);
    assert.equal(afterFailure.storedBytes, rebuiltDisk.storedBytes);

    const churnedQueries = runRepresentativeQueries(reopenedAfterFailure.all());
    const rebuiltQueries = runRepresentativeQueries(rebuiltIndex.all());
    assert.deepEqual(churnedQueries, rebuiltQueries);

    const recoveredBytes = longR4.storedBytes - finalShortR5.storedBytes;
    assert.ok(recoveredBytes > 0);
    const growthOverCleanRebuild =
      afterFailure.storedBytes - rebuiltDisk.storedBytes;
    assert.equal(growthOverCleanRebuild, 0);

    t.diagnostic(
      JSON.stringify({
        measurements,
        cleanRebuildBytes: rebuiltDisk.storedBytes,
        recoveredFromLongR4ToShortR5Bytes: recoveredBytes,
        growthOverCleanRebuildBytes: growthOverCleanRebuild,
      }),
    );
  });
});
