import assert from "node:assert/strict";
import test from "node:test";
import { mapSkillsDirectoryRegistryResponse } from "../packages/connectors/src/skills-directory-response.ts";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const SCOPE = "skills-directory:public-registry";

function memoryIndexFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

function registryPayload(skills, pagination = undefined) {
  return {
    registry: "skillsdirectory",
    version: "1.0.0",
    skills,
    ...(pagination === undefined ? {} : { pagination }),
  };
}

function toIndexEntry(listing, options = { mayBeSaved: true }) {
  return entryFromListing(
    {
      name: listing.name,
      listingUrl: listing.listingUrl,
      sources: [listing.source],
      description: listing.description,
      provider: listing.provider,
      repo: listing.repo,
      path: listing.path,
      version: listing.sourceVersion,
      tags: listing.tags,
      categories: listing.categories,
    },
    options,
  );
}

test("maps complete listing and refreshed listing through mapper and index conversion", () => {
  const initialBody = registryPayload(
    [
      {
        name: "release-notes-helper",
        slug: "example-org-1-release-notes-helper",
        description: "Synthetic helper for summarizing release notes.",
        repository: "Example-Org-1/example-skills",
        category: "documents-and-files",
        author: "example-org-1",
        stars: 42,
        verified: false,
        tags: ["pdf", "release-notes", "changelog"],
      },
    ],
    { total: 1, limit: 5, offset: 0, hasMore: false },
  );

  const refreshedBody = registryPayload(
    [
      {
        name: "release-notes-helper",
        slug: "example-org-1-release-notes-helper",
        description: "Synthetic helper for summarizing release notes.",
        repository: "Example-Org-1/example-skills",
        author: "example-org-1",
        stars: 0,
        verified: true,
        tags: ["changelog", "pdf", "release-notes"],
      },
    ],
    { total: 1, limit: 5, offset: 0, hasMore: false },
  );

  const initial = mapSkillsDirectoryRegistryResponse(initialBody);
  const refreshed = mapSkillsDirectoryRegistryResponse(refreshedBody);

  assert.equal(initial.ok, true);
  assert.equal(initial.dropped, 0);
  assert.equal(initial.more, false);
  assert.deepEqual(initial.total, { count: 1, exact: false });
  assert.equal(initial.results.length, 1);

  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.dropped, 0);
  assert.equal(refreshed.more, false);
  assert.deepEqual(refreshed.total, { count: 1, exact: false });
  assert.equal(refreshed.results.length, 1);

  const beforeListing = initial.results[0];
  const afterListing = refreshed.results[0];

  assert.deepEqual(beforeListing, {
    source: "skills-directory",
    name: "release-notes-helper",
    listingUrl:
      "https://www.skillsdirectory.com/skills/example-org-1-release-notes-helper",
    description: "Synthetic helper for summarizing release notes.",
    provider: "example-org-1",
    repo: "github.com/example-org-1/example-skills",
    scores: [{ label: "GitHub stars", value: 42 }],
    tags: ["pdf", "release-notes", "changelog"],
    categories: ["documents-and-files"],
  });

  assert.deepEqual(afterListing, {
    source: "skills-directory",
    name: "release-notes-helper",
    listingUrl:
      "https://www.skillsdirectory.com/skills/example-org-1-release-notes-helper",
    description: "Synthetic helper for summarizing release notes.",
    provider: "example-org-1",
    repo: "github.com/example-org-1/example-skills",
    scores: [{ label: "GitHub stars", value: 0 }],
    tags: ["changelog", "pdf", "release-notes"],
  });
  assert.equal("categories" in afterListing, false);

  const beforeEntry = toIndexEntry(beforeListing);
  const afterEntry = toIndexEntry(afterListing);

  assert.deepEqual(checkIndexEntry(beforeEntry), beforeEntry);
  assert.deepEqual(checkIndexEntry(afterEntry), afterEntry);

  assert.equal(beforeEntry.id, afterEntry.id);
  assert.equal(
    afterEntry.id,
    'skill:["url","https://www.skillsdirectory.com/skills/example-org-1-release-notes-helper"]',
  );

  assert.deepEqual(beforeEntry.category, {
    value: "documents-and-files",
    origin: "stated",
  });
  assert.deepEqual(beforeEntry.sourceCategories, ["documents-and-files"]);
  assert.deepEqual(beforeEntry.sourceTags, [
    "pdf",
    "release-notes",
    "changelog",
  ]);
  assert.deepEqual(beforeEntry.provider, {
    value: "example-org-1",
    origin: "stated",
  });
  assert.deepEqual(beforeEntry.kind, { value: "skill", origin: "stated" });
  assert.deepEqual(beforeEntry.sources, {
    value: ["skills-directory"],
    origin: "stated",
  });

  assert.equal("category" in afterEntry, false);
  assert.equal("sourceCategories" in afterEntry, false);
  assert.deepEqual(afterEntry.sourceTags, [
    "changelog",
    "pdf",
    "release-notes",
  ]);
});

