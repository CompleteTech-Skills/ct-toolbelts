import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const SKILL_NAME = "release-check";
const REPO = "github.com/example-org/tool-skills";
const REPO_MIXED_CASE = "github.com/Example-Org/Tool-Skills";
const ORIGINAL_PATH = "skills/release-check";
const REUSED_PATH = "skills/other-check";
const OLD_URL = "https://site-a.example/old/release-check";
const NEW_URL = "https://site-a.example/v2/release-check";
const OTHER_SITE_URL = "https://site-b.example/skills/release-check";
const THIRD_SITE_REPO = "github.com/other-org/tool-skills";

function makeListing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: SKILL_NAME,
    listingUrl,
    repo: REPO,
    path: ORIGINAL_PATH,
    scores: [],
    ...overrides,
  };
}

function fixtureSet() {
  const oldCached = makeListing("site-a", OLD_URL, {
    description: "cached listing before URL change",
    sourceVersion: "1.0.0",
    scores: [{ label: "stars", value: 120 }],
    tags: ["cached"],
  });
  const newListing = makeListing("site-a", NEW_URL, {
    repo: REPO_MIXED_CASE,
    description: "new listing after URL change",
    sourceVersion: "1.1.0",
    scores: [{ label: "stars", value: 135 }],
    tags: ["current"],
  });
  const otherSite = makeListing("site-b", OTHER_SITE_URL, {
    description: "matching entry from another site",
    sourceVersion: "1.1.0",
    scores: [{ label: "rank", value: 4, max: 10 }],
    tags: ["mirror"],
  });
  const reusedOldUrl = makeListing("site-a", OLD_URL, {
    path: REUSED_PATH,
    description: "different explicit folder reusing the former listing URL",
    sourceVersion: "2.0.0",
    scores: [{ label: "stars", value: 18 }],
    tags: ["reused-url"],
  });
  return { oldCached, newListing, otherSite, reusedOldUrl };
}

function permutations(items) {
  if (items.length <= 1) return [[...items]];
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      out.push([items[i], ...tail]);
    }
  }
  return out;
}

const batch = (found = [], skipped = []) => ({ found, skipped });
const page = (source, results, more = false) => ({ source, results, more });

test("fixture listings are valid offline connector records", () => {
  const { oldCached, newListing, otherSite, reusedOldUrl } = fixtureSet();
  for (const item of [oldCached, otherSite, reusedOldUrl]) {
    const checked = checkListing(item);
    assert.ok(checked, `expected valid listing for ${item.listingUrl}`);
    assert.equal(checked.repo, item.repo);
    assert.equal(checked.path, item.path);
    assert.equal(checked.listingUrl, item.listingUrl);
  }
  // Connector validation rejects mixed-case repo strings; preserve that boundary
  // while verifying the merger still normalizes mixed-case repo inputs below.
  const checkedMixed = checkListing(newListing);
  assert.ok(checkedMixed);
  assert.equal(checkedMixed.repo, undefined);
});

test("merges old cached listing, changed listing URL, and another site into one result", () => {
  const { oldCached, newListing, otherSite } = fixtureSet();
  const merged = mergeListings([oldCached, newListing, otherSite]);

  assert.equal(merged.length, 1);
  const [only] = merged;
  assert.equal(only.name, SKILL_NAME);
  assert.deepEqual(only.foundOn, ["site-a", "site-b"]);
  assert.deepEqual(only.origin, { repo: REPO, path: ORIGINAL_PATH });
  assert.deepEqual(resolveMergedSkillOrigin(only), {
    status: "resolved",
    repo: REPO,
    path: ORIGINAL_PATH,
    foundOn: ["site-a", "site-b"],
  });

  assert.equal(only.listings.length, 3);
  assert.deepEqual(
    only.listings.map((item) => item.listingUrl).sort(),
    [OLD_URL, NEW_URL, OTHER_SITE_URL].sort(),
  );
  assert.deepEqual(
    only.listings.find((item) => item.listingUrl === OLD_URL),
    oldCached,
  );
  assert.deepEqual(
    only.listings.find((item) => item.listingUrl === NEW_URL),
    newListing,
  );
  assert.deepEqual(
    only.listings.find((item) => item.listingUrl === OTHER_SITE_URL),
    otherSite,
  );
});

