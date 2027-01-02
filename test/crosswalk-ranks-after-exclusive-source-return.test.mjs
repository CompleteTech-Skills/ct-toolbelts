import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { analyzeSourceExclusiveResults } from "../packages/core/src/merge-source-exclusive-results.ts";
import { buildMergeSourceRankCrosswalk } from "../packages/core/src/merge-source-rank-crosswalk.ts";

const SHARED_REPO = "github.com/example-org/toolkit";
const SHARED_PATH = "skills/release-audit";
const NAMESAKE_PATH = "skills/release-audit-alt";
const WITNESS_REPO = "github.com/example-org/witness-tools";
const WITNESS_PATH = "skills/folder-check";
const WITNESS_HASH = "a".repeat(64);
const NAMESAKE_HASH = "b".repeat(64);
const AMBIGUOUS_HASH = "c".repeat(64);

function makeListing(source, name, listingUrl, overrides = {}) {
  return { source, name, listingUrl, ...overrides };
}

function expectedPositionsByInputIndex(ordered) {
  const siteCounts = new Map();
  return ordered.map((item) => {
    const next = (siteCounts.get(item.source) ?? 0) + 1;
    siteCounts.set(item.source, next);
    return next;
  });
}

function assertAllOccurrencesAccountedOnce(crosswalk, ordered) {
  const expectedPositions = expectedPositionsByInputIndex(ordered);
  assert.equal(crosswalk.summary.totalInputPositions, ordered.length);
  assert.equal(crosswalk.summary.allPositionsAccountedOnce, true);
  assert.equal(
    crosswalk.summary.attributedPositionCount +
      crosswalk.summary.ambiguousPositionCount +
      crosswalk.summary.unmatchedPositionCount,
    ordered.length,
  );

  const seenIndices = [];

  for (const entry of crosswalk.entries) {
    let summed = 0;
    for (const site of entry.sites) {
      const sortedPositions = [...site.positions].sort((a, b) => a - b);
      assert.deepEqual(site.positions, sortedPositions);
      assert.equal(site.earliestPosition, sortedPositions[0]);
      assert.equal(site.occurrenceCount, site.positions.length);
      assert.equal(site.hasRepeatedOccurrences, site.positions.length > 1);
      assert.equal(site.occurrences.length, site.positions.length);

      for (let i = 0; i < site.occurrences.length; i += 1) {
        const occ = site.occurrences[i];
        const sourceRow = ordered[occ.inputIndex];
        assert.ok(sourceRow, `inputIndex ${occ.inputIndex} exists in ordered`);
        assert.equal(occ.source, site.source);
        assert.equal(occ.source, sourceRow.source);
        assert.equal(occ.position, site.positions[i]);
        assert.equal(occ.position, expectedPositions[occ.inputIndex]);
        assert.equal(occ.listingUrl, sourceRow.listingUrl);
        assert.equal(occ.name, sourceRow.name);
        seenIndices.push(occ.inputIndex);
      }

      summed += site.occurrenceCount;
    }
    assert.equal(entry.totalOccurrences, summed);
  }

  for (const item of crosswalk.ambiguousPositions) {
    const sourceRow = ordered[item.inputIndex];
    assert.ok(sourceRow);
    assert.equal(item.position, expectedPositions[item.inputIndex]);
    seenIndices.push(item.inputIndex);
  }

  for (const item of crosswalk.unmatchedPositions) {
    const sourceRow = ordered[item.inputIndex];
    assert.ok(sourceRow);
    assert.equal(item.position, expectedPositions[item.inputIndex]);
    seenIndices.push(item.inputIndex);
  }

  const uniqueSorted = [...new Set(seenIndices)].sort((a, b) => a - b);
  assert.equal(
    seenIndices.length,
    uniqueSorted.length,
    "no input occurrence may be counted more than once",
  );
  assert.deepEqual(
    uniqueSorted,
    ordered.map((_, idx) => idx),
  );
}

