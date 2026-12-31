import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

const PRIMARY_REPO = "github.com/example-org/release-kit";
const PRIMARY_REPO_MIXED = "github.com/Example-Org/Release-Kit";
const OTHER_REPO = "github.com/example-org/other-kit";

const SHARED_HASH = "sha256:synthetic-shared-content-01";
const DIFFERENT_HASH = "sha256:synthetic-namesake-other-02";

function makeFixtures(secondFolderRepo = PRIMARY_REPO) {
  const hiddenListing = {
    source: "catalog-alpha",
    name: "release-notes",
    listingUrl: "https://catalog-alpha.example/anonymous/release-notes",
    description: "Anonymous catalog listing with hidden repository",
    provider: "alpha-index",
    sourceVersion: "1.4.0",
    contentHash: SHARED_HASH,
    scores: [{ label: "relevance", value: 92, max: 100 }],
    tags: ["release", "notes"],
  };

  const knownFolderOne = {
    source: "catalog-beta",
    name: "release-notes",
    listingUrl: "https://catalog-beta.example/skills/release-notes",
    description: "Repository-backed listing for primary folder",
    provider: "beta-directory",
    repo: PRIMARY_REPO,
    path: "skills/release-notes",
    sourceVersion: "2026.12",
    contentHash: SHARED_HASH,
    scores: [{ label: "stars", value: 48 }],
    categories: ["documentation"],
  };

  const namesakeDifferent = {
    source: "catalog-gamma",
    name: "release-notes",
    listingUrl: "https://catalog-gamma.example/tools/release-notes",
    description: "Namesake skill with different synthetic content",
    provider: "gamma-hub",
    repo: OTHER_REPO,
    path: "tools/release-notes",
    sourceVersion: "0.9.1",
    contentHash: DIFFERENT_HASH,
    scores: [{ label: "downloads", value: 120 }],
    tags: ["changelog"],
  };

  const knownFolderTwo = {
    source: "catalog-delta",
    name: "release-notes",
    listingUrl: "https://catalog-delta.example/packages/release-notes",
    description: "Second known folder carrying identical content",
    provider: "delta-market",
    repo: secondFolderRepo,
    path: "packages/release-notes",
    sourceVersion: "3.0.0",
    contentHash: SHARED_HASH,
    scores: [{ label: "rating", value: "4.7/5" }],
    tags: ["automation", "release"],
  };

  return {
    hiddenListing,
    knownFolderOne,
    namesakeDifferent,
    knownFolderTwo,
  };
}

