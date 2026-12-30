import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
} from "../packages/core/src/index-search-batches.ts";

const SHARED_HASH = "a".repeat(64);
const PUBLIC_PERMISSIONS = { mayBeSaved: true, private: false };

const listing = (source, name, listingUrl, overrides = {}) => ({
  source,
  name,
  listingUrl,
  scores: [],
  ...overrides,
});

const page = (source, results, more = false) => ({ source, results, more });
const batch = (found = [], skipped = []) => ({ found, skipped });

function memoryIndex() {
  let added = [];
  return {
    getOutsideScope: () => undefined,
    async add(_scope, entries) {
      added = entries;
    },
    entries: () => added,
  };
}

async function convertAndCompare(snapshot, currentPages, label) {
  const fresh = combineSearchResults(currentPages);
  assert.deepEqual(snapshot, fresh, `${label}: snapshot matches fresh merge`);

  const fromSnapshot = entriesFromSearchResults(snapshot, PUBLIC_PERMISSIONS);
  const fromFresh = entriesFromSearchResults(fresh, PUBLIC_PERMISSIONS);
  assert.deepEqual(
    fromSnapshot,
    fromFresh,
    `${label}: entriesFromSearchResults matches fresh merge`,
  );

  const snapshotIndex = memoryIndex();
  const freshIndex = memoryIndex();
  const ingestedSnapshot = await ingestSearchBatch(
    snapshotIndex,
    "search:public",
    snapshot,
    PUBLIC_PERMISSIONS,
  );
  const ingestedFresh = await ingestSearchBatch(
    freshIndex,
    "search:public",
    fresh,
    PUBLIC_PERMISSIONS,
  );

  assert.deepEqual(
    ingestedSnapshot,
    ingestedFresh,
    `${label}: entries, rejected, moreSources and skipped match fresh merge`,
  );
  assert.deepEqual(
    ingestedSnapshot.entries,
    fromSnapshot,
    `${label}: ingestSearchBatch entries match entriesFromSearchResults`,
  );
  assert.deepEqual(snapshotIndex.entries(), fromSnapshot);

  return {
    snapshot,
    entries: fromSnapshot,
    rejected: ingestedSnapshot.rejected,
    moreSources: ingestedSnapshot.moreSources,
    skipped: ingestedSnapshot.skipped,
  };
}

function repoId(repo, path) {
  return `skill:${JSON.stringify(["repo", repo, path])}`;
}

function urlId(listingUrl) {
  return `skill:${JSON.stringify(["url", listingUrl])}`;
}