function assertSiteDiffMatchesMergedRows(report, currentCrosswalk) {
  const byId = new Map(currentCrosswalk.entries.map((row) => [row.id, row]));
  for (const entry of report.stillRepresented) {
    const currentRow = byId.get(entry.currentId);
    assert.ok(
      currentRow,
      `current crosswalk contains matched id ${entry.currentId}`,
    );
    assert.deepEqual(entry.currentFoundOn, currentRow.foundOn);

    const baselineSet = new Set(entry.baselineFoundOn);
    const currentSet = new Set(currentRow.foundOn);
    const expectedLost = entry.baselineFoundOn.filter(
      (site) => !currentSet.has(site),
    );
    const expectedRemaining = entry.baselineFoundOn.filter((site) =>
      currentSet.has(site),
    );
    const expectedGained = currentRow.foundOn.filter(
      (site) => !baselineSet.has(site),
    );

    assert.deepEqual(entry.lostSites, expectedLost);
    assert.deepEqual(entry.remainingSites, expectedRemaining);
    assert.deepEqual(entry.gainedSites, expectedGained);
  }
}

await test("crosswalk-ranks-after-exclusive-source-return", async (t) => {
  const alphaShared = makeListing(
    "alpha",
    "release-audit",
    "https://alpha.example.test/release-audit",
    { repo: SHARED_REPO, path: SHARED_PATH },
  );
  const betaShared = makeListing(
    "beta",
    "release-audit",
    "https://beta.example.test/release-audit",
    { repo: SHARED_REPO, path: SHARED_PATH },
  );
  const gammaShared = makeListing(
    "gamma",
    "release-audit",
    "https://gamma.example.test/release-audit",
    { repo: SHARED_REPO, path: SHARED_PATH },
  );
  const gammaNamesake = makeListing(
    "gamma",
    "release-audit",
    "https://gamma.example.test/release-audit-alt",
    {
      repo: SHARED_REPO,
      path: NAMESAKE_PATH,
      contentHash: NAMESAKE_HASH,
    },
  );
  const alphaWitness = makeListing(
    "alpha",
    "folder-check",
    "https://alpha.example.test/folder-check",
    {
      repo: WITNESS_REPO,
      path: WITNESS_PATH,
      contentHash: WITNESS_HASH,
    },
  );
  const betaContentOnly = makeListing(
    "beta",
    "folder-check",
    "https://beta.example.test/folder-check",
    { contentHash: WITNESS_HASH },
  );

  const baseline = [
    makeListing(
      "alpha",
      "filler-alpha-1",
      "https://alpha.example.test/filler-1",
    ),
    alphaShared,
    alphaWitness,
    makeListing("beta", "filler-beta-1", "https://beta.example.test/filler-1"),
    betaContentOnly,
    betaShared,
    gammaNamesake,
    gammaShared,
  ];

  const skipped = baseline.filter((item) => item.source !== "alpha");

  const alphaSharedDuplicate = makeListing(
    "alpha",
    "release-audit",
    "https://alpha.example.test/release-audit-mirror",
    { repo: SHARED_REPO, path: SHARED_PATH },
  );
  const unrelatedA = makeListing(
    "alpha",
    "unrelated-a",
    "https://alpha.example.test/unrelated-a",
    { repo: "github.com/example-org/unrelated", path: "skills/unrelated-a" },
  );
  const unrelatedB = makeListing(
    "beta",
    "unrelated-b",
    "https://beta.example.test/unrelated-b",
    { repo: "github.com/example-org/unrelated", path: "skills/unrelated-b" },
  );
  const unrelatedG = makeListing(
    "gamma",
    "unrelated-g",
    "https://gamma.example.test/unrelated-g",
    { repo: "github.com/example-org/unrelated", path: "skills/unrelated-g" },
  );

  const restoredEarly = [
    alphaWitness,
    alphaShared,
    unrelatedA,
    alphaSharedDuplicate,
    makeListing("beta", "filler-beta-1", "https://beta.example.test/filler-1"),
    unrelatedB,
    betaShared,
    betaContentOnly,
    gammaNamesake,
    unrelatedG,
    gammaShared,
  ];

  const restoredLate = [
    unrelatedB,
    gammaShared,
    makeListing("beta", "filler-beta-1", "https://beta.example.test/filler-1"),
    unrelatedG,
    betaContentOnly,
    gammaNamesake,
    betaShared,
    unrelatedA,
    alphaSharedDuplicate,
    alphaWitness,
    alphaShared,
  ];

  await t.test(
    "baseline merges three sites separately from the namesake and attributes every row once",
    () => {
      const merged = mergeListings(baseline);
      const crosswalk = buildMergeSourceRankCrosswalk(merged, baseline);

      assertAllOccurrencesAccountedOnce(crosswalk, baseline);
      assert.equal(crosswalk.summary.ambiguousPositionCount, 0);
      assert.equal(crosswalk.summary.unmatchedPositionCount, 0);

      const sharedEntry = crosswalk.entries.find(
        (entry) =>
          entry.attribution.status === "resolved" &&
          entry.attribution.repo === SHARED_REPO &&
          entry.attribution.path === SHARED_PATH,
      );
      const namesakeEntry = crosswalk.entries.find(
        (entry) =>
          entry.attribution.status === "resolved" &&
          entry.attribution.repo === SHARED_REPO &&
          entry.attribution.path === NAMESAKE_PATH,
      );
      const witnessEntry = crosswalk.entries.find(
        (entry) =>
          entry.attribution.status === "resolved" &&
          entry.attribution.repo === WITNESS_REPO &&
          entry.attribution.path === WITNESS_PATH,
      );

      assert.ok(sharedEntry);
      assert.ok(namesakeEntry);
      assert.ok(witnessEntry);
      assert.notEqual(sharedEntry.id, namesakeEntry.id);
      assert.deepEqual(sharedEntry.foundOn, ["alpha", "beta", "gamma"]);
      assert.deepEqual(namesakeEntry.foundOn, ["gamma"]);
      assert.deepEqual(witnessEntry.foundOn, ["alpha", "beta"]);
      assert.deepEqual(
        witnessEntry.sites.map((site) => [
          site.source,
          site.earliestPosition,
          site.occurrences.map((occ) => occ.evidence),
        ]),
        [
          ["alpha", 3, ["explicit-origin"]],
          ["beta", 2, ["content-hash-only"]],
        ],
      );
    },
  );

  await t.test(
    "removing the only explicit folder witness preserves content-only match as unresolved origin",
    () => {
      const baselineSnapshot = structuredClone(baseline);
      const skippedSnapshot = structuredClone(skipped);

      const report = analyzeSourceExclusiveResults(baseline, skipped);
      const currentMerged = mergeListings(skipped);
      const currentCrosswalk = buildMergeSourceRankCrosswalk(
        currentMerged,
        skipped,
      );

      assertAllOccurrencesAccountedOnce(currentCrosswalk, skipped);
      assertSiteDiffMatchesMergedRows(report, currentCrosswalk);
      assert.deepEqual(report.skippedSources, ["alpha"]);
      assert.deepEqual(report.addedSources, []);
      assert.equal(report.summary.upstreamRemovalProven, false);
      assert.equal(report.summary.originLostCount, 1);

      const sharedDiff = report.stillRepresented.find(
        (entry) =>
          entry.baselineOrigin.status === "resolved" &&
          entry.baselineOrigin.repo === SHARED_REPO &&
          entry.baselineOrigin.path === SHARED_PATH,
      );
      assert.ok(sharedDiff);
      assert.equal(sharedDiff.matchKind, "origin-repo-path");
      assert.equal(sharedDiff.originStatus, "preserved");
      assert.equal(sharedDiff.coverageKind, "skipped-source-only");
      assert.deepEqual(sharedDiff.lostSites, ["alpha"]);
      assert.deepEqual(sharedDiff.remainingSites, ["beta", "gamma"]);
      assert.deepEqual(sharedDiff.gainedSites, []);

      const witnessDiff = report.originLost[0];
      assert.ok(witnessDiff);
      assert.equal(witnessDiff.name, "folder-check");
      assert.equal(witnessDiff.matchKind, "content-hash");
      assert.equal(witnessDiff.originStatus, "lost");
      assert.equal(witnessDiff.coverageKind, "skipped-source-only");
      assert.equal(witnessDiff.upstreamRemovalEvidence, false);
      assert.deepEqual(witnessDiff.lostSites, ["alpha"]);
      assert.deepEqual(witnessDiff.remainingSites, ["beta"]);
      assert.deepEqual(witnessDiff.gainedSites, []);
      assert.deepEqual(witnessDiff.currentOrigin, {
        status: "unresolved",
        reason: "no-original-repository",
        foundOn: ["beta"],
      });

      const witnessCrosswalk = currentCrosswalk.entries.find(
        (entry) => entry.id === witnessDiff.currentId,
      );
      assert.ok(witnessCrosswalk);
      assert.deepEqual(witnessCrosswalk.attribution, {
        status: "absent",
        reason: "no-original-repository",
      });
      assert.equal(witnessCrosswalk.origin, null);
      assert.deepEqual(
        witnessCrosswalk.sites[0].occurrences.map((occ) => occ.evidence),
        ["content-hash-only"],
      );

      assert.deepEqual(baseline, baselineSnapshot);
      assert.deepEqual(skipped, skippedSnapshot);
    },
  );

  await t.test(
    "restoring the skipped source at two reordered positions keeps merge identity and tracks per-site ranks",
    () => {
      const earlyMerged = mergeListings(restoredEarly);
      const lateMerged = mergeListings(restoredLate);
      const earlyCrosswalk = buildMergeSourceRankCrosswalk(
        earlyMerged,
        restoredEarly,
      );
      const lateCrosswalk = buildMergeSourceRankCrosswalk(
        lateMerged,
        restoredLate,
      );

      assertAllOccurrencesAccountedOnce(earlyCrosswalk, restoredEarly);
      assertAllOccurrencesAccountedOnce(lateCrosswalk, restoredLate);
      assert.equal(earlyCrosswalk.summary.ambiguousPositionCount, 0);
      assert.equal(earlyCrosswalk.summary.unmatchedPositionCount, 0);
      assert.equal(lateCrosswalk.summary.ambiguousPositionCount, 0);
      assert.equal(lateCrosswalk.summary.unmatchedPositionCount, 0);

      assert.deepEqual(
        earlyMerged.map(({ id, name, origin, foundOn }) => ({
          id,
          name,
          origin,
          foundOn,
        })),
        lateMerged.map(({ id, name, origin, foundOn }) => ({
          id,
          name,
          origin,
          foundOn,
        })),
      );

      const earlyShared = earlyCrosswalk.entries.find(
        (entry) =>
          entry.attribution.status === "resolved" &&
          entry.attribution.repo === SHARED_REPO &&
          entry.attribution.path === SHARED_PATH,
      );
      const lateShared = lateCrosswalk.entries.find(
        (entry) =>
          entry.attribution.status === "resolved" &&
          entry.attribution.repo === SHARED_REPO &&
          entry.attribution.path === SHARED_PATH,
      );
      assert.ok(earlyShared);
      assert.ok(lateShared);

      assert.deepEqual(
        earlyShared.sites.map((s) => [
          s.source,
          s.earliestPosition,
          s.positions,
          s.hasRepeatedOccurrences,
        ]),
        [
          ["alpha", 2, [2, 4], true],
          ["beta", 3, [3], false],
          ["gamma", 3, [3], false],
        ],
      );
      assert.deepEqual(
        lateShared.sites.map((s) => [
          s.source,
          s.earliestPosition,
          s.positions,
          s.hasRepeatedOccurrences,
        ]),
        [
          ["alpha", 2, [2, 4], true],
          ["beta", 4, [4], false],
          ["gamma", 1, [1], false],
        ],
      );

      const earlyWitness = earlyCrosswalk.entries.find(
        (entry) =>
          entry.attribution.status === "resolved" &&
          entry.attribution.repo === WITNESS_REPO &&
          entry.attribution.path === WITNESS_PATH,
      );
      const lateWitness = lateCrosswalk.entries.find(
        (entry) =>
          entry.attribution.status === "resolved" &&
          entry.attribution.repo === WITNESS_REPO &&
          entry.attribution.path === WITNESS_PATH,
      );
      assert.ok(earlyWitness);
      assert.ok(lateWitness);
      assert.notEqual(
        earlyWitness.sites.find((s) => s.source === "alpha").earliestPosition,
        lateWitness.sites.find((s) => s.source === "alpha").earliestPosition,
      );
      assert.deepEqual(
        earlyWitness.sites.map((s) => [
          s.source,
          s.earliestPosition,
          s.occurrences.map((o) => o.evidence),
        ]),
        [
          ["alpha", 1, ["explicit-origin"]],
          ["beta", 4, ["content-hash-only"]],
        ],
      );
      assert.deepEqual(
        lateWitness.sites.map((s) => [
          s.source,
          s.earliestPosition,
          s.occurrences.map((o) => o.evidence),
        ]),
        [
          ["alpha", 3, ["explicit-origin"]],
          ["beta", 3, ["content-hash-only"]],
        ],
      );

      for (const [label, restored, crosswalk] of [
        ["early", restoredEarly, earlyCrosswalk],
        ["late", restoredLate, lateCrosswalk],
      ]) {
        const fromSkipped = analyzeSourceExclusiveResults(skipped, restored);
        assertSiteDiffMatchesMergedRows(fromSkipped, crosswalk);
        assert.deepEqual(fromSkipped.addedSources, ["alpha"], label);
        assert.deepEqual(fromSkipped.skippedSources, [], label);

        const witnessRecovered = fromSkipped.stillRepresented.find(
          (entry) => entry.name === "folder-check",
        );
        assert.ok(witnessRecovered, label);
        assert.equal(witnessRecovered.matchKind, "content-hash", label);
        assert.equal(witnessRecovered.originStatus, "gained", label);
        assert.deepEqual(witnessRecovered.lostSites, [], label);
        assert.deepEqual(witnessRecovered.gainedSites, ["alpha"], label);
        assert.deepEqual(witnessRecovered.remainingSites, ["beta"], label);

        const sharedRecovered = fromSkipped.stillRepresented.find(
          (entry) =>
            entry.currentOrigin?.status === "resolved" &&
            entry.currentOrigin.repo === SHARED_REPO &&
            entry.currentOrigin.path === SHARED_PATH,
        );
        assert.ok(sharedRecovered, label);
        assert.equal(sharedRecovered.originStatus, "preserved", label);
        assert.deepEqual(sharedRecovered.lostSites, [], label);
        assert.deepEqual(sharedRecovered.gainedSites, ["alpha"], label);

        const fromBaseline = analyzeSourceExclusiveResults(baseline, restored);
        assertSiteDiffMatchesMergedRows(fromBaseline, crosswalk);
        assert.deepEqual(
          fromBaseline.disappeared.map((entry) => [
            entry.name,
            entry.coverageKind,
            entry.upstreamRemovalEvidence,
          ]),
          [["filler-alpha-1", "missing-from-present-source", false]],
          label,
        );
        assert.equal(fromBaseline.originLost.length, 0, label);
        for (const entry of fromBaseline.stillRepresented) {
          assert.deepEqual(entry.lostSites, [], label);
          assert.deepEqual(entry.gainedSites, [], label);
          assert.equal(
            entry.originStatus,
            entry.name === "filler-beta-1" ? "unresolved-in-both" : "preserved",
            `${label}: ${entry.name}`,
          );
        }
      }
    },
  );

  await t.test(
    "uncertain content-hash attribution stays distinct from confirmed resolved origins",
    () => {
      const repoOne = "github.com/example-org/repo-one";
      const repoTwo = "github.com/example-org/repo-two";
      const ordered = [
        makeListing("alpha", "shared-body", "https://alpha.example.test/one", {
          repo: repoOne,
          path: "skills/shared-body",
          contentHash: AMBIGUOUS_HASH,
        }),
        makeListing("beta", "shared-body", "https://beta.example.test/two", {
          repo: repoTwo,
          path: "skills/shared-body",
          contentHash: AMBIGUOUS_HASH,
        }),
        makeListing(
          "gamma",
          "shared-body",
          "https://gamma.example.test/mystery",
          { contentHash: AMBIGUOUS_HASH },
        ),
      ];

      const merged = mergeListings(ordered);
      const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
      assertAllOccurrencesAccountedOnce(crosswalk, ordered);

      const resolvedEntries = crosswalk.entries.filter(
        (entry) => entry.attribution.status === "resolved",
      );
      const absentEntries = crosswalk.entries.filter(
        (entry) => entry.attribution.status === "absent",
      );
      assert.equal(resolvedEntries.length, 2);
      assert.equal(absentEntries.length, 1);
      assert.deepEqual(absentEntries[0].attribution, {
        status: "absent",
        reason: "no-original-repository",
      });
      assert.equal(
        absentEntries[0].sites[0].occurrences[0].evidence,
        "ambiguous-content-hash",
      );

      const report = analyzeSourceExclusiveResults(
        ordered.filter((item) => item.source !== "gamma"),
        ordered,
      );
      assertSiteDiffMatchesMergedRows(report, crosswalk);
      assert.equal(report.unmatchedCurrent.length, 1);
      assert.equal(report.unmatchedCurrent[0].id, absentEntries[0].id);
      assert.equal(report.summary.originLostCount, 0);
    },
  );
});
