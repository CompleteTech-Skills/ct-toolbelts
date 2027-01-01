import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO = "github.com/example-org/shared-skills";
const REPO_MIXED_CASE = "GITHUB.COM/Example-Org/Shared-Skills";
const PATH_A = "skills/helper-a";
const PATH_B = "skills/helper-b";
const SHARED_NAME = "audit-helper";
const HASH_A =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const HASH_B =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

const ID_A = `skill:${JSON.stringify(["repo", REPO, PATH_A])}`;
const ID_B = `skill:${JSON.stringify(["repo", REPO, PATH_B])}`;

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function uniqueSorted(values) {
  return [...new Set(values)].sort(compare);
}

function buildListings() {
  const alpha = {
    source: "alpha",
    name: SHARED_NAME,
    listingUrl: "https://alpha.example/skills/audit-helper-a",
    repo: REPO,
    path: PATH_A,
    contentHash: HASH_A,
    description: "Inspects release bundles for common issues.",
    categories: ["testing-and-quality"],
    tags: ["alpha-tag", "release"],
  };
  const beta = {
    source: "beta",
    name: SHARED_NAME,
    listingUrl: "https://beta.example/catalog/audit-helper-a",
    repo: REPO_MIXED_CASE,
    path: PATH_A,
    description: "Inspects release bundles for common issues.",
    categories: ["testing-and-quality"],
    tags: ["beta-tag", "release"],
  };
  const gammaHidden = {
    source: "gamma",
    name: SHARED_NAME,
    listingUrl: "https://gamma.example/entries/audit-helper",
    contentHash: HASH_A,
    description: "Inspects release bundles for common issues.",
    categories: ["security"],
    tags: ["gamma-tag", "hidden-origin"],
  };
  const deltaOtherFolder = {
    source: "delta",
    name: SHARED_NAME,
    listingUrl: "https://delta.example/skills/audit-helper-b",
    repo: REPO,
    path: PATH_B,
    contentHash: HASH_B,
    description: "Organizes exported audit documents into folders.",
    categories: ["documents-and-files"],
    tags: ["delta-tag", "files"],
  };
  return { alpha, beta, gammaHidden, deltaOtherFolder };
}

function toIndexEntries(merged) {
  return merged.map((group) => {
    const first = group.listings[0];
    const categories = uniqueSorted(
      group.listings.flatMap((item) => item.categories ?? []),
    );
    const tags = uniqueSorted(
      group.listings.flatMap((item) => item.tags ?? []),
    );
    return entryFromListing(
      {
        name: group.name,
        listingUrl: first.listingUrl,
        sources: group.foundOn,
        description: first.description,
        repo: group.origin?.repo,
        path: group.origin?.path,
        categories,
        tags,
      },
      { mayBeSaved: false },
    );
  });
}

function shuffleOrder(items, indices) {
  assert.equal(indices.length, items.length);
  return indices.map((index) => items[index]);
}