test("reusing the former listing URL for a different folder keeps both origins separate", () => {
  const { newListing, otherSite, reusedOldUrl } = fixtureSet();
  const merged = mergeListings([newListing, otherSite, reusedOldUrl]);

  assert.equal(merged.length, 2);
  const original = merged.find((item) => item.origin?.path === ORIGINAL_PATH);
  const reused = merged.find((item) => item.origin?.path === REUSED_PATH);
  assert.ok(original);
  assert.ok(reused);
  assert.notEqual(original.id, reused.id);

  assert.equal(original.name, SKILL_NAME);
  assert.equal(reused.name, SKILL_NAME);
  assert.deepEqual(original.foundOn, ["site-a", "site-b"]);
  assert.deepEqual(reused.foundOn, ["site-a"]);
  assert.deepEqual(resolveMergedSkillOrigin(original), {
    status: "resolved",
    repo: REPO,
    path: ORIGINAL_PATH,
    foundOn: ["site-a", "site-b"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(reused), {
    status: "resolved",
    repo: REPO,
    path: REUSED_PATH,
    foundOn: ["site-a"],
  });
  assert.deepEqual(
    original.listings.map((item) => item.listingUrl).sort(),
    [NEW_URL, OTHER_SITE_URL].sort(),
  );
  assert.deepEqual(reused.listings, [reusedOldUrl]);
});

test("reusing the former listing URL from another site and repository stays separate", () => {
  const { oldCached, newListing, otherSite } = fixtureSet();
  const foreignReuse = makeListing("site-c", OLD_URL, {
    repo: THIRD_SITE_REPO,
    path: ORIGINAL_PATH,
    description: "same name and reused URL pointing to a different repository",
  });

  const merged = mergeListings([
    oldCached,
    newListing,
    otherSite,
    foreignReuse,
  ]);
  assert.equal(merged.length, 2);

  const primary = merged.find((item) => item.origin?.repo === REPO);
  const foreign = merged.find((item) => item.origin?.repo === THIRD_SITE_REPO);
  assert.ok(primary);
  assert.ok(foreign);
  assert.deepEqual(primary.foundOn, ["site-a", "site-b"]);
  assert.equal(primary.listings.length, 3);
  assert.deepEqual(foreign.foundOn, ["site-c"]);
  assert.deepEqual(foreign.listings, [foreignReuse]);
  assert.deepEqual(resolveMergedSkillOrigin(foreign), {
    status: "resolved",
    repo: THIRD_SITE_REPO,
    path: ORIGINAL_PATH,
    foundOn: ["site-c"],
  });
});

test("shuffled inputs produce identical merged results, ids, and source attribution", () => {
  const { oldCached, newListing, otherSite, reusedOldUrl } = fixtureSet();
  const all = [oldCached, newListing, otherSite, reusedOldUrl];
  const expectedMerged = mergeListings(all);
  const expectedCombined = combineSearchResults(
    batch([
      page("site-a", [oldCached, newListing, reusedOldUrl]),
      page("site-b", [otherSite]),
    ]),
  );

  assert.equal(expectedMerged.length, 2);
  const original = expectedMerged.find(
    (item) => item.origin?.path === ORIGINAL_PATH,
  );
  const reused = expectedMerged.find(
    (item) => item.origin?.path === REUSED_PATH,
  );
  assert.ok(original);
  assert.ok(reused);
  assert.deepEqual(original.foundOn, ["site-a", "site-b"]);
  assert.equal(original.listings.length, 3);
  assert.deepEqual(reused.foundOn, ["site-a"]);
  assert.deepEqual(reused.listings, [reusedOldUrl]);

  const orders = permutations(all);
  assert.equal(orders.length, 24);
  for (const order of orders) {
    assert.deepEqual(mergeListings(order), expectedMerged);
    const bySource = [
      page(
        "site-a",
        order.filter((item) => item.source === "site-a"),
      ),
      page(
        "site-b",
        order.filter((item) => item.source === "site-b"),
      ),
    ];
    assert.deepEqual(combineSearchResults(batch(bySource)), expectedCombined);
    assert.deepEqual(
      combineSearchResults(batch([...bySource].reverse())),
      expectedCombined,
    );
  }
});

test("tracks URL change and reused-URL separation across page boundaries in CrossPageListings", () => {
  const { oldCached, newListing, otherSite, reusedOldUrl } = fixtureSet();
  const query = new CrossPageListings();

  // Page 1: cached old listing from site-a plus matching entry from site-b.
  const first = query.add(
    batch([page("site-a", [oldCached], true), page("site-b", [otherSite])]),
  );
  assert.equal(first.results.length, 1);
  assert.deepEqual(first.results[0].foundOn, ["site-a", "site-b"]);
  assert.deepEqual(first.results[0].origin, {
    repo: REPO,
    path: ORIGINAL_PATH,
  });
  assert.deepEqual(first.moreSources, ["site-a"]);

  // Page 2: site-a returns both the old cached listing and the new URL.
  const second = query.add(
    batch([page("site-a", [oldCached, newListing], true)]),
  );
  assert.equal(second.results.length, 1);
  assert.deepEqual(second.results[0].foundOn, ["site-a", "site-b"]);
  assert.equal(second.results[0].listings.length, 3);
  assert.deepEqual(resolveMergedSkillOrigin(second.results[0]), {
    status: "resolved",
    repo: REPO,
    path: ORIGINAL_PATH,
    foundOn: ["site-a", "site-b"],
  });

  // Page 3: site-a moves to the new URL and reuses the former URL for a different folder.
  const third = query.add(
    batch([page("site-a", [newListing, reusedOldUrl], false)]),
  );
  assert.deepEqual(third.moreSources, []);
  assert.equal(third.results.length, 2);
  const originalAfter = third.results.find(
    (item) => item.origin?.path === ORIGINAL_PATH,
  );
  const reusedAfter = third.results.find(
    (item) => item.origin?.path === REUSED_PATH,
  );
  assert.ok(originalAfter);
  assert.ok(reusedAfter);
  assert.deepEqual(originalAfter.foundOn, ["site-a", "site-b"]);
  assert.deepEqual(
    originalAfter.listings.map((item) => item.listingUrl).sort(),
    [NEW_URL, OTHER_SITE_URL].sort(),
  );
  assert.deepEqual(reusedAfter.foundOn, ["site-a"]);
  assert.deepEqual(reusedAfter.listings, [reusedOldUrl]);

  // Page 4: even if site-a drops the original folder completely, site-b keeps it anchored
  // and source attribution follows each explicit origin without URL-based merging.
  const fourth = query.add(batch([page("site-a", [reusedOldUrl], false)]));
  assert.equal(fourth.results.length, 2);
  const anchored = fourth.results.find(
    (item) => item.origin?.path === ORIGINAL_PATH,
  );
  const moved = fourth.results.find(
    (item) => item.origin?.path === REUSED_PATH,
  );
  assert.ok(anchored);
  assert.ok(moved);
  assert.deepEqual(anchored.foundOn, ["site-b"]);
  assert.deepEqual(anchored.listings, [otherSite]);
  assert.deepEqual(moved.foundOn, ["site-a"]);
  assert.deepEqual(moved.listings, [reusedOldUrl]);
});

test("CrossPageListings is order-independent and isolated across queries", () => {
  const { oldCached, newListing, otherSite, reusedOldUrl } = fixtureSet();
  const batchesForward = [
    batch([page("site-a", [oldCached, newListing, reusedOldUrl], false)]),
    batch([page("site-b", [otherSite], false)]),
  ];
  const batchesReverse = [...batchesForward].reverse();

  const forward = new CrossPageListings();
  const reverse = new CrossPageListings();
  for (const item of batchesForward) forward.add(item);
  for (const item of batchesReverse) reverse.add(item);
  assert.deepEqual(forward.snapshot(), reverse.snapshot());
  assert.equal(forward.snapshot().results.length, 2);

  const separate = new CrossPageListings();
  const separateListing = makeListing("site-c", OLD_URL, {
    path: REUSED_PATH,
    description: "isolated query listing reusing the former URL",
  });
  separate.add(batch([page("site-c", [separateListing], false)]));
  assert.equal(separate.snapshot().results.length, 1);
  assert.deepEqual(separate.snapshot().results[0].foundOn, ["site-c"]);
  assert.equal(forward.snapshot().results.length, 2);
});