test("tracks content attribution changes across page replacement with a skipped source", async () => {
  const query = new CrossPageListings();

  const alphaPage = page(
    "alpha",
    [
      listing("alpha", "shared-skill", "https://alpha.example/shared", {
        contentHash: SHARED_HASH,
        description: "Alpha listing",
        provider: "alpha-provider",
        sourceVersion: "1.0.0",
        tags: ["docs"],
        categories: ["testing-and-quality"],
      }),
    ],
    true,
  );
  const betaPage = page("beta", [
    listing("beta", "shared-skill", "https://beta.example/shared", {
      repo: "github.com/team/skills",
      path: "skills/shared-skill",
      contentHash: SHARED_HASH,
      description: "Beta canonical",
      sourceVersion: "1.0.0",
      tags: ["ci"],
      categories: ["testing-and-quality"],
    }),
  ]);
  const deltaPage = page(
    "delta",
    [
      listing("delta", "delta-kept", "https://delta.example/kept", {
        repo: "github.com/delta/skills",
        path: "skills/delta-kept",
        description: "Retained from delta",
      }),
    ],
    true,
  );
  const deltaSkipped = {
    source: "delta",
    reason: "timeout",
    message: "Source search timed out.",
    retryAt: 42,
  };

  // Stage 1: repo-less alpha matches the single explicit origin beta.
  const snap1 = query.add(batch([alphaPage, betaPage, deltaPage]));
  const stage1 = await convertAndCompare(
    snap1,
    batch([alphaPage, betaPage, deltaPage]),
    "stage 1 (single origin)",
  );

  assert.equal(stage1.entries.length, 2);
  assert.deepEqual(stage1.rejected, []);
  assert.deepEqual(stage1.moreSources, ["alpha", "delta"]);
  assert.deepEqual(stage1.skipped, []);

  const shared1 = stage1.entries.find(
    (entry) =>
      entry.id === repoId("github.com/team/skills", "skills/shared-skill"),
  );
  assert.ok(shared1);
  assert.deepEqual(shared1.sources, {
    value: ["alpha", "beta"],
    origin: "stated",
  });
  assert.deepEqual(shared1.provider, {
    value: "alpha-provider",
    origin: "stated",
  });
  assert.equal(shared1.version, "1.0.0");
  assert.deepEqual(shared1.sourceTags, ["ci", "docs"]);
  assert.deepEqual(shared1.sourceCategories, ["testing-and-quality"]);
  assert.deepEqual(shared1.category, {
    value: "testing-and-quality",
    origin: "stated",
  });
  assert.deepEqual(
    stage1.snapshot.results.find((item) => item.foundOn.includes("alpha"))
      ?.origin,
    { repo: "github.com/team/skills", path: "skills/shared-skill" },
  );

  // Stage 2: gamma adds a second explicit origin with the same contentHash,
  // plus one invalid listing; delta times out and retains its earlier page.
  const gammaCompetingPage = page("gamma", [
    listing("gamma", "shared-skill", "https://gamma.example/shared", {
      repo: "github.com/other/skills",
      path: "skills/shared-skill",
      contentHash: SHARED_HASH,
      description: "Gamma competing origin",
      sourceVersion: "2.0.0",
      tags: ["alt"],
    }),
    listing("gamma", "invalid-gamma", "   "),
  ]);
  const snap2 = query.add(batch([gammaCompetingPage], [deltaSkipped]));
  const stage2 = await convertAndCompare(
    snap2,
    batch([alphaPage, betaPage, gammaCompetingPage, deltaPage], [deltaSkipped]),
    "stage 2 (ambiguous origins)",
  );

  assert.equal(stage2.entries.length, 4);
  assert.equal(stage2.rejected.length, 1);
  assert.equal(stage2.rejected[0].skill, "invalid-gamma");
  assert.deepEqual(stage2.moreSources, ["alpha", "delta"]);
  assert.deepEqual(stage2.skipped, [deltaSkipped]);

  const alpha2 = stage2.entries.find(
    (entry) => entry.id === urlId("https://alpha.example/shared"),
  );
  const beta2 = stage2.entries.find(
    (entry) =>
      entry.id === repoId("github.com/team/skills", "skills/shared-skill"),
  );
  const gamma2 = stage2.entries.find(
    (entry) =>
      entry.id === repoId("github.com/other/skills", "skills/shared-skill"),
  );
  const delta2 = stage2.entries.find(
    (entry) =>
      entry.id === repoId("github.com/delta/skills", "skills/delta-kept"),
  );
  assert.ok(alpha2 && beta2 && gamma2 && delta2);

  // Ambiguous listing must never receive an invented origin.
  assert.equal(
    stage2.snapshot.results.find((item) => item.foundOn.includes("alpha"))
      ?.origin,
    null,
  );
  assert.deepEqual(alpha2.sources, { value: ["alpha"], origin: "stated" });
  assert.equal(alpha2.description, "Alpha listing");
  assert.deepEqual(alpha2.provider, {
    value: "alpha-provider",
    origin: "stated",
  });
  assert.equal(alpha2.version, "1.0.0");
  assert.deepEqual(alpha2.sourceTags, ["docs"]);
  assert.deepEqual(alpha2.sourceCategories, ["testing-and-quality"]);
  assert.deepEqual(alpha2.category, {
    value: "testing-and-quality",
    origin: "stated",
  });

  assert.deepEqual(beta2.sources, { value: ["beta"], origin: "stated" });
  assert.equal(beta2.description, "Beta canonical");
  assert.equal(beta2.provider, undefined);
  assert.equal(beta2.version, "1.0.0");
  assert.deepEqual(beta2.sourceTags, ["ci"]);

  assert.deepEqual(gamma2.sources, { value: ["gamma"], origin: "stated" });
  assert.equal(gamma2.description, "Gamma competing origin");
  assert.equal(gamma2.version, "2.0.0");
  assert.deepEqual(gamma2.sourceTags, ["alt"]);

  assert.deepEqual(delta2.sources, { value: ["delta"], origin: "stated" });
  assert.equal(delta2.description, "Retained from delta");

  // Stage 3: gamma replaces its page with unrelated results.
  const gammaUnrelatedPage = page("gamma", [
    listing("gamma", "gamma-unrelated", "https://gamma.example/unrelated", {
      repo: "github.com/other/skills",
      path: "skills/unrelated",
      description: "Unrelated replacement",
    }),
  ]);
  const snap3 = query.add(batch([gammaUnrelatedPage]));
  const stage3 = await convertAndCompare(
    snap3,
    batch([alphaPage, betaPage, gammaUnrelatedPage, deltaPage], [deltaSkipped]),
    "stage 3 (replacement restores unique origin)",
  );

  assert.equal(stage3.entries.length, 3);
  assert.deepEqual(stage3.rejected, []);
  assert.deepEqual(stage3.moreSources, ["alpha", "delta"]);
  assert.deepEqual(stage3.skipped, [deltaSkipped]);

  const shared3 = stage3.entries.find(
    (entry) =>
      entry.id === repoId("github.com/team/skills", "skills/shared-skill"),
  );
  const unrelated3 = stage3.entries.find(
    (entry) =>
      entry.id === repoId("github.com/other/skills", "skills/unrelated"),
  );
  const delta3 = stage3.entries.find(
    (entry) =>
      entry.id === repoId("github.com/delta/skills", "skills/delta-kept"),
  );
  assert.ok(shared3 && unrelated3 && delta3);

  assert.equal(
    stage3.entries.some(
      (entry) =>
        entry.id === repoId("github.com/other/skills", "skills/shared-skill") ||
        entry.id === urlId("https://alpha.example/shared"),
    ),
    false,
  );
  assert.deepEqual(shared3.sources, {
    value: ["alpha", "beta"],
    origin: "stated",
  });
  assert.deepEqual(shared3.provider, {
    value: "alpha-provider",
    origin: "stated",
  });
  assert.equal(shared3.version, "1.0.0");
  assert.deepEqual(shared3.sourceTags, ["ci", "docs"]);
  assert.deepEqual(unrelated3.sources, { value: ["gamma"], origin: "stated" });
  assert.equal(unrelated3.description, "Unrelated replacement");
  assert.deepEqual(delta3.sources, { value: ["delta"], origin: "stated" });
});