test("same-name skills keep distinct origins, full attribution, and ambiguous category when hidden listing conflicts", () => {
  const { alpha, beta, gammaHidden, deltaOtherFolder } = buildListings();
  const baseOrder = [alpha, beta, gammaHidden, deltaOtherFolder];
  const merged = mergeListings(baseOrder);

  assert.equal(merged.length, 2);

  const originA = merged.find((group) => group.origin?.path === PATH_A);
  const originB = merged.find((group) => group.origin?.path === PATH_B);
  assert.ok(originA);
  assert.ok(originB);

  assert.deepEqual(originA.origin, { repo: REPO, path: PATH_A });
  assert.deepEqual(originA.foundOn, ["alpha", "beta", "gamma"]);
  assert.equal(originA.listings.length, 3);

  assert.deepEqual(originB.origin, { repo: REPO, path: PATH_B });
  assert.deepEqual(originB.foundOn, ["delta"]);
  assert.equal(originB.listings.length, 1);

  const entries = toIndexEntries(merged);
  const entryA = entries.find((entry) => entry.id === ID_A);
  const entryB = entries.find((entry) => entry.id === ID_B);
  assert.ok(entryA);
  assert.ok(entryB);

  assert.deepEqual(entryA.sources, {
    value: ["alpha", "beta", "gamma"],
    origin: "stated",
  });
  assert.deepEqual(entryA.sourceCategories, [
    "security",
    "testing-and-quality",
  ]);
  assert.deepEqual(entryA.sourceTags, [
    "alpha-tag",
    "beta-tag",
    "gamma-tag",
    "hidden-origin",
    "release",
  ]);
  assert.equal(entryA.category, undefined);

  assert.deepEqual(entryB.sources, {
    value: ["delta"],
    origin: "stated",
  });
  assert.deepEqual(entryB.sourceCategories, ["documents-and-files"]);
  assert.deepEqual(entryB.sourceTags, ["delta-tag", "files"]);
  assert.deepEqual(entryB.category, {
    value: "documents-and-files",
    origin: "stated",
  });

  const unfiltered = searchIndex(entries, { text: SHARED_NAME });
  assert.equal(unfiltered.total, 2);
  assert.equal(unfiltered.hidden.total, 0);
  assert.deepEqual(unfiltered.hits.map((hit) => hit.id).sort(compare), [
    ID_A,
    ID_B,
  ]);

  const byDocs = searchIndex(entries, {
    text: SHARED_NAME,
    filters: { category: "documents-and-files" },
  });
  assert.equal(byDocs.total, 1);
  assert.deepEqual(
    byDocs.hits.map((hit) => hit.id),
    [ID_B],
  );
  assert.equal(byDocs.hidden.total, 1);
  assert.deepEqual(byDocs.hidden.best[0]?.id, ID_A);
  assert.deepEqual(byDocs.hidden.best[0]?.hiddenBy, ["category"]);

  const byTesting = searchIndex(entries, {
    text: SHARED_NAME,
    filters: { category: "testing-and-quality" },
  });
  assert.equal(byTesting.total, 0);
  assert.equal(byTesting.hidden.total, 2);
  assert.deepEqual(byTesting.hidden.best.map((item) => item.id).sort(compare), [
    ID_A,
    ID_B,
  ]);
  for (const item of byTesting.hidden.best) {
    assert.deepEqual(item.hiddenBy, ["category"]);
  }

  const bySecurity = searchIndex(entries, {
    text: SHARED_NAME,
    filters: { category: "security" },
  });
  assert.equal(bySecurity.total, 0);
  assert.equal(bySecurity.hidden.total, 2);
  assert.deepEqual(
    bySecurity.hidden.best.map((item) => item.id).sort(compare),
    [ID_A, ID_B],
  );
  for (const item of bySecurity.hidden.best) {
    assert.deepEqual(item.hiddenBy, ["category"]);
  }

  const permutations = [
    [3, 2, 1, 0],
    [2, 0, 3, 1],
    [1, 3, 0, 2],
    [2, 3, 1, 0],
  ];
  for (const indices of permutations) {
    const shuffledMerged = mergeListings(shuffleOrder(baseOrder, indices));
    assert.deepEqual(shuffledMerged, merged);
    const shuffledEntries = toIndexEntries(shuffledMerged);
    assert.deepEqual(shuffledEntries, entries);
    assert.deepEqual(
      searchIndex(shuffledEntries, { text: SHARED_NAME }),
      unfiltered,
    );
    assert.deepEqual(
      searchIndex(shuffledEntries, {
        text: SHARED_NAME,
        filters: { category: "documents-and-files" },
      }),
      byDocs,
    );
    assert.deepEqual(
      searchIndex(shuffledEntries, {
        text: SHARED_NAME,
        filters: { category: "testing-and-quality" },
      }),
      byTesting,
    );
    assert.deepEqual(
      searchIndex(shuffledEntries, {
        text: SHARED_NAME,
        filters: { category: "security" },
      }),
      bySecurity,
    );
  }
});

