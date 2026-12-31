import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { entriesFromSearchResults } from "../packages/core/src/index-search-batches.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const savedFixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/skillsmp.json", import.meta.url),
    "utf8",
  ),
);
const fixedNow = () => Date.UTC(2026, 11, 29, 12, 0, 0);

function checkedListing(source, overrides = {}) {
  const listing = checkListing({
    source,
    name: "Shared example skill",
    listingUrl: `https://${source}.example/skill`,
    scores: [],
    ...overrides,
  });
  assert.ok(listing, `expected ${source} listing to validate`);
  return listing;
}

test("validated listings become provenance-preserving checked index entries", async () => {
  const savedResults = await createSkillsmpConnector({
    fetch: createReplayFetch(savedFixture),
    now: fixedNow,
  }).search({ text: "pdf", limit: 5 });
  assert.equal(savedResults.ok, true);
  if (!savedResults.ok) return;
  const savedExample = savedResults.results[0];
  assert.ok(savedExample);
  assert.equal(savedExample.sourceVersion, undefined);
  assert.equal(savedExample.tags, undefined);
  assert.equal(savedExample.categories, undefined);

  const listings = [
    checkedListing("alpha-site", {
      name: "Folder Skill",
      listingUrl: "https://alpha.example/folder-skill",
      repo: "github.com/example/skills",
      path: "skills/folder-skill",
      description: "Stated description from alpha.",
      provider: "Example Publisher",
      sourceVersion: "1.2.3",
      tags: ["alpha-label", "shared-label"],
      categories: ["testing-and-quality"],
    }),
    checkedListing("beta-site", {
      name: "Folder Skill",
      listingUrl: "https://beta.example/folder-skill",
      repo: "github.com/example/skills",
      path: "skills/folder-skill",
      sourceVersion: "1.2.3",
      tags: ["beta-label", "shared-label"],
      categories: ["testing-and-quality"],
    }),
    checkedListing("gamma-site", {
      name: "Folder Skill",
      listingUrl: "https://gamma.example/other-folder",
      repo: "github.com/example/skills",
      path: "skills/other-folder",
      sourceVersion: "9.0.0",
    }),
    savedExample,
  ];
  const combined = combineSearchResults({
    found: [
      { source: "alpha-site", more: false, results: [listings[0]] },
      { source: "beta-site", more: false, results: [listings[1]] },
      { source: "gamma-site", more: false, results: [listings[2]] },
      { source: "skillsmp", more: false, results: [listings[3]] },
    ],
    skipped: [],
  });
  const entries = entriesFromSearchResults(combined, {
    mayBeSaved: true,
    private: false,
  });

  const folderId = `skill:${JSON.stringify(["repo", "github.com/example/skills", "skills/folder-skill"])}`;
  const otherFolderId = `skill:${JSON.stringify(["repo", "github.com/example/skills", "skills/other-folder"])}`;
  const folder = entries.find((entry) => entry.id === folderId);
  const otherFolder = entries.find((entry) => entry.id === otherFolderId);
  const savedId = `skill:${JSON.stringify(["url", savedExample.listingUrl])}`;
  const saved = entries.find((entry) => entry.id === savedId);
  assert.ok(folder);
  assert.ok(otherFolder);
  assert.ok(saved);
  assert.equal(entries.length, 3);

  assert.equal(folder.name, "Folder Skill");
  assert.equal(folder.description, "Stated description from alpha.");
  assert.deepEqual(folder.provider, {
    value: "Example Publisher",
    origin: "stated",
  });
  assert.deepEqual(folder.version, "1.2.3");
  assert.deepEqual(folder.sources, {
    value: ["alpha-site", "beta-site"],
    origin: "stated",
  });
  assert.deepEqual(folder.sourceTags, [
    "alpha-label",
    "beta-label",
    "shared-label",
  ]);
  assert.deepEqual(folder.sourceCategories, ["testing-and-quality"]);
  assert.deepEqual(folder.category, {
    value: "testing-and-quality",
    origin: "stated",
  });
  assert.equal(Object.hasOwn(folder, "tasks"), false);
  assert.equal(Object.hasOwn(folder, "useCases"), false);

  assert.equal(otherFolder.name, "Folder Skill");
  assert.equal(otherFolder.version, "9.0.0");
  assert.deepEqual(otherFolder.sources.value, ["gamma-site"]);

  assert.equal(saved.description, savedExample.description);
  assert.deepEqual(saved.provider, {
    value: savedExample.provider,
    origin: "stated",
  });
  assert.deepEqual(saved.sources, { value: ["skillsmp"], origin: "stated" });
  assert.equal(Object.hasOwn(saved, "version"), false);
  assert.equal(Object.hasOwn(saved, "sourceTags"), false);
  assert.equal(Object.hasOwn(saved, "sourceCategories"), false);

  for (const entry of entries) {
    const reopened = checkIndexEntry(JSON.parse(JSON.stringify(entry)));
    assert.deepEqual(reopened, entry);
  }
});
