import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_ENTRY_COUNT,
  DEFAULT_SCOPE_COUNTS,
  buildScopedCorpus,
  formatScopeLookupCostMarkdown,
  runScopeLookupCostExperiment,
} from "../experiments/index-scope-lookup-cost.ts";

test("rejects invalid options before running the experiment", async () => {
  await assert.rejects(
    () => runScopeLookupCostExperiment({ entryCount: 0 }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeLookupCostExperiment({ batchSize: 0 }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeLookupCostExperiment({ scopeCounts: [] }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeLookupCostExperiment({ scopeCounts: [0, 4] }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeLookupCostExperiment({ scopeCounts: [4, 4] }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeLookupCostExperiment({ sharedCopyCount: -1 }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeLookupCostExperiment({ entryCount: 4, sharedCopyCount: 5 }),
    RangeError,
  );
  assert.throws(() => buildScopedCorpus(4, 2, 5), RangeError);
});

test("rejects more scopes than entries before timing any stage", async () => {
  let ticks = 0;
  await assert.rejects(
    runScopeLookupCostExperiment({
      entryCount: 4,
      scopeCounts: [4, 16, 64],
      sharedCopyCount: 1,
      batchSize: 2,
      clock: () => ++ticks,
    }),
    RangeError,
  );
  assert.equal(ticks, 0);
});

test("rejects sharing every entry before timing even a valid single-scope stage", async () => {
  let ticks = 0;
  await assert.rejects(
    runScopeLookupCostExperiment({
      entryCount: 4,
      scopeCounts: [1, 4],
      sharedCopyCount: 4,
      batchSize: 2,
      clock: () => ++ticks,
    }),
    RangeError,
  );
  assert.equal(ticks, 0);
});

test("buildScopedCorpus requires populated scopes and an unshared entry", () => {
  assert.throws(() => buildScopedCorpus(4, 5, 1), RangeError);
  assert.throws(() => buildScopedCorpus(4, 4, 4), RangeError);
  const corpus = buildScopedCorpus(4, 4, 3);
  assert.ok(corpus.replacements.every(({ entries }) => entries.length > 0));
  assert.equal(corpus.nonSharedEntryIds.length, 1);
});

test("a single scope ignores even a request to share every entry", async () => {
  const report = await runScopeLookupCostExperiment({
    entryCount: 1,
    scopeCounts: [1],
    sharedCopyCount: 1,
    batchSize: 2,
  });
  assert.equal(report.stages[0].sharedCopyCount, 0);
  assert.equal(report.stages[0].persistedRecordCount, 1);
});

test("small runs default to leaving an unshared entry for excluded lookups", async () => {
  const report = await runScopeLookupCostExperiment({
    entryCount: 40,
    scopeCounts: [4],
    batchSize: 6,
  });
  assert.equal(report.sharedCopyCountRequested, 39);
  const [stage] = report.stages;
  assert.equal(stage.sharedCopyCount, 39);
  assert.equal(stage.persistedRecordCount, 79);
  assert.equal(stage.sharedOutsideScopeChecked, 39);
  for (const phase of [stage.initial, stage.reopened]) {
    assert.equal(phase.excludedScope.lookups, 6);
    assert.equal(phase.excludedScope.hits, 0);
  }
});

test("buildScopedCorpus keeps distinct entries constant while adding shared copies across scopes", () => {
  const single = buildScopedCorpus(20, 1, 4);
  assert.equal(single.distinctEntryCount, 20);
  assert.equal(single.scopeCount, 1);
  assert.equal(single.sharedEntryIds.length, 0);
  assert.equal(single.persistedRecordCount, 20);
  assert.equal(single.replacements.length, 1);

  const multi = buildScopedCorpus(20, 4, 4);
  assert.equal(multi.distinctEntryCount, 20);
  assert.equal(multi.scopeCount, 4);
  assert.equal(multi.sharedEntryIds.length, 4);
  assert.equal(multi.persistedRecordCount, 24);
  assert.equal(multi.replacements.length, 4);

  const uniqueIds = new Set(
    multi.replacements.flatMap((scope) =>
      scope.entries.map((entry) => entry.id),
    ),
  );
  assert.equal(uniqueIds.size, 20);

  // Shared entries exist in two distinct scopes and carry merged source labels.
  for (const id of multi.sharedEntryIds) {
    const scopes = multi.replacements.filter((scope) =>
      scope.entries.some((entry) => entry.id === id),
    );
    assert.equal(scopes.length, 2);
    const expected = multi.expectedGet.get(id);
    assert.ok(expected);
    assert.equal(expected.sources.value.length, 2);
  }
});

test("small deterministic run uses injected clock, verifies metadata, and repeats after reopen", async () => {
  let tick = 0;
  const report = await runScopeLookupCostExperiment({
    entryCount: 40,
    scopeCounts: [1, 4, 8],
    batchSize: 6,
    sharedCopyCount: 4,
    clock: () => ++tick,
  });

  assert.equal(report.entryCount, 40);
  assert.deepEqual(report.scopeCounts, [1, 4, 8]);
  assert.equal(report.batchSize, 6);
  assert.equal(report.stages.length, 3);

  for (const stage of report.stages) {
    assert.equal(stage.distinctEntries, 40);
    assert.equal(stage.metadataVerified, true);
    assert.equal(stage.initial.metadataVerified, true);
    assert.equal(stage.reopened.metadataVerified, true);
    assert.ok(stage.persistedUtf8Bytes > 0);
    assert.equal(stage.persistedUtf8Bytes, stage.reopenedPersistedUtf8Bytes);

    if (stage.scopeCount === 1) {
      assert.equal(stage.sharedCopyCount, 0);
      assert.equal(stage.persistedRecordCount, 40);
      assert.equal(stage.sharedOutsideScopeChecked, 0);
    } else {
      assert.equal(stage.sharedCopyCount, 4);
      assert.equal(stage.persistedRecordCount, 44);
      assert.equal(stage.sharedOutsideScopeChecked, 4);
    }

    for (const phase of [stage.initial, stage.reopened]) {
      assert.equal(phase.present.lookups, 6);
      assert.equal(phase.missing.lookups, 6);
      assert.equal(phase.excludedScope.lookups, 6);

      assert.equal(phase.present.hits, 6);
      assert.equal(phase.missing.hits, 0);
      assert.equal(phase.excludedScope.hits, 0);

      // Each batch calls clock() once before and once after the loop.
      assert.equal(phase.present.totalMs, 1);
      assert.equal(phase.missing.totalMs, 1);
      assert.equal(phase.excludedScope.totalMs, 1);
      assert.equal(phase.present.meanMs, 1 / 6);
      assert.equal(phase.missing.meanMs, 1 / 6);
      assert.equal(phase.excludedScope.meanMs, 1 / 6);
    }
  }

  // 3 stages * 2 phases * 3 batches * 2 clock calls = 36 ticks.
  assert.equal(tick, 36);

  // Persisted UTF-8 bytes grow across scope counts because of scope wrappers and shared copies.
  assert.ok(
    report.stages[1].persistedUtf8Bytes > report.stages[0].persistedUtf8Bytes,
  );
  assert.ok(
    report.stages[2].persistedUtf8Bytes >= report.stages[1].persistedUtf8Bytes,
  );

  const markdown = formatScopeLookupCostMarkdown(report);
  assert.match(markdown, /40 distinct entries/);
  assert.match(markdown, /initial/);
  assert.match(markdown, /reopened/);
  assert.match(markdown, /excluded-scope/i);
  assert.match(markdown, /no claims about other machines/);
});

test("full-size 10,000-entry run verifies metadata and persisted UTF-8 bytes with no timing assertions", async () => {
  const report = await runScopeLookupCostExperiment({
    entryCount: DEFAULT_ENTRY_COUNT,
    scopeCounts: [...DEFAULT_SCOPE_COUNTS],
    batchSize: DEFAULT_BATCH_SIZE,
  });

  assert.equal(report.entryCount, 10_000);
  assert.equal(report.stages.length, DEFAULT_SCOPE_COUNTS.length);

  for (const stage of report.stages) {
    assert.equal(stage.distinctEntries, 10_000);
    assert.equal(stage.metadataVerified, true);
    assert.equal(stage.initial.metadataVerified, true);
    assert.equal(stage.reopened.metadataVerified, true);
    assert.ok(stage.persistedUtf8Bytes > 0);
    assert.equal(stage.persistedUtf8Bytes, stage.reopenedPersistedUtf8Bytes);

    for (const phase of [stage.initial, stage.reopened]) {
      assert.equal(phase.present.lookups, DEFAULT_BATCH_SIZE);
      assert.equal(phase.missing.lookups, DEFAULT_BATCH_SIZE);
      assert.equal(phase.excludedScope.lookups, DEFAULT_BATCH_SIZE);
      assert.equal(phase.present.hits, DEFAULT_BATCH_SIZE);
      assert.equal(phase.missing.hits, 0);
      assert.equal(phase.excludedScope.hits, 0);
    }

    if (stage.scopeCount > 1) {
      assert.equal(stage.sharedCopyCount, 100);
      assert.equal(stage.sharedOutsideScopeChecked, stage.sharedCopyCount);
    }
  }
});
