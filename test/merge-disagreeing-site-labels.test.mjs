import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  entriesFromSearchResults,
  mergedSkillToListing,
} from "../packages/core/src/index-search-batches.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const SHARED_NAME = "audit-check";
const SHARED_REPO = "github.com/example-org/skills";
const SHARED_PATH = "skills/audit-check";
const HOMONYM_PATH = "skills/audit-check-docs";

const PERMISSIONS = Object.freeze({ mayBeSaved: true, private: false });

function makeFixtureListings() {
  return [
    {
      source: "alpha",
      name: SHARED_NAME,
      listingUrl: "https://alpha.example/audit-check",
      repo: "github.com/Example-Org/Skills",
      path: SHARED_PATH,
      description: "Inspect repository modules for policy compliance.",
      tags: ["scanner", "shared-tag"],
      categories: ["security"],
      scores: [],
    },
    {
      source: "beta",
      name: SHARED_NAME,
      listingUrl: "https://beta.example/audit-check",
      repo: SHARED_REPO,
      path: SHARED_PATH,
      description: "Run automated checks against project rules.",
      tags: ["linter", "shared-tag"],
      categories: ["testing-and-quality"],
      scores: [],
    },
    {
      source: "gamma",
      name: SHARED_NAME,
      listingUrl: "https://gamma.example/audit-check",
      repo: "github.com/EXAMPLE-ORG/SKILLS",
      path: SHARED_PATH,
      description: "Verify deployment configuration before rollout.",
      tags: ["deploy"],
      categories: ["infrastructure"],
      scores: [],
    },
    {
      source: "delta",
      name: SHARED_NAME,
      listingUrl: "https://delta.example/audit-check",
      repo: SHARED_REPO,
      path: HOMONYM_PATH,
      description: "Archive and organize PDF audit reports.",
      tags: ["archive", "pdf"],
      categories: ["documents-and-files"],
      scores: [],
    },
  ];
}

function buildFromInputs(listings) {
  const merged = mergeListings(listings);
  const bySource = new Map();
  for (const item of listings) {
    const group = bySource.get(item.source) ?? [];
    group.push(item);
    bySource.set(item.source, group);
  }
  const combined = combineSearchResults({
    found: [...bySource.entries()].map(([source, results]) => ({
      source,
      more: false,
      results,
    })),
    skipped: [],
  });
  const entries = merged.map((group) =>
    checkIndexEntry(entryFromListing(mergedSkillToListing(group), PERMISSIONS)),
  );
  const batchEntries = entriesFromSearchResults(combined, PERMISSIONS);
  assert.deepEqual(batchEntries, entries);
  return { merged, combined, entries };
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const result = [];
  for (let i = 0; i < items.length; i += 1) {
    const current = items[i];
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      result.push([current, ...tail]);
    }
  }
  return result;
}

function entryByPath(entries, path) {
  const id = `skill:${JSON.stringify(["repo", SHARED_REPO, path])}`;
  return entries.find((entry) => entry.id === id);
}

