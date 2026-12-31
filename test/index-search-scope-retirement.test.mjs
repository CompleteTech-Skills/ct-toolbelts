import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { ingestSearchBatch } from "../packages/core/src/index-search-batches.ts";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function memoryFile(initial) {
  let text = initial;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        text = value;
      },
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

const repoSkillId = (repo, skillPath) =>
  `skill:${JSON.stringify(["repo", repo, skillPath])}`;

test("retiring a search scope removes its contributions without losing another scope's copy or leaking private data", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);

  const sharedRepo = "github.com/example-org/shared-kit";
  const sharedPath = "skills/shared-skill";
  const sharedId = repoSkillId(sharedRepo, sharedPath);
  const activeOnlyId = repoSkillId(
    "github.com/example-org/active-kit",
    "skills/active-only",
  );
  const retiringOnlyId = repoSkillId(
    "github.com/example-org/legacy-kit",
    "skills/legacy-only",
  );
  const privateOnlyId = repoSkillId(
    "github.com/example-org/private-kit",
    "skills/private-only",
  );

  const activeScope = "search:active";
  const retiringScope = "search:legacy";
  const privateScope = "search:private";

  // Ingest the surviving scope first so the retiring scope's shared copy
  // supplies the distinct searchable source tag on the merged view before retirement.
  const activeBatch = combineSearchResults({
    found: [
      {
        source: "active-source",
        more: false,
        results: [
          listing("active-source", "https://active.example/shared-skill", {
            name: "shared-skill",
            repo: sharedRepo,
            path: sharedPath,
            description: "Shared skill copy kept by active scope.",
            sourceVersion: "1.0.0",
            tags: ["sharedtag", "activeonlytag"],
          }),
          listing("active-source", "https://active.example/active-only", {
            name: "active-only",
            repo: "github.com/example-org/active-kit",
            path: "skills/active-only",
            description: "Skill unique to active scope.",
            sourceVersion: "2.0.0",
            tags: ["activeuniquetag"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const retiringBatch = combineSearchResults({
    found: [
      {
        source: "legacy-source",
        more: false,
        results: [
          listing("legacy-source", "https://legacy.example/shared-skill", {
            name: "shared-skill",
            repo: sharedRepo,
            path: sharedPath,
            description: "Shared skill copy from retiring legacy scope.",
            sourceVersion: "1.0.0",
            tags: ["sharedtag", "obsoletelegacytag"],
          }),
          listing("legacy-source", "https://legacy.example/legacy-only", {
            name: "legacy-only",
            repo: "github.com/example-org/legacy-kit",
            path: "skills/legacy-only",
            description: "Skill unique to retiring legacy scope.",
            sourceVersion: "0.9.0",
            tags: ["retireduniquetag"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const privateBatch = combineSearchResults({
    found: [
      {
        source: "internal-source",
        more: false,
        results: [
          listing("internal-source", "https://internal.example/private-only", {
            name: "private-only",
            repo: "github.com/example-org/private-kit",
            path: "skills/private-only",
            description: "Private internal skill.",
            sourceVersion: "1.0.0",
            tags: ["privatesecrettag"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const activeResult = await ingestSearchBatch(
    index,
    activeScope,
    activeBatch,
    { mayBeSaved: true, private: false },
  );
  const retiringResult = await ingestSearchBatch(
    index,
    retiringScope,
    retiringBatch,
    { mayBeSaved: true, private: false },
  );
  const privateResult = await ingestSearchBatch(
    index,
    privateScope,
    privateBatch,
    { mayBeSaved: true, private: true },
  );

  assert.equal(activeResult.rejected.length, 0);
  assert.equal(retiringResult.rejected.length, 0);
  assert.equal(privateResult.rejected.length, 0);

  // Confirm everything from both scopes and the private scope is present before retirement.
  assert.deepEqual(
    index.all().map((entry) => entry.id),
    [activeOnlyId, retiringOnlyId, privateOnlyId, sharedId].sort(),
  );
  assert.deepEqual(
    index.shareable().map((entry) => entry.id),
    [activeOnlyId, retiringOnlyId, sharedId].sort(),
  );
  assert.deepEqual(index.get(sharedId)?.sources.value, [
    "active-source",
    "legacy-source",
  ]);
  assert.deepEqual(index.get(sharedId)?.sourceTags, [
    "obsoletelegacytag",
    "sharedtag",
  ]);
  assert.deepEqual(
    searchIndex(index.all(), { text: "obsoletelegacytag" }).hits.map(
      (hit) => hit.id,
    ),
    [sharedId],
  );
  assert.deepEqual(
    searchIndex(index.all(), { text: "retireduniquetag" }).hits.map(
      (hit) => hit.id,
    ),
    [retiringOnlyId],
  );
  assert.deepEqual(
    searchIndex(index.all(), { text: "privatesecrettag" }).hits.map(
      (hit) => hit.id,
    ),
    [privateOnlyId],
  );
  assert.equal(
    searchIndex(index.shareable(), { text: "privatesecrettag" }).total,
    0,
  );

  // Retire the contributing scope.
  await index.replaceScope(retiringScope, []);

  const checkRetiredState = (view, label) => {
    assert.deepEqual(
      view.all().map((entry) => entry.id),
      [activeOnlyId, privateOnlyId, sharedId].sort(),
      `${label}: all() should keep active and private entries only`,
    );
    assert.deepEqual(
      view.shareable().map((entry) => entry.id),
      [activeOnlyId, sharedId].sort(),
      `${label}: shareable() should keep only non-private surviving entries`,
    );

    assert.equal(
      view.get(retiringOnlyId),
      undefined,
      `${label}: retired unique listing should be gone`,
    );
    assert.equal(
      entryDetails(view.all(), retiringOnlyId),
      undefined,
      `${label}: entryDetails should not find retired unique listing`,
    );

    const shared = view.get(sharedId);
    assert.ok(shared, `${label}: shared listing should remain`);
    assert.deepEqual(shared.sources.value, ["active-source"]);
    assert.deepEqual(shared.sourceTags, ["activeonlytag", "sharedtag"]);
    assert.equal(shared.description, "Shared skill copy kept by active scope.");
    assert.equal(shared.private, false);

    const sharedDetails = entryDetails(view.all(), sharedId);
    assert.ok(sharedDetails);
    assert.deepEqual(sharedDetails.sources.value, ["active-source"]);
    assert.deepEqual(sharedDetails.sourceTags, ["activeonlytag", "sharedtag"]);

    const activeOnly = view.get(activeOnlyId);
    assert.ok(activeOnly, `${label}: active unique listing should remain`);
    assert.deepEqual(activeOnly.sources.value, ["active-source"]);
    assert.equal(activeOnly.version, "2.0.0");

    const privateOnly = view.get(privateOnlyId);
    assert.ok(privateOnly, `${label}: private listing should remain in all()`);
    assert.equal(privateOnly.private, true);

    // Obsolete search terms from the retired scope must return no hits.
    for (const term of ["obsoletelegacytag", "retireduniquetag", "legacy"]) {
      assert.equal(
        searchIndex(view.all(), { text: term }).total,
        0,
        `${label}: "${term}" should disappear from all() search`,
      );
      assert.equal(
        searchIndex(view.shareable(), { text: term }).total,
        0,
        `${label}: "${term}" should disappear from shareable() search`,
      );
    }

    // Surviving listings remain searchable.
    assert.deepEqual(
      searchIndex(view.all(), { text: "activeonlytag" }).hits.map(
        (hit) => hit.id,
      ),
      [sharedId],
    );
    assert.deepEqual(
      searchIndex(view.all(), { text: "sharedtag" }).hits.map((hit) => hit.id),
      [sharedId],
    );
    assert.deepEqual(
      searchIndex(view.all(), { text: "activeuniquetag" }).hits.map(
        (hit) => hit.id,
      ),
      [activeOnlyId],
    );
    assert.deepEqual(
      searchIndex(view.shareable(), { text: "activeonlytag" }).hits.map(
        (hit) => hit.id,
      ),
      [sharedId],
    );
    assert.deepEqual(
      searchIndex(view.shareable(), { text: "activeuniquetag" }).hits.map(
        (hit) => hit.id,
      ),
      [activeOnlyId],
    );

    // Private data remains visible in all() but excluded from shareable().
    assert.deepEqual(
      searchIndex(view.all(), { text: "privatesecrettag" }).hits.map(
        (hit) => hit.id,
      ),
      [privateOnlyId],
    );
    assert.equal(
      searchIndex(view.shareable(), { text: "privatesecrettag" }).total,
      0,
    );
  };

  checkRetiredState(index, "before reopen");

  // Reopen cleanly from the in-memory serialized index and re-verify.
  index = await openLocalIndex(stored.file);
  checkRetiredState(index, "after reopen");

  assert.equal(stored.getText().includes("obsoletelegacytag"), false);
  assert.equal(stored.getText().includes("retireduniquetag"), false);
  assert.equal(stored.getText().includes("legacy-source"), false);
});

test("retiring an unknown or already-retired scope leaves surviving and private entries intact", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);

  const publicId = repoSkillId(
    "github.com/example-org/keep-kit",
    "skills/keep-skill",
  );
  const privateId = repoSkillId(
    "github.com/example-org/priv-kit",
    "skills/priv-skill",
  );

  await ingestSearchBatch(
    index,
    "search:keep",
    combineSearchResults({
      found: [
        {
          source: "keep-source",
          more: false,
          results: [
            listing("keep-source", "https://keep.example/keep-skill", {
              name: "keep-skill",
              repo: "github.com/example-org/keep-kit",
              path: "skills/keep-skill",
              sourceVersion: "1.0.0",
              tags: ["keeptag"],
            }),
          ],
        },
      ],
      skipped: [],
    }),
    { mayBeSaved: true, private: false },
  );

  await ingestSearchBatch(
    index,
    "search:private",
    combineSearchResults({
      found: [
        {
          source: "priv-source",
          more: false,
          results: [
            listing("priv-source", "https://priv.example/priv-skill", {
              name: "priv-skill",
              repo: "github.com/example-org/priv-kit",
              path: "skills/priv-skill",
              sourceVersion: "1.0.0",
              tags: ["privtag"],
            }),
          ],
        },
      ],
      skipped: [],
    }),
    { mayBeSaved: true, private: true },
  );

  await index.replaceScope("search:never-existed", []);
  index = await openLocalIndex(stored.file);

  assert.deepEqual(
    index.all().map((entry) => entry.id),
    [publicId, privateId].sort(),
  );
  assert.deepEqual(
    index.shareable().map((entry) => entry.id),
    [publicId],
  );
  assert.deepEqual(
    searchIndex(index.all(), { text: "keeptag" }).hits.map((hit) => hit.id),
    [publicId],
  );
  assert.equal(searchIndex(index.shareable(), { text: "privtag" }).total, 0);
});

test("retiring overlapping refreshed scopes removes only withdrawn source names in either insertion order", async () => {
  const sharedId = repoSkillId(
    "github.com/example-org/shared-kit",
    "skills/shared-skill",
  );
  const firstOnlyId = repoSkillId(
    "github.com/example-org/first-kit",
    "skills/first-only",
  );
  const secondOnlyId = repoSkillId(
    "github.com/example-org/second-kit",
    "skills/second-only",
  );
  const unrelatedId = repoSkillId(
    "github.com/example-org/unrelated-kit",
    "skills/unrelated",
  );
  const firstScope = "refresh:first";
  const secondScope = "refresh:second";
  const unrelatedScope = "refresh:unrelated";

  const entry = (id, name, sources, sourceTags = []) => ({
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: sources, origin: "stated" },
    sourceTags,
    private: false,
    mayBeSaved: true,
    version: "1.0.0",
  });

  for (const insertionOrder of [
    [firstScope, secondScope],
    [secondScope, firstScope],
  ]) {
    const stored = memoryFile();
    let index = await openLocalIndex(stored.file);
    const batches = {
      [firstScope]: [
        entry(sharedId, "sharedsite", ["firstsite", "sharedsite"]),
        entry(firstOnlyId, "firstsite", ["firstsite"]),
      ],
      [secondScope]: [
        entry(sharedId, "sharedsite", ["secondsite", "sharedsite"]),
        entry(secondOnlyId, "secondsite", ["secondsite"]),
      ],
    };

    await index.refresh(unrelatedScope, [
      entry(unrelatedId, "unrelated", ["unrelated-site"], ["unrelatedmarker"]),
    ]);
    for (const scope of insertionOrder)
      await index.refresh(scope, batches[scope]);

    const assertSearch = (term, ids, label) => {
      assert.deepEqual(
        searchIndex(index.all(), { text: term }).hits.map((hit) => hit.id),
        ids,
        `${label}: all() search for ${term}`,
      );
    };
    const assertSharedSources = (expected, label) => {
      const shared = index.get(sharedId);
      assert.ok(shared, `${label}: shared entry remains`);
      assert.deepEqual(
        shared.sources.value,
        expected,
        `${label}: source labels`,
      );
      assert.equal(
        shared.sources.value.filter((source) => source === "sharedsite").length,
        expected.includes("sharedsite") ? 1 : 0,
        `${label}: sharedsite occurs once`,
      );
    };

    assertSharedSources(
      insertionOrder[0] === firstScope
        ? ["firstsite", "sharedsite", "secondsite"]
        : ["secondsite", "sharedsite", "firstsite"],
      `${insertionOrder.join(" then ")} initial`,
    );
    assertSearch("firstsite", [firstOnlyId], "before retirement");
    assertSearch("secondsite", [secondOnlyId], "before retirement");
    assertSearch("unrelatedmarker", [unrelatedId], "before retirement");
    assert.deepEqual(
      index.getOutsideScope(firstScope, sharedId)?.sources.value,
      ["secondsite", "sharedsite"],
    );
    assert.deepEqual(
      index.getOutsideScope(secondScope, sharedId)?.sources.value,
      ["firstsite", "sharedsite"],
    );

    await index.replaceScope(firstScope, []);
    assert.equal(index.get(firstOnlyId), undefined);
    assert.equal(index.getOutsideScope(firstScope, firstOnlyId), undefined);
    assertSharedSources(["secondsite", "sharedsite"], "after first retirement");
    assertSearch("firstsite", [], "after first retirement");
    assertSearch("secondsite", [secondOnlyId], "after first retirement");
    assertSearch("sharedsite", [sharedId], "after first retirement");
    assertSearch("unrelatedmarker", [unrelatedId], "after first retirement");
    assert.deepEqual(
      index.all().map((item) => item.id),
      [secondOnlyId, sharedId, unrelatedId].sort(),
    );
    assert.equal(
      index.all().filter((item) => item.id === sharedId).length,
      1,
      "all() contains the shared entry once",
    );

    index = await openLocalIndex(stored.file);
    assert.equal(
      index.get(firstOnlyId),
      undefined,
      "retirement survives reopen",
    );
    assertSharedSources(["secondsite", "sharedsite"], "after reopen");
    assertSearch("firstsite", [], "after reopen");
    assertSearch("sharedsite", [sharedId], "after reopen");
    assertSearch("unrelatedmarker", [unrelatedId], "after reopen");

    await index.refresh(secondScope, [
      entry(sharedId, "sharedsite", ["replacementsource", "sharedsite"]),
      entry(secondOnlyId, "replacementsource", ["replacementsource"]),
    ]);
    assertSharedSources(
      ["replacementsource", "sharedsite"],
      "after changed source refresh",
    );
    assertSearch("secondsite", [], "after changed source refresh");
    assertSearch(
      "replacementsource",
      [secondOnlyId],
      "after changed source refresh",
    );
    assertSearch("sharedsite", [sharedId], "after changed source refresh");
    assertSearch(
      "unrelatedmarker",
      [unrelatedId],
      "after changed source refresh",
    );
    assert.deepEqual(
      index.getOutsideScope(secondScope, sharedId)?.sources.value,
      undefined,
      "outside-scope lookup excludes the refreshed scope",
    );
    assert.equal(index.getOutsideScope(secondScope, secondOnlyId), undefined);

    await index.replaceScope(secondScope, []);
    assert.equal(
      index.get(sharedId),
      undefined,
      "last shared record is removed",
    );
    assert.equal(
      index.get(secondOnlyId),
      undefined,
      "last unique record is removed",
    );
    assert.deepEqual(
      index.all().map((item) => item.id),
      [unrelatedId],
    );
    assertSearch("replacementsource", [], "after final retirement");
    assertSearch("sharedsite", [], "after final retirement");
    assertSearch("unrelatedmarker", [unrelatedId], "after final retirement");

    index = await openLocalIndex(stored.file);
    assert.equal(
      index.get(sharedId),
      undefined,
      "final removal survives reopen",
    );
    assert.equal(
      index.get(secondOnlyId),
      undefined,
      "unique removal survives reopen",
    );
    assert.deepEqual(
      index.all().map((item) => item.id),
      [unrelatedId],
    );
    assertSearch("replacementsource", [], "after final reopen");
    assertSearch("sharedsite", [], "after final reopen");
    assertSearch("unrelatedmarker", [unrelatedId], "after final reopen");
  }
});
