import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { compareSourceContributionRemoval } from "../packages/core/src/merge-source-contribution-removal.ts";
import { buildMergeSourceRankCrosswalk } from "../packages/core/src/merge-source-rank-crosswalk.ts";

const TARGET_HASH = "a".repeat(64);
const NAMESAKE_HASH = "b".repeat(64);

function listing(source, name, listingUrl, overrides = {}) {
  return { source, name, listingUrl, ...overrides };
}

function byIdentity(groups) {
  return groups.map((group) => ({
    name: group.name,
    origin: group.origin,
    foundOn: group.foundOn,
    listings: group.listings.map(({ source, listingUrl }) => ({
      source,
      listingUrl,
    })),
  }));
}

test("site removal agrees with independent merge and rank crosswalk rebuilds", () => {
  const folderSite = [
    listing("folder-site", "padding", "https://folder.example/padding"),
    listing(
      "folder-site",
      "release-check",
      "https://folder.example/release-check",
      {
        repo: "github.com/example/toolkit",
        path: "skills/release-check",
        contentHash: TARGET_HASH,
      },
    ),
  ];
  const repeatSite = [
    listing("repeat-site", "padding", "https://repeat.example/padding"),
    listing(
      "repeat-site",
      "release-check",
      "https://repeat.example/release-check-first",
      {
        contentHash: TARGET_HASH,
      },
    ),
    listing(
      "repeat-site",
      "release-check",
      "https://repeat.example/release-check-second",
      {
        contentHash: TARGET_HASH,
      },
    ),
  ];
  const namesakeSite = [
    listing("namesake-site", "padding", "https://namesake.example/padding"),
    listing(
      "namesake-site",
      "release-check",
      "https://namesake.example/release-check",
      {
        repo: "github.com/other/toolkit",
        path: "skills/release-check",
        contentHash: NAMESAKE_HASH,
      },
    ),
  ];
  const allListings = [...folderSite, ...repeatSite, ...namesakeSite];
  const before = mergeListings(allListings);
  const beforeCrosswalk = buildMergeSourceRankCrosswalk(before, allListings);
  const targetBefore = beforeCrosswalk.entries.find(
    (entry) =>
      entry.attribution.status === "resolved" &&
      entry.attribution.repo === "github.com/example/toolkit",
  );
  const namesakeBefore = beforeCrosswalk.entries.find(
    (entry) =>
      entry.attribution.status === "resolved" &&
      entry.attribution.repo === "github.com/other/toolkit",
  );
  assert.ok(targetBefore);
  assert.ok(namesakeBefore);
  assert.deepEqual(targetBefore.foundOn, ["folder-site", "repeat-site"]);
  assert.deepEqual(
    targetBefore.sites.map(({ source, positions }) => [source, positions]),
    [
      ["folder-site", [2]],
      ["repeat-site", [2, 3]],
    ],
  );
  assert.deepEqual(namesakeBefore.foundOn, ["namesake-site"]);

  for (const removedSource of ["folder-site", "repeat-site", "namesake-site"]) {
    const remaining = allListings.filter(
      (item) => item.source !== removedSource,
    );
    const independentlyMerged = mergeListings(remaining);
    const analysis = compareSourceContributionRemoval({
      before: allListings,
      after: remaining,
      skippedSource: removedSource,
    });
    const crosswalk = buildMergeSourceRankCrosswalk(
      independentlyMerged,
      remaining,
    );

    assert.deepEqual(
      byIdentity(analysis.after),
      byIdentity(independentlyMerged),
      removedSource,
    );
    assert.deepEqual(
      analysis.after.map(({ name, foundOn, origin }) => ({
        name,
        foundOn,
        origin,
      })),
      crosswalk.entries.map(({ name, foundOn, origin }) => ({
        name,
        foundOn,
        origin,
      })),
      `${removedSource}: discovery labels and origins match independent crosswalk`,
    );
    assert.equal(crosswalk.summary.allPositionsAccountedOnce, true);
    assert.equal(crosswalk.summary.totalInputPositions, remaining.length);

    const target = crosswalk.entries.find(
      (entry) =>
        entry.name === "release-check" &&
        entry.attribution.status === "resolved" &&
        entry.attribution.repo === "github.com/example/toolkit",
    );
    const targetRemoval = analysis.entries.find(
      (entry) =>
        entry.beforeAttribution.status === "resolved" &&
        entry.beforeAttribution.repo === "github.com/example/toolkit",
    );
    if (removedSource === "folder-site") {
      assert.equal(target, undefined);
      assert.ok(targetRemoval);
      assert.equal(targetRemoval.kind, "ambiguous");
      assert.deepEqual(targetRemoval.afterAttribution, {
        status: "unresolved",
        reason: "no-original-repository",
      });
      const unoriginated = crosswalk.entries.find(
        (entry) =>
          entry.name === "release-check" &&
          entry.foundOn.includes("repeat-site"),
      );
      assert.ok(unoriginated);
      assert.deepEqual(unoriginated.foundOn, ["repeat-site"]);
      assert.deepEqual(unoriginated.attribution, {
        status: "absent",
        reason: "no-original-repository",
      });
      assert.deepEqual(
        unoriginated.sites.map(({ source, positions }) => [source, positions]),
        [["repeat-site", [2, 3]]],
      );
      assert.deepEqual(
        unoriginated.sites[0].occurrences.map(({ inputIndex, position }) => [
          inputIndex,
          position,
        ]),
        [
          [1, 2],
          [2, 3],
        ],
      );
    } else if (removedSource === "repeat-site") {
      assert.ok(target);
      assert.deepEqual(target.foundOn, ["folder-site"]);
      assert.deepEqual(target.attribution, {
        status: "resolved",
        repo: "github.com/example/toolkit",
        path: "skills/release-check",
      });
      assert.deepEqual(
        target.sites.map(({ source, positions }) => [source, positions]),
        [["folder-site", [2]]],
      );
      assert.deepEqual(
        target.sites[0].occurrences.map(({ inputIndex, position }) => [
          inputIndex,
          position,
        ]),
        [[1, 2]],
      );
    } else {
      assert.ok(target);
      assert.deepEqual(target.foundOn, ["folder-site", "repeat-site"]);
      assert.deepEqual(
        target.sites.map(({ source, positions }) => [source, positions]),
        [
          ["folder-site", [2]],
          ["repeat-site", [2, 3]],
        ],
      );
      assert.deepEqual(
        target.sites.map(({ source, occurrences }) => [
          source,
          occurrences.map(({ inputIndex, position }) => [inputIndex, position]),
        ]),
        [
          ["folder-site", [[1, 2]]],
          [
            "repeat-site",
            [
              [3, 2],
              [4, 3],
            ],
          ],
        ],
      );
      const removedNamesake = analysis.entries.find(
        (entry) =>
          entry.beforeAttribution.status === "resolved" &&
          entry.beforeAttribution.repo === "github.com/other/toolkit",
      );
      assert.ok(removedNamesake);
      assert.equal(removedNamesake.kind, "vanished");
      assert.equal(
        crosswalk.entries.some(
          (entry) =>
            entry.attribution.status === "resolved" &&
            entry.attribution.repo === "github.com/other/toolkit",
        ),
        false,
      );
    }
  }
});
