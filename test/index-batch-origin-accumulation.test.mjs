import assert from "node:assert/strict";
import test from "node:test";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
} from "../packages/core/src/index-search-batches.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function memoryFile(initial) {
  let text = initial;
  let writes = 0;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        writes += 1;
        text = value;
      },
    },
    getText() {
      return text;
    },
    getWrites() {
      return writes;
    },
  };
}

function makeListing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "shared-skill",
    listingUrl,
    scores: [],
    ...overrides,
  };
}

function makeFragment(id, name, origin, foundOn, listings) {
  return { id, name, origin, foundOn, listings };
}

test("large fragmented batch with namesakes, repeated sites, skipped sources, and conflicting metadata matches pregrouped input", async () => {
  const fragmentCount = 1500;
  const targetOrigin = {
    repo: "github.com/example-org/shared-skills",
    path: "skills/shared-skill",
  };
  const fallbackUrl = "https://catalog.example/fallback-skill";
  const siteCycle = ["site-c", "site-a", "site-b", "site-a", "site-c"];

  const fragmentedResults = [];
  const targetListings = [];
  const fallbackListings = [];

  for (let i = 0; i < fragmentCount; i += 1) {
    const site = siteCycle[i % siteCycle.length];
    const targetListing = makeListing(
      site,
      `https://${site}.example/shared/${i}`,
      {
        name: i === 0 ? "primary-name" : `alias-name-${i}`,
        repo: targetOrigin.repo,
        path: targetOrigin.path,
        description: i === 0 ? "first description" : `later description ${i}`,
        provider: i === 0 ? "first-provider" : `later-provider-${i}`,
        sourceVersion: i % 2 === 0 ? "1.0.0" : "2.0.0",
        tags: i % 3 === 0 ? ["alpha", "common"] : ["beta", "common"],
        categories: i % 2 === 0 ? ["cat-a"] : ["cat-b"],
      },
    );
    targetListings.push(targetListing);
    fragmentedResults.push(
      makeFragment(
        `frag-target-${i}`,
        i === 0 ? "primary-name" : `alias-name-${i}`,
        targetOrigin,
        [site, "site-a", site],
        [targetListing],
      ),
    );

    if (i % 50 === 0) {
      const idx = i / 50;
      fragmentedResults.push(
        makeFragment(
          `namesake-${idx}`,
          "primary-name",
          {
            repo: `github.com/example-org/namesake-${idx}`,
            path: "skills/shared-skill",
          },
          ["site-d"],
          [
            makeListing("site-d", `https://site-d.example/namesake/${idx}`, {
              name: "primary-name",
              repo: `github.com/example-org/namesake-${idx}`,
              path: "skills/shared-skill",
              sourceVersion: `0.${idx}.0`,
            }),
          ],
        ),
      );
    }

    if (i % 100 === 0) {
      const fallbackSite = siteCycle[(i / 100) % siteCycle.length];
      const fallbackListing = makeListing(fallbackSite, fallbackUrl, {
        name: i === 0 ? "fallback-skill" : `fallback-alias-${i}`,
        sourceVersion: "3.0.0",
        tags: ["url-only"],
      });
      fallbackListings.push(fallbackListing);
      fragmentedResults.push(
        makeFragment(
          `frag-fallback-${i}`,
          i === 0 ? "fallback-skill" : `fallback-alias-${i}`,
          i === 0 ? null : { repo: "github.com/example-org/no-path-only" },
          [fallbackSite, fallbackSite],
          [fallbackListing],
        ),
      );
    }
  }

  const pregroupedResults = [];
  let insertedTarget = false;
  let insertedFallback = false;
  for (const item of fragmentedResults) {
    if (
      item.origin?.repo === targetOrigin.repo &&
      item.origin?.path === targetOrigin.path
    ) {
      if (!insertedTarget) {
        insertedTarget = true;
        pregroupedResults.push(
          makeFragment(
            "grouped-target",
            "primary-name",
            targetOrigin,
            ["site-a", "site-b", "site-c"],
            targetListings,
          ),
        );
      }
      continue;
    }
    if (
      item.origin === null ||
      (item.origin.repo && item.origin.path === undefined)
    ) {
      if (!insertedFallback) {
        insertedFallback = true;
        pregroupedResults.push(
          makeFragment(
            "grouped-fallback",
            "fallback-skill",
            null,
            ["site-a", "site-b", "site-c"],
            fallbackListings,
          ),
        );
      }
      continue;
    }
    pregroupedResults.push(item);
  }

  const skipped = [
    { source: "site-z", reason: "timeout", message: "Source timed out." },
  ];
  const moreSources = ["site-a", "site-c"];
  const permissions = { mayBeSaved: true, private: false };

  const fragmentedStore = memoryFile();
  const pregroupedStore = memoryFile();
  const fragmentedIndex = await openLocalIndex(fragmentedStore.file);
  const pregroupedIndex = await openLocalIndex(pregroupedStore.file);

  const fragmentedResult = await ingestSearchBatch(
    fragmentedIndex,
    "search:test",
    { results: fragmentedResults, moreSources, skipped },
    permissions,
  );
  const pregroupedResult = await ingestSearchBatch(
    pregroupedIndex,
    "search:test",
    { results: pregroupedResults, moreSources, skipped },
    permissions,
  );

  assert.deepEqual(fragmentedResult, pregroupedResult);
  assert.deepEqual(fragmentedIndex.all(), pregroupedIndex.all());
  assert.equal(fragmentedStore.getText(), pregroupedStore.getText());
  assert.equal(fragmentedStore.getWrites(), 1);
  assert.equal(pregroupedStore.getWrites(), 1);

  const targetId = `skill:${JSON.stringify(["repo", targetOrigin.repo, targetOrigin.path])}`;
  const targetEntry = fragmentedIndex.get(targetId);
  assert.ok(targetEntry);
  assert.equal(targetEntry.name, "primary-name");
  assert.equal(targetEntry.description, "first description");
  assert.equal(targetEntry.provider?.value, "first-provider");
  assert.equal(targetEntry.version, undefined);
  assert.deepEqual(targetEntry.sources.value, ["site-a", "site-b", "site-c"]);
  assert.deepEqual(targetEntry.sourceTags, ["alpha", "beta", "common"]);
  assert.equal(targetEntry.category, undefined);

  const fallbackId = `skill:${JSON.stringify(["url", fallbackUrl])}`;
  const fallbackEntry = fragmentedIndex.get(fallbackId);
  assert.ok(fallbackEntry);
  assert.equal(fallbackEntry.name, "fallback-skill");
  assert.equal(fallbackEntry.version, "3.0.0");
  assert.deepEqual(fallbackEntry.sources.value, ["site-a", "site-b", "site-c"]);
});

