import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";
import { reconcileMergedListingSelection } from "../packages/core/src/merge-selection-continuity.ts";
import { compareVersionAttributionByOrigin } from "../packages/core/src/merge-version-attribution-transfer.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";

const TARGET_REPO = "github.com/acme/toolkit";
const TARGET_PATH = "skills/audit";
const SIBLING_REPO = "github.com/other/toolkit";
const SAME_REPO_SIBLING_PATH = "skills/audit-sibling";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function listing(source, sourceVersion, overrides = {}) {
  return {
    source,
    name: "shared-audit",
    listingUrl: `https://${source}.example.test/skills/shared-audit`,
    ...(sourceVersion === undefined ? {} : { sourceVersion }),
    ...overrides,
  };
}

function buildSnapshot(listings) {
  const merged = mergeListings(listings);
  const disclosures = merged.map((group) =>
    describeMergedListingVersions(group),
  );
  const witnesses = explainListingMergeWitnesses(listings, merged);
  for (let index = 0; index < merged.length; index += 1) {
    assertDisplayedVersionsMatchWitnesses(merged[index], disclosures[index]);
  }
  return { merged, disclosures, witnesses };
}

function assertDisplayedVersionsMatchWitnesses(group, disclosure) {
  assert.equal(disclosure.id, group.id);
  assert.equal(disclosure.name, group.name);
  assert.deepEqual(disclosure.origin, group.origin);

  const expectedVersionStrings = [
    ...new Set(
      group.listings
        .map((item) => item.sourceVersion)
        .filter((version) => version !== undefined),
    ),
  ].sort(compare);
  assert.deepEqual(
    disclosure.versions.map((entry) => entry.sourceVersion),
    expectedVersionStrings,
  );

  for (const version of disclosure.versions) {
    const witnesses = group.listings.filter(
      (item) => item.sourceVersion === version.sourceVersion,
    );
    assert.ok(witnesses.length > 0);
    const expectedSources = [
      ...new Set(witnesses.map((item) => item.source)),
    ].sort(compare);
    assert.deepEqual(version.sources, expectedSources);
    assert.equal(version.siteCount, expectedSources.length);
    assert.equal(version.listingCount, witnesses.length);
  }

  const expectedOmitted = [
    ...new Set(
      group.listings
        .filter((item) => item.sourceVersion === undefined)
        .map((item) => item.source),
    ),
  ].sort(compare);
  assert.deepEqual(disclosure.omittedSources, expectedOmitted);
}

function findGroupByOrigin(merged, repo, path) {
  const normalizedRepo = repo.toLowerCase();
  const group = merged.find(
    (entry) =>
      entry.origin?.repo === normalizedRepo && entry.origin?.path === path,
  );
  assert.ok(
    group,
    `missing merged group for ${normalizedRepo} (${path ?? "no path"})`,
  );
  return group;
}

function findOriginComparison(entries, repo, path) {
  if (repo === null) {
    const entry = entries.find((item) => item.origin === null);
    assert.ok(entry, "missing origin comparison for null origin");
    return entry;
  }
  const normalizedRepo = repo.toLowerCase();
  const entry = entries.find(
    (item) =>
      item.origin?.repo === normalizedRepo && item.origin?.path === path,
  );
  assert.ok(
    entry,
    `missing origin comparison for ${normalizedRepo} (${path ?? "no path"})`,
  );
  return entry;
}