test("retains each original listing and preserves conflicting labels without leaking to the homonym", () => {
  const fixtures = makeFixtureListings();
  const { merged, entries } = buildFromInputs(fixtures);

  assert.equal(merged.length, 2);
  assert.equal(entries.length, 2);

  const sharedGroup = merged.find(
    (group) => group.origin?.path === SHARED_PATH,
  );
  const homonymGroup = merged.find(
    (group) => group.origin?.path === HOMONYM_PATH,
  );
  assert.ok(sharedGroup);
  assert.ok(homonymGroup);

  assert.deepEqual(sharedGroup.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(sharedGroup.origin, {
    repo: SHARED_REPO,
    path: SHARED_PATH,
  });
  assert.equal(sharedGroup.listings.length, 3);
  for (const source of ["alpha", "beta", "gamma"]) {
    const expected = fixtures.find((item) => item.source === source);
    const actual = sharedGroup.listings.find((item) => item.source === source);
    assert.deepEqual(actual, expected);
  }

  assert.deepEqual(homonymGroup.foundOn, ["delta"]);
  assert.deepEqual(homonymGroup.origin, {
    repo: SHARED_REPO,
    path: HOMONYM_PATH,
  });
  assert.deepEqual(homonymGroup.listings, [
    fixtures.find((item) => item.source === "delta"),
  ]);

  const sharedEntry = entryByPath(entries, SHARED_PATH);
  const homonymEntry = entryByPath(entries, HOMONYM_PATH);
  assert.ok(sharedEntry);
  assert.ok(homonymEntry);

  assert.deepEqual(sharedEntry.sources, {
    value: ["alpha", "beta", "gamma"],
    origin: "stated",
  });
  assert.deepEqual(sharedEntry.sourceTags, [
    "deploy",
    "linter",
    "scanner",
    "shared-tag",
  ]);
  assert.deepEqual(sharedEntry.sourceCategories, [
    "infrastructure",
    "security",
    "testing-and-quality",
  ]);
  assert.equal(sharedEntry.category, undefined);

  assert.deepEqual(homonymEntry.sources, {
    value: ["delta"],
    origin: "stated",
  });
  assert.deepEqual(homonymEntry.sourceTags, ["archive", "pdf"]);
  assert.deepEqual(homonymEntry.sourceCategories, ["documents-and-files"]);
  assert.deepEqual(homonymEntry.category, {
    value: "documents-and-files",
    origin: "stated",
  });

  // Unique labels from the three-site skill never match the homonym.
  for (const term of [
    "scanner",
    "linter",
    "deploy",
    "shared-tag",
    "security",
    "testing-and-quality",
    "infrastructure",
  ]) {
    const result = searchIndex(entries, { text: term });
    assert.deepEqual(
      result.hits.map((hit) => hit.id),
      [sharedEntry.id],
      `term "${term}" should match only the three-site skill`,
    );
  }

  // Unique labels from the homonym never match the three-site skill.
  for (const term of ["archive", "pdf", "documents-and-files"]) {
    const result = searchIndex(entries, { text: term });
    assert.deepEqual(
      result.hits.map((hit) => hit.id),
      [homonymEntry.id],
      `term "${term}" should match only the homonym`,
    );
  }

  // Shared name matches both entries without merging them.
  const byName = searchIndex(entries, { text: SHARED_NAME });
  assert.equal(byName.total, 2);
  assert.deepEqual(
    byName.hits.map((hit) => hit.id).sort(),
    [homonymEntry.id, sharedEntry.id].sort(),
  );

  // Category filter excludes the entry with disagreeing categories.
  assert.deepEqual(
    searchIndex(entries, { filters: { category: "security" } }).hits,
    [],
  );
  assert.deepEqual(
    searchIndex(entries, {
      filters: { category: "documents-and-files" },
    }).hits.map((hit) => hit.id),
    [homonymEntry.id],
  );
});

test("rebuilding with sites omitted and then restored updates labels, attribution, and search matches", () => {
  const full = makeFixtureListings();
  const withoutGamma = full.filter((item) => item.source !== "gamma");
  const alphaOnly = full.filter(
    (item) => item.source === "alpha" || item.source === "delta",
  );

  const initial = buildFromInputs(full);
  const initialShared = entryByPath(initial.entries, SHARED_PATH);
  const initialHomonym = entryByPath(initial.entries, HOMONYM_PATH);

  assert.deepEqual(initialShared.sources.value, ["alpha", "beta", "gamma"]);
  assert.equal(searchIndex(initial.entries, { text: "deploy" }).total, 1);

  // Omit gamma and rebuild from current inputs.
  const reduced = buildFromInputs(withoutGamma);
  const reducedShared = entryByPath(reduced.entries, SHARED_PATH);
  const reducedHomonym = entryByPath(reduced.entries, HOMONYM_PATH);

  assert.deepEqual(reducedShared.sources, {
    value: ["alpha", "beta"],
    origin: "stated",
  });
  assert.deepEqual(reducedShared.sourceTags, [
    "linter",
    "scanner",
    "shared-tag",
  ]);
  assert.deepEqual(reducedShared.sourceCategories, [
    "security",
    "testing-and-quality",
  ]);
  assert.equal(reducedShared.category, undefined);
  assert.equal(searchIndex(reduced.entries, { text: "deploy" }).total, 0);
  assert.equal(
    searchIndex(reduced.entries, { text: "infrastructure" }).total,
    0,
  );
  assert.deepEqual(
    searchIndex(reduced.entries, { text: "scanner" }).hits.map((hit) => hit.id),
    [reducedShared.id],
  );
  assert.deepEqual(reducedHomonym, initialHomonym);

  // Omit beta as well so only alpha remains for the shared folder.
  const single = buildFromInputs(alphaOnly);
  const singleShared = entryByPath(single.entries, SHARED_PATH);
  assert.deepEqual(singleShared.sources, {
    value: ["alpha"],
    origin: "stated",
  });
  assert.deepEqual(singleShared.sourceTags, ["scanner", "shared-tag"]);
  assert.deepEqual(singleShared.sourceCategories, ["security"]);
  assert.deepEqual(singleShared.category, {
    value: "security",
    origin: "stated",
  });
  assert.deepEqual(
    searchIndex(single.entries, { filters: { category: "security" } }).hits.map(
      (hit) => hit.id,
    ),
    [singleShared.id],
  );
  assert.equal(searchIndex(single.entries, { text: "linter" }).total, 0);
  assert.deepEqual(entryByPath(single.entries, HOMONYM_PATH), initialHomonym);

  // Restore all sites and rebuild from current inputs.
  const restored = buildFromInputs(full);
  assert.deepEqual(restored.merged, initial.merged);
  assert.deepEqual(restored.entries, initial.entries);
  assert.deepEqual(
    searchIndex(restored.entries, { text: "deploy" }),
    searchIndex(initial.entries, { text: "deploy" }),
  );
  assert.deepEqual(
    searchIndex(restored.entries, { filters: { category: "security" } }).hits,
    [],
  );
});

test("produces identical merged results, index entries, and search matches in every arrival order", () => {
  const fixtures = makeFixtureListings();
  const baseline = buildFromInputs(fixtures);
  const baselineSearch = {
    name: searchIndex(baseline.entries, { text: SHARED_NAME }),
    scanner: searchIndex(baseline.entries, { text: "scanner" }),
    deploy: searchIndex(baseline.entries, { text: "deploy" }),
    archive: searchIndex(baseline.entries, { text: "archive" }),
  };

  for (const ordered of permutations(fixtures)) {
    const current = buildFromInputs(ordered);
    assert.deepEqual(current.merged, baseline.merged);
    assert.deepEqual(current.entries, baseline.entries);
    assert.deepEqual(
      searchIndex(current.entries, { text: SHARED_NAME }),
      baselineSearch.name,
    );
    assert.deepEqual(
      searchIndex(current.entries, { text: "scanner" }),
      baselineSearch.scanner,
    );
    assert.deepEqual(
      searchIndex(current.entries, { text: "deploy" }),
      baselineSearch.deploy,
    );
    assert.deepEqual(
      searchIndex(current.entries, { text: "archive" }),
      baselineSearch.archive,
    );
  }
});
