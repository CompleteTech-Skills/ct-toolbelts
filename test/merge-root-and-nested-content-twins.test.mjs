import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO = "github.com/example-org/twin-skills";
const REPO_MIXED = "github.com/Example-Org/Twin-Skills";
const ROOT_PATH = ".";
const NESTED_PATH = "skills/twin-skill";
const SHARED_NAME = "twin-skill";
const SHARED_HASH = "sha256:synthetic-root-nested-twin-content-001";

function baseListings() {
  const rootListing = {
    source: "site-alpha",
    name: SHARED_NAME,
    listingUrl: "https://site-alpha.example/skills/twin-skill-root",
    repo: REPO,
    path: ROOT_PATH,
    contentHash: SHARED_HASH,
    scores: [{ label: "relevance", value: 91 }],
    tags: ["root", "twin"],
  };

  const nestedListing = {
    source: "site-beta",
    name: SHARED_NAME,
    listingUrl: "https://site-beta.example/skills/twin-skill-nested",
    repo: REPO_MIXED,
    path: NESTED_PATH,
    contentHash: SHARED_HASH,
    scores: [{ label: "relevance", value: 87 }],
    tags: ["nested", "twin"],
  };

  const hiddenListing = {
    source: "site-gamma",
    name: SHARED_NAME,
    listingUrl: "https://site-gamma.example/catalog/twin-skill",
    contentHash: SHARED_HASH,
    scores: [{ label: "relevance", value: 95 }],
    tags: ["catalog", "hidden-repo"],
  };

  return { rootListing, nestedListing, hiddenListing };
}

function withDefiniteOrigin(listing, repo, path) {
  return {
    ...structuredClone(listing),
    repo,
    path,
  };
}

function page(source, results, more = false) {
  return { source, results, more };
}

function batch(found = [], skipped = []) {
  return { found, skipped };
}

function findGroupByUrl(groups, listingUrl) {
  const matches = groups.filter((group) =>
    group.listings.some((entry) => entry.listingUrl === listingUrl),
  );
  assert.equal(matches.length, 1, `expected one group for ${listingUrl}`);
  return matches[0];
}

function assertAccountedOnce(groups, expectedListings) {
  const seenUrls = groups.flatMap((group) =>
    group.listings.map((entry) => entry.listingUrl),
  );
  const expectedUrls = expectedListings.map((entry) => entry.listingUrl);
  assert.equal(seenUrls.length, expectedUrls.length);
  assert.deepEqual([...seenUrls].sort(), [...expectedUrls].sort());
}

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const current = items[index];
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      result.push([current, ...tail]);
    }
  }
  return result;
}

function assertAllOrdersMatch(items, expected) {
  for (const ordered of permutations(items)) {
    assert.deepEqual(mergeListings(ordered), expected);
  }
}

test("cross-page arrival of nested twin matches complete batch and keeps hidden evidence unassigned", () => {
  const { rootListing, nestedListing, hiddenListing } = baseListings();
  const frozenBefore = structuredClone([
    rootListing,
    nestedListing,
    hiddenListing,
  ]);

  const tracker = new CrossPageListings();

  // First batch: only the root folder and the repo-less content listing are visible.
  const firstSnapshot = tracker.add(
    batch([
      page("site-alpha", [rootListing], false),
      page("site-gamma", [hiddenListing], true),
    ]),
  );
  const firstBatchExpected = combineSearchResults(
    batch([
      page("site-alpha", [rootListing], false),
      page("site-gamma", [hiddenListing], true),
    ]),
  );
  assert.deepEqual(firstSnapshot, firstBatchExpected);
  assert.equal(firstSnapshot.results.length, 1);
  assertAccountedOnce(firstSnapshot.results, [rootListing, hiddenListing]);
  assert.deepEqual(firstSnapshot.results[0].foundOn, [
    "site-alpha",
    "site-gamma",
  ]);
  assert.deepEqual(firstSnapshot.results[0].origin, {
    repo: REPO,
    path: ROOT_PATH,
  });

  // Second batch: the nested folder with identical name and content arrives later.
  const ambiguousSnapshot = tracker.add(
    batch([page("site-beta", [nestedListing], false)]),
  );
  const completeBatch = combineSearchResults(
    batch([
      page("site-alpha", [rootListing], false),
      page("site-beta", [nestedListing], false),
      page("site-gamma", [hiddenListing], true),
    ]),
  );
  assert.deepEqual(ambiguousSnapshot, completeBatch);
  assert.deepEqual(
    ambiguousSnapshot.results,
    mergeListings([rootListing, nestedListing, hiddenListing]),
  );
  assert.deepEqual(ambiguousSnapshot.moreSources, ["site-gamma"]);
  assert.deepEqual(ambiguousSnapshot.skipped, []);

  assert.equal(ambiguousSnapshot.results.length, 3);
  assertAccountedOnce(ambiguousSnapshot.results, [
    rootListing,
    nestedListing,
    hiddenListing,
  ]);

  const rootGroup = findGroupByUrl(
    ambiguousSnapshot.results,
    rootListing.listingUrl,
  );
  const nestedGroup = findGroupByUrl(
    ambiguousSnapshot.results,
    nestedListing.listingUrl,
  );
  const hiddenGroup = findGroupByUrl(
    ambiguousSnapshot.results,
    hiddenListing.listingUrl,
  );

  assert.equal(new Set([rootGroup.id, nestedGroup.id, hiddenGroup.id]).size, 3);

  assert.deepEqual(rootGroup.origin, { repo: REPO, path: ROOT_PATH });
  assert.deepEqual(rootGroup.foundOn, ["site-alpha"]);
  assert.deepEqual(resolveMergedSkillOrigin(rootGroup), {
    status: "resolved",
    repo: REPO,
    path: ROOT_PATH,
    foundOn: ["site-alpha"],
  });

  assert.deepEqual(nestedGroup.origin, { repo: REPO, path: NESTED_PATH });
  assert.deepEqual(nestedGroup.foundOn, ["site-beta"]);
  assert.deepEqual(resolveMergedSkillOrigin(nestedGroup), {
    status: "resolved",
    repo: REPO,
    path: NESTED_PATH,
    foundOn: ["site-beta"],
  });

  assert.equal(hiddenGroup.origin, null);
  assert.deepEqual(hiddenGroup.foundOn, ["site-gamma"]);
  assert.deepEqual(resolveMergedSkillOrigin(hiddenGroup), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["site-gamma"],
  });

  assertAllOrdersMatch(
    [rootListing, nestedListing, hiddenListing],
    ambiguousSnapshot.results,
  );

  // Earlier snapshot and inputs are not mutated by the later page arrival.
  assert.deepEqual(firstSnapshot, firstBatchExpected);
  assert.deepEqual([rootListing, nestedListing, hiddenListing], frozenBefore);
});