function findGroupByListingUrl(results, listingUrl) {
  const group = results.find((entry) =>
    entry.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.ok(group, `expected merged group containing ${listingUrl}`);
  return group;
}

function makeBatch(entries) {
  return {
    found: entries.map((entry) => ({
      source: entry.source,
      results: [structuredClone(entry)],
      more: false,
    })),
    skipped: [],
  };
}

function replayPartitions(partitions) {
  const tracker = new CrossPageListings();
  let snapshot = null;
  for (const partition of partitions) {
    snapshot = tracker.add(makeBatch(partition));
  }
  assert.ok(snapshot);
  return snapshot;
}

test("late page supplying original address promotes anonymous result consistently across partitions and orders", () => {
  const { hiddenListing, knownFolderOne, namesakeDifferent } = makeFixtures();

  const tracker = new CrossPageListings();
  const beforeOrigin = tracker.add(makeBatch([hiddenListing]));
  const beforeOriginFrozenCopy = structuredClone(beforeOrigin);

  assert.equal(beforeOrigin.results.length, 1);
  assert.equal(beforeOrigin.results[0].origin, null);
  assert.deepEqual(beforeOrigin.results[0].foundOn, ["catalog-alpha"]);
  assert.deepEqual(resolveMergedSkillOrigin(beforeOrigin.results[0]), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog-alpha"],
  });

  const afterOrigin = tracker.add(
    makeBatch([knownFolderOne, namesakeDifferent]),
  );
  const oneShot = combineSearchResults(
    makeBatch([hiddenListing, knownFolderOne, namesakeDifferent]),
  );
  const directMerge = mergeListings([
    hiddenListing,
    knownFolderOne,
    namesakeDifferent,
  ]);

  assert.deepEqual(afterOrigin, oneShot);
  assert.deepEqual(afterOrigin.results, directMerge);

  // Compare across page partitions and source completion orders.
  const partitionRuns = [
    [[hiddenListing], [namesakeDifferent], [knownFolderOne]],
    [[namesakeDifferent], [hiddenListing], [knownFolderOne]],
    [[knownFolderOne], [namesakeDifferent], [hiddenListing]],
    [[hiddenListing, namesakeDifferent], [knownFolderOne]],
    [[knownFolderOne, hiddenListing], [namesakeDifferent]],
    [[knownFolderOne, namesakeDifferent], [hiddenListing]],
    [[hiddenListing, knownFolderOne, namesakeDifferent]],
    [[namesakeDifferent, knownFolderOne, hiddenListing]],
  ];

  for (const partitions of partitionRuns) {
    const replayed = replayPartitions(partitions);
    assert.deepEqual(replayed, oneShot);
    assert.deepEqual(replayed.moreSources, []);
    assert.deepEqual(replayed.skipped, []);
  }

  assert.equal(afterOrigin.results.length, 2);

  const promoted = findGroupByListingUrl(
    afterOrigin.results,
    hiddenListing.listingUrl,
  );
  assert.deepEqual(promoted.foundOn, ["catalog-alpha", "catalog-beta"]);
  assert.deepEqual(promoted.origin, {
    repo: PRIMARY_REPO,
    path: "skills/release-notes",
  });
  assert.deepEqual(resolveMergedSkillOrigin(promoted), {
    status: "resolved",
    repo: PRIMARY_REPO,
    path: "skills/release-notes",
    foundOn: ["catalog-alpha", "catalog-beta"],
  });
  assert.deepEqual(
    promoted.listings.map((item) => item.listingUrl),
    [hiddenListing.listingUrl, knownFolderOne.listingUrl],
  );
  assert.deepEqual(promoted.listings, [hiddenListing, knownFolderOne]);

  const separate = findGroupByListingUrl(
    afterOrigin.results,
    namesakeDifferent.listingUrl,
  );
  assert.notEqual(separate.id, promoted.id);
  assert.deepEqual(separate.foundOn, ["catalog-gamma"]);
  assert.deepEqual(separate.origin, {
    repo: OTHER_REPO,
    path: "tools/release-notes",
  });
  assert.deepEqual(resolveMergedSkillOrigin(separate), {
    status: "resolved",
    repo: OTHER_REPO,
    path: "tools/release-notes",
    foundOn: ["catalog-gamma"],
  });
  assert.deepEqual(separate.listings, [namesakeDifferent]);

  // Earlier snapshot remains unmutated after promotion.
  assert.deepEqual(beforeOrigin, beforeOriginFrozenCopy);
});