test("accumulates a fragment with more listings than typical call-stack argument limits", () => {
  const largeCount = 150_000;
  const sharedListing = makeListing(
    "site-a",
    "https://site-a.example/huge-skill",
    {
      name: "huge-skill",
      repo: "github.com/example-org/huge",
      path: "skills/huge",
      sourceVersion: "1.0.0",
    },
  );
  const largeListings = new Array(largeCount).fill(sharedListing);

  const entries = entriesFromSearchResults(
    {
      results: [
        makeFragment(
          "huge-1",
          "huge-skill",
          { repo: "github.com/example-org/huge", path: "skills/huge" },
          ["site-a"],
          [sharedListing],
        ),
        makeFragment(
          "huge-2",
          "huge-skill",
          { repo: "github.com/example-org/huge", path: "skills/huge" },
          ["site-b", "site-a"],
          largeListings,
        ),
      ],
      moreSources: [],
      skipped: [],
    },
    { mayBeSaved: true, private: false },
  );

  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].sources.value, ["site-a", "site-b"]);
  assert.equal(entries[0].version, "1.0.0");
});

test("retains repo+path and fallback URL identity separation rules", () => {
  const entries = entriesFromSearchResults(
    {
      results: [
        makeFragment(
          "repo-a",
          "alpha",
          { repo: "github.com/example-org/one", path: "skills/a" },
          ["s1"],
          [makeListing("s1", "https://s1.example/a", { name: "alpha" })],
        ),
        makeFragment(
          "repo-b",
          "alpha-copy",
          { repo: "github.com/example-org/one", path: "skills/a" },
          ["s2"],
          [makeListing("s2", "https://s2.example/b", { name: "alpha-copy" })],
        ),
        makeFragment(
          "url-1a",
          "url-skill",
          null,
          ["s1"],
          [
            makeListing("s1", "https://shared.example/u1", {
              name: "url-skill",
            }),
          ],
        ),
        makeFragment(
          "url-1b",
          "url-skill-dup",
          { repo: "github.com/example-org/no-path" },
          ["s2"],
          [
            makeListing("s2", "https://shared.example/u1", {
              name: "url-skill-dup",
            }),
          ],
        ),
        makeFragment(
          "url-2",
          "url-skill",
          null,
          ["s3"],
          [
            makeListing("s3", "https://other.example/u2", {
              name: "url-skill",
            }),
          ],
        ),
      ],
      moreSources: [],
      skipped: [],
    },
    { mayBeSaved: true, private: false },
  );

  assert.equal(entries.length, 3);
  assert.equal(
    entries[0].id,
    `skill:${JSON.stringify(["repo", "github.com/example-org/one", "skills/a"])}`,
  );
  assert.deepEqual(entries[0].sources.value, ["s1", "s2"]);
  assert.equal(
    entries[1].id,
    `skill:${JSON.stringify(["url", "https://shared.example/u1"])}`,
  );
  assert.deepEqual(entries[1].sources.value, ["s1", "s2"]);
  assert.equal(
    entries[2].id,
    `skill:${JSON.stringify(["url", "https://other.example/u2"])}`,
  );
  assert.deepEqual(entries[2].sources.value, ["s3"]);
});

