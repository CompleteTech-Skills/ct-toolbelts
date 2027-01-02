import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_ENTRY_COUNT,
  DEFAULT_OVERLAP_FACTOR,
  DEFAULT_SAMPLE_SIZE,
  DEFAULT_SCOPE_COUNT,
  buildOriginConvergenceFixtures,
  formatOriginConvergenceMarkdown,
  runOriginConvergenceCostExperiment,
} from "../experiments/index-origin-convergence-cost.ts";

test("rejects invalid options before timing any stage", async () => {
  let ticks = 0;
  const clock = () => ++ticks;

  await assert.rejects(
    () => runOriginConvergenceCostExperiment({ entryCount: 0, clock }),
    RangeError,
  );
  await assert.rejects(
    () => runOriginConvergenceCostExperiment({ scopeCount: 1, clock }),
    RangeError,
  );
  await assert.rejects(
    () =>
      runOriginConvergenceCostExperiment({
        entryCount: 3,
        scopeCount: 4,
        clock,
      }),
    RangeError,
  );
  await assert.rejects(
    () => runOriginConvergenceCostExperiment({ overlapFactor: 1, clock }),
    RangeError,
  );
  await assert.rejects(
    () =>
      runOriginConvergenceCostExperiment({
        scopeCount: 3,
        overlapFactor: 4,
        clock,
      }),
    RangeError,
  );
  await assert.rejects(
    () => runOriginConvergenceCostExperiment({ sampleSize: 0, clock }),
    RangeError,
  );
  await assert.rejects(
    () => runOriginConvergenceCostExperiment({ privateEvery: 0, clock }),
    RangeError,
  );
  await assert.rejects(
    () =>
      runOriginConvergenceCostExperiment({
        entryCount: 8,
        scopeCount: 4,
        removedScopeExclusiveCount: 3,
        clock,
      }),
    RangeError,
  );

  assert.equal(ticks, 0);
});

test("buildOriginConvergenceFixtures tracks disjoint, overlapping, and removed-scope ownership", () => {
  const fixtures = buildOriginConvergenceFixtures({
    entryCount: 24,
    scopeCount: 4,
    overlapFactor: 2,
    privateEvery: 6,
    removedScopeExclusiveCount: 2,
  });

  assert.equal(fixtures.removedScope, "scope-000");
  assert.equal(fixtures.disjoint.populatedScopeCount, 4);
  assert.equal(fixtures.disjoint.persistedRecordCount, 24);
  assert.equal(fixtures.disjoint.ownershipById.size, 24);
  assert.equal(fixtures.disjoint.expectedPrivateVisibleIds.size, 4);
  assert.equal(fixtures.disjoint.expectedShareableIds.size, 20);
  assert.equal(fixtures.disjoint.expectedOutsideByScope.size, 0);

  // 22 shared entries * 2 copies + 2 removed-scope exclusive entries * 1 copy = 46 records.
  assert.equal(fixtures.overlapping.populatedScopeCount, 4);
  assert.equal(fixtures.overlapping.persistedRecordCount, 46);
  assert.equal(fixtures.overlapping.ownershipById.size, 24);
  assert.equal(fixtures.overlapping.expectedPrivateVisibleIds.size, 4);
  assert.equal(fixtures.overlapping.expectedShareableIds.size, 20);
  assert.ok(fixtures.overlapping.expectedOutsideByScope.size > 0);

  // Removing scope-000 drops the 2 exclusive entries, leaving 22 distinct visible entries.
  assert.equal(fixtures.afterRemoveScope.populatedScopeCount, 3);
  assert.equal(fixtures.afterRemoveScope.ownershipById.size, 22);
  assert.equal(fixtures.afterRemoveScope.removedExclusiveIds.length, 2);
  for (const id of fixtures.afterRemoveScope.removedExclusiveIds) {
    assert.equal(fixtures.afterRemoveScope.ownershipById.has(id), false);
    assert.equal(fixtures.afterRemoveScope.expectedGet.has(id), false);
  }
});