test("distinguishes supplied labels from missing information and avoids invented grades or official markers", () => {
  const body = registryPayload([
    {
      name: "unmapped-category-skill",
      slug: "example-org-2-unmapped-category-skill",
      description: "Synthetic skill with a registry-only category label.",
      repository: "example-org-2/example-skills",
      category: "ai-agents",
      author: "different-author",
      stars: 15,
      verified: true,
      grade: "A",
      securityGrade: "A",
      securityScore: 98,
      tags: ["pdf", "  ", "", 7, "summary"],
    },
    {
      name: "minimal-public-skill",
      slug: "example-org-2-minimal-public-skill",
      verified: true,
      stars: 0,
      tags: ["", "   "],
      category: "   ",
      repository: "not-a-github-repo",
      author: "ignored-without-repo",
      description: "   ",
    },
  ]);

  const mapped = mapSkillsDirectoryRegistryResponse(body);
  assert.equal(mapped.ok, true);
  assert.equal(mapped.dropped, 0);
  assert.equal(mapped.results.length, 2);

  const [unmappedCategoryListing, minimalListing] = mapped.results;

  for (const listing of mapped.results) {
    assert.equal("official" in listing, false);
    assert.equal("grade" in listing, false);
    assert.equal("path" in listing, false);
    assert.equal("refAndPath" in listing, false);
    assert.equal("sourceVersion" in listing, false);
    assert.equal("contentHash" in listing, false);
    assert.equal("commit" in listing, false);
    assert.equal(
      listing.scores.some((score) =>
        /grade|security|official/i.test(score.label),
      ),
      false,
    );
  }

  assert.deepEqual(unmappedCategoryListing.scores, [
    { label: "GitHub stars", value: 15 },
  ]);
  assert.deepEqual(unmappedCategoryListing.categories, ["ai-agents"]);
  assert.deepEqual(unmappedCategoryListing.tags, ["pdf", "summary"]);
  assert.equal(unmappedCategoryListing.provider, "example-org-2");

  const unmappedCategoryEntry = toIndexEntry(unmappedCategoryListing);
  assert.deepEqual(unmappedCategoryEntry.sourceCategories, ["ai-agents"]);
  assert.equal("category" in unmappedCategoryEntry, false);
  assert.deepEqual(unmappedCategoryEntry.sourceTags, ["pdf", "summary"]);
  assert.equal("official" in unmappedCategoryEntry, false);
  assert.equal("grade" in unmappedCategoryEntry, false);

  assert.deepEqual(minimalListing, {
    source: "skills-directory",
    name: "minimal-public-skill",
    listingUrl:
      "https://www.skillsdirectory.com/skills/example-org-2-minimal-public-skill",
    scores: [{ label: "GitHub stars", value: 0 }],
  });

  const minimalEntry = toIndexEntry(minimalListing);
  assert.equal("description" in minimalEntry, false);
  assert.equal("provider" in minimalEntry, false);
  assert.equal("category" in minimalEntry, false);
  assert.equal("sourceCategories" in minimalEntry, false);
  assert.equal("sourceTags" in minimalEntry, false);
  assert.equal("official" in minimalEntry, false);
  assert.equal("grade" in minimalEntry, false);
});