test("keeps selection across version exchanges and harmless listing changes while preserving witnesses", () => {
  const siblingListings = [
    listing("alpha", "9.0.0", {
      listingUrl: "https://alpha.example.test/other/shared-audit",
      repo: SIBLING_REPO,
      path: TARGET_PATH,
    }),
  ];

  const initial = buildSnapshot([
    listing("alpha", "1.0.0", {
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("beta", "2.0.0", {
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("gamma", "3.0.0", {
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    ...siblingListings,
  ]);
  assert.equal(initial.merged.length, 2);
  const selected = findGroupByOrigin(initial.merged, TARGET_REPO, TARGET_PATH);
  assert.deepEqual(selected.foundOn, ["alpha", "beta", "gamma"]);

  // Refresh 1: rotate advertised versions across all three synthetic sources
  // while keeping the version set constant and applying harmless metadata edits.
  const rotated = buildSnapshot([
    listing("alpha", "2.0.0", {
      name: "audit-renamed-on-alpha",
      repo: "GitHub.com/Acme/Toolkit",
      path: TARGET_PATH,
      contentHash: "sha256:audit-v2-metadata",
    }),
    listing("beta", "3.0.0", {
      name: "shared-audit",
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("gamma", "1.0.0", {
      name: "audit-mirror-on-gamma",
      repo: TARGET_REPO,
      path: TARGET_PATH,
      contentHash: "sha256:audit-v2-metadata",
    }),
    ...siblingListings,
  ]);

  const selectionAfterRotation = reconcileMergedListingSelection(
    selected,
    rotated.merged,
  );
  assert.equal(selectionAfterRotation.status, "resolved");
  assert.equal(
    selectionAfterRotation.group,
    findGroupByOrigin(rotated.merged, TARGET_REPO, TARGET_PATH),
  );
  assert.deepEqual(selectionAfterRotation.group.foundOn, [
    "alpha",
    "beta",
    "gamma",
  ]);
  assert.deepEqual(selectionAfterRotation.group.origin, {
    repo: TARGET_REPO,
    path: TARGET_PATH,
  });

  const rotationAttribution = compareVersionAttributionByOrigin(
    initial.disclosures,
    rotated.disclosures,
  );
  assert.equal(rotationAttribution.length, 2);

  const targetRotation = findOriginComparison(
    rotationAttribution,
    TARGET_REPO,
    TARGET_PATH,
  );
  assert.equal(targetRotation.status, "comparable");
  assert.equal(targetRotation.beforeId, selected.id);
  assert.equal(targetRotation.afterId, selectionAfterRotation.group.id);
  assert.equal(targetRotation.sameVersionSet, true);
  assert.equal(targetRotation.sameSiteSet, true);
  assert.equal(targetRotation.attributionChanged, true);
  assert.deepEqual(targetRotation.switchedSites, ["alpha", "beta", "gamma"]);
  assert.deepEqual(targetRotation.unchangedSites, []);
  assert.deepEqual(
    targetRotation.versionChanges.map(
      ({
        sourceVersion,
        beforeSources,
        afterSources,
        addedSources,
        removedSources,
      }) => ({
        sourceVersion,
        beforeSources,
        afterSources,
        addedSources,
        removedSources,
      }),
    ),
    [
      {
        sourceVersion: "1.0.0",
        beforeSources: ["alpha"],
        afterSources: ["gamma"],
        addedSources: ["gamma"],
        removedSources: ["alpha"],
      },
      {
        sourceVersion: "2.0.0",
        beforeSources: ["beta"],
        afterSources: ["alpha"],
        addedSources: ["alpha"],
        removedSources: ["beta"],
      },
      {
        sourceVersion: "3.0.0",
        beforeSources: ["gamma"],
        afterSources: ["beta"],
        addedSources: ["beta"],
        removedSources: ["gamma"],
      },
    ],
  );

  const siblingRotation = findOriginComparison(
    rotationAttribution,
    SIBLING_REPO,
    TARGET_PATH,
  );
  assert.equal(siblingRotation.status, "comparable");
  assert.equal(siblingRotation.attributionChanged, false);
  assert.deepEqual(siblingRotation.unchangedSites, ["alpha"]);

  // Refresh 2: replace all three listing URLs, change repo casing and names,
  // and exchange versions between beta and gamma while keeping version strings constant.
  const migratedUrls = buildSnapshot([
    listing("alpha", "2.0.0", {
      name: "audit-v2-alpha",
      listingUrl: "https://alpha.example.test/v2/items/audit",
      repo: "GITHUB.COM/ACME/TOOLKIT",
      path: TARGET_PATH,
    }),
    listing("beta", "1.0.0", {
      name: "audit-v2-beta",
      listingUrl: "https://beta.example.test/v2/items/audit",
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("gamma", "3.0.0", {
      name: "audit-v2-gamma",
      listingUrl: "https://gamma.example.test/v2/items/audit",
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    ...siblingListings,
  ]);

  const selectionAfterMigration = reconcileMergedListingSelection(
    selectionAfterRotation.group,
    migratedUrls.merged,
  );
  assert.equal(selectionAfterMigration.status, "resolved");
  assert.equal(
    selectionAfterMigration.group,
    findGroupByOrigin(migratedUrls.merged, TARGET_REPO, TARGET_PATH),
  );
  assert.notEqual(
    selectionAfterMigration.group.id,
    selectionAfterRotation.group.id,
  );

  const migrationAttribution = compareVersionAttributionByOrigin(
    rotated.disclosures,
    migratedUrls.disclosures,
  );
  const targetMigration = findOriginComparison(
    migrationAttribution,
    TARGET_REPO,
    TARGET_PATH,
  );
  assert.equal(targetMigration.status, "comparable");
  assert.equal(targetMigration.beforeId, selectionAfterRotation.group.id);
  assert.equal(targetMigration.afterId, selectionAfterMigration.group.id);
  assert.equal(targetMigration.sameVersionSet, true);
  assert.equal(targetMigration.sameSiteSet, true);
  assert.equal(targetMigration.attributionChanged, true);
  assert.deepEqual(targetMigration.switchedSites, ["beta", "gamma"]);
  assert.deepEqual(targetMigration.unchangedSites, ["alpha"]);

  const migratedDisclosure = migratedUrls.disclosures.find(
    (entry) => entry.id === selectionAfterMigration.group.id,
  );
  assert.deepEqual(migratedDisclosure.versions, [
    {
      sourceVersion: "1.0.0",
      sources: ["beta"],
      siteCount: 1,
      listingCount: 1,
    },
    {
      sourceVersion: "2.0.0",
      sources: ["alpha"],
      siteCount: 1,
      listingCount: 1,
    },
    {
      sourceVersion: "3.0.0",
      sources: ["gamma"],
      siteCount: 1,
      listingCount: 1,
    },
  ]);
});

test("tracks constant version sets when reporting, omission, and multi-listing witnesses shift", () => {
  const before = buildSnapshot([
    listing("alpha", "1.0.0", {
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("beta", "2.0.0", {
      listingUrl: "https://beta.example.test/skills/audit-primary",
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("beta", "2.0.0", {
      listingUrl: "https://beta.example.test/skills/audit-mirror",
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("gamma", undefined, {
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
  ]);
  const selected = findGroupByOrigin(before.merged, TARGET_REPO, TARGET_PATH);

  const after = buildSnapshot([
    listing("alpha", undefined, {
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("beta", "1.0.0", {
      listingUrl: "https://beta.example.test/skills/audit-primary",
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("beta", "2.0.0", {
      listingUrl: "https://beta.example.test/skills/audit-mirror",
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
    listing("gamma", "1.0.0", {
      repo: TARGET_REPO,
      path: TARGET_PATH,
    }),
  ]);

  const selection = reconcileMergedListingSelection(selected, after.merged);
  assert.equal(selection.status, "resolved");
  assert.deepEqual(selection.group.foundOn, ["alpha", "beta", "gamma"]);

  const comparison = compareVersionAttributionByOrigin(
    before.disclosures,
    after.disclosures,
  );
  assert.equal(comparison.length, 1);
  const target = comparison[0];
  assert.equal(target.status, "comparable");
  assert.equal(target.sameVersionSet, true);
  assert.equal(target.sameSiteSet, true);
  assert.equal(target.attributionChanged, true);
  assert.deepEqual(target.stoppedReportingVersionSites, ["alpha"]);
  assert.deepEqual(target.singleToMultipleSites, ["beta"]);
  assert.deepEqual(target.startedReportingVersionSites, ["gamma"]);
  assert.deepEqual(target.versionChanges, [
    {
      sourceVersion: "1.0.0",
      beforeSources: ["alpha"],
      afterSources: ["beta", "gamma"],
      addedSources: ["beta", "gamma"],
      removedSources: ["alpha"],
      beforeSiteCount: 1,
      afterSiteCount: 2,
      beforeListingCount: 1,
      afterListingCount: 2,
    },
    {
      sourceVersion: "2.0.0",
      beforeSources: ["beta"],
      afterSources: ["beta"],
      addedSources: [],
      removedSources: [],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 2,
      afterListingCount: 1,
    },
  ]);
  assert.deepEqual(after.disclosures[0].omittedSources, ["alpha"]);
});

test("reconciles a hidden-repo reveal into one origin, then refuses to guess when an ambiguous result splits", () => {
  const sharedHash = "sha256:hidden-skill-body";
  const hiddenPath = "skills/hidden-audit";

  // Stage 0: all three sources hide their repository and merge by content hash.
  const allHidden = buildSnapshot([
    listing("alpha", "1.0.0", { contentHash: sharedHash }),
    listing("beta", "2.0.0", { contentHash: sharedHash }),
    listing("gamma", "3.0.0", { contentHash: sharedHash }),
  ]);
  assert.equal(allHidden.merged.length, 1);
  const selectedHidden = allHidden.merged[0];
  assert.equal(selectedHidden.origin, null);
  assert.deepEqual(selectedHidden.foundOn, ["alpha", "beta", "gamma"]);

  // Stage 1: alpha and beta reveal the same repository and path while gamma stays
  // repo-less with the same content hash, and sites exchange versions.
  const revealedOneOrigin = buildSnapshot([
    listing("alpha", "2.0.0", {
      repo: TARGET_REPO,
      path: hiddenPath,
      contentHash: sharedHash,
    }),
    listing("beta", "3.0.0", {
      repo: TARGET_REPO,
      path: hiddenPath,
      contentHash: sharedHash,
    }),
    listing("gamma", "1.0.0", { contentHash: sharedHash }),
  ]);
  assert.equal(revealedOneOrigin.merged.length, 1);

  const selectionOnReveal = reconcileMergedListingSelection(
    selectedHidden,
    revealedOneOrigin.merged,
  );
  assert.equal(selectionOnReveal.status, "resolved");
  assert.deepEqual(selectionOnReveal.group.origin, {
    repo: TARGET_REPO,
    path: hiddenPath,
  });
  assert.deepEqual(selectionOnReveal.group.foundOn, ["alpha", "beta", "gamma"]);

  // Verify gamma is still witnessed into the revealed group by content-hash evidence.
  const gammaWitness = revealedOneOrigin.witnesses[0].witnesses.find(
    (entry) => entry.listing.source === "gamma",
  );
  assert.ok(gammaWitness);
  assert.equal(gammaWitness.evidence.length, 2);
  assert.ok(
    gammaWitness.evidence.every((item) => item.kind === "content-hash"),
  );
  assert.equal(gammaWitness.connectedThrough.length, 1);

  // Origin-keyed version attribution refuses to pretend origin: null was the revealed origin.
  const revealComparison = compareVersionAttributionByOrigin(
    allHidden.disclosures,
    revealedOneOrigin.disclosures,
  );
  assert.deepEqual(
    findOriginComparison(revealComparison, TARGET_REPO, hiddenPath),
    {
      status: "uncomparable",
      reason: "origin_added",
      origin: { repo: TARGET_REPO, path: hiddenPath },
      beforeIds: [],
      afterIds: [selectionOnReveal.group.id],
    },
  );
  assert.deepEqual(findOriginComparison(revealComparison, null), {
    status: "uncomparable",
    reason: "missing_origin",
    origin: null,
    beforeIds: [selectedHidden.id],
    afterIds: [],
  });

  // Stage 1.5: once the repository is known, a subsequent constant-version-set
  // exchange across all three sources (including repo-less gamma) is comparable.
  const exchangedAfterReveal = buildSnapshot([
    listing("alpha", "3.0.0", {
      repo: TARGET_REPO,
      path: hiddenPath,
      contentHash: sharedHash,
    }),
    listing("beta", "1.0.0", {
      repo: TARGET_REPO,
      path: hiddenPath,
      contentHash: sharedHash,
    }),
    listing("gamma", "2.0.0", { contentHash: sharedHash }),
  ]);
  assert.equal(exchangedAfterReveal.merged.length, 1);

  const selectionAfterRevealExchange = reconcileMergedListingSelection(
    selectionOnReveal.group,
    exchangedAfterReveal.merged,
  );
  assert.equal(selectionAfterRevealExchange.status, "resolved");
  assert.deepEqual(selectionAfterRevealExchange.group.origin, {
    repo: TARGET_REPO,
    path: hiddenPath,
  });

  const postRevealExchangeComparison = compareVersionAttributionByOrigin(
    revealedOneOrigin.disclosures,
    exchangedAfterReveal.disclosures,
  );
  assert.equal(postRevealExchangeComparison.length, 1);
  const comparableAfterReveal = findOriginComparison(
    postRevealExchangeComparison,
    TARGET_REPO,
    hiddenPath,
  );
  assert.equal(comparableAfterReveal.status, "comparable");
  assert.equal(comparableAfterReveal.sameVersionSet, true);
  assert.equal(comparableAfterReveal.sameSiteSet, true);
  assert.equal(comparableAfterReveal.attributionChanged, true);
  assert.deepEqual(comparableAfterReveal.switchedSites, [
    "alpha",
    "beta",
    "gamma",
  ]);

  // Stage 2: gamma now reveals a DIFFERENT repository, splitting the previously
  // merged result into two groups while alpha and beta swap versions.
  const splitByForkReveal = buildSnapshot([
    listing("alpha", "1.0.0", {
      repo: TARGET_REPO,
      path: hiddenPath,
      contentHash: sharedHash,
    }),
    listing("beta", "3.0.0", {
      repo: TARGET_REPO,
      path: hiddenPath,
      contentHash: sharedHash,
    }),
    listing("gamma", "2.0.0", {
      repo: SIBLING_REPO,
      path: hiddenPath,
      contentHash: sharedHash,
    }),
  ]);
  assert.equal(splitByForkReveal.merged.length, 2);

  const selectionAfterForkSplit = reconcileMergedListingSelection(
    selectionAfterRevealExchange.group,
    splitByForkReveal.merged,
  );
  assert.equal(selectionAfterForkSplit.status, "unresolved");
  assert.equal(selectionAfterForkSplit.reason, "multiple-current-groups");
  assert.equal(selectionAfterForkSplit.candidates.length, 2);

  const forkSplitComparison = compareVersionAttributionByOrigin(
    exchangedAfterReveal.disclosures,
    splitByForkReveal.disclosures,
  );
  const survivingOrigin = findOriginComparison(
    forkSplitComparison,
    TARGET_REPO,
    hiddenPath,
  );
  assert.equal(survivingOrigin.status, "comparable");
  assert.equal(survivingOrigin.sameVersionSet, false);
  assert.equal(survivingOrigin.sameSiteSet, false);
  assert.deepEqual(survivingOrigin.switchedSites, ["alpha", "beta"]);
  assert.deepEqual(survivingOrigin.disappearedSites, ["gamma"]);
  assert.deepEqual(
    findOriginComparison(forkSplitComparison, SIBLING_REPO, hiddenPath),
    {
      status: "uncomparable",
      reason: "origin_added",
      origin: { repo: SIBLING_REPO, path: hiddenPath },
      beforeIds: [],
      afterIds: [
        findGroupByOrigin(splitByForkReveal.merged, SIBLING_REPO, hiddenPath)
          .id,
      ],
    },
  );

  // Also check direct split of the original content-only ambiguous group into
  // two revealed repositories plus one remaining repo-less listing.
  const splitFromHidden = buildSnapshot([
    listing("alpha", "2.0.0", {
      repo: TARGET_REPO,
      path: hiddenPath,
      contentHash: sharedHash,
    }),
    listing("beta", "3.0.0", {
      repo: SIBLING_REPO,
      path: hiddenPath,
      contentHash: sharedHash,
    }),
    listing("gamma", "1.0.0", { contentHash: sharedHash }),
  ]);
  assert.equal(splitFromHidden.merged.length, 3);

  const hiddenSplitSelection = reconcileMergedListingSelection(
    selectedHidden,
    splitFromHidden.merged,
  );
  assert.equal(hiddenSplitSelection.status, "unresolved");
  assert.equal(hiddenSplitSelection.reason, "multiple-current-groups");
  assert.equal(hiddenSplitSelection.candidates.length, 3);

  const hiddenSplitComparison = compareVersionAttributionByOrigin(
    allHidden.disclosures,
    splitFromHidden.disclosures,
  );
  assert.equal(
    findOriginComparison(hiddenSplitComparison, TARGET_REPO, hiddenPath).reason,
    "origin_added",
  );
  assert.equal(
    findOriginComparison(hiddenSplitComparison, SIBLING_REPO, hiddenPath)
      .reason,
    "origin_added",
  );
  const gammaRemainder = splitFromHidden.merged.find(
    (entry) => entry.origin === null,
  );
  assert.ok(gammaRemainder);
  assert.deepEqual(findOriginComparison(hiddenSplitComparison, null), {
    status: "uncomparable",
    reason: "missing_origin",
    origin: null,
    beforeIds: [selectedHidden.id],
    afterIds: [gammaRemainder.id],
  });
});

test("marks a pathless ambiguous origin that splits within one repo as uncomparable and unresolved", () => {
  const pathlessHash = "sha256:pathless-ambiguous";
  const before = buildSnapshot([
    listing("alpha", "1.0.0", {
      repo: TARGET_REPO,
      contentHash: pathlessHash,
    }),
    listing("beta", "2.0.0", {
      repo: TARGET_REPO,
      contentHash: pathlessHash,
    }),
    listing("gamma", "3.0.0", {
      contentHash: pathlessHash,
    }),
  ]);
  assert.equal(before.merged.length, 1);
  const selected = before.merged[0];
  assert.deepEqual(selected.origin, { repo: TARGET_REPO });
  assert.deepEqual(selected.foundOn, ["alpha", "beta", "gamma"]);

  // Alpha and beta gain distinct pathless refs in the same repository while
  // exchanging versions, splitting the single repo-level group and leaving gamma detached.
  const split = buildSnapshot([
    listing("alpha", "2.0.0", {
      repo: TARGET_REPO,
      refAndPath: "main/skills/alpha-branch",
      contentHash: pathlessHash,
    }),
    listing("beta", "1.0.0", {
      repo: TARGET_REPO,
      refAndPath: "release/skills/beta-branch",
      contentHash: pathlessHash,
    }),
    listing("gamma", "3.0.0", {
      contentHash: pathlessHash,
    }),
  ]);
  assert.equal(split.merged.length, 3);

  const selection = reconcileMergedListingSelection(selected, split.merged);
  assert.equal(selection.status, "unresolved");
  assert.equal(selection.reason, "multiple-current-groups");
  assert.equal(selection.candidates.length, 3);

  const comparison = compareVersionAttributionByOrigin(
    before.disclosures,
    split.disclosures,
  );
  const splitRepoEntry = findOriginComparison(
    comparison,
    TARGET_REPO,
    undefined,
  );
  assert.equal(splitRepoEntry.status, "uncomparable");
  assert.equal(splitRepoEntry.reason, "split_origin");
  assert.deepEqual(splitRepoEntry.beforeIds, [selected.id]);
  assert.deepEqual(
    splitRepoEntry.afterIds,
    split.merged
      .filter((entry) => entry.origin?.repo === TARGET_REPO)
      .map((entry) => entry.id)
      .sort(compare),
  );
  assert.equal(findOriginComparison(comparison, null).reason, "missing_origin");
});

test("prevents same-name siblings from inheriting selection as supporting listings disappear", () => {
  const sameNameSiblings = [
    listing("alpha", "1.0.0", {
      listingUrl: "https://alpha.example.test/sibling/shared-audit",
      repo: SIBLING_REPO,
      path: TARGET_PATH,
    }),
    listing("beta", "2.0.0", {
      listingUrl: "https://beta.example.test/sibling/shared-audit",
      repo: SIBLING_REPO,
      path: TARGET_PATH,
    }),
    listing("gamma", "3.0.0", {
      listingUrl: "https://gamma.example.test/sibling/shared-audit",
      repo: SIBLING_REPO,
      path: TARGET_PATH,
    }),
    listing("gamma", "3.0.0", {
      listingUrl: "https://gamma.example.test/same-repo-sibling/shared-audit",
      repo: TARGET_REPO,
      path: SAME_REPO_SIBLING_PATH,
    }),
  ];

  const allThree = buildSnapshot([
    listing("alpha", "1.0.0", { repo: TARGET_REPO, path: TARGET_PATH }),
    listing("beta", "2.0.0", { repo: TARGET_REPO, path: TARGET_PATH }),
    listing("gamma", "3.0.0", { repo: TARGET_REPO, path: TARGET_PATH }),
    ...sameNameSiblings,
  ]);
  const selectedAllThree = findGroupByOrigin(
    allThree.merged,
    TARGET_REPO,
    TARGET_PATH,
  );

  // Drop alpha and beta; only gamma still supports the selected skill, now advertising 1.0.0.
  const lastSupporting = buildSnapshot([
    listing("gamma", "1.0.0", { repo: TARGET_REPO, path: TARGET_PATH }),
    ...sameNameSiblings,
  ]);
  const selectionWithLast = reconcileMergedListingSelection(
    selectedAllThree,
    lastSupporting.merged,
  );
  assert.equal(selectionWithLast.status, "resolved");
  assert.deepEqual(selectionWithLast.group.foundOn, ["gamma"]);
  assert.deepEqual(selectionWithLast.group.origin, {
    repo: TARGET_REPO,
    path: TARGET_PATH,
  });

  const lastSupportingComparison = compareVersionAttributionByOrigin(
    allThree.disclosures,
    lastSupporting.disclosures,
  );
  const narrowedTarget = findOriginComparison(
    lastSupportingComparison,
    TARGET_REPO,
    TARGET_PATH,
  );
  assert.equal(narrowedTarget.status, "comparable");
  assert.deepEqual(narrowedTarget.disappearedSites, ["alpha", "beta"]);
  assert.deepEqual(narrowedTarget.switchedSites, ["gamma"]);
  assert.deepEqual(narrowedTarget.versionChanges, [
    {
      sourceVersion: "1.0.0",
      beforeSources: ["alpha"],
      afterSources: ["gamma"],
      addedSources: ["gamma"],
      removedSources: ["alpha"],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 1,
      afterListingCount: 1,
    },
    {
      sourceVersion: "2.0.0",
      beforeSources: ["beta"],
      afterSources: [],
      addedSources: [],
      removedSources: ["beta"],
      beforeSiteCount: 1,
      afterSiteCount: 0,
      beforeListingCount: 1,
      afterListingCount: 0,
    },
    {
      sourceVersion: "3.0.0",
      beforeSources: ["gamma"],
      afterSources: [],
      addedSources: [],
      removedSources: ["gamma"],
      beforeSiteCount: 1,
      afterSiteCount: 0,
      beforeListingCount: 1,
      afterListingCount: 0,
    },
  ]);

  // Remove the last supporting listing; only same-name siblings remain with the
  // exact same display name, sources, and version strings.
  const onlySiblings = buildSnapshot(sameNameSiblings);
  const selectionAfterRemoval = reconcileMergedListingSelection(
    selectionWithLast.group,
    onlySiblings.merged,
  );
  assert.equal(selectionAfterRemoval.status, "unresolved");
  assert.equal(selectionAfterRemoval.reason, "no-current-group");
  assert.deepEqual(selectionAfterRemoval.candidates, []);

  const removalComparison = compareVersionAttributionByOrigin(
    lastSupporting.disclosures,
    onlySiblings.disclosures,
  );
  assert.deepEqual(
    findOriginComparison(removalComparison, TARGET_REPO, TARGET_PATH),
    {
      status: "uncomparable",
      reason: "origin_removed",
      origin: { repo: TARGET_REPO, path: TARGET_PATH },
      beforeIds: [selectionWithLast.group.id],
      afterIds: [],
    },
  );
  assert.equal(
    findOriginComparison(removalComparison, SIBLING_REPO, TARGET_PATH)
      .attributionChanged,
    false,
  );
  assert.equal(
    findOriginComparison(removalComparison, TARGET_REPO, SAME_REPO_SIBLING_PATH)
      .attributionChanged,
    false,
  );

  // Even if gamma's old listing URL is reused for a same-name sibling at another path,
  // selection reports conflicting-origin instead of inheriting the sibling.
  const reusedUrlForSibling = buildSnapshot([
    listing("gamma", "1.0.0", {
      repo: TARGET_REPO,
      path: SAME_REPO_SIBLING_PATH,
    }),
    ...sameNameSiblings,
  ]);
  const selectionAfterUrlReuse = reconcileMergedListingSelection(
    selectionWithLast.group,
    reusedUrlForSibling.merged,
  );
  assert.equal(selectionAfterUrlReuse.status, "unresolved");
  assert.equal(selectionAfterUrlReuse.reason, "conflicting-origin");
  assert.equal(selectionAfterUrlReuse.candidates.length, 1);
  assert.deepEqual(selectionAfterUrlReuse.candidates[0].origin, {
    repo: TARGET_REPO,
    path: SAME_REPO_SIBLING_PATH,
  });

  const reuseComparison = compareVersionAttributionByOrigin(
    lastSupporting.disclosures,
    reusedUrlForSibling.disclosures,
  );
  assert.equal(
    findOriginComparison(reuseComparison, TARGET_REPO, TARGET_PATH).reason,
    "origin_removed",
  );

  // When a content-only selection (no repository) loses its last supporting listing,
  // a repo-less same-name sibling with different content cannot inherit selection either.
  const hiddenOnly = buildSnapshot([
    listing("gamma", "1.0.0", { contentHash: "sha256:hidden-original" }),
  ]);
  const hiddenSiblingOnly = buildSnapshot([
    listing("gamma", "1.0.0", {
      listingUrl: "https://gamma.example.test/sibling/shared-audit",
      contentHash: "sha256:hidden-sibling",
    }),
  ]);
  const hiddenRemoval = reconcileMergedListingSelection(
    hiddenOnly.merged[0],
    hiddenSiblingOnly.merged,
  );
  assert.equal(hiddenRemoval.status, "unresolved");
  assert.equal(hiddenRemoval.reason, "no-current-group");
  assert.deepEqual(hiddenRemoval.candidates, []);
});

test("remains invariant across input permutations for version transfers, splits, and removals", () => {
  const sharedHash = "sha256:perm-check-hash";
  const permute = (rows) => [
    rows,
    [...rows].reverse(),
    [
      ...rows.filter((_, index) => index % 2 === 1),
      ...rows.filter((_, index) => index % 2 === 0),
    ],
    [...rows.slice(2), ...rows.slice(0, 2)],
  ];

  const transitions = [
    {
      name: "constant version exchange with sibling",
      before: [
        listing("alpha", "1.0.0", { repo: TARGET_REPO, path: TARGET_PATH }),
        listing("beta", "2.0.0", { repo: TARGET_REPO, path: TARGET_PATH }),
        listing("gamma", "3.0.0", { repo: TARGET_REPO, path: TARGET_PATH }),
        listing("alpha", "9.0.0", {
          listingUrl: "https://alpha.example.test/sibling/audit",
          repo: SIBLING_REPO,
          path: TARGET_PATH,
        }),
      ],
      after: [
        listing("alpha", "3.0.0", {
          name: "renamed-audit",
          listingUrl: "https://alpha.example.test/moved/audit",
          repo: "GitHub.com/Acme/Toolkit",
          path: TARGET_PATH,
        }),
        listing("beta", "1.0.0", {
          listingUrl: "https://beta.example.test/moved/audit",
          repo: TARGET_REPO,
          path: TARGET_PATH,
        }),
        listing("gamma", "2.0.0", {
          listingUrl: "https://gamma.example.test/moved/audit",
          repo: TARGET_REPO,
          path: TARGET_PATH,
        }),
        listing("alpha", "9.0.0", {
          listingUrl: "https://alpha.example.test/sibling/audit",
          repo: SIBLING_REPO,
          path: TARGET_PATH,
        }),
      ],
      select: (merged) => findGroupByOrigin(merged, TARGET_REPO, TARGET_PATH),
    },
    {
      name: "hidden-repo reveal and ambiguous split",
      before: [
        listing("alpha", "1.0.0", { contentHash: sharedHash }),
        listing("beta", "2.0.0", { contentHash: sharedHash }),
        listing("gamma", "3.0.0", { contentHash: sharedHash }),
      ],
      after: [
        listing("alpha", "2.0.0", {
          repo: TARGET_REPO,
          path: TARGET_PATH,
          contentHash: sharedHash,
        }),
        listing("beta", "3.0.0", {
          repo: SIBLING_REPO,
          path: TARGET_PATH,
          contentHash: sharedHash,
        }),
        listing("gamma", "1.0.0", { contentHash: sharedHash }),
      ],
      select: (merged) => merged[0],
    },
    {
      name: "last supporting listing removed beside same-name sibling",
      before: [
        listing("gamma", "1.0.0", { repo: TARGET_REPO, path: TARGET_PATH }),
        listing("alpha", "1.0.0", {
          listingUrl: "https://alpha.example.test/sibling/audit",
          repo: SIBLING_REPO,
          path: TARGET_PATH,
        }),
        listing("beta", "2.0.0", {
          listingUrl: "https://beta.example.test/sibling/audit",
          repo: SIBLING_REPO,
          path: TARGET_PATH,
        }),
        listing("gamma", "3.0.0", {
          listingUrl: "https://gamma.example.test/sibling/audit",
          repo: SIBLING_REPO,
          path: TARGET_PATH,
        }),
      ],
      after: [
        listing("alpha", "1.0.0", {
          listingUrl: "https://alpha.example.test/sibling/audit",
          repo: SIBLING_REPO,
          path: TARGET_PATH,
        }),
        listing("beta", "2.0.0", {
          listingUrl: "https://beta.example.test/sibling/audit",
          repo: SIBLING_REPO,
          path: TARGET_PATH,
        }),
        listing("gamma", "3.0.0", {
          listingUrl: "https://gamma.example.test/sibling/audit",
          repo: SIBLING_REPO,
          path: TARGET_PATH,
        }),
      ],
      select: (merged) => findGroupByOrigin(merged, TARGET_REPO, TARGET_PATH),
    },
  ];

  for (const scenario of transitions) {
    const canonicalBefore = buildSnapshot(scenario.before);
    const canonicalAfter = buildSnapshot(scenario.after);
    const canonicalSelection = reconcileMergedListingSelection(
      scenario.select(canonicalBefore.merged),
      canonicalAfter.merged,
    );
    const canonicalComparison = compareVersionAttributionByOrigin(
      canonicalBefore.disclosures,
      canonicalAfter.disclosures,
    );

    const beforePermutations = permute(scenario.before);
    const afterPermutations = permute(scenario.after);
    for (const beforeRows of beforePermutations) {
      const beforeSnapshot = buildSnapshot(beforeRows);
      assert.deepEqual(
        beforeSnapshot.merged,
        canonicalBefore.merged,
        `${scenario.name}: before merge order drift`,
      );
      assert.deepEqual(
        beforeSnapshot.disclosures,
        canonicalBefore.disclosures,
        `${scenario.name}: before version disclosure order drift`,
      );
      for (const afterRows of afterPermutations) {
        const afterSnapshot = buildSnapshot(afterRows);
        assert.deepEqual(
          afterSnapshot.merged,
          canonicalAfter.merged,
          `${scenario.name}: after merge order drift`,
        );
        assert.deepEqual(
          afterSnapshot.disclosures,
          canonicalAfter.disclosures,
          `${scenario.name}: after version disclosure order drift`,
        );
        assert.deepEqual(
          reconcileMergedListingSelection(
            scenario.select(beforeSnapshot.merged),
            afterSnapshot.merged,
          ),
          canonicalSelection,
          `${scenario.name}: selection reconciliation order drift`,
        );
        assert.deepEqual(
          compareVersionAttributionByOrigin(
            [...beforeSnapshot.disclosures].reverse(),
            [...afterSnapshot.disclosures].reverse(),
          ),
          canonicalComparison,
          `${scenario.name}: version attribution order drift`,
        );
      }
    }
  }
});
