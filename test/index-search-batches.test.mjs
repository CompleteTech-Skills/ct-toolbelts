import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
  mergedSkillToListing,
} from "../packages/core/src/index-search-batches.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function memoryFile(initial) {
  let text = initial;
  let fail = false;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        if (fail) throw new Error("write failed");
        text = value;
      },
    },
    setFail(value) {
      fail = value;
    },
    getText() {
      return text;
    },
  };
}

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl,
  scores: [],
  ...overrides,
});

test("ingests successive pages incrementally, preserves provenance across duplicate sites, and handles version changes across reopen", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);

  const page1 = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: true,
        results: [
          listing("alpha", "https://alpha.example/deploy", {
            name: "deploy-check",
            repo: "github.com/team/skills",
            path: "skills/deploy-check",
            description: "Check deploy config before release.",
            provider: "team",
            sourceVersion: "1.0.0",
            tags: ["deploy", "ci"],
            categories: ["infrastructure"],
          }),
          listing("alpha", "https://alpha.example/only-alpha", {
            name: "alpha-only",
            repo: "github.com/team/alpha",
            path: "skills/alpha-only",
            sourceVersion: "0.1.0",
          }),
        ],
      },
      {
        source: "beta",
        more: false,
        results: [
          listing("beta", "https://beta.example/deploy", {
            name: "deploy-check",
            repo: "github.com/TEAM/skills",
            path: "skills/deploy-check",
            sourceVersion: "1.0.0",
            tags: ["release", "ci"],
            categories: ["infrastructure"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const firstResult = await ingestSearchBatch(index, "search:public", page1, {
    mayBeSaved: true,
    private: false,
  });

  assert.equal(firstResult.entries.length, 2);
  assert.deepEqual(firstResult.moreSources, ["alpha"]);
  assert.deepEqual(firstResult.skipped, []);

  const deployId = `skill:${JSON.stringify(["repo", "github.com/team/skills", "skills/deploy-check"])}`;
  const alphaOnlyId = `skill:${JSON.stringify(["repo", "github.com/team/alpha", "skills/alpha-only"])}`;

  const deployEntry = index.get(deployId);
  assert.ok(deployEntry);
  assert.equal(deployEntry.version, "1.0.0");
  assert.equal(deployEntry.provider?.value, "team");
  assert.equal(deployEntry.category?.value, "infrastructure");
  assert.deepEqual(deployEntry.sources.value, ["alpha", "beta"]);
  assert.equal(deployEntry.sources.origin, "stated");
  assert.deepEqual(deployEntry.sourceTags, ["ci", "deploy", "release"]);
  assert.equal(deployEntry.private, false);
  assert.equal(deployEntry.mayBeSaved, true);

  // Page 2 is partial (beta timed out) and introduces a new skill plus a newer version of deploy-check.
  const page2 = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/deploy", {
            name: "deploy-check",
            repo: "github.com/team/skills",
            path: "skills/deploy-check",
            description: "Updated deploy checker.",
            sourceVersion: "2.0.0",
          }),
          listing("alpha", "https://alpha.example/url-only", {
            name: "url-only-skill",
            sourceVersion: "1.2.3",
          }),
        ],
      },
    ],
    skipped: [
      {
        source: "beta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });

  const secondResult = await ingestSearchBatch(index, "search:public", page2, {
    mayBeSaved: true,
    private: false,
  });

  assert.equal(secondResult.entries.length, 2);
  assert.deepEqual(secondResult.skipped, [
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  // Earlier entry from page 1 must NOT be deleted because page 2 was partial.
  assert.ok(index.get(alphaOnlyId));
  assert.equal(index.get(deployId)?.version, "2.0.0");
  assert.equal(index.get(deployId)?.description, "Updated deploy checker.");

  const urlOnlyId = `skill:${JSON.stringify(["url", "https://alpha.example/url-only"])}`;
  assert.equal(index.get(urlOnlyId)?.version, "1.2.3");

  // Private batch ingested separately must stay out of shareable() after reopen.
  const privateBatch = combineSearchResults({
    found: [
      {
        source: "internal",
        more: false,
        results: [
          listing("internal", "https://internal.example/secret-tool", {
            name: "secret-tool",
            repo: "github.com/team/private",
            path: "skills/secret-tool",
            sourceVersion: "0.5.0",
          }),
        ],
      },
    ],
    skipped: [],
  });

  await ingestSearchBatch(index, "search:private", privateBatch, {
    mayBeSaved: true,
    private: true,
  });

  // Unsaveable batch stays in memory only and does not persist across reopen.
  const ephemeralBatch = combineSearchResults({
    found: [
      {
        source: "temp",
        more: false,
        results: [
          listing("temp", "https://temp.example/ephemeral", {
            name: "ephemeral-skill",
            repo: "github.com/team/temp",
            path: "skills/ephemeral",
            description: "DO NOT PERSIST",
            sourceVersion: "9.9.9",
          }),
        ],
      },
    ],
    skipped: [],
  });

  await ingestSearchBatch(index, "search:temp", ephemeralBatch, {
    mayBeSaved: false,
    private: false,
  });

  const ephemeralId = `skill:${JSON.stringify(["repo", "github.com/team/temp", "skills/ephemeral"])}`;
  const privateId = `skill:${JSON.stringify(["repo", "github.com/team/private", "skills/secret-tool"])}`;

  assert.ok(index.get(ephemeralId));
  assert.equal(stored.getText().includes("DO NOT PERSIST"), false);
  assert.equal(stored.getText().includes("ephemeral-skill"), false);

  // Reopen from storage and inspect all() and shareable().
  index = await openLocalIndex(stored.file);

  assert.deepEqual(
    index.all().map((item) => item.id),
    [alphaOnlyId, privateId, deployId, urlOnlyId].sort(),
  );
  assert.deepEqual(
    index.shareable().map((item) => item.id),
    [alphaOnlyId, deployId, urlOnlyId].sort(),
  );
  assert.equal(index.get(deployId)?.version, "2.0.0");
  assert.equal(index.get(privateId)?.private, true);
  assert.equal(index.get(ephemeralId), undefined);
});

test("omits version when duplicate sites disagree on sourceVersion and keeps unique agreed version", () => {
  const conflicting = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/tool", {
            repo: "github.com/team/repo",
            path: "skills/tool",
            sourceVersion: "1.0.0",
          }),
        ],
      },
      {
        source: "beta",
        more: false,
        results: [
          listing("beta", "https://beta.example/tool", {
            repo: "github.com/team/repo",
            path: "skills/tool",
            sourceVersion: "2.0.0",
          }),
        ],
      },
    ],
    skipped: [],
  });

  const mappedConflict = mergedSkillToListing(conflicting.results[0]);
  assert.equal(mappedConflict.version, undefined);
  assert.deepEqual(mappedConflict.sources, ["alpha", "beta"]);

  const agreed = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/tool", {
            repo: "github.com/team/repo",
            path: "skills/tool",
            sourceVersion: " 1.4.0 ",
          }),
        ],
      },
      {
        source: "beta",
        more: false,
        results: [
          listing("beta", "https://beta.example/tool", {
            repo: "github.com/team/repo",
            path: "skills/tool",
            sourceVersion: "1.4.0",
          }),
        ],
      },
      {
        source: "gamma",
        more: false,
        results: [
          listing("gamma", "https://gamma.example/tool", {
            repo: "github.com/team/repo",
            path: "skills/tool",
          }),
        ],
      },
    ],
    skipped: [],
  });

  const mappedAgreed = mergedSkillToListing(agreed.results[0]);
  assert.equal(mappedAgreed.version, "1.4.0");
  assert.deepEqual(mappedAgreed.sources, ["alpha", "beta", "gamma"]);
});