test("adding a second known folder with identical content keeps repo/path identities distinct and leaves anonymous result unresolved", () => {
  const { hiddenListing, knownFolderOne, namesakeDifferent, knownFolderTwo } =
    makeFixtures();

  const tracker = new CrossPageListings();
  tracker.add(makeBatch([hiddenListing]));
  const promotedSnapshot = tracker.add(
    makeBatch([knownFolderOne, namesakeDifferent]),
  );
  const promotedFrozenCopy = structuredClone(promotedSnapshot);

  assert.equal(promotedSnapshot.results.length, 2);

  const ambiguousSnapshot = tracker.add(makeBatch([knownFolderTwo]));
  const oneShotAll = combineSearchResults(
    makeBatch([
      hiddenListing,
      knownFolderOne,
      namesakeDifferent,
      knownFolderTwo,
    ]),
  );

  assert.deepEqual(ambiguousSnapshot, oneShotAll);
  assert.deepEqual(
    ambiguousSnapshot.results,
    mergeListings([
      hiddenListing,
      knownFolderOne,
      namesakeDifferent,
      knownFolderTwo,
    ]),
  );

  const partitionRuns = [
    [[hiddenListing], [knownFolderOne], [namesakeDifferent], [knownFolderTwo]],
    [[knownFolderOne], [knownFolderTwo], [hiddenListing], [namesakeDifferent]],
    [[knownFolderTwo], [namesakeDifferent], [knownFolderOne], [hiddenListing]],
    [
      [hiddenListing, knownFolderTwo],
      [knownFolderOne, namesakeDifferent],
    ],
    [[knownFolderOne, knownFolderTwo, namesakeDifferent], [hiddenListing]],
    [[knownFolderTwo, hiddenListing, knownFolderOne, namesakeDifferent]],
  ];

  for (const partitions of partitionRuns) {
    assert.deepEqual(replayPartitions(partitions), oneShotAll);
  }

  assert.equal(ambiguousSnapshot.results.length, 4);

  const anonGroup = findGroupByListingUrl(
    ambiguousSnapshot.results,
    hiddenListing.listingUrl,
  );
  const folderOneGroup = findGroupByListingUrl(
    ambiguousSnapshot.results,
    knownFolderOne.listingUrl,
  );
  const folderTwoGroup = findGroupByListingUrl(
    ambiguousSnapshot.results,
    knownFolderTwo.listingUrl,
  );
  const namesakeGroup = findGroupByListingUrl(
    ambiguousSnapshot.results,
    namesakeDifferent.listingUrl,
  );

  const ids = new Set([
    anonGroup.id,
    folderOneGroup.id,
    folderTwoGroup.id,
    namesakeGroup.id,
  ]);
  assert.equal(ids.size, 4);

  assert.equal(anonGroup.origin, null);
  assert.deepEqual(anonGroup.foundOn, ["catalog-alpha"]);
  assert.deepEqual(resolveMergedSkillOrigin(anonGroup), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog-alpha"],
  });
  assert.deepEqual(anonGroup.listings, [hiddenListing]);

  assert.deepEqual(folderOneGroup.origin, {
    repo: PRIMARY_REPO,
    path: "skills/release-notes",
  });
  assert.deepEqual(folderOneGroup.foundOn, ["catalog-beta"]);
  assert.deepEqual(resolveMergedSkillOrigin(folderOneGroup), {
    status: "resolved",
    repo: PRIMARY_REPO,
    path: "skills/release-notes",
    foundOn: ["catalog-beta"],
  });
  assert.deepEqual(folderOneGroup.listings, [knownFolderOne]);

  assert.deepEqual(folderTwoGroup.origin, {
    repo: PRIMARY_REPO,
    path: "packages/release-notes",
  });
  assert.deepEqual(folderTwoGroup.foundOn, ["catalog-delta"]);
  assert.deepEqual(resolveMergedSkillOrigin(folderTwoGroup), {
    status: "resolved",
    repo: PRIMARY_REPO,
    path: "packages/release-notes",
    foundOn: ["catalog-delta"],
  });
  assert.deepEqual(folderTwoGroup.listings, [knownFolderTwo]);

  assert.deepEqual(namesakeGroup.origin, {
    repo: OTHER_REPO,
    path: "tools/release-notes",
  });
  assert.deepEqual(namesakeGroup.foundOn, ["catalog-gamma"]);
  assert.deepEqual(resolveMergedSkillOrigin(namesakeGroup), {
    status: "resolved",
    repo: OTHER_REPO,
    path: "tools/release-notes",
    foundOn: ["catalog-gamma"],
  });
  assert.deepEqual(namesakeGroup.listings, [namesakeDifferent]);

  // Earlier promoted snapshot remains unmutated.
  assert.deepEqual(promotedSnapshot, promotedFrozenCopy);
});