test("enforces source label count and length limits across accumulated fragments", async () => {
  const tooManyOrigin = {
    repo: "github.com/example-org/too-many-sites",
    path: "skills/many",
  };
  const manyFragments = Array.from({ length: 21 }, (_, idx) => {
    const site = `site-${String(idx).padStart(2, "0")}`;
    return makeFragment(
      `many-${idx}`,
      "many-sources-skill",
      tooManyOrigin,
      [site],
      [makeListing(site, `https://${site}.example/many`, { name: "many" })],
    );
  });

  const longLabel = "s".repeat(121);
  const longLabelOrigin = {
    repo: "github.com/example-org/long-label",
    path: "skills/long",
  };
  const validOrigin = {
    repo: "github.com/example-org/valid",
    path: "skills/valid",
  };

  const store = memoryFile();
  const index = await openLocalIndex(store.file);
  const result = await ingestSearchBatch(
    index,
    "search:limits",
    {
      results: [
        ...manyFragments,
        makeFragment(
          "long-1",
          "long-source-skill",
          longLabelOrigin,
          [longLabel],
          [
            makeListing("site-ok", "https://ok.example/long", {
              name: "long-source-skill",
            }),
          ],
        ),
        makeFragment(
          "valid-1",
          "valid-skill",
          validOrigin,
          ["site-ok"],
          [
            makeListing("site-ok", "https://ok.example/valid", {
              name: "valid-skill",
            }),
          ],
        ),
      ],
      moreSources: [],
      skipped: [],
    },
    { mayBeSaved: true, private: false },
  );

  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].name, "valid-skill");
  assert.deepEqual(result.rejected, [
    {
      skill: "many-sources-skill",
      reason: "lists may contain at most 20 labels",
    },
    {
      skill: "long-source-skill",
      reason: "labels may contain at most 120 characters",
    },
  ]);
  assert.equal(index.all().length, 1);
  assert.equal(
    index.get(
      `skill:${JSON.stringify(["repo", tooManyOrigin.repo, tooManyOrigin.path])}`,
    ),
    undefined,
  );
  assert.equal(
    index.get(
      `skill:${JSON.stringify(["repo", longLabelOrigin.repo, longLabelOrigin.path])}`,
    ),
    undefined,
  );
});

test("preserves privacy flags and rejects invalid permissions without writes", async () => {
  const origin = {
    repo: "github.com/example-org/private-skill",
    path: "skills/secret",
  };
  const combined = {
    results: [
      makeFragment(
        "p-1",
        "private-skill",
        origin,
        ["site-a"],
        [
          makeListing("site-a", "https://a.example/p", {
            name: "private-skill",
          }),
        ],
      ),
      makeFragment(
        "p-2",
        "private-skill",
        origin,
        ["site-b"],
        [
          makeListing("site-b", "https://b.example/p", {
            name: "private-skill",
          }),
        ],
      ),
    ],
    moreSources: [],
    skipped: [],
  };

  const privateStore = memoryFile();
  const privateIndex = await openLocalIndex(privateStore.file);
  const privateResult = await ingestSearchBatch(
    privateIndex,
    "search:private",
    combined,
    { mayBeSaved: true, private: true },
  );
  assert.equal(privateResult.entries[0].private, true);
  assert.equal(privateResult.entries[0].mayBeSaved, true);
  assert.equal(privateIndex.all().length, 1);
  assert.equal(privateIndex.shareable().length, 0);

  const ephemeralStore = memoryFile();
  const ephemeralIndex = await openLocalIndex(ephemeralStore.file);
  const ephemeralResult = await ingestSearchBatch(
    ephemeralIndex,
    "search:ephemeral",
    combined,
    { mayBeSaved: false, private: false },
  );
  assert.equal(ephemeralResult.entries[0].mayBeSaved, false);
  assert.equal(ephemeralIndex.all().length, 1);
  assert.equal(ephemeralStore.getText().includes("private-skill"), false);

  const refusedStore = memoryFile();
  const refusedIndex = await openLocalIndex(refusedStore.file);
  await assert.rejects(
    () =>
      ingestSearchBatch(refusedIndex, "search:bad", combined, {
        mayBeSaved: "yes",
        private: false,
      }),
    TypeError,
  );
  assert.equal(refusedStore.getWrites(), 0);
  assert.equal(refusedIndex.all().length, 0);
});