test("keeps an existing saved version when a page reports conflicting versions", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);
  const saved = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/tool", {
            repo: "github.com/team/repo",
            path: "skills/tool",
            description: "Saved description.",
            sourceVersion: "1.0.0",
          }),
        ],
      },
    ],
    skipped: [],
  });
  await ingestSearchBatch(index, "saved", saved, {
    mayBeSaved: true,
    private: false,
  });

  const conflicting = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/tool", {
            repo: "github.com/team/repo",
            path: "skills/tool",
            sourceVersion: "1.0.0",
          }),
        ],
      },
      {
        source: "beta",
        more: false,
        results: [
          listing("beta", "https://beta.example/tool", {
            repo: "github.com/team/repo",
            path: "skills/tool",
            sourceVersion: "2.0.0",
          }),
        ],
      },
    ],
    skipped: [],
  });
  const result = await ingestSearchBatch(index, "search", conflicting, {
    mayBeSaved: true,
    private: false,
  });

  const id = `skill:${JSON.stringify(["repo", "github.com/team/repo", "skills/tool"])}`;
  assert.equal(result.entries[0].version, "1.0.0");
  assert.equal(index.get(id)?.version, "1.0.0");
  assert.equal(index.get(id)?.description, "Saved description.");
  index = await openLocalIndex(stored.file);
  assert.equal(index.get(id)?.version, "1.0.0");
  assert.equal(index.get(id)?.description, "Saved description.");
  assert.equal(stored.getText().includes('"scope":"saved"'), true);
});

