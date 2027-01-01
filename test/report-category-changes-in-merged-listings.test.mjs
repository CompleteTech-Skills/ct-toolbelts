import assert from "node:assert/strict";
import test from "node:test";
import { compareMergedListingMetadata } from "../packages/core/src/merge-listing-metadata-refresh.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO = "github.com/example-org/shared-skills";
const TARGET_PATH = "skills/site-check";
const OTHER_PATH = "skills/site-check-alt";

function makeListing(source, overrides = {}) {
  return {
    source,
    name: "site-check",
    listingUrl: `https://${source}.example.test/skills/site-check`,
    repo: REPO,
    path: TARGET_PATH,
    description: "Check a site before release",
    provider: "Example Org",
    tags: ["web", "audit"],
    categories: ["testing-and-quality"],
    scores: [{ label: "stars", value: 12, max: 100 }],
    ...overrides,
  };
}

function makeThreeSourceRows(overrides = {}) {
  return [
    makeListing("alpha", overrides.alpha),
    makeListing("beta", overrides.beta),
    makeListing("gamma", overrides.gamma),
  ];
}

function makeOtherFolderControl(overrides = {}) {
  return makeListing("alpha", {
    listingUrl: "https://alpha.example.test/skills/site-check-alt",
    path: OTHER_PATH,
    categories: ["documentation"],
    ...overrides,
  });
}

function findByPath(merged, path) {
  return merged.find(
    (item) => item.origin?.repo === REPO && item.origin?.path === path,
  );
}

