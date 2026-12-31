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
  name: "sample-skill",
  listingUrl,
  scores: [],
  ...overrides,
});

const repoSkillId = (repo, skillPath) =>
  `skill:${JSON.stringify(["repo", repo, skillPath])}`;

const SCOPE = "search:local";

test("private memory-only observation protects saved public version, excludes identity from shareable results, and drops temporary metadata across reopen", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);

  const sharedRepo = "github.com/example-org/audit-kit";
  const sharedPath = "skills/audit";
  const sharedId = repoSkillId(sharedRepo, sharedPath);

  const publicDescription = "Saved public baseline for repository audits.";
  const tempDescription =
    "Temporary confidential canaryphrase release check workflow.";
  const tempVersion = "9.9.9";

  const publicPage = combineSearchResults({
    found: [
      {
        source: "public-source",
        more: false,
        results: [
          listing("public-source", "https://public.example/audit", {
            name: "public-audit",
            repo: sharedRepo,
            path: sharedPath,
            description: publicDescription,
            sourceVersion: "1.0.0",
            tags: ["publictag", "baseline"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const savedBatch = await ingestSearchBatch(index, SCOPE, publicPage, {
    mayBeSaved: true,
    private: false,
  });
  assert.equal(savedBatch.rejected.length, 0);
  assert.equal(savedBatch.entries.length, 1);

  assert.equal(index.get(sharedId)?.version, "1.0.0");
  assert.equal(index.get(sharedId)?.private, false);
  assert.equal(index.get(sharedId)?.mayBeSaved, true);
  assert.deepEqual(
    index.shareable().map((entry) => entry.id),
    [sharedId],
  );
  assert.deepEqual(
    searchIndex(index.shareable(), { text: "publictag" }).hits.map(
      (hit) => hit.id,
    ),
    [sharedId],
  );

  // Ingest a private, memory-only observation under the same identity and scope
  // with distinctive task words and a different version.
  const privateEphemeralPage = combineSearchResults({
    found: [
      {
        source: "ephemeral-source",
        more: false,
        results: [
          listing("ephemeral-source", "https://private.example/audit", {
            name: "ephemeral-canary-override",
            repo: sharedRepo,
            path: sharedPath,
            description: tempDescription,
            sourceVersion: tempVersion,
            tags: ["ephemeraltag", "canarytag"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const tempBatch = await ingestSearchBatch(
    index,
    SCOPE,
    privateEphemeralPage,
    {
      mayBeSaved: false,
      private: true,
    },
  );
  assert.equal(tempBatch.rejected.length, 0);
  assert.equal(tempBatch.entries.length, 1);

  const checkProtectedState = (view, label) => {
    const entry = view.get(sharedId);
    assert.ok(entry, `${label}: saved identity should still exist`);
    assert.equal(
      entry.version,
      "1.0.0",
      `${label}: protected saved version should survive`,
    );
    assert.equal(
      entry.private,
      true,
      `${label}: incoming private flag should mark the identity private`,
    );
    assert.equal(
      entry.mayBeSaved,
      true,
      `${label}: saved copy should remain marked saveable`,
    );
    assert.equal(
      entry.description,
      publicDescription,
      `${label}: saved description should survive`,
    );
    assert.deepEqual(
      entry.sourceTags,
      ["baseline", "publictag"],
      `${label}: saved tags should survive without temporary tags`,
    );
    assert.deepEqual(
      entry.sources.value,
      ["public-source"],
      `${label}: saved provenance should survive without temporary source`,
    );

    const details = entryDetails(view.all(), sharedId);
    assert.ok(details, `${label}: local query details should find identity`);
    assert.equal(details.version, "1.0.0");
    assert.equal(details.private, true);
    assert.equal(details.description, publicDescription);
    assert.deepEqual(details.sourceTags, ["baseline", "publictag"]);

    assert.equal(
      entryDetails(view.shareable(), sharedId),
      undefined,
      `${label}: private identity must be excluded from shareable details`,
    );
    assert.deepEqual(
      view.shareable(),
      [],
      `${label}: shareable results must exclude the identity`,
    );

    assert.deepEqual(
      searchIndex(view.all(), { text: "publictag" }).hits.map((hit) => hit.id),
      [sharedId],
      `${label}: saved metadata remains searchable locally`,
    );
    assert.equal(
      searchIndex(view.shareable(), { text: "publictag" }).total,
      0,
      `${label}: private identity is excluded from shareable search`,
    );

    for (const term of [
      "canaryphrase",
      "ephemeraltag",
      "canarytag",
      "ephemeral-canary-override",
      "ephemeral-source",
    ]) {
      assert.equal(
        searchIndex(view.all(), { text: term }).total,
        0,
        `${label}: temporary term "${term}" must not be searchable in saved metadata`,
      );
      assert.equal(
        searchIndex(view.shareable(), { text: term }).total,
        0,
        `${label}: temporary term "${term}" must not appear in shareable search`,
      );
    }
  };

  checkProtectedState(index, "before reopen");

  const rawSaved = stored.getText();
  assert.ok(rawSaved, "saved index file should exist");
  for (const forbidden of [
    tempDescription,
    "canaryphrase",
    "ephemeraltag",
    "canarytag",
    "ephemeral-canary-override",
    "ephemeral-source",
    tempVersion,
  ]) {
    assert.equal(
      rawSaved.includes(forbidden),
      false,
      `saved file must not contain "${forbidden}"`,
    );
  }
  const parsed = JSON.parse(rawSaved);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].scope, SCOPE);
  assert.equal(parsed.records[0].entry.id, sharedId);
  assert.equal(parsed.records[0].entry.version, "1.0.0");
  assert.equal(parsed.records[0].entry.private, true);

  index = await openLocalIndex(stored.file);
  checkProtectedState(index, "after reopen");
});

test("previously unseen private memory-only observation is visible locally before reopen and absent after reopen", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);

  const unseenRepo = "github.com/example-org/unseen-kit";
  const unseenPath = "skills/draft-check";
  const unseenId = repoSkillId(unseenRepo, unseenPath);

  const tempDescription = "Unseen private draft for stealthlaunch checklist.";
  const unseenPage = combineSearchResults({
    found: [
      {
        source: "unseen-private-source",
        more: false,
        results: [
          listing("unseen-private-source", "https://private.example/draft", {
            name: "stealth-draft",
            repo: unseenRepo,
            path: unseenPath,
            description: tempDescription,
            sourceVersion: "3.0.0",
            tags: ["unseenprivatetag", "stealthlaunch"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const batch = await ingestSearchBatch(index, SCOPE, unseenPage, {
    mayBeSaved: false,
    private: true,
  });
  assert.equal(batch.rejected.length, 0);
  assert.equal(batch.entries.length, 1);

  // Visible in local memory before reopen, excluded from shareable results.
  const tempEntry = index.get(unseenId);
  assert.ok(tempEntry);
  assert.equal(tempEntry.version, "3.0.0");
  assert.equal(tempEntry.private, true);
  assert.equal(tempEntry.mayBeSaved, false);
  assert.equal(tempEntry.description, tempDescription);
  assert.deepEqual(tempEntry.sourceTags, ["stealthlaunch", "unseenprivatetag"]);

  const localDetails = entryDetails(index.all(), unseenId);
  assert.ok(localDetails);
  assert.equal(localDetails.version, "3.0.0");
  assert.equal(localDetails.private, true);
  assert.equal(localDetails.mayBeSaved, false);
  assert.equal(entryDetails(index.shareable(), unseenId), undefined);
  assert.deepEqual(index.shareable(), []);

  assert.deepEqual(
    searchIndex(index.all(), { text: "stealthlaunch" }).hits.map(
      (hit) => hit.id,
    ),
    [unseenId],
  );
  assert.deepEqual(
    searchIndex(index.all(), { text: "unseenprivatetag" }).hits.map(
      (hit) => hit.id,
    ),
    [unseenId],
  );
  assert.equal(
    searchIndex(index.shareable(), { text: "stealthlaunch" }).total,
    0,
  );
  assert.equal(
    searchIndex(index.shareable(), { text: "unseenprivatetag" }).total,
    0,
  );

  // Never written to the saved file.
  const rawSaved = stored.getText();
  assert.ok(rawSaved, "saved index file should exist");
  for (const forbidden of [
    tempDescription,
    "stealthlaunch",
    "unseenprivatetag",
    "stealth-draft",
    "unseen-private-source",
    "3.0.0",
  ]) {
    assert.equal(
      rawSaved.includes(forbidden),
      false,
      `saved file must not contain "${forbidden}"`,
    );
  }
  assert.deepEqual(JSON.parse(rawSaved).records, []);

  // Reopening from storage discards the unseen memory-only observation.
  index = await openLocalIndex(stored.file);
  assert.equal(index.get(unseenId), undefined);
  assert.deepEqual(index.all(), []);
  assert.deepEqual(index.shareable(), []);
  assert.equal(entryDetails(index.all(), unseenId), undefined);
  assert.equal(searchIndex(index.all(), { text: "stealthlaunch" }).total, 0);
  assert.equal(searchIndex(index.all(), { text: "unseenprivatetag" }).total, 0);
});
