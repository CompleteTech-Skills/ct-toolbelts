import assert from "node:assert/strict";
import test from "node:test";
import {
  INDEX_REBUILD_OVERLAP_ENTRY_COUNT,
  INDEX_REBUILD_OVERLAP_SITES,
  profileIndexRebuildOverlap,
} from "../packages/core/src/index-rebuild-overlap-profile.ts";

function stableMeasurements(report) {
  const summarize = (scenario) => ({
    distinctIds: scenario.distinctIds,
    contributions: scenario.contributions,
    storedBytes: scenario.storedBytes,
    lookupHits: scenario.lookups.map(({ label, totalHits }) => [
      label,
      totalHits,
    ]),
  });
  return {
    distinctIds: report.distinctIds,
    sites: report.sites,
    overlapIds: report.overlapIds,
    oneContributionPerEntry: summarize(report.oneContributionPerEntry),
    overlappingContributions: summarize(report.overlappingContributions),
    scopeRemoval: report.scopeRemoval,
  };
}

test("profiles a small deterministic fixture and confirms persisted scope removal", async () => {
  let tick = 0;
  const report = await profileIndexRebuildOverlap({
    entryCount: 24,
    clock: () => tick++ * 2,
  });

  assert.equal(report.distinctIds, 24);
  assert.deepEqual(
    report.sites,
    INDEX_REBUILD_OVERLAP_SITES.map((site) => site),
  );
  assert.equal(report.overlapIds, 9);
  assert.equal(report.oneContributionPerEntry.distinctIds, 24);
  assert.equal(report.oneContributionPerEntry.contributions, 24);
  assert.equal(report.overlappingContributions.distinctIds, 24);
  assert.equal(report.overlappingContributions.contributions, 51);
  assert.ok(
    report.overlappingContributions.storedBytes >
      report.oneContributionPerEntry.storedBytes,
  );

  for (const scenario of [
    report.oneContributionPerEntry,
    report.overlappingContributions,
  ]) {
    assert.ok(scenario.storedBytes > 0);
    assert.equal(scenario.openingMs, 2);
    assert.equal(scenario.lookupMs, 6);
    assert.deepEqual(
      scenario.lookups.map(({ elapsedMs, totalHits }) => [
        elapsedMs,
        totalHits,
      ]),
      [
        [2, 24],
        [2, 24],
        [2, 24],
      ],
    );
  }
  assert.deepEqual(report.scopeRemoval, {
    removedScope: "site:skillsmp",
    survivingDistinctIds: 21,
    expectedSurvivingDistinctIds: 21,
    removedExclusiveIds: 3,
    exclusiveIdsAbsent: 3,
    overlappingIdsPreserved: 9,
  });
});

test("repeats the fixed 10,000-ID full profile with stable counts and stored bytes", async () => {
  const first = await profileIndexRebuildOverlap();
  const second = await profileIndexRebuildOverlap();

  assert.equal(first.distinctIds, INDEX_REBUILD_OVERLAP_ENTRY_COUNT);
  assert.deepEqual(stableMeasurements(first), stableMeasurements(second));
  assert.equal(first.oneContributionPerEntry.contributions, 10_000);
  assert.equal(first.overlappingContributions.contributions, 22_000);
  assert.equal(first.overlapIds, 4_000);
  assert.deepEqual(first.scopeRemoval, {
    removedScope: "site:skillsmp",
    survivingDistinctIds: 8_500,
    expectedSurvivingDistinctIds: 8_500,
    removedExclusiveIds: 1_500,
    exclusiveIdsAbsent: 1_500,
    overlappingIdsPreserved: 4_000,
  });
  for (const scenario of [
    first.oneContributionPerEntry,
    first.overlappingContributions,
  ]) {
    assert.ok(Number.isFinite(scenario.openingMs) && scenario.openingMs >= 0);
    assert.ok(Number.isFinite(scenario.lookupMs) && scenario.lookupMs >= 0);
    assert.equal(scenario.lookups.length, 3);
    assert.ok(
      scenario.lookups.every(
        ({ elapsedMs }) => Number.isFinite(elapsedMs) && elapsedMs >= 0,
      ),
    );
  }
});

test("rejects counts too small to spread across the supported sites", async () => {
  await assert.rejects(
    () => profileIndexRebuildOverlap({ entryCount: 3 }),
    RangeError,
  );
});