test("reports category addition, removal, and replacement without tag changes", () => {
  const control = makeOtherFolderControl();
  const baseRows = [...makeThreeSourceRows(), control];
  const base = mergeListings(baseRows);

  assert.equal(base.length, 2);
  const targetBase = findByPath(base, TARGET_PATH);
  const controlBase = findByPath(base, OTHER_PATH);
  assert.ok(targetBase);
  assert.ok(controlBase);
  assert.notEqual(targetBase.id, controlBase.id);
  assert.deepEqual(targetBase.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(controlBase.foundOn, ["alpha"]);

  // Addition on alpha.
  const added = mergeListings([
    ...makeThreeSourceRows({
      alpha: { categories: ["testing-and-quality", "security"] },
    }),
    control,
  ]);
  const addRefreshes = compareMergedListingMetadata(base, added);
  assert.equal(addRefreshes.length, 1);
  assert.equal(addRefreshes[0].id, targetBase.id);
  assert.deepEqual(addRefreshes[0].changedFields, ["categories"]);
  assert.deepEqual(addRefreshes[0].after.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(findByPath(added, OTHER_PATH), controlBase);

  // Removal on alpha (back to base).
  const removeRefreshes = compareMergedListingMetadata(added, base);
  assert.equal(removeRefreshes.length, 1);
  assert.equal(removeRefreshes[0].id, targetBase.id);
  assert.deepEqual(removeRefreshes[0].changedFields, ["categories"]);

  // Replacement on beta (same count, same tags).
  const replaced = mergeListings([
    ...makeThreeSourceRows({
      beta: { categories: ["code-review"] },
    }),
    control,
  ]);
  const replaceRefreshes = compareMergedListingMetadata(base, replaced);
  assert.equal(replaceRefreshes.length, 1);
  assert.equal(replaceRefreshes[0].id, targetBase.id);
  assert.deepEqual(replaceRefreshes[0].changedFields, ["categories"]);
  assert.deepEqual(replaceRefreshes[0].after.foundOn, [
    "alpha",
    "beta",
    "gamma",
  ]);
  assert.deepEqual(
    replaceRefreshes[0].after.listings.find((item) => item.source === "beta")
      .categories,
    ["code-review"],
  );
  assert.deepEqual(findByPath(replaced, OTHER_PATH), controlBase);
});

test("reports two sites exchanging categories even when combined set is identical", () => {
  const before = mergeListings(
    makeThreeSourceRows({
      alpha: { categories: ["testing-and-quality"] },
      beta: { categories: ["documentation"] },
      gamma: { categories: ["release"] },
    }),
  );
  const after = mergeListings(
    makeThreeSourceRows({
      alpha: { categories: ["documentation"] },
      beta: { categories: ["testing-and-quality"] },
      gamma: { categories: ["release"] },
    }),
  );

  assert.deepEqual(before[0].foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(after[0].foundOn, ["alpha", "beta", "gamma"]);

  const refreshes = compareMergedListingMetadata(before, after);
  assert.equal(refreshes.length, 1);
  assert.equal(refreshes[0].id, before[0].id);
  assert.deepEqual(refreshes[0].changedFields, ["categories"]);
});

test("distinguishes absent categories from an explicitly empty categories list", () => {
  const alphaAbsent = makeListing("alpha");
  delete alphaAbsent.categories;
  const alphaEmpty = makeListing("alpha", { categories: [] });

  const beta = makeListing("beta");
  const gamma = makeListing("gamma");

  const withAbsent = mergeListings([alphaAbsent, beta, gamma]);
  const withEmpty = mergeListings([alphaEmpty, beta, gamma]);

  const absentToEmpty = compareMergedListingMetadata(withAbsent, withEmpty);
  assert.equal(absentToEmpty.length, 1);
  assert.deepEqual(absentToEmpty[0].changedFields, ["categories"]);

  const emptyToAbsent = compareMergedListingMetadata(withEmpty, withAbsent);
  assert.equal(emptyToAbsent.length, 1);
  assert.deepEqual(emptyToAbsent[0].changedFields, ["categories"]);
});

test("ignores input reordering and accounts for duplicate contributions by identity", () => {
  const a1 = makeListing("alpha", {
    listingUrl: "https://alpha.example.test/skills/site-check/1",
    categories: ["testing-and-quality"],
  });
  const a2 = makeListing("alpha", {
    listingUrl: "https://alpha.example.test/skills/site-check/2",
    categories: ["documentation"],
  });
  const b = makeListing("beta", { categories: ["release"] });
  const c = makeListing("gamma", { categories: ["security"] });

  const baseline = mergeListings([a1, a2, b, c]);
  const reordered = mergeListings([c, a2, b, a1]);
  assert.deepEqual(compareMergedListingMetadata(baseline, reordered), []);

  // Swap categories between two duplicate contributions from the same source.
  const swapped = mergeListings([
    c,
    { ...a2, categories: ["testing-and-quality"] },
    b,
    { ...a1, categories: ["documentation"] },
  ]);
  const refreshes = compareMergedListingMetadata(baseline, swapped);
  assert.equal(refreshes.length, 1);
  assert.deepEqual(refreshes[0].changedFields, ["categories"]);
  assert.deepEqual(refreshes[0].after.foundOn, ["alpha", "beta", "gamma"]);
  assert.equal(
    refreshes[0].after.listings.filter((item) => item.source === "alpha")
      .length,
    2,
  );
});

test("keeps existing order of other changed fields alongside categories", () => {
  const before = mergeListings(makeThreeSourceRows());
  const after = mergeListings(
    makeThreeSourceRows({
      alpha: {
        description: "Updated description",
        provider: "Updated provider",
        tags: ["updated-tag"],
        scores: [{ label: "stars", value: 25, max: 100 }],
        categories: ["updated-category"],
      },
    }),
  );

  const refreshes = compareMergedListingMetadata(before, after);
  assert.equal(refreshes.length, 1);
  assert.deepEqual(refreshes[0].changedFields, [
    "description",
    "provider",
    "tags",
    "scores",
    "categories",
  ]);
});

test("keeps a withdrawn site as an identity change rather than a category refresh", () => {
  const before = mergeListings(makeThreeSourceRows());
  const after = mergeListings([
    makeListing("alpha", { categories: ["code-review"] }),
    makeListing("beta"),
  ]);

  assert.deepEqual(compareMergedListingMetadata(before, after), []);
});

test("keeps a folder transfer as an identity change rather than a category refresh", () => {
  const before = mergeListings([
    makeListing("alpha", { path: TARGET_PATH }),
    makeListing("beta", { path: TARGET_PATH }),
    makeListing("gamma", { path: TARGET_PATH }),
  ]);
  const after = mergeListings([
    makeListing("alpha", { path: OTHER_PATH, categories: ["code-review"] }),
    makeListing("beta", { path: TARGET_PATH }),
    makeListing("gamma", { path: TARGET_PATH }),
  ]);

  assert.deepEqual(compareMergedListingMetadata(before, after), []);
});

test("keeps same-name folders separate when categories change on one", () => {
  const targetRows = makeThreeSourceRows();
  const controlRows = [
    makeOtherFolderControl({ source: "alpha" }),
    makeOtherFolderControl({
      source: "beta",
      listingUrl: "https://beta.example.test/skills/site-check-alt",
    }),
  ];

  const before = mergeListings([...targetRows, ...controlRows]);
  const after = mergeListings([
    ...makeThreeSourceRows({
      gamma: { categories: ["automation"] },
    }),
    ...controlRows,
  ]);

  assert.equal(after.length, 2);
  const targetAfter = findByPath(after, TARGET_PATH);
  const controlAfter = findByPath(after, OTHER_PATH);
  assert.ok(targetAfter);
  assert.ok(controlAfter);
  assert.notEqual(targetAfter.id, controlAfter.id);
  assert.deepEqual(targetAfter.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(controlAfter.foundOn, ["alpha", "beta"]);

  const refreshes = compareMergedListingMetadata(before, after);
  assert.equal(refreshes.length, 1);
  assert.equal(refreshes[0].id, targetAfter.id);
  assert.deepEqual(refreshes[0].changedFields, ["categories"]);
});