test("omits conflicting versions only while repo-less listing is uniquely matched", async () => {
  const query = new CrossPageListings();

  const alphaPage = page("alpha", [
    listing("alpha", "versioned-skill", "https://alpha.example/v", {
      contentHash: SHARED_HASH,
      sourceVersion: "1.0.0",
      tags: ["alpha-tag"],
    }),
  ]);
  const betaPage = page("beta", [
    listing("beta", "versioned-skill", "https://beta.example/v", {
      repo: "github.com/team/skills",
      path: "skills/versioned-skill",
      contentHash: SHARED_HASH,
      sourceVersion: "2.0.0",
      tags: ["beta-tag"],
    }),
  ]);
  const gammaCompeting = page("gamma", [
    listing("gamma", "versioned-skill", "https://gamma.example/v", {
      repo: "github.com/other/skills",
      path: "skills/versioned-skill",
      contentHash: SHARED_HASH,
      sourceVersion: "3.0.0",
      tags: ["gamma-tag"],
    }),
  ]);
  const gammaReplacement = page("gamma", [
    listing("gamma", "other-skill", "https://gamma.example/other", {
      repo: "github.com/other/skills",
      path: "skills/other-skill",
    }),
  ]);

  const stage1 = await convertAndCompare(
    query.add(batch([alphaPage, betaPage])),
    batch([alphaPage, betaPage]),
    "version conflict stage 1",
  );
  assert.equal(stage1.entries.length, 1);
  assert.equal(stage1.entries[0].version, undefined);
  assert.deepEqual(stage1.entries[0].sourceTags, ["alpha-tag", "beta-tag"]);

  const stage2 = await convertAndCompare(
    query.add(batch([gammaCompeting])),
    batch([alphaPage, betaPage, gammaCompeting]),
    "version conflict stage 2",
  );
  assert.equal(stage2.entries.length, 3);
  assert.equal(
    stage2.entries.find((e) => e.id === urlId("https://alpha.example/v"))
      ?.version,
    "1.0.0",
  );
  assert.equal(
    stage2.entries.find(
      (e) =>
        e.id === repoId("github.com/team/skills", "skills/versioned-skill"),
    )?.version,
    "2.0.0",
  );
  assert.equal(
    stage2.entries.find(
      (e) =>
        e.id === repoId("github.com/other/skills", "skills/versioned-skill"),
    )?.version,
    "3.0.0",
  );
  assert.equal(
    stage2.snapshot.results.find((item) => item.foundOn.includes("alpha"))
      ?.origin,
    null,
  );

  const stage3 = await convertAndCompare(
    query.add(batch([gammaReplacement])),
    batch([alphaPage, betaPage, gammaReplacement]),
    "version conflict stage 3",
  );
  assert.equal(stage3.entries.length, 2);
  const remerged = stage3.entries.find(
    (e) => e.id === repoId("github.com/team/skills", "skills/versioned-skill"),
  );
  assert.ok(remerged);
  assert.equal(remerged.version, undefined);
  assert.deepEqual(remerged.sourceTags, ["alpha-tag", "beta-tag"]);
});

