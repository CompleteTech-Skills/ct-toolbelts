import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";
import {
  DEFAULT_QUERIES,
  buildCanonicalEntries,
  formatScopeFragmentationMarkdown,
  partitionEntriesIntoScopes,
  runScopeFragmentationExperiment,
} from "../experiments/index-rebuild-scope-fragmentation.ts";

test("rejects invalid options before timing or creating temp folders", async () => {
  let ticks = 0;
  let createdDir;
  const base = {
    clock: () => ++ticks,
    onTempDirectory: (dir) => {
      createdDir = dir;
    },
  };

  await assert.rejects(
    () => runScopeFragmentationExperiment({ ...base, entryCount: 0 }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeFragmentationExperiment({ ...base, queryRepeats: 0 }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeFragmentationExperiment({ ...base, scopeCounts: [] }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeFragmentationExperiment({ ...base, scopeCounts: [0, 2] }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeFragmentationExperiment({ ...base, scopeCounts: [2, 2] }),
    RangeError,
  );
  await assert.rejects(
    () =>
      runScopeFragmentationExperiment({
        ...base,
        entryCount: 4,
        scopeCounts: [2, 5],
      }),
    RangeError,
  );
  await assert.rejects(
    () => runScopeFragmentationExperiment({ ...base, queries: [] }),
    RangeError,
  );
  await assert.rejects(
    () =>
      runScopeFragmentationExperiment({
        ...base,
        queries: [{ label: " ", query: { text: "common" } }],
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      runScopeFragmentationExperiment({
        ...base,
        queries: [
          { label: "dup", query: { text: "common" } },
          { label: "dup", query: { text: "workflow" } },
        ],
      }),
    RangeError,
  );

  assert.equal(ticks, 0);
  assert.equal(createdDir, undefined);
});

test("partitionEntriesIntoScopes holds entry values, versions, privacy mix, and record count fixed", () => {
  const canonical = buildCanonicalEntries(60);
  const few = partitionEntriesIntoScopes(canonical, 2);
  const many = partitionEntriesIntoScopes(canonical, 15);

  assert.deepEqual(few.summary, many.summary);
  assert.equal(few.summary.distinctEntries, 60);
  assert.equal(few.summary.recordCount, 60);
  assert.equal(few.summary.privateCount, 12);
  assert.equal(few.summary.shareableCount, 48);
  assert.equal(few.minScopeSize, 30);
  assert.equal(few.maxScopeSize, 30);
  assert.equal(many.minScopeSize, 4);
  assert.equal(many.maxScopeSize, 4);

  const flattenSorted = (replacements) =>
    replacements
      .flatMap((item) => item.entries)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  assert.deepEqual(flattenSorted(few.replacements), canonical);
  assert.deepEqual(flattenSorted(many.replacements), canonical);

  // Scope names are fixed-width so name length does not skew byte comparisons.
  const allScopeNames = [
    ...few.replacements.map((item) => item.scope),
    ...many.replacements.map((item) => item.scope),
  ];
  const uniqueLengths = new Set(allScopeNames.map((name) => name.length));
  assert.equal(uniqueLengths.size, 1);

  assert.throws(() => partitionEntriesIntoScopes([], 1), RangeError);
  assert.throws(() => partitionEntriesIntoScopes(canonical, 0), RangeError);
  assert.throws(() => partitionEntriesIntoScopes(canonical, 61), RangeError);
});

test("small deterministic run verifies equivalence, separates timings, and cleans up temp dir", async () => {
  let tick = 0;
  let tempDir;

  const report = await runScopeFragmentationExperiment({
    entryCount: 60,
    scopeCounts: [2, 6, 30],
    queryRepeats: 4,
    clock: () => ++tick,
    onTempDirectory: (dir) => {
      tempDir = dir;
    },
  });

  assert.equal(report.entryCount, 60);
  assert.deepEqual(report.scopeCounts, [2, 6, 30]);
  assert.equal(report.queryRepeats, 4);
  assert.equal(report.equivalenceVerified, true);
  assert.equal(report.stages.length, 3);

  const [first, ...rest] = report.stages;
  for (const stage of report.stages) {
    assert.equal(stage.equivalenceVerified, true);
    assert.equal(stage.distinctEntries, 60);
    assert.equal(stage.persistedRecordCount, 60);
    assert.equal(stage.privateCount, 12);
    assert.equal(stage.shareableCount, 48);
    assert.ok(stage.serializedBytes > 0);
    assert.equal(stage.serializedBytes, stage.reopenedSerializedBytes);
    assert.equal(stage.reopenMs, 1);
    assert.equal(stage.collectAllMs, 1);
    assert.equal(stage.queryTimings.length, DEFAULT_QUERIES.length);

    for (const timing of stage.queryTimings) {
      assert.equal(timing.repeats, 4);
      assert.equal(timing.totalMs, 1);
      assert.equal(timing.meanMs, 0.25);
      assert.ok(timing.totalHits > 0);
      assert.ok(timing.returnedIds.length > 0);
    }
  }

  for (const stage of rest) {
    assert.equal(stage.serializedBytes, first.serializedBytes);
    assert.deepEqual(
      stage.queryTimings.map(({ label, totalHits, returnedIds }) => ({
        label,
        totalHits,
        returnedIds,
      })),
      first.queryTimings.map(({ label, totalHits, returnedIds }) => ({
        label,
        totalHits,
        returnedIds,
      })),
    );
  }

  // Per stage: 2 ticks (reopen) + 2 ticks (all) + 2 ticks per query.
  assert.equal(tick, 3 * (4 + 2 * DEFAULT_QUERIES.length));

  assert.ok(tempDir);
  await assert.rejects(() => access(tempDir));

  const markdown = formatScopeFragmentationMarkdown(report);
  assert.match(markdown, /Distinct entries: 60/);
  assert.match(markdown, /Privacy mix: 12 private, 48 shareable/);
  assert.match(markdown, /Equivalence verified.*: yes/);
  assert.match(markdown, /2 scopes/);
  assert.match(markdown, /30 scopes/);
  assert.match(markdown, /no claims about other machines/);
});

test("cleans up temporary directory when a measurement error occurs", async () => {
  let tempDir;
  let calls = 0;

  await assert.rejects(
    () =>
      runScopeFragmentationExperiment({
        entryCount: 12,
        scopeCounts: [2, 6],
        queryRepeats: 1,
        onTempDirectory: (dir) => {
          tempDir = dir;
        },
        clock: () => {
          calls += 1;
          if (calls === 3) throw new Error("injected clock failure");
          return calls;
        },
      }),
    /injected clock failure/,
  );

  assert.ok(tempDir);
  await assert.rejects(() => access(tempDir));
});