test("keeps saved versions when a search result has no version or a different version", async () => {
  for (const savedVersion of ["1.0.0", undefined]) {
    const stored = memoryFile();
    let index = await openLocalIndex(stored.file);
    const saved = combineSearchResults({
      found: [
        {
          source: "saved-site",
          more: false,
          results: [
            listing("saved-site", "https://saved.example/tool", {
              repo: "github.com/team/version-policy",
              path: "skills/tool",
              description: "Saved copy.",
              ...(savedVersion === undefined
                ? {}
                : { sourceVersion: savedVersion }),
            }),
          ],
        },
      ],
      skipped: [],
    });
    await ingestSearchBatch(index, "saved", saved, {
      mayBeSaved: true,
      private: false,
    });

    const search = combineSearchResults({
      found: [
        {
          source: "search-site",
          more: false,
          results: [
            listing("search-site", "https://search.example/tool", {
              repo: "github.com/team/version-policy",
              path: "skills/tool",
              description: "Search copy.",
              sourceVersion: savedVersion === undefined ? "2.0.0" : undefined,
            }),
          ],
        },
      ],
      skipped: [],
    });
    const result = await ingestSearchBatch(index, "search", search, {
      mayBeSaved: true,
      private: false,
    });

    const id = `skill:${JSON.stringify(["repo", "github.com/team/version-policy", "skills/tool"])}`;
    assert.equal(result.entries[0].version, savedVersion);
    assert.equal(index.get(id)?.version, savedVersion);
    assert.equal(
      JSON.parse(stored.getText()).records.find(
        (item) => item.scope === "saved",
      )?.entry.description,
      "Saved copy.",
    );
    index = await openLocalIndex(stored.file);
    assert.equal(index.get(id)?.version, savedVersion);
    const savedRecord = JSON.parse(stored.getText()).records.find(
      (item) => item.scope === "saved",
    );
    assert.equal(savedRecord?.entry.version, savedVersion);
    assert.equal(savedRecord?.entry.description, "Saved copy.");
  }
});

test("unsaveable copies cannot supply versions that evict saved records", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);
  const id = `skill:${JSON.stringify(["repo", "github.com/team/saved-version", "skills/tool"])}`;
  const batch = (source, version) =>
    combineSearchResults({
      found: [
        {
          source,
          more: false,
          results: [
            listing(source, `https://${source}.example/tool`, {
              repo: "github.com/team/saved-version",
              path: "skills/tool",
              ...(version === undefined ? {} : { sourceVersion: version }),
            }),
          ],
        },
      ],
      skipped: [],
    });

  await ingestSearchBatch(index, "saved", batch("saved-site", undefined), {
    mayBeSaved: true,
    private: false,
  });
  await ingestSearchBatch(index, "temp", batch("temp-site", "2.0.0"), {
    mayBeSaved: false,
    private: false,
  });
  await ingestSearchBatch(index, "public", batch("public-site", "1.0.0"), {
    mayBeSaved: true,
    private: false,
  });

  assert.equal(index.get(id)?.version, undefined);
  assert.equal(index.get(id)?.sources.value.includes("temp-site"), false);
  const savedRecord = JSON.parse(stored.getText()).records.find(
    (record) => record.scope === "saved",
  );
  assert.equal(savedRecord?.entry.id, id);
  assert.equal(savedRecord?.entry.version, undefined);

  index = await openLocalIndex(stored.file);
  assert.equal(index.get(id)?.version, undefined);
  assert.deepEqual(
    JSON.parse(stored.getText())
      .records.map((record) => record.scope)
      .sort(),
    ["public", "saved"],
  );
});