test("continueSourcePages replay matches across completion orders with mixed repository casing", async () => {
  const { hiddenListing, knownFolderOne, namesakeDifferent, knownFolderTwo } =
    makeFixtures(PRIMARY_REPO_MIXED);

  const pagesBySource = {
    "catalog-alpha": [
      { results: [hiddenListing], more: true },
      { results: [], more: false },
    ],
    "catalog-beta": [
      { results: [], more: true },
      { results: [knownFolderOne], more: false },
    ],
    "catalog-gamma": [
      { results: [namesakeDifferent], more: true },
      { results: [], more: false },
    ],
    "catalog-delta": [
      { results: [], more: true },
      { results: [], more: true },
      { results: [knownFolderTwo], more: false },
    ],
  };

  async function runOrder(sourceOrder) {
    const sources = sourceOrder.map((source) => ({
      source,
      async search(input) {
        const page = pagesBySource[source][input.page - 1];
        assert.ok(page, `unexpected ${source} page ${input.page}`);
        return {
          ok: true,
          results: page.results.map((item) => structuredClone(item)),
          more: page.more,
          dropped: 0,
        };
      },
    }));

    const input = { text: "release-notes", page: 1 };
    const initial = await searchAllSources(sources, input, {
      timeLimitMs: 100,
    });
    let state = {
      ...initial,
      progress: initial.found.map((entry) => ({ page: 1, ...entry })),
    };
    const tracker = new CrossPageListings();
    const snapshots = [tracker.add(state)];

    while (state.progress.some((entry) => entry.more)) {
      state = await continueSourcePages(sources, input, state, {
        timeLimitMs: 100,
      });
      snapshots.push(tracker.add(state));
    }

    return snapshots;
  }

  const forward = await runOrder([
    "catalog-alpha",
    "catalog-beta",
    "catalog-gamma",
    "catalog-delta",
  ]);
  const reverse = await runOrder([
    "catalog-delta",
    "catalog-gamma",
    "catalog-beta",
    "catalog-alpha",
  ]);

  assert.equal(forward.length, 3);
  assert.equal(reverse.length, 3);
  assert.deepEqual(forward, reverse);

  // Page 2 has only one known folder -> anonymous result is promoted.
  assert.equal(forward[1].results.length, 2);
  const promoted = findGroupByListingUrl(
    forward[1].results,
    hiddenListing.listingUrl,
  );
  assert.deepEqual(promoted.foundOn, ["catalog-alpha", "catalog-beta"]);
  assert.deepEqual(promoted.origin, {
    repo: PRIMARY_REPO,
    path: "skills/release-notes",
  });

  // Page 3 introduces the second known folder with mixed casing -> canonicalized
  // repo, distinct path identities, anonymous result returns to unresolved.
  assert.equal(forward[2].results.length, 4);
  assert.deepEqual(forward[2].moreSources, []);
  assert.deepEqual(forward[2].skipped, []);

  const folderTwoGroup = findGroupByListingUrl(
    forward[2].results,
    knownFolderTwo.listingUrl,
  );
  assert.deepEqual(folderTwoGroup.origin, {
    repo: PRIMARY_REPO,
    path: "packages/release-notes",
  });
  assert.deepEqual(resolveMergedSkillOrigin(folderTwoGroup), {
    status: "resolved",
    repo: PRIMARY_REPO,
    path: "packages/release-notes",
    foundOn: ["catalog-delta"],
  });
  assert.deepEqual(folderTwoGroup.listings, [knownFolderTwo]);

  const anonGroup = findGroupByListingUrl(
    forward[2].results,
    hiddenListing.listingUrl,
  );
  assert.equal(anonGroup.origin, null);
  assert.deepEqual(anonGroup.foundOn, ["catalog-alpha"]);
});