test("cross-page arrival of root twin after nested twin matches complete batch", () => {
  const { rootListing, nestedListing, hiddenListing } = baseListings();

  const tracker = new CrossPageListings();

  // Start with the nested folder and the repo-less listing.
  const firstSnapshot = tracker.add(
    batch([
      page("site-beta", [nestedListing], false),
      page("site-gamma", [hiddenListing], true),
    ]),
  );
  assert.equal(firstSnapshot.results.length, 1);
  assert.deepEqual(firstSnapshot.results[0].foundOn, [
    "site-beta",
    "site-gamma",
  ]);
  assert.deepEqual(firstSnapshot.results[0].origin, {
    repo: REPO,
    path: NESTED_PATH,
  });

  // Root folder arrives later with identical name and content hash.
  const ambiguousSnapshot = tracker.add(
    batch([page("site-alpha", [rootListing], false)]),
  );
  const completeBatch = combineSearchResults(
    batch([
      page("site-alpha", [rootListing], false),
      page("site-beta", [nestedListing], false),
      page("site-gamma", [hiddenListing], true),
    ]),
  );

  assert.deepEqual(ambiguousSnapshot, completeBatch);
  assert.equal(ambiguousSnapshot.results.length, 3);
  assertAccountedOnce(ambiguousSnapshot.results, [
    rootListing,
    nestedListing,
    hiddenListing,
  ]);
  assert.equal(
    findGroupByUrl(ambiguousSnapshot.results, hiddenListing.listingUrl).origin,
    null,
  );
  assert.deepEqual(
    resolveMergedSkillOrigin(
      findGroupByUrl(ambiguousSnapshot.results, rootListing.listingUrl),
    ),
    {
      status: "resolved",
      repo: REPO,
      path: ROOT_PATH,
      foundOn: ["site-alpha"],
    },
  );
  assert.deepEqual(
    resolveMergedSkillOrigin(
      findGroupByUrl(ambiguousSnapshot.results, nestedListing.listingUrl),
    ),
    {
      status: "resolved",
      repo: REPO,
      path: NESTED_PATH,
      foundOn: ["site-beta"],
    },
  );
});