test("requires explicit boolean permissions and leaves index untouched on refusal or invalid input", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);

  const existing = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/existing", {
            name: "existing",
          }),
        ],
      },
    ],
    skipped: [],
  });

  await ingestSearchBatch(index, "search:public", existing, {
    mayBeSaved: true,
    private: false,
  });
  const before = stored.getText();

  const next = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/new", { name: "new" }),
        ],
      },
    ],
    skipped: [],
  });

  for (const bad of [
    undefined,
    null,
    {},
    { mayBeSaved: true },
    { private: false },
    { mayBeSaved: "true", private: false },
    { mayBeSaved: true, private: 0 },
  ]) {
    assert.throws(() => entriesFromSearchResults(next, bad), TypeError);
    await assert.rejects(
      ingestSearchBatch(index, "search:public", next, bad),
      TypeError,
    );
  }

  assert.equal(stored.getText(), before);
  assert.equal(index.all().length, 1);

  // Invalid batch entry fails before modifying index or storage.
  const badBatch = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [listing("alpha", "   ", { name: "bad-url" })],
      },
    ],
    skipped: [],
  });

  const rejectedBatch = await ingestSearchBatch(
    index,
    "search:public",
    badBatch,
    {
      mayBeSaved: true,
      private: false,
    },
  );
  assert.deepEqual(rejectedBatch.entries, []);
  assert.equal(rejectedBatch.rejected.length, 1);
  assert.equal(stored.getText(), before);
  assert.equal(index.all().length, 1);

  // Write failure propagates and leaves prior state intact.
  stored.setFail(true);
  await assert.rejects(
    ingestSearchBatch(index, "search:public", next, {
      mayBeSaved: true,
      private: false,
    }),
    /write failed/,
  );
  assert.equal(stored.getText(), before);
  assert.equal(index.all().length, 1);
});

test("coalesces repo-less results with the same URL and omits conflicting versions", () => {
  const combined = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://reg.example/skill/x", {
            sourceVersion: "1.0.0",
            description: "from alpha",
          }),
        ],
      },
      {
        source: "beta",
        more: false,
        results: [
          listing("beta", "https://reg.example/skill/x", {
            sourceVersion: "2.0.0",
            description: "from beta",
          }),
        ],
      },
    ],
    skipped: [],
  });

  const entries = entriesFromSearchResults(combined, {
    mayBeSaved: true,
    private: false,
  });

  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].sources.value, ["alpha", "beta"]);
  assert.equal(entries[0].version, undefined);
  assert.equal(entries[0].description, "from alpha");
});

test("rejects only skills with more than 20 distinct sources, tags, or categories", () => {
  const manySources = Array.from({ length: 21 }, (_, i) =>
    listing(`s-${String(i).padStart(2, "0")}`, `https://s-${i}.example/x`, {
      repo: "github.com/team/many",
      path: "skills/many",
    }),
  );
  const combinedSources = combineSearchResults({
    found: manySources.map((item) => ({
      source: item.source,
      more: false,
      results: [item],
    })),
    skipped: [],
  });
  assert.deepEqual(
    entriesFromSearchResults(combinedSources, {
      mayBeSaved: false,
      private: false,
    }),
    [],
  );

  for (const field of ["tags", "categories"]) {
    const values = Array.from({ length: 21 }, (_, i) => `${field}-${i}`);
    const combined = combineSearchResults({
      found: [
        {
          source: "one",
          more: false,
          results: [
            listing("one", "https://one.example/x", { [field]: values }),
          ],
        },
      ],
      skipped: [],
    });
    assert.deepEqual(
      entriesFromSearchResults(combined, {
        mayBeSaved: false,
        private: false,
      }),
      [],
      `${field} should reject its skill when over limit`,
    );
  }
});

test("reports invalid labels per skill and ingests valid skills on the same page", async () => {
  const longTag = `${"t".repeat(120)}tail`;
  const longCategory = `${"c".repeat(120)}tail`;
  const combined = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/long-labels", {
            tags: [longTag],
            categories: [longCategory],
          }),
        ],
      },
      {
        source: "beta",
        more: false,
        results: [
          listing("beta", "https://beta.example/valid", {
            name: "valid-skill",
          }),
        ],
      },
    ],
    skipped: [],
  });

  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  const result = await ingestSearchBatch(index, "search", combined, {
    mayBeSaved: true,
    private: false,
  });
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].name, "valid-skill");
  assert.deepEqual(result.rejected, [
    {
      skill: "shared-skill",
      reason: "labels may contain at most 120 characters",
    },
  ]);
  assert.equal(index.all().length, 1);

  const longSource = combineSearchResults({
    found: [
      {
        source: "s".repeat(121),
        more: false,
        results: [listing("s".repeat(121), "https://alpha.example/source")],
      },
    ],
    skipped: [],
  });
  const longSourceResult = await ingestSearchBatch(
    index,
    "search",
    longSource,
    {
      mayBeSaved: true,
      private: false,
    },
  );
  assert.equal(longSourceResult.entries.length, 0);
  assert.equal(longSourceResult.rejected.length, 1);
  assert.equal(index.all().length, 1);
});
