import assert from "node:assert/strict";
import { readdir, realpath } from "node:fs/promises";
import os from "node:os";
import test from "node:test";
import {
  DEFAULT_REBUILD_ENTRY_COUNT,
  createSyntheticRebuildFixture,
  measureIndexRebuildCost,
} from "../packages/core/src/index-rebuild-cost-breakdown.ts";

test("createSyntheticRebuildFixture produces a reproducible mix of tools, skills, and belts", () => {
  assert.equal(DEFAULT_REBUILD_ENTRY_COUNT, 10_000);

  const first = createSyntheticRebuildFixture(6);
  const second = createSyntheticRebuildFixture(6);
  assert.deepEqual(first, second);
  assert.deepEqual(
    first.map((group) => group.scope),
    ["synthetic:tools", "synthetic:skills", "synthetic:belts"],
  );
  assert.deepEqual(
    first.map((group) => group.entries.map((entry) => entry.id)),
    [
      ["tool:rebuild-00000", "tool:rebuild-00003"],
      ["skill:rebuild-00001", "skill:rebuild-00004"],
      ["belt:rebuild-00002", "belt:rebuild-00005"],
    ],
  );
  assert.equal(first[0].entries[0].private, true);
  assert.equal(first[0].entries[1].private, false);

  const full = createSyntheticRebuildFixture();
  const total = full.reduce((sum, group) => sum + group.entries.length, 0);
  assert.equal(total, 10_000);
  assert.equal(full[0].entries.length, 3_334);
  assert.equal(full[1].entries.length, 3_333);
  assert.equal(full[2].entries.length, 3_333);
});

test("createSyntheticRebuildFixture rejects invalid entry counts", () => {
  for (const invalid of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => createSyntheticRebuildFixture(invalid), RangeError);
  }
});

test("measureIndexRebuildCost measures all phases with a deterministic clock and cleans up", async () => {
  const tmpDir = await realpath(os.tmpdir());
  const beforeTempEntries = new Set(
    (await readdir(tmpDir)).filter((name) =>
      name.startsWith("ct-index-rebuild-cost-"),
    ),
  );

  const fixture = createSyntheticRebuildFixture(9);
  const queries = [
    { label: "all-tools", query: { filters: { kind: "tool" }, limit: 10 } },
    {
      label: "rebuildprobe-skills",
      query: { text: "rebuildprobe", filters: { kind: "skill" }, limit: 10 },
    },
    { label: "all-belts", query: { filters: { kind: "belt" }, limit: 10 } },
  ];

  let tick = 0;
  const clock = () => tick++ * 5;

  const report = await measureIndexRebuildCost({
    scopes: fixture,
    queries,
    clock,
  });

  const expectedCounts = {
    total: 9,
    scopeCount: 3,
    privateCount: 1,
    shareableCount: 8,
    byKind: { tool: 3, skill: 3, belt: 3 },
  };

  assert.equal(report.initialCreation.elapsedMs, 5);
  assert.equal(report.initialCreation.storedBytes > 0, true);
  assert.deepEqual(report.initialCreation.counts, expectedCounts);

  assert.equal(report.reopening.elapsedMs, 5);
  assert.equal(
    report.reopening.storedBytes,
    report.initialCreation.storedBytes,
  );
  assert.deepEqual(report.reopening.counts, expectedCounts);

  assert.equal(report.querySet.totalElapsedMs, 15);
  assert.deepEqual(
    report.querySet.results.map((item) => ({
      label: item.label,
      elapsedMs: item.elapsedMs,
      totalHits: item.totalHits,
      hiddenTotal: item.hiddenTotal,
      orderedHitIds: item.orderedHitIds,
    })),
    [
      {
        label: "all-tools",
        elapsedMs: 5,
        totalHits: 3,
        hiddenTotal: 0,
        orderedHitIds: [
          "tool:rebuild-00000",
          "tool:rebuild-00003",
          "tool:rebuild-00006",
        ],
      },
      {
        label: "rebuildprobe-skills",
        elapsedMs: 5,
        totalHits: 3,
        hiddenTotal: 6,
        orderedHitIds: [
          "skill:rebuild-00001",
          "skill:rebuild-00004",
          "skill:rebuild-00007",
        ],
      },
      {
        label: "all-belts",
        elapsedMs: 5,
        totalHits: 3,
        hiddenTotal: 0,
        orderedHitIds: [
          "belt:rebuild-00002",
          "belt:rebuild-00005",
          "belt:rebuild-00008",
        ],
      },
    ],
  );

  assert.equal(report.reconstruction.deletedPreviousFile, true);
  assert.equal(report.reconstruction.elapsedMs, 5);
  assert.equal(
    report.reconstruction.storedBytes,
    report.initialCreation.storedBytes,
  );
  assert.deepEqual(report.reconstruction.counts, expectedCounts);

  assert.equal(report.reconstructedReopening.elapsedMs, 5);
  assert.equal(
    report.reconstructedReopening.storedBytes,
    report.initialCreation.storedBytes,
  );
  assert.deepEqual(report.reconstructedReopening.counts, expectedCounts);

  assert.equal(report.reconstructedQuerySet.totalElapsedMs, 15);
  assert.deepEqual(report.reconstructedQuerySet, report.querySet);

  assert.equal(report.sameStoredBytes, true);
  assert.equal(report.sameCounts, true);
  assert.equal(report.allQueriesMatch, true);
  assert.deepEqual(report.queryDifferences, []);

  const afterTempEntries = (await readdir(tmpDir)).filter((name) =>
    name.startsWith("ct-index-rebuild-cost-"),
  );
  const leaked = afterTempEntries.filter(
    (name) => !beforeTempEntries.has(name),
  );
  assert.deepEqual(leaked, []);
});

test("measureIndexRebuildCost rejects invalid options before creating temp files", async () => {
  await assert.rejects(
    () => measureIndexRebuildCost({ clock: "not-a-function" }),
    TypeError,
  );
  await assert.rejects(
    () => measureIndexRebuildCost({ scopes: [] }),
    TypeError,
  );
  await assert.rejects(
    () => measureIndexRebuildCost({ queries: [] }),
    TypeError,
  );
});

test("measureIndexRebuildCost works with default representative queries on a small fixture", async () => {
  let tick = 0;
  const report = await measureIndexRebuildCost({
    entryCount: 15,
    clock: () => tick++ * 2,
  });

  assert.equal(report.initialCreation.counts.total, 15);
  assert.equal(report.initialCreation.counts.scopeCount, 3);
  assert.deepEqual(report.initialCreation.counts.byKind, {
    tool: 5,
    skill: 5,
    belt: 5,
  });
  assert.equal(report.querySet.results.length, 5);
  assert.equal(report.reconstruction.deletedPreviousFile, true);
  assert.equal(report.sameStoredBytes, true);
  assert.equal(report.sameCounts, true);
  assert.equal(report.allQueriesMatch, true);
  assert.deepEqual(report.queryDifferences, []);
});