test("withdrawing the hidden listing resolves category conflict without losing attribution or order stability", () => {
  const { alpha, beta, deltaOtherFolder } = buildListings();
  const baseOrder = [alpha, beta, deltaOtherFolder];
  const merged = mergeListings(baseOrder);

  assert.equal(merged.length, 2);

  const originA = merged.find((group) => group.origin?.path === PATH_A);
  const originB = merged.find((group) => group.origin?.path === PATH_B);
  assert.ok(originA);
  assert.ok(originB);

  assert.deepEqual(originA.foundOn, ["alpha", "beta"]);
  assert.deepEqual(originB.foundOn, ["delta"]);

  const entries = toIndexEntries(merged);
  const entryA = entries.find((entry) => entry.id === ID_A);
  const entryB = entries.find((entry) => entry.id === ID_B);
  assert.ok(entryA);
  assert.ok(entryB);

  assert.deepEqual(entryA.sources, {
    value: ["alpha", "beta"],
    origin: "stated",
  });
  assert.deepEqual(entryA.sourceCategories, ["testing-and-quality"]);
  assert.deepEqual(entryA.sourceTags, ["alpha-tag", "beta-tag", "release"]);
  assert.deepEqual(entryA.category, {
    value: "testing-and-quality",
    origin: "stated",
  });

  assert.deepEqual(entryB.category, {
    value: "documents-and-files",
    origin: "stated",
  });

  const unfiltered = searchIndex(entries, { text: SHARED_NAME });
  assert.equal(unfiltered.total, 2);
  assert.equal(unfiltered.hidden.total, 0);

  const byTesting = searchIndex(entries, {
    text: SHARED_NAME,
    filters: { category: "testing-and-quality" },
  });
  assert.equal(byTesting.total, 1);
  assert.deepEqual(
    byTesting.hits.map((hit) => hit.id),
    [ID_A],
  );
  assert.equal(byTesting.hidden.total, 1);
  assert.deepEqual(byTesting.hidden.best[0]?.id, ID_B);
  assert.deepEqual(byTesting.hidden.best[0]?.hiddenBy, ["category"]);

  const byDocs = searchIndex(entries, {
    text: SHARED_NAME,
    filters: { category: "documents-and-files" },
  });
  assert.equal(byDocs.total, 1);
  assert.deepEqual(
    byDocs.hits.map((hit) => hit.id),
    [ID_B],
  );
  assert.equal(byDocs.hidden.total, 1);
  assert.deepEqual(byDocs.hidden.best[0]?.id, ID_A);
  assert.deepEqual(byDocs.hidden.best[0]?.hiddenBy, ["category"]);

  const bySecurity = searchIndex(entries, {
    text: SHARED_NAME,
    filters: { category: "security" },
  });
  assert.equal(bySecurity.total, 0);
  assert.equal(bySecurity.hidden.total, 2);
  assert.deepEqual(
    bySecurity.hidden.best.map((item) => item.id).sort(compare),
    [ID_A, ID_B],
  );

  const permutations = [
    [2, 1, 0],
    [1, 2, 0],
    [2, 0, 1],
    [1, 0, 2],
  ];
  for (const indices of permutations) {
    const shuffledMerged = mergeListings(shuffleOrder(baseOrder, indices));
    assert.deepEqual(shuffledMerged, merged);
    const shuffledEntries = toIndexEntries(shuffledMerged);
    assert.deepEqual(shuffledEntries, entries);
    assert.deepEqual(
      searchIndex(shuffledEntries, {
        text: SHARED_NAME,
        filters: { category: "testing-and-quality" },
      }),
      byTesting,
    );
    assert.deepEqual(
      searchIndex(shuffledEntries, {
        text: SHARED_NAME,
        filters: { category: "documents-and-files" },
      }),
      byDocs,
    );
    assert.deepEqual(
      searchIndex(shuffledEntries, {
        text: SHARED_NAME,
        filters: { category: "security" },
      }),
      bySecurity,
    );
  }
});

test("entryFromListing keeps category unset for other, empty, and conflicting categories while preserving sourceCategories", () => {
  const cases = [["other"], [], ["security", "testing-and-quality"]];

  for (const categories of cases) {
    const entry = entryFromListing(
      {
        name: SHARED_NAME,
        listingUrl: "https://alpha.example/skills/audit-helper-a",
        sources: ["alpha"],
        repo: REPO,
        path: PATH_A,
        categories,
      },
      { mayBeSaved: false },
    );

    assert.equal(entry.category, undefined);
    assert.deepEqual(entry.sourceCategories, categories);
  }
});
