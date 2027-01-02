import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { buildMergeSourceRankCrosswalk } from "../packages/core/src/merge-source-rank-crosswalk.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";
import {
  compareMergedListingVersionAttribution,
  compareVersionAttributionByOrigin,
} from "../packages/core/src/merge-version-attribution-transfer.ts";

const TARGET_ORIGIN = {
  repo: "github.com/acme/tool-skills",
  path: "skills/pdf-audit",
};
const NEIGHBOR_ORIGIN = {
  repo: "github.com/acme/tool-skills",
  path: "other/pdf-audit",
};
const SHARED_NAME = "pdf-audit";

function listing(source, origin, listingUrl, sourceVersion) {
  return {
    source,
    name: SHARED_NAME,
    listingUrl,
    repo: origin.repo,
    path: origin.path,
    ...(sourceVersion === undefined ? {} : { sourceVersion }),
  };
}

function sameOrigin(left, right) {
  return (
    left !== null &&
    right !== null &&
    left.repo.toLowerCase() === right.repo.toLowerCase() &&
    left.path === right.path
  );
}

function expectedPositionsByOrigin(orderedListings, origin) {
  const siteCounters = new Map();
  const bySite = new Map();
  for (
    let inputIndex = 0;
    inputIndex < orderedListings.length;
    inputIndex += 1
  ) {
    const item = orderedListings[inputIndex];
    const nextPosition = (siteCounters.get(item.source) ?? 0) + 1;
    siteCounters.set(item.source, nextPosition);
    if (!sameOrigin(item, origin)) continue;
    const rows = bySite.get(item.source) ?? [];
    rows.push({
      source: item.source,
      position: nextPosition,
      inputIndex,
      listingUrl: item.listingUrl,
      name: item.name,
      evidence: "explicit-origin",
    });
    bySite.set(item.source, rows);
  }
  return [...bySite.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([source, occurrences]) => ({
      source,
      positions: occurrences.map((item) => item.position),
      earliestPosition: occurrences[0].position,
      occurrenceCount: occurrences.length,
      hasRepeatedOccurrences: occurrences.length > 1,
      occurrences,
    }));
}

function expectedObservationsBySite(orderedListings, origin) {
  const bySite = new Map();
  for (const item of orderedListings) {
    if (!sameOrigin(item, origin)) continue;
    const current = bySite.get(item.source) ?? {
      versions: new Set(),
      omitted: false,
    };
    if (item.sourceVersion === undefined) {
      current.omitted = true;
    } else {
      current.versions.add(item.sourceVersion);
    }
    bySite.set(item.source, current);
  }
  return bySite;
}

function assertNoPreferredPinField(value, label) {
  const forbidden = new Set([
    "preferredVersion",
    "preferredPin",
    "selectedVersion",
    "recommendedVersion",
    "winningVersion",
    "canonicalVersion",
    "defaultVersion",
    "chosenVersion",
  ]);
  for (const key of Object.keys(value)) {
    assert.equal(
      forbidden.has(key),
      false,
      `${label} must not invent preferred pin field "${key}"`,
    );
  }
}

function assertCrosswalkMatchesFixtures(crosswalk, merged, orderedListings) {
  assert.equal(crosswalk.entries.length, merged.length);
  assert.deepEqual(
    crosswalk.entries.map((entry) => entry.id),
    merged.map((entry) => entry.id),
  );
  assert.deepEqual(crosswalk.ambiguousPositions, []);
  assert.deepEqual(crosswalk.unmatchedPositions, []);
  assert.deepEqual(crosswalk.summary, {
    mergedResultCount: merged.length,
    totalInputPositions: orderedListings.length,
    attributedPositionCount: orderedListings.length,
    ambiguousPositionCount: 0,
    unmatchedPositionCount: 0,
    allPositionsAccountedOnce: true,
  });

  for (const entry of crosswalk.entries) {
    assertNoPreferredPinField(entry, `crosswalk entry ${entry.id}`);
    assert.deepEqual(entry.attribution, {
      status: "resolved",
      repo: entry.origin.repo,
      path: entry.origin.path,
    });
    const expectedSites = expectedPositionsByOrigin(
      orderedListings,
      entry.origin,
    );
    assert.deepEqual(entry.sites, expectedSites);
    assert.equal(
      entry.totalOccurrences,
      expectedSites.reduce((sum, site) => sum + site.occurrenceCount, 0),
    );
    assert.deepEqual(
      entry.foundOn,
      expectedSites.map((site) => site.source),
    );
  }
}