test("providing a definite root or nested path for the hidden row attributes it only to that origin", () => {
  for (const scenario of [
    {
      label: "root",
      targetRepo: REPO_MIXED,
      targetPath: ROOT_PATH,
      expectedRootFoundOn: ["site-alpha", "site-gamma"],
      expectedNestedFoundOn: ["site-beta"],
    },
    {
      label: "nested",
      targetRepo: REPO_MIXED,
      targetPath: NESTED_PATH,
      expectedRootFoundOn: ["site-alpha"],
      expectedNestedFoundOn: ["site-beta", "site-gamma"],
    },
  ]) {
    const { rootListing, nestedListing, hiddenListing } = baseListings();
    const resolvedHidden = withDefiniteOrigin(
      hiddenListing,
      scenario.targetRepo,
      scenario.targetPath,
    );

    const tracker = new CrossPageListings();
    tracker.add(
      batch([
        page("site-alpha", [rootListing], false),
        page("site-gamma", [hiddenListing], true),
      ]),
    );
    const ambiguous = tracker.add(
      batch([page("site-beta", [nestedListing], false)]),
    );
    assert.equal(ambiguous.results.length, 3);

    const resolvedSnapshot = tracker.add(
      batch([page("site-gamma", [resolvedHidden], false)]),
    );
    const completeResolvedBatch = combineSearchResults(
      batch([
        page("site-alpha", [rootListing], false),
        page("site-beta", [nestedListing], false),
        page("site-gamma", [resolvedHidden], false),
      ]),
    );

    assert.deepEqual(resolvedSnapshot, completeResolvedBatch);
    assert.deepEqual(resolvedSnapshot.moreSources, []);
    assert.deepEqual(resolvedSnapshot.skipped, []);
    assert.equal(resolvedSnapshot.results.length, 2);
    assertAccountedOnce(resolvedSnapshot.results, [
      rootListing,
      nestedListing,
      resolvedHidden,
    ]);

    const rootGroup = findGroupByUrl(
      resolvedSnapshot.results,
      rootListing.listingUrl,
    );
    const nestedGroup = findGroupByUrl(
      resolvedSnapshot.results,
      nestedListing.listingUrl,
    );
    assert.notEqual(rootGroup.id, nestedGroup.id);

    assert.deepEqual(rootGroup.foundOn, scenario.expectedRootFoundOn);
    assert.deepEqual(rootGroup.origin, { repo: REPO, path: ROOT_PATH });
    assert.deepEqual(resolveMergedSkillOrigin(rootGroup), {
      status: "resolved",
      repo: REPO,
      path: ROOT_PATH,
      foundOn: scenario.expectedRootFoundOn,
    });

    assert.deepEqual(nestedGroup.foundOn, scenario.expectedNestedFoundOn);
    assert.deepEqual(nestedGroup.origin, { repo: REPO, path: NESTED_PATH });
    assert.deepEqual(resolveMergedSkillOrigin(nestedGroup), {
      status: "resolved",
      repo: REPO,
      path: NESTED_PATH,
      foundOn: scenario.expectedNestedFoundOn,
    });

    const attributedGroup = findGroupByUrl(
      resolvedSnapshot.results,
      resolvedHidden.listingUrl,
    );
    const expectedGroup = scenario.label === "root" ? rootGroup : nestedGroup;
    assert.equal(attributedGroup.id, expectedGroup.id);
    assert.deepEqual(
      attributedGroup.listings.map((entry) => entry.source),
      scenario.label === "root"
        ? ["site-alpha", "site-gamma"]
        : ["site-beta", "site-gamma"],
    );

    assertAllOrdersMatch(
      [rootListing, nestedListing, resolvedHidden],
      resolvedSnapshot.results,
    );
  }
});

test("multiple repo-less listings stay separate under ambiguity and only the clarified row attaches", () => {
  const { rootListing, nestedListing, hiddenListing } = baseListings();
  const extraHidden = {
    source: "site-gamma",
    name: SHARED_NAME,
    listingUrl: "https://site-gamma.example/catalog/twin-skill-mirror",
    contentHash: SHARED_HASH,
    scores: [{ label: "relevance", value: 89 }],
    tags: ["catalog", "mirror"],
  };

  const tracker = new CrossPageListings();

  // Ambiguous state with two repo-less rows sharing the same content hash.
  const ambiguous = tracker.add(
    batch([
      page("site-alpha", [rootListing], false),
      page("site-gamma", [hiddenListing, extraHidden], true),
      page("site-beta", [nestedListing], false),
    ]),
  );
  assert.equal(ambiguous.results.length, 4);
  assertAccountedOnce(ambiguous.results, [
    rootListing,
    nestedListing,
    hiddenListing,
    extraHidden,
  ]);
  assert.equal(
    findGroupByUrl(ambiguous.results, hiddenListing.listingUrl).origin,
    null,
  );
  assert.equal(
    findGroupByUrl(ambiguous.results, extraHidden.listingUrl).origin,
    null,
  );

  // Clarifying only one repo-less row attaches just that row to nested.
  const clarifiedHidden = withDefiniteOrigin(
    hiddenListing,
    REPO_MIXED,
    NESTED_PATH,
  );
  const partial = tracker.add(
    batch([page("site-gamma", [clarifiedHidden, extraHidden], false)]),
  );
  const completePartial = combineSearchResults(
    batch([
      page("site-alpha", [rootListing], false),
      page("site-beta", [nestedListing], false),
      page("site-gamma", [clarifiedHidden, extraHidden], false),
    ]),
  );

  assert.deepEqual(partial, completePartial);
  assert.equal(partial.results.length, 3);
  assertAccountedOnce(partial.results, [
    rootListing,
    nestedListing,
    clarifiedHidden,
    extraHidden,
  ]);

  const rootGroup = findGroupByUrl(partial.results, rootListing.listingUrl);
  const nestedGroup = findGroupByUrl(partial.results, nestedListing.listingUrl);
  const remainingHidden = findGroupByUrl(
    partial.results,
    extraHidden.listingUrl,
  );

  assert.deepEqual(rootGroup.foundOn, ["site-alpha"]);
  assert.deepEqual(nestedGroup.foundOn, ["site-beta", "site-gamma"]);
  assert.deepEqual(remainingHidden.foundOn, ["site-gamma"]);
  assert.equal(remainingHidden.origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(remainingHidden), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["site-gamma"],
  });
});