test("small deterministic run verifies all four stages, injected clock, and separated report sections", async () => {
  let tick = 0;
  const report = await runOriginConvergenceCostExperiment({
    entryCount: 60,
    scopeCount: 4,
    overlapFactor: 2,
    sampleSize: 12,
    privateEvery: 5,
    removedScopeExclusiveCount: 3,
    clock: () => ++tick,
  });

  assert.equal(report.entryCount, 60);
  assert.equal(report.scopeCount, 4);
  assert.equal(report.overlapFactor, 2);
  assert.equal(report.removedScope, "scope-000");
  assert.equal(report.removedScopeExclusiveCount, 3);
  assert.deepEqual(
    report.stages.map((s) => s.stage),
    ["disjoint", "overlapping", "after-remove-scope", "reopened"],
  );

  const [disjoint, overlapping, afterRemove, reopened] = report.stages;

  assert.equal(disjoint.uniqueVisibleCount, 60);
  assert.equal(disjoint.persistedRecordCount, 60);
  assert.equal(disjoint.privateVisibleCount, 12);
  assert.equal(disjoint.shareableCount, 48);

  assert.equal(overlapping.uniqueVisibleCount, 60);
  assert.equal(overlapping.persistedRecordCount, 117);
  assert.ok(overlapping.serializedUtf8Bytes > disjoint.serializedUtf8Bytes);

  assert.equal(afterRemove.populatedScopeCount, 3);
  assert.equal(afterRemove.uniqueVisibleCount, 57);
  assert.ok(
    afterRemove.persistedRecordCount < overlapping.persistedRecordCount,
  );
  assert.ok(afterRemove.serializedUtf8Bytes < overlapping.serializedUtf8Bytes);
  assert.equal(afterRemove.verification.removedScopeDroppedChecked, 3);

  assert.equal(reopened.uniqueVisibleCount, afterRemove.uniqueVisibleCount);
  assert.equal(reopened.persistedRecordCount, afterRemove.persistedRecordCount);
  assert.equal(reopened.serializedUtf8Bytes, afterRemove.serializedUtf8Bytes);
  assert.equal(reopened.verification.removedScopeDroppedChecked, 3);

  for (const stage of report.stages) {
    assert.equal(stage.verification.allChecksPassed, true);
    assert.equal(stage.verification.uniqueVisibleMatches, true);
    assert.equal(stage.verification.shareableCountMatches, true);
    assert.equal(stage.verification.shareableIdsMatch, true);
    assert.equal(stage.verification.presentChecked, 12);
    assert.equal(stage.verification.missingChecked, 12);
    assert.equal(stage.verification.outsideScopeChecked, 12);
    assert.ok(stage.verification.outsideScopePrivateChecked > 0);
    assert.equal(
      stage.verification.privateExcludedFromShareable,
      stage.privateVisibleCount,
    );

    assert.equal(stage.timings.present.calls, 12);
    assert.equal(stage.timings.present.hits, 12);
    assert.equal(stage.timings.missing.calls, 12);
    assert.equal(stage.timings.missing.hits, 0);
    assert.equal(stage.timings.getOutsideScope.calls, 12);
    assert.equal(stage.timings.shareable.calls, 1);
    assert.equal(stage.timings.shareable.hits, stage.shareableCount);
    assert.equal(stage.timings.present.totalMs, 1);
    assert.equal(stage.timings.missing.totalMs, 1);
    assert.equal(stage.timings.getOutsideScope.totalMs, 1);
    assert.equal(stage.timings.shareable.totalMs, 1);
  }

  // 4 stages * 4 timed operations * 2 clock calls = 32 ticks.
  assert.equal(tick, 32);

  const markdown = formatOriginConvergenceMarkdown(report);
  assert.match(markdown, /## Deterministic storage and ownership checks/);
  assert.match(
    markdown,
    /## Observed local timings \(single run, non-deterministic\)/,
  );
  assert.match(markdown, /disjoint/);
  assert.match(markdown, /overlapping/);
  assert.match(markdown, /after-remove-scope/);
  assert.match(markdown, /reopened/);
  assert.match(markdown, /no claims are made about other machines/i);
});

test("full-size 10,000-entry run verifies storage, ownership, privacy, and reopen with no timing assertions", async () => {
  const report = await runOriginConvergenceCostExperiment({
    entryCount: DEFAULT_ENTRY_COUNT,
    scopeCount: DEFAULT_SCOPE_COUNT,
    overlapFactor: DEFAULT_OVERLAP_FACTOR,
    sampleSize: DEFAULT_SAMPLE_SIZE,
  });

  assert.equal(report.entryCount, 10_000);
  assert.equal(report.stages.length, 4);

  const [disjoint, overlapping, afterRemove, reopened] = report.stages;
  assert.equal(disjoint.uniqueVisibleCount, 10_000);
  assert.equal(overlapping.uniqueVisibleCount, 10_000);
  assert.ok(overlapping.serializedUtf8Bytes > disjoint.serializedUtf8Bytes);
  assert.ok(afterRemove.serializedUtf8Bytes < overlapping.serializedUtf8Bytes);
  assert.equal(afterRemove.serializedUtf8Bytes, reopened.serializedUtf8Bytes);
  assert.equal(
    afterRemove.uniqueVisibleCount,
    10_000 - report.removedScopeExclusiveCount,
  );
  assert.equal(reopened.uniqueVisibleCount, afterRemove.uniqueVisibleCount);

  for (const stage of report.stages) {
    assert.equal(stage.verification.allChecksPassed, true);
    assert.equal(stage.verification.uniqueVisibleMatches, true);
    assert.equal(stage.verification.shareableCountMatches, true);
    assert.equal(stage.verification.shareableIdsMatch, true);
    assert.ok(stage.verification.outsideScopePrivateChecked > 0);
    assert.equal(
      stage.verification.privateExcludedFromShareable,
      stage.privateVisibleCount,
    );
  }
});