test("follows one folder through version exchange and duplicate reordering with a same-name neighbor and omitted source", () => {
  const targetAlphaFirst = listing(
    "alpha",
    TARGET_ORIGIN,
    "https://alpha.example/skills/pdf-audit-a",
    "v1.0.0",
  );
  const targetAlphaDup = listing(
    "alpha",
    TARGET_ORIGIN,
    "https://alpha.example/skills/pdf-audit-b",
    "v1.0.0",
  );
  const neighborAlpha = listing(
    "alpha",
    NEIGHBOR_ORIGIN,
    "https://alpha.example/other/pdf-audit",
    "v9.0.0",
  );
  const targetBeta = listing(
    "beta",
    TARGET_ORIGIN,
    "https://beta.example/skills/pdf-audit",
    "v2.0.0",
  );
  const neighborBeta = listing(
    "beta",
    NEIGHBOR_ORIGIN,
    "https://beta.example/other/pdf-audit",
    "v9.0.0",
  );
  const targetGammaOmitted = listing(
    "gamma",
    TARGET_ORIGIN,
    "https://gamma.example/skills/pdf-audit",
    undefined,
  );

  const beforeInput = [
    targetAlphaFirst, // alpha#1
    neighborAlpha, // alpha#2
    targetAlphaDup, // alpha#3 (duplicate behind first & neighbor)
    neighborBeta, // beta#1
    targetBeta, // beta#2
    targetGammaOmitted, // gamma#1 (no version)
  ];

  // After: alpha and beta exchange reported versions; alpha's duplicate moves ahead
  // of both its earlier occurrence and the same-name neighboring folder.
  const afterTargetAlphaDup = listing(
    "alpha",
    TARGET_ORIGIN,
    "https://alpha.example/skills/pdf-audit-b",
    "v2.0.0",
  );
  const afterTargetAlphaFirst = listing(
    "alpha",
    TARGET_ORIGIN,
    "https://alpha.example/skills/pdf-audit-a",
    "v2.0.0",
  );
  const afterTargetBeta = listing(
    "beta",
    TARGET_ORIGIN,
    "https://beta.example/skills/pdf-audit",
    "v1.0.0",
  );

  const afterInput = [
    afterTargetAlphaDup, // alpha#1 (moved ahead of earlier occurrence)
    neighborAlpha, // alpha#2
    afterTargetAlphaFirst, // alpha#3
    afterTargetBeta, // beta#1
    neighborBeta, // beta#2
    targetGammaOmitted, // gamma#1 (still no version)
  ];

  const beforeMerged = mergeListings(beforeInput);
  const afterMerged = mergeListings(afterInput);

  // Each distinct folder keeps its own row even though both share the same name.
  assert.equal(beforeMerged.length, 2);
  assert.equal(afterMerged.length, 2);
  for (const row of [...beforeMerged, ...afterMerged]) {
    assertNoPreferredPinField(row, `merged row ${row.id}`);
    assert.equal(row.name, SHARED_NAME);
  }

  const beforeCrosswalk = buildMergeSourceRankCrosswalk(
    beforeMerged,
    beforeInput,
  );
  const afterCrosswalk = buildMergeSourceRankCrosswalk(afterMerged, afterInput);
  assertCrosswalkMatchesFixtures(beforeCrosswalk, beforeMerged, beforeInput);
  assertCrosswalkMatchesFixtures(afterCrosswalk, afterMerged, afterInput);

  const beforeTargetMerged = beforeMerged.find((row) =>
    sameOrigin(row.origin, TARGET_ORIGIN),
  );
  const afterTargetMerged = afterMerged.find((row) =>
    sameOrigin(row.origin, TARGET_ORIGIN),
  );
  const beforeNeighborMerged = beforeMerged.find((row) =>
    sameOrigin(row.origin, NEIGHBOR_ORIGIN),
  );
  const afterNeighborMerged = afterMerged.find((row) =>
    sameOrigin(row.origin, NEIGHBOR_ORIGIN),
  );

  assert.ok(beforeTargetMerged && afterTargetMerged);
  assert.ok(beforeNeighborMerged && afterNeighborMerged);
  assert.notEqual(beforeTargetMerged.id, beforeNeighborMerged.id);
  assert.notEqual(afterTargetMerged.id, afterNeighborMerged.id);

  // Confirm duplicate url-b moved ahead of url-a on alpha in the crosswalk.
  const beforeTargetEntry = beforeCrosswalk.entries.find(
    (entry) => entry.id === beforeTargetMerged.id,
  );
  const afterTargetEntry = afterCrosswalk.entries.find(
    (entry) => entry.id === afterTargetMerged.id,
  );
  assert.deepEqual(
    beforeTargetEntry.sites
      .find((site) => site.source === "alpha")
      .occurrences.map((occ) => [occ.position, occ.listingUrl]),
    [
      [1, "https://alpha.example/skills/pdf-audit-a"],
      [3, "https://alpha.example/skills/pdf-audit-b"],
    ],
  );
  assert.deepEqual(
    afterTargetEntry.sites
      .find((site) => site.source === "alpha")
      .occurrences.map((occ) => [occ.position, occ.listingUrl]),
    [
      [1, "https://alpha.example/skills/pdf-audit-b"],
      [3, "https://alpha.example/skills/pdf-audit-a"],
    ],
  );

  // Disclose reported pins and check each site against its unmerged fixture observations.
  const beforeTargetDisclosure =
    describeMergedListingVersions(beforeTargetMerged);
  const afterTargetDisclosure =
    describeMergedListingVersions(afterTargetMerged);
  const beforeNeighborDisclosure =
    describeMergedListingVersions(beforeNeighborMerged);
  const afterNeighborDisclosure =
    describeMergedListingVersions(afterNeighborMerged);

  for (const disclosure of [
    beforeTargetDisclosure,
    afterTargetDisclosure,
    beforeNeighborDisclosure,
    afterNeighborDisclosure,
  ]) {
    assertNoPreferredPinField(disclosure, `disclosure ${disclosure.id}`);
  }

  assert.deepEqual(beforeTargetDisclosure.omittedSources, ["gamma"]);
  assert.deepEqual(afterTargetDisclosure.omittedSources, ["gamma"]);
  assert.deepEqual(beforeTargetDisclosure.versions, [
    {
      sourceVersion: "v1.0.0",
      sources: ["alpha"],
      siteCount: 1,
      listingCount: 2,
    },
    {
      sourceVersion: "v2.0.0",
      sources: ["beta"],
      siteCount: 1,
      listingCount: 1,
    },
  ]);
  assert.deepEqual(afterTargetDisclosure.versions, [
    {
      sourceVersion: "v1.0.0",
      sources: ["beta"],
      siteCount: 1,
      listingCount: 1,
    },
    {
      sourceVersion: "v2.0.0",
      sources: ["alpha"],
      siteCount: 1,
      listingCount: 2,
    },
  ]);

  const transfer = compareMergedListingVersionAttribution(
    beforeTargetDisclosure,
    afterTargetDisclosure,
  );
  assertNoPreferredPinField(transfer, "target version attribution transfer");
  assert.equal(transfer.status, "comparable");
  assert.deepEqual(transfer.origin, TARGET_ORIGIN);
  assert.equal(transfer.sameVersionSet, true);
  assert.equal(transfer.sameSiteSet, true);
  assert.equal(transfer.attributionChanged, true);
  assert.deepEqual(transfer.switchedSites, ["alpha", "beta"]);
  assert.deepEqual(transfer.unchangedSites, ["gamma"]);
  assert.deepEqual(transfer.appearedSites, []);
  assert.deepEqual(transfer.disappearedSites, []);

  // Verify every siteChange directly against unmerged fixture observations.
  const beforeObs = expectedObservationsBySite(beforeInput, TARGET_ORIGIN);
  const afterObs = expectedObservationsBySite(afterInput, TARGET_ORIGIN);
  for (const siteChange of transfer.siteChanges) {
    const beforeSite = beforeObs.get(siteChange.source);
    const afterSite = afterObs.get(siteChange.source);
    assert.deepEqual(siteChange.beforeVersions, [
      ...[...beforeSite.versions].sort(),
    ]);
    assert.deepEqual(siteChange.afterVersions, [
      ...[...afterSite.versions].sort(),
    ]);
    assert.equal(siteChange.beforeOmitted, beforeSite.omitted);
    assert.equal(siteChange.afterOmitted, afterSite.omitted);
  }

  assert.deepEqual(transfer.versionChanges, [
    {
      sourceVersion: "v1.0.0",
      beforeSources: ["alpha"],
      afterSources: ["beta"],
      addedSources: ["beta"],
      removedSources: ["alpha"],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 2,
      afterListingCount: 1,
    },
    {
      sourceVersion: "v2.0.0",
      beforeSources: ["beta"],
      afterSources: ["alpha"],
      addedSources: ["alpha"],
      removedSources: ["beta"],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 1,
      afterListingCount: 2,
    },
  ]);

  // Ensure compareVersionAttributionByOrigin keeps both same-name folders separate
  // and does not leak target version changes into the neighboring folder.
  const byOrigin = compareVersionAttributionByOrigin(
    [beforeTargetDisclosure, beforeNeighborDisclosure],
    [afterTargetDisclosure, afterNeighborDisclosure],
  );
  assert.equal(byOrigin.length, 2);

  const neighborTransfer = byOrigin.find((entry) =>
    sameOrigin(entry.origin, NEIGHBOR_ORIGIN),
  );
  assert.ok(neighborTransfer);
  assert.equal(neighborTransfer.status, "comparable");
  assert.equal(neighborTransfer.attributionChanged, false);
  assert.deepEqual(neighborTransfer.switchedSites, []);
  assert.deepEqual(neighborTransfer.unchangedSites, ["alpha", "beta"]);
  assert.deepEqual(
    neighborTransfer.versionChanges.map((item) => item.sourceVersion),
    ["v9.0.0"],
  );
});

