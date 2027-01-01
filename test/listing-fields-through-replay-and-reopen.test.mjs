import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

function listingForIndexFromChecked(listing) {
  const input = {
    name: listing.name,
    listingUrl: listing.listingUrl,
    sources: [listing.source],
  };
  if (listing.description !== undefined)
    input.description = listing.description;
  if (listing.provider !== undefined) input.provider = listing.provider;
  if (listing.repo !== undefined) input.repo = listing.repo;
  if (listing.path !== undefined) input.path = listing.path;
  if (listing.sourceVersion !== undefined)
    input.version = listing.sourceVersion;
  if (listing.tags !== undefined) input.tags = listing.tags;
  if (listing.categories !== undefined) input.categories = listing.categories;
  return input;
}

function replayListing(raw, options) {
  const checked = checkListing(raw);
  assert.ok(checked, `expected checkListing to accept ${raw.name}`);
  const forIndex = listingForIndexFromChecked(checked);
  const entry = entryFromListing(forIndex, options);
  const validated = checkIndexEntry(entry);
  assert.deepEqual(validated, entry);
  return { checked, forIndex, entry, validated };
}

async function withTempIndex(run) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "listing-replay-"));
  const folder = await realpath(tempRoot);
  try {
    const filename = path.join(folder, "index.json");
    await run(filename, nodeIndexFile(filename));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function assertNoInventedFields(entry, absentFields) {
  for (const field of absentFields) {
    assert.equal(
      Object.hasOwn(entry, field),
      false,
      `expected ${field} to be absent rather than stated`,
    );
  }
}

test("recognized category alone survives checkListing, entryFromListing, checkIndexEntry and reopen", async () => {
  await withTempIndex(async (filename, file) => {
    const { checked, entry, validated } = replayListing(
      {
        source: "catalog-a",
        name: "PDF Converter",
        listingUrl: "https://catalog.example/skills/pdf-converter",
        description: "Convert a PDF file to plain text.",
        provider: "Example Org",
        repo: "github.com/example-org/sample-skills",
        path: "skills/pdf-converter",
        sourceVersion: "1.0.0",
        scores: [{ label: "stars", value: 12 }],
        categories: ["documents-and-files"],
        tags: ["pdf", "text"],
      },
      { mayBeSaved: true },
    );

    assert.deepEqual(checked.categories, ["documents-and-files"]);
    assert.deepEqual(checked.tags, ["pdf", "text"]);
    assert.deepEqual(entry.kind, { value: "skill", origin: "stated" });
    assert.deepEqual(entry.sources, { value: ["catalog-a"], origin: "stated" });
    assert.deepEqual(entry.provider, {
      value: "Example Org",
      origin: "stated",
    });
    assert.deepEqual(entry.category, {
      value: "documents-and-files",
      origin: "stated",
    });
    assert.deepEqual(entry.sourceCategories, ["documents-and-files"]);
    assert.deepEqual(entry.sourceTags, ["pdf", "text"]);
    assert.equal(entry.version, "1.0.0");
    assertNoInventedFields(entry, ["tasks", "useCases"]);

    const index = await openLocalIndex(file);
    await index.add("catalog-a", [validated]);

    const rawStored = JSON.parse(await readFile(filename, "utf8"));
    assert.equal(rawStored.version, 1);
    assert.equal(rawStored.records.length, 1);
    const storedEntry = rawStored.records[0].entry;
    assert.deepEqual(storedEntry.category, {
      value: "documents-and-files",
      origin: "stated",
    });
    assert.deepEqual(storedEntry.sourceCategories, ["documents-and-files"]);
    assert.deepEqual(storedEntry.sourceTags, ["pdf", "text"]);
    assertNoInventedFields(storedEntry, ["tasks", "useCases"]);

    const reopened = await openLocalIndex(file);
    const reloaded = reopened.get(entry.id);
    assert.ok(reloaded);
    assert.deepEqual(checkIndexEntry(reloaded), validated);
    assert.notEqual(reloaded.sourceCategories, entry.sourceCategories);
    assert.deepEqual(reloaded.sourceCategories, ["documents-and-files"]);
    assert.deepEqual(reloaded.sourceTags, ["pdf", "text"]);
    assert.deepEqual(reloaded.category, {
      value: "documents-and-files",
      origin: "stated",
    });
    assert.deepEqual(reloaded.provider, {
      value: "Example Org",
      origin: "stated",
    });
    assert.deepEqual(reloaded.sources, {
      value: ["catalog-a"],
      origin: "stated",
    });
    assertNoInventedFields(reloaded, ["tasks", "useCases"]);
    assert.deepEqual(reopened.shareable(), [validated]);
  });
});

test("recognized category alongside an unknown category preserves raw labels without fixing a category", async () => {
  await withTempIndex(async (_filename, file) => {
    const { checked, entry, validated } = replayListing(
      {
        source: "catalog-b",
        name: "Audit Helper",
        listingUrl: "https://catalog.example/skills/audit-helper",
        description: "Check project dependencies for known issues.",
        provider: "Audit Labs",
        repo: "github.com/example-org/sample-skills",
        path: "skills/audit-helper",
        sourceVersion: "0.4.0",
        scores: [],
        categories: ["security", "custom-vendor-category"],
        tags: ["audit", "dependencies"],
      },
      { mayBeSaved: true },
    );

    assert.deepEqual(checked.categories, [
      "security",
      "custom-vendor-category",
    ]);
    assert.deepEqual(entry.sourceCategories, [
      "security",
      "custom-vendor-category",
    ]);
    assert.deepEqual(entry.sourceTags, ["audit", "dependencies"]);
    assertNoInventedFields(entry, ["category", "tasks", "useCases"]);
    assert.deepEqual(entry.kind, { value: "skill", origin: "stated" });
    assert.deepEqual(entry.provider, { value: "Audit Labs", origin: "stated" });
    assert.deepEqual(entry.sources, { value: ["catalog-b"], origin: "stated" });

    const index = await openLocalIndex(file);
    await index.add("catalog-b", [validated]);

    const reopened = await openLocalIndex(file);
    const reloaded = reopened.get(entry.id);
    assert.ok(reloaded);
    assert.deepEqual(checkIndexEntry(reloaded), validated);
    assert.deepEqual(reloaded.sourceCategories, [
      "security",
      "custom-vendor-category",
    ]);
    assert.deepEqual(reloaded.sourceTags, ["audit", "dependencies"]);
    assertNoInventedFields(reloaded, ["category", "tasks", "useCases"]);
  });
});

test("recognized category supplied as a tag only remains a tag without assigning category", async () => {
  await withTempIndex(async (_filename, file) => {
    const { checked, entry, validated } = replayListing(
      {
        source: "catalog-c",
        name: "Suite Runner",
        listingUrl: "https://catalog.example/skills/suite-runner",
        description: "Run automated checks before a commit.",
        provider: "Check Team",
        repo: "github.com/example-org/sample-skills",
        path: "skills/suite-runner",
        sourceVersion: "2.1.0",
        scores: [],
        tags: ["testing-and-quality", "ci"],
      },
      { mayBeSaved: true },
    );

    assert.equal(checked.categories, undefined);
    assert.deepEqual(checked.tags, ["testing-and-quality", "ci"]);
    assert.deepEqual(entry.sourceTags, ["testing-and-quality", "ci"]);
    assertNoInventedFields(entry, [
      "category",
      "sourceCategories",
      "tasks",
      "useCases",
    ]);

    const index = await openLocalIndex(file);
    await index.add("catalog-c", [validated]);

    const reopened = await openLocalIndex(file);
    const reloaded = reopened.get(entry.id);
    assert.ok(reloaded);
    assert.deepEqual(checkIndexEntry(reloaded), validated);
    assert.deepEqual(reloaded.sourceTags, ["testing-and-quality", "ci"]);
    assertNoInventedFields(reloaded, [
      "category",
      "sourceCategories",
      "tasks",
      "useCases",
    ]);
  });
});

test("listing with no provider omits provider instead of stating missing data", async () => {
  await withTempIndex(async (_filename, file) => {
    const omitted = replayListing(
      {
        source: "catalog-d",
        name: "No Provider Skill",
        listingUrl: "https://catalog.example/skills/no-provider",
        repo: "github.com/example-org/sample-skills",
        path: "skills/no-provider",
        scores: [],
        tags: ["minimal"],
      },
      { mayBeSaved: true },
    );

    assert.equal(omitted.checked.provider, undefined);
    assertNoInventedFields(omitted.entry, [
      "provider",
      "description",
      "version",
      "category",
      "sourceCategories",
      "tasks",
      "useCases",
    ]);
    assert.deepEqual(omitted.entry.kind, { value: "skill", origin: "stated" });
    assert.deepEqual(omitted.entry.sources, {
      value: ["catalog-d"],
      origin: "stated",
    });

    const blankProvider = replayListing(
      {
        source: "catalog-d",
        name: "Blank Provider Skill",
        listingUrl: "https://catalog.example/skills/blank-provider",
        provider: "   \t  ",
        scores: [],
      },
      { mayBeSaved: true },
    );
    assert.equal(blankProvider.checked.provider, "");
    assertNoInventedFields(blankProvider.entry, [
      "provider",
      "description",
      "version",
      "category",
      "sourceTags",
      "sourceCategories",
      "tasks",
      "useCases",
    ]);

    const index = await openLocalIndex(file);
    await index.add("catalog-d", [omitted.validated, blankProvider.validated]);

    const reopened = await openLocalIndex(file);
    const reloadedOmitted = reopened.get(omitted.entry.id);
    const reloadedBlank = reopened.get(blankProvider.entry.id);
    assert.ok(reloadedOmitted);
    assert.ok(reloadedBlank);
    assertNoInventedFields(reloadedOmitted, [
      "provider",
      "description",
      "version",
      "category",
      "sourceCategories",
      "tasks",
      "useCases",
    ]);
    assertNoInventedFields(reloadedBlank, [
      "provider",
      "description",
      "version",
      "category",
      "sourceTags",
      "sourceCategories",
      "tasks",
      "useCases",
    ]);
  });
});

test("different version at the same repository path shares id and replaces prior metadata on reopen", async () => {
  await withTempIndex(async (_filename, file) => {
    const repo = "github.com/example-org/sample-skills";
    const skillPath = "skills/shared-item";

    const v1 = replayListing(
      {
        source: "catalog-a",
        name: "Shared Item",
        listingUrl: "https://catalog-a.example/skills/shared-item",
        provider: "Original Org",
        repo,
        path: skillPath,
        sourceVersion: "1.0.0",
        scores: [],
        categories: ["documents-and-files"],
        tags: ["v1-label"],
      },
      { mayBeSaved: true },
    );

    const v2 = replayListing(
      {
        source: "catalog-b",
        name: "Shared Item",
        listingUrl: "https://catalog-b.example/skills/shared-item",
        repo,
        path: skillPath,
        sourceVersion: "2.0.0",
        scores: [],
        categories: ["security", "vendor-extra"],
        tags: ["v2-label"],
      },
      { mayBeSaved: true },
    );

    const expectedId = `skill:${JSON.stringify(["repo", repo, skillPath])}`;
    assert.equal(v1.entry.id, expectedId);
    assert.equal(v2.entry.id, expectedId);

    const first = await openLocalIndex(file);
    await first.add("catalog-a", [v1.validated]);

    const afterV1 = await openLocalIndex(file);
    const loadedV1 = afterV1.get(expectedId);
    assert.ok(loadedV1);
    assert.equal(loadedV1.version, "1.0.0");
    assert.deepEqual(loadedV1.category, {
      value: "documents-and-files",
      origin: "stated",
    });
    assert.deepEqual(loadedV1.provider, {
      value: "Original Org",
      origin: "stated",
    });
    assert.deepEqual(loadedV1.sourceCategories, ["documents-and-files"]);
    assert.deepEqual(loadedV1.sourceTags, ["v1-label"]);

    await afterV1.add("catalog-b", [v2.validated]);

    const afterV2 = await openLocalIndex(file);
    const loadedV2 = afterV2.get(expectedId);
    assert.ok(loadedV2);
    assert.deepEqual(checkIndexEntry(loadedV2), v2.validated);
    assert.equal(loadedV2.version, "2.0.0");
    assert.deepEqual(loadedV2.sources, {
      value: ["catalog-b"],
      origin: "stated",
    });
    assert.deepEqual(loadedV2.sourceCategories, ["security", "vendor-extra"]);
    assert.deepEqual(loadedV2.sourceTags, ["v2-label"]);
    assertNoInventedFields(loadedV2, [
      "category",
      "provider",
      "tasks",
      "useCases",
    ]);
    assert.equal(afterV2.all().length, 1);
  });
});

test("nonpersistent entry control remains in memory only and does not survive reopen", async () => {
  await withTempIndex(async (filename, file) => {
    const saved = replayListing(
      {
        source: "catalog-a",
        name: "Persistent Skill",
        listingUrl: "https://catalog.example/skills/persistent",
        provider: "Stable Org",
        repo: "github.com/example-org/sample-skills",
        path: "skills/persistent",
        sourceVersion: "1.0.0",
        scores: [],
        categories: ["software-development"],
        tags: ["saved"],
      },
      { mayBeSaved: true },
    );

    const transient = replayListing(
      {
        source: "catalog-e",
        name: "Transient Control",
        listingUrl: "https://catalog.example/skills/transient-control",
        provider: "Temp Org",
        repo: "github.com/example-org/sample-skills",
        path: "skills/transient-control",
        sourceVersion: "0.1.0",
        scores: [],
        categories: ["infrastructure"],
        tags: ["ephemeral-control"],
      },
      { mayBeSaved: false },
    );

    const index = await openLocalIndex(file);
    await index.add("saved", [saved.validated]);
    await index.add("transient", [transient.validated]);

    const inMemoryControl = index.get(transient.entry.id);
    assert.ok(inMemoryControl);
    assert.equal(inMemoryControl.mayBeSaved, false);
    assert.deepEqual(inMemoryControl.category, {
      value: "infrastructure",
      origin: "stated",
    });
    assert.deepEqual(inMemoryControl.sourceCategories, ["infrastructure"]);
    assert.deepEqual(inMemoryControl.sourceTags, ["ephemeral-control"]);
    assert.deepEqual(inMemoryControl.provider, {
      value: "Temp Org",
      origin: "stated",
    });
    assertNoInventedFields(inMemoryControl, ["tasks", "useCases"]);

    const rawText = await readFile(filename, "utf8");
    assert.equal(rawText.includes("transient-control"), false);
    assert.equal(rawText.includes("ephemeral-control"), false);
    assert.equal(rawText.includes('"mayBeSaved":false'), false);

    const reopened = await openLocalIndex(file);
    assert.equal(reopened.get(transient.entry.id), undefined);
    assert.deepEqual(reopened.get(saved.entry.id), saved.validated);
    assert.deepEqual(
      reopened.all().map((item) => item.id),
      [saved.entry.id],
    );
  });
});