test("drops invalid neighboring rows while retaining a renamed listing with the same slug", async () => {
  const initialBody = registryPayload(
    [
      {
        name: "draft-note-formatter",
        slug: "example-org-3-note-formatter",
        description: "Synthetic note formatting skill.",
        repository: "example-org-3/example-skills",
        category: "writing-and-content",
        stars: 9,
        verified: false,
        tags: ["markdown", "notes"],
      },
      {
        name: "steady-neighbor",
        slug: "example-org-3-steady-neighbor",
        repository: "example-org-3/example-skills",
        category: "testing-and-quality",
        stars: 3,
        verified: false,
        tags: ["checks"],
      },
    ],
    { total: 2, limit: 5, offset: 0, hasMore: false },
  );

  const refreshedBody = registryPayload(
    [
      {
        name: "invalid-neighbor",
        slug: "org/bad-slug",
        category: "other",
        stars: 100,
      },
      {
        name: "renamed-note-formatter",
        slug: "example-org-3-note-formatter",
        description: "Synthetic note formatting skill.",
        repository: "example-org-3/example-skills",
        stars: 0,
        verified: true,
        tags: ["notes", "markdown"],
      },
      {
        name: "steady-neighbor",
        slug: "example-org-3-steady-neighbor",
        repository: "example-org-3/example-skills",
        category: "testing-and-quality",
        stars: 3,
        verified: false,
        tags: ["checks"],
      },
    ],
    { total: 3, limit: 5, offset: 0, hasMore: false },
  );

  const initial = mapSkillsDirectoryRegistryResponse(initialBody);
  const refreshed = mapSkillsDirectoryRegistryResponse(refreshedBody);

  assert.equal(initial.ok, true);
  assert.equal(initial.dropped, 0);
  assert.equal(initial.results.length, 2);

  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.dropped, 1);
  assert.equal(refreshed.results.length, 2);

  const initialEntries = initial.results.map((item) => toIndexEntry(item));
  const refreshedEntries = refreshed.results.map((item) => toIndexEntry(item));

  const index = await openLocalIndex(memoryIndexFile());
  await index.refresh(SCOPE, initialEntries);

  const beforeRenamed = index.get(initialEntries[0].id);
  assert.equal(beforeRenamed?.name, "draft-note-formatter");
  assert.deepEqual(beforeRenamed?.category, {
    value: "writing-and-content",
    origin: "stated",
  });
  assert.deepEqual(beforeRenamed?.sourceCategories, ["writing-and-content"]);
  assert.deepEqual(beforeRenamed?.sourceTags, ["markdown", "notes"]);

  await index.refresh(SCOPE, refreshedEntries);

  assert.equal(index.all().length, 2);
  const afterRenamed = index.get(initialEntries[0].id);
  assert.ok(afterRenamed);
  assert.equal(afterRenamed.id, refreshedEntries[0].id);
  assert.equal(afterRenamed.name, "renamed-note-formatter");
  assert.equal("category" in afterRenamed, false);
  assert.equal("sourceCategories" in afterRenamed, false);
  assert.deepEqual(afterRenamed.sourceTags, ["notes", "markdown"]);

  const neighbor = index.get(initialEntries[1].id);
  assert.ok(neighbor);
  assert.equal(neighbor.name, "steady-neighbor");
  assert.deepEqual(neighbor.category, {
    value: "testing-and-quality",
    origin: "stated",
  });
  assert.deepEqual(neighbor.sourceTags, ["checks"]);
});
