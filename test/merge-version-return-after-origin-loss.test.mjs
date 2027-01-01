import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  makeEvidenceLossStages,
  membershipByFixturePosition,
} from "../packages/core/src/merge-origin-evidence-loss.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";
import { compareVersionAttributionByOrigin } from "../packages/core/src/merge-version-attribution-transfer.ts";

const REPO = "github.com/example-org/guides";
const SHARED_HASH = "sha256:synthetic-shared-content";
const listings = [
  {
    fixturePosition: 0,
    source: "site-alpha",
    name: "guide",
    listingUrl: "https://alpha.example/guide",
    repo: REPO,
    path: "skills/guide",
    contentHash: SHARED_HASH,
    sourceVersion: "v1",
  },
  {
    fixturePosition: 1,
    source: "site-beta",
    name: "guide",
    listingUrl: "https://beta.example/guide",
    repo: REPO,
    path: "skills/guide",
    contentHash: SHARED_HASH,
    sourceVersion: "v1",
  },
  {
    fixturePosition: 2,
    source: "site-gamma",
    name: "guide",
    listingUrl: "https://gamma.example/guide",
    repo: REPO,
    path: "skills/guide",
    contentHash: SHARED_HASH,
    sourceVersion: "v1",
  },
  {
    fixturePosition: 3,
    source: "other-folder-site",
    name: "guide",
    listingUrl: "https://other-folder.example/guide",
    repo: REPO,
    path: "templates/guide",
    contentHash: SHARED_HASH,
    sourceVersion: "v9",
  },
  {
    fixturePosition: 4,
    source: "content-only-site",
    name: "guide",
    listingUrl: "https://content-only.example/guide",
    contentHash: SHARED_HASH,
    sourceVersion: "v0",
  },
];

function changedVersionWhileUncertain(stages) {
  return stages.map((stage, stageIndex) => {
    if (stageIndex === 0) return stage;
    return {
      ...stage,
      listings: stage.listings.map((item) =>
        item.fixturePosition === 0 ? { ...item, sourceVersion: "v2" } : item,
      ),
    };
  });
}

function groupForPosition(groups, position) {
  const group = groups.find((entry) =>
    entry.listings.some((item) => item.fixturePosition === position),
  );
  assert.ok(group, `expected a group containing fixture ${position}`);
  return group;
}

function stableStageSummary(stages) {
  return stages.map((stage) => {
    const groups = mergeListings(stage.listings);
    return {
      label: stage.label,
      membership: membershipByFixturePosition(groups),
      versions: groups
        .map((group) => {
          const disclosure = describeMergedListingVersions(group);
          return {
            fixtures: group.listings
              .map((item) => item.fixturePosition)
              .sort((left, right) => left - right),
            origin: disclosure.origin,
            versions: disclosure.versions.map((entry) => ({
              sourceVersion: entry.sourceVersion,
              sources: entry.sources,
              listingCount: entry.listingCount,
            })),
            omittedSources: disclosure.omittedSources,
          };
        })
        .sort((left, right) => left.fixtures[0] - right.fixtures[0]),
    };
  });
}

test("version claims follow their listing through origin loss and restoration", () => {
  const run = (ordered) => {
    const rawStages = makeEvidenceLossStages(ordered, 0);
    const stages = changedVersionWhileUncertain(rawStages);
    const mergedStages = stages.map((stage) => mergeListings(stage.listings));
    const memberships = mergedStages.map(membershipByFixturePosition);

    assert.equal(memberships[0].length, 3);
    assert.deepEqual(
      memberships[0].find((group) => group.includes(0)),
      [0, 1, 2],
      "the three sites for the first folder merge",
    );
    assert.deepEqual(
      memberships[0].find((group) => group.includes(3)),
      [3],
      "the same-named second folder stays separate",
    );
    assert.deepEqual(
      memberships[0].find((group) => group.includes(4)),
      [4],
      "ambiguous content-only evidence does not attach to either folder",
    );
    assert.deepEqual(memberships[3], memberships[0]);

    const initialDisclosure = describeMergedListingVersions(
      groupForPosition(mergedStages[0], 0),
    );
    const pathLostDisclosure = describeMergedListingVersions(
      groupForPosition(mergedStages[1], 0),
    );
    const repoLostDisclosure = describeMergedListingVersions(
      groupForPosition(mergedStages[2], 0),
    );
    const restoredDisclosure = describeMergedListingVersions(
      groupForPosition(mergedStages[3], 0),
    );

    assert.equal(pathLostDisclosure.origin.path, undefined);
    assert.equal(repoLostDisclosure.origin, null);
    assert.equal(
      compareVersionAttributionByOrigin(
        [initialDisclosure],
        [pathLostDisclosure],
      )[0].status,
      "uncomparable",
    );
    assert.equal(
      compareVersionAttributionByOrigin(
        [initialDisclosure],
        [repoLostDisclosure],
      )[0].status,
      "uncomparable",
    );

    const comparison = compareVersionAttributionByOrigin(
      [initialDisclosure],
      [restoredDisclosure],
    );
    assert.equal(comparison.length, 1);
    assert.equal(comparison[0].status, "comparable");
    assert.equal(comparison[0].attributionChanged, true);
    assert.deepEqual(comparison[0].switchedSites, ["site-alpha"]);
    assert.deepEqual(comparison[0].unchangedSites, ["site-beta", "site-gamma"]);

    // The transfer report must match the actual contributing listing rows.
    const rowsBefore = initialDisclosure.versions
      .flatMap((version) =>
        version.sources.map((source) => [source, version.sourceVersion]),
      )
      .sort(([left], [right]) => left.localeCompare(right));
    const rowsAfter = restoredDisclosure.versions
      .flatMap((version) =>
        version.sources.map((source) => [source, version.sourceVersion]),
      )
      .sort(([left], [right]) => left.localeCompare(right));
    assert.deepEqual(rowsBefore, [
      ["site-alpha", "v1"],
      ["site-beta", "v1"],
      ["site-gamma", "v1"],
    ]);
    assert.deepEqual(rowsAfter, [
      ["site-alpha", "v2"],
      ["site-beta", "v1"],
      ["site-gamma", "v1"],
    ]);
    assert.deepEqual(
      comparison[0].siteChanges.map((change) => [
        change.source,
        change.beforeVersions,
        change.afterVersions,
      ]),
      [
        ["site-alpha", ["v1"], ["v2"]],
        ["site-beta", ["v1"], ["v1"]],
        ["site-gamma", ["v1"], ["v1"]],
      ],
    );

    const otherFolder = describeMergedListingVersions(
      groupForPosition(mergedStages[3], 3),
    );
    assert.deepEqual(otherFolder.origin, {
      repo: REPO,
      path: "templates/guide",
    });
    assert.deepEqual(
      otherFolder.versions.map((version) => [
        version.sourceVersion,
        version.sources,
      ]),
      [["v9", ["other-folder-site"]]],
    );
    assert.deepEqual(
      describeMergedListingVersions(groupForPosition(mergedStages[3], 4))
        .origin,
      null,
    );

    return stableStageSummary(stages);
  };

  const forward = run(listings);
  const permuted = run([
    listings[4],
    listings[2],
    listings[3],
    listings[0],
    listings[1],
  ]);
  assert.deepEqual(permuted, forward);
});