test("re-evaluates tag-limit rejection as ambiguity splits and re-merges listings", async () => {
  const query = new CrossPageListings();
  const alphaTags = Array.from({ length: 12 }, (_, i) => `alpha-tag-${i}`);
  const betaTags = Array.from({ length: 10 }, (_, i) => `beta-tag-${i}`);

  const alphaPage = page("alpha", [
    listing("alpha", "tagged-skill", "https://alpha.example/tagged", {
      contentHash: SHARED_HASH,
      tags: alphaTags,
    }),
  ]);
  const betaPage = page("beta", [
    listing("beta", "tagged-skill", "https://beta.example/tagged", {
      repo: "github.com/team/skills",
      path: "skills/tagged-skill",
      contentHash: SHARED_HASH,
      tags: betaTags,
    }),
  ]);
  const gammaCompeting = page("gamma", [
    listing("gamma", "tagged-skill", "https://gamma.example/tagged", {
      repo: "github.com/other/skills",
      path: "skills/tagged-skill",
      contentHash: SHARED_HASH,
      tags: ["gamma-tag"],
    }),
  ]);
  const gammaReplacement = page("gamma", [
    listing("gamma", "unrelated-skill", "https://gamma.example/unrelated", {
      repo: "github.com/other/skills",
      path: "skills/unrelated-skill",
    }),
  ]);

  // Stage 1: merged tags = 12 + 10 = 22 > 20 -> rejected.
  const stage1 = await convertAndCompare(
    query.add(batch([alphaPage, betaPage])),
    batch([alphaPage, betaPage]),
    "tag limit stage 1",
  );
  assert.deepEqual(stage1.entries, []);
  assert.equal(stage1.rejected.length, 1);
  assert.equal(stage1.rejected[0].skill, "tagged-skill");

  // Stage 2: ambiguity splits alpha and beta -> each fits within 20 tags.
  const stage2 = await convertAndCompare(
    query.add(batch([gammaCompeting])),
    batch([alphaPage, betaPage, gammaCompeting]),
    "tag limit stage 2",
  );
  assert.equal(stage2.entries.length, 3);
  assert.deepEqual(stage2.rejected, []);
  assert.equal(
    stage2.snapshot.results.find((item) => item.foundOn.includes("alpha"))
      ?.origin,
    null,
  );
  assert.deepEqual(
    stage2.entries.find((e) => e.id === urlId("https://alpha.example/tagged"))
      ?.sourceTags,
    [...alphaTags].sort(),
  );
  // The next stage reuses this page, so checking the fixture catches mutation.
  assert.deepEqual(
    alphaPage.results[0].tags,
    Array.from({ length: 12 }, (_, i) => `alpha-tag-${i}`),
  );

  // Stage 3: gamma replaces its page -> alpha and beta re-merge -> rejected again.
  const stage3 = await convertAndCompare(
    query.add(batch([gammaReplacement])),
    batch([alphaPage, betaPage, gammaReplacement]),
    "tag limit stage 3",
  );
  assert.equal(stage3.entries.length, 1);
  assert.equal(
    stage3.entries[0].id,
    repoId("github.com/other/skills", "skills/unrelated-skill"),
  );
  assert.equal(stage3.rejected.length, 1);
  assert.equal(stage3.rejected[0].skill, "tagged-skill");
});