test("site order changes and duplicate reordering alone do not imply version transfers", () => {
  const targetAlphaFirst = listing(
    "alpha",
    TARGET_ORIGIN,
    "https://alpha.example/skills/pdf-audit-a",
    "v1.0.0",
  );
  const targetAlphaDup = listing(
    "alpha",
    TARGET_ORIGIN,
    "https://alpha.example/skills/pdf-audit-b",
    "v1.0.0",
  );
  const neighborAlpha = listing(
    "alpha",
    NEIGHBOR_ORIGIN,
    "https://alpha.example/other/pdf-audit",
    "v9.0.0",
  );
  const targetBeta = listing(
    "beta",
    TARGET_ORIGIN,
    "https://beta.example/skills/pdf-audit",
    "v2.0.0",
  );
  const neighborBeta = listing(
    "beta",
    NEIGHBOR_ORIGIN,
    "https://beta.example/other/pdf-audit",
    "v9.0.0",
  );
  const targetGammaOmitted = listing(
    "gamma",
    TARGET_ORIGIN,
    "https://gamma.example/skills/pdf-audit",
    undefined,
  );

  const beforeInput = [
    neighborAlpha,
    targetAlphaFirst,
    targetAlphaDup,
    neighborBeta,
    targetBeta,
    targetGammaOmitted,
  ];
  // Reorder sites and move duplicate ahead of its earlier occurrence without changing pins.
  const afterInput = [
    targetGammaOmitted,
    targetBeta,
    neighborBeta,
    targetAlphaDup,
    neighborAlpha,
    targetAlphaFirst,
  ];

  const beforeMerged = mergeListings(beforeInput);
  const afterMerged = mergeListings(afterInput);

  assert.equal(beforeMerged.length, 2);
  assert.equal(afterMerged.length, 2);
  assert.deepEqual(afterMerged, beforeMerged);

  const beforeCrosswalk = buildMergeSourceRankCrosswalk(
    beforeMerged,
    beforeInput,
  );
  const afterCrosswalk = buildMergeSourceRankCrosswalk(afterMerged, afterInput);
  assertCrosswalkMatchesFixtures(beforeCrosswalk, beforeMerged, beforeInput);
  assertCrosswalkMatchesFixtures(afterCrosswalk, afterMerged, afterInput);

  const beforeTarget = beforeMerged.find((row) =>
    sameOrigin(row.origin, TARGET_ORIGIN),
  );
  const afterTarget = afterMerged.find((row) =>
    sameOrigin(row.origin, TARGET_ORIGIN),
  );
  const beforeTargetEntry = beforeCrosswalk.entries.find(
    (entry) => entry.id === beforeTarget.id,
  );
  const afterTargetEntry = afterCrosswalk.entries.find(
    (entry) => entry.id === afterTarget.id,
  );

  // Ranks definitely changed on alpha and beta.
  assert.notDeepEqual(beforeTargetEntry.sites, afterTargetEntry.sites);
  assert.equal(
    beforeTargetEntry.sites.find((site) => site.source === "alpha")
      .earliestPosition,
    2,
  );
  assert.equal(
    afterTargetEntry.sites.find((site) => site.source === "alpha")
      .earliestPosition,
    1,
  );
  assert.equal(
    afterTargetEntry.sites.find((site) => site.source === "alpha")
      .occurrences[0].listingUrl,
    "https://alpha.example/skills/pdf-audit-b",
  );

  const beforeDisclosure = describeMergedListingVersions(beforeTarget);
  const afterDisclosure = describeMergedListingVersions(afterTarget);
  const transfer = compareMergedListingVersionAttribution(
    beforeDisclosure,
    afterDisclosure,
  );

  assertNoPreferredPinField(transfer, "reorder-only attribution transfer");
  assert.equal(transfer.status, "comparable");
  assert.equal(transfer.sameVersionSet, true);
  assert.equal(transfer.sameSiteSet, true);
  assert.equal(transfer.attributionChanged, false);
  assert.deepEqual(transfer.switchedSites, []);
  assert.deepEqual(transfer.startedReportingVersionSites, []);
  assert.deepEqual(transfer.stoppedReportingVersionSites, []);
  assert.deepEqual(transfer.singleToMultipleSites, []);
  assert.deepEqual(transfer.multipleToSingleSites, []);
  assert.deepEqual(transfer.versionSetChangedSites, []);
  assert.deepEqual(transfer.omissionChangedSites, []);
  assert.deepEqual(transfer.appearedSites, []);
  assert.deepEqual(transfer.disappearedSites, []);
  assert.deepEqual(transfer.unchangedSites, ["alpha", "beta", "gamma"]);
  for (const versionChange of transfer.versionChanges) {
    assert.deepEqual(versionChange.addedSources, []);
    assert.deepEqual(versionChange.removedSources, []);
    assert.equal(
      versionChange.beforeListingCount,
      versionChange.afterListingCount,
    );
  }
});
