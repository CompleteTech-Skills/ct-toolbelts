import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { ingestSearchBatch } from "../packages/core/src/index-search-batches.ts";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const TARGET_REPO = "github.com/example-org/version-lab";
const TARGET_PATH = "skills/field-retirement";
const TARGET_ID = `skill:${JSON.stringify(["repo", TARGET_REPO, TARGET_PATH])}`;

const NEIGHBOUR_REPO = "github.com/example-org/version-lab";
const NEIGHBOUR_PATH = "skills/steady-neighbour";
const NEIGHBOUR_ID = `skill:${JSON.stringify(["repo", NEIGHBOUR_REPO, NEIGHBOUR_PATH])}`;

const OLD_DESCRIPTION = "Inspects legacy zephyrmetrics manifests for drift.";
const OLD_TAG = "zephyrmetrics";
const OLD_CATEGORY = "security";
const OLD_PROVIDER = "example-legacy-team";
const NEIGHBOUR_DESCRIPTION = "Audits evergreen cobaltledger release notes.";
const NEIGHBOUR_TAG = "cobaltledger";

function listing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "field-retirement",
    listingUrl,
    scores: [],
    ...overrides,
  };
}

function memoryIndexFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
}

async function withPersistedIndexFile(run) {
  const rawFolder = await mkdtemp(
    path.join(os.tmpdir(), "index-version-retirement-"),
  );
  const folder = await realpath(rawFolder);
  const filename = path.join(folder, "index.json");
  try {
    await run(nodeIndexFile(filename));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function verifyVersionFieldRetirement(file) {
  const scope = "search:public";
  const permissions = { mayBeSaved: true, private: false };

  let index = await openLocalIndex(file);

  // Initial batch: target listing supplies version 1.0.0 with optional fields,
  // alongside an unchanged neighbouring listing.
  const initialBatch = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/field-retirement", {
            repo: TARGET_REPO,
            path: TARGET_PATH,
            description: OLD_DESCRIPTION,
            provider: OLD_PROVIDER,
            sourceVersion: "1.0.0",
            tags: [OLD_TAG, "obsoletetag"],
            categories: [OLD_CATEGORY],
          }),
          listing("alpha", "https://alpha.example/steady-neighbour", {
            name: "steady-neighbour",
            repo: NEIGHBOUR_REPO,
            path: NEIGHBOUR_PATH,
            description: NEIGHBOUR_DESCRIPTION,
            provider: "example-neighbour-team",
            sourceVersion: "1.0.0",
            tags: [NEIGHBOUR_TAG],
            categories: ["testing-and-quality"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const initialIngest = await ingestSearchBatch(
    index,
    scope,
    initialBatch,
    permissions,
  );
  assert.equal(initialIngest.entries.length, 2);
  assert.deepEqual(initialIngest.rejected, []);

  // Before replacement: distinctive old fields match in search and entry details.
  const beforeEntries = index.all();
  const beforeTarget = entryDetails(beforeEntries, TARGET_ID);
  assert.ok(beforeTarget);
  assert.equal(beforeTarget.version, "1.0.0");
  assert.equal(beforeTarget.description, OLD_DESCRIPTION);
  assert.deepEqual(beforeTarget.provider, {
    value: OLD_PROVIDER,
    origin: "stated",
  });
  assert.deepEqual(beforeTarget.category, {
    value: OLD_CATEGORY,
    origin: "stated",
  });
  assert.deepEqual(beforeTarget.sourceTags, ["obsoletetag", OLD_TAG]);
  assert.deepEqual(beforeTarget.sourceCategories, [OLD_CATEGORY]);

  assert.deepEqual(
    searchIndex(beforeEntries, { text: OLD_TAG }).hits.map((hit) => hit.id),
    [TARGET_ID],
  );
  assert.deepEqual(
    searchIndex(beforeEntries, { text: "zephyrmetrics drift" }).hits.map(
      (hit) => hit.id,
    ),
    [TARGET_ID],
  );
  assert.deepEqual(
    searchIndex(beforeEntries, {
      text: "field-retirement",
      filters: { category: OLD_CATEGORY },
    }).hits.map((hit) => hit.id),
    [TARGET_ID],
  );
  assert.deepEqual(
    searchIndex(beforeEntries, { text: NEIGHBOUR_TAG }).hits.map(
      (hit) => hit.id,
    ),
    [NEIGHBOUR_ID],
  );

  // Replacement batch: version changes to 2.0.0 and omits description, provider,
  // tags and categories.
  const replacementBatch = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/field-retirement", {
            repo: TARGET_REPO,
            path: TARGET_PATH,
            sourceVersion: "2.0.0",
          }),
        ],
      },
    ],
    skipped: [],
  });

  const replacementIngest = await ingestSearchBatch(
    index,
    scope,
    replacementBatch,
    permissions,
  );
  assert.equal(replacementIngest.entries.length, 1);
  assert.deepEqual(replacementIngest.rejected, []);

  const checkAfterRetirement = (view, label) => {
    const entries = view.all();
    const target = entryDetails(entries, TARGET_ID);
    assert.ok(target, `${label}: target entry should still exist`);
    assert.equal(target.version, "2.0.0", `${label}: version should be 2.0.0`);
    assert.equal(
      target.description,
      undefined,
      `${label}: old description should be retired`,
    );
    assert.equal(
      target.provider,
      undefined,
      `${label}: old provider should be retired`,
    );
    assert.equal(
      target.category,
      undefined,
      `${label}: old category should be retired`,
    );
    assert.equal(
      target.sourceTags,
      undefined,
      `${label}: old sourceTags should be retired`,
    );
    assert.equal(
      target.sourceCategories,
      undefined,
      `${label}: old sourceCategories should be retired`,
    );
    assert.deepEqual(target.sources, { value: ["alpha"], origin: "stated" });

    assert.equal(
      searchIndex(entries, { text: OLD_TAG }).total,
      0,
      `${label}: old tag must not match after version replacement`,
    );
    assert.equal(
      searchIndex(entries, { text: "obsoletetag" }).total,
      0,
      `${label}: second old tag must not match after version replacement`,
    );
    assert.equal(
      searchIndex(entries, { text: "drift" }).total,
      0,
      `${label}: old description word must not match after version replacement`,
    );
    assert.equal(
      searchIndex(entries, {
        text: "field-retirement",
        filters: { category: OLD_CATEGORY },
      }).total,
      0,
      `${label}: old category filter must not match after version replacement`,
    );

    // The new version still matches by name.
    assert.deepEqual(
      searchIndex(entries, { text: "field-retirement" }).hits.map(
        (hit) => hit.id,
      ),
      [TARGET_ID],
      `${label}: updated listing should still match by name`,
    );

    // Unchanged neighbouring entry retains its fields and still matches.
    const neighbour = entryDetails(entries, NEIGHBOUR_ID);
    assert.ok(neighbour, `${label}: neighbour entry should remain`);
    assert.equal(neighbour.version, "1.0.0");
    assert.equal(neighbour.description, NEIGHBOUR_DESCRIPTION);
    assert.deepEqual(neighbour.sourceTags, [NEIGHBOUR_TAG]);
    assert.deepEqual(
      searchIndex(entries, { text: NEIGHBOUR_TAG }).hits.map((hit) => hit.id),
      [NEIGHBOUR_ID],
      `${label}: unchanged neighbour should still match by tag`,
    );
    assert.deepEqual(
      searchIndex(entries, { text: "cobaltledger release" }).hits.map(
        (hit) => hit.id,
      ),
      [NEIGHBOUR_ID],
      `${label}: unchanged neighbour should still match by description`,
    );
  };

  checkAfterRetirement(index, "after replacement");

  // Reopen the index from storage and verify the same state.
  index = await openLocalIndex(file);
  checkAfterRetirement(index, "after reopen");
}

async function verifySameVersionEnrichment(file) {
  const alphaScope = "search:alpha";
  const betaScope = "search:beta";
  const permissions = { mayBeSaved: true, private: false };

  let index = await openLocalIndex(file);

  const alphaBatch = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/field-retirement", {
            repo: TARGET_REPO,
            path: TARGET_PATH,
            description: OLD_DESCRIPTION,
            provider: OLD_PROVIDER,
            sourceVersion: "1.0.0",
            tags: [OLD_TAG],
            categories: [OLD_CATEGORY],
          }),
        ],
      },
    ],
    skipped: [],
  });
  await ingestSearchBatch(index, alphaScope, alphaBatch, permissions);

  // Another source reports the same version without description/provider/categories,
  // adding only a source label and omitting fields that alpha already supplied.
  const betaBatch = combineSearchResults({
    found: [
      {
        source: "beta",
        more: false,
        results: [
          listing("beta", "https://beta.example/field-retirement", {
            repo: TARGET_REPO,
            path: TARGET_PATH,
            sourceVersion: "1.0.0",
          }),
        ],
      },
    ],
    skipped: [],
  });
  await ingestSearchBatch(index, betaScope, betaBatch, permissions);

  const checkMerged = (view, label) => {
    const entries = view.all();
    const target = entryDetails(entries, TARGET_ID);
    assert.ok(target, `${label}: target entry should exist`);
    assert.equal(target.version, "1.0.0");
    assert.equal(
      target.description,
      OLD_DESCRIPTION,
      `${label}: same-version enrichment must retain existing description`,
    );
    assert.deepEqual(target.provider, {
      value: OLD_PROVIDER,
      origin: "stated",
    });
    assert.deepEqual(target.category, {
      value: OLD_CATEGORY,
      origin: "stated",
    });
    assert.deepEqual(target.sourceTags, [OLD_TAG]);
    assert.deepEqual(target.sourceCategories, [OLD_CATEGORY]);
    assert.deepEqual(target.sources, {
      value: ["alpha", "beta"],
      origin: "stated",
    });

    assert.deepEqual(
      searchIndex(entries, { text: OLD_TAG }).hits.map((hit) => hit.id),
      [TARGET_ID],
      `${label}: existing tag should keep matching after same-version enrichment`,
    );
    assert.deepEqual(
      searchIndex(entries, { text: "drift" }).hits.map((hit) => hit.id),
      [TARGET_ID],
      `${label}: existing description should keep matching after same-version enrichment`,
    );
  };

  checkMerged(index, "after same-version enrichment");

  index = await openLocalIndex(file);
  checkMerged(index, "after reopen of same-version enrichment");

  // A later ingestSearchBatch from alphaScope reporting version 2.0.0 is
  // aligned to betaScope's saved version (1.0.0) by the cross-scope guard,
  // so it does not wipe out the other scope's saved fields.
  const versionBumpBatch = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "https://alpha.example/field-retirement", {
            repo: TARGET_REPO,
            path: TARGET_PATH,
            sourceVersion: "2.0.0",
          }),
        ],
      },
    ],
    skipped: [],
  });
  await ingestSearchBatch(index, alphaScope, versionBumpBatch, permissions);

  const afterBump = await openLocalIndex(file);
  const bumpedEntries = afterBump.all();
  const bumpedTarget = entryDetails(bumpedEntries, TARGET_ID);
  assert.ok(bumpedTarget);
  assert.equal(bumpedTarget.version, "1.0.0");
  assert.equal(bumpedTarget.description, OLD_DESCRIPTION);
  assert.deepEqual(bumpedTarget.sourceTags, [OLD_TAG]);
  assert.deepEqual(bumpedTarget.category, {
    value: OLD_CATEGORY,
    origin: "stated",
  });
  assert.deepEqual(bumpedTarget.sources, {
    value: ["alpha", "beta"],
    origin: "stated",
  });
  assert.deepEqual(
    searchIndex(bumpedEntries, { text: OLD_TAG }).hits.map((hit) => hit.id),
    [TARGET_ID],
  );
  assert.deepEqual(
    searchIndex(bumpedEntries, { text: "drift" }).hits.map((hit) => hit.id),
    [TARGET_ID],
  );
}

test("retires omitted optional fields on version change in memory and persisted indexes", async (t) => {
  await t.test("memory-backed index", async () => {
    await verifyVersionFieldRetirement(memoryIndexFile());
  });

  await t.test("persisted nodeIndexFile", async () => {
    await withPersistedIndexFile(async (file) => {
      await verifyVersionFieldRetirement(file);
    });
  });
});

test("preserves optional fields during same-version enrichment and aligns cross-scope batch versions", async (t) => {
  await t.test("memory-backed index", async () => {
    await verifySameVersionEnrichment(memoryIndexFile());
  });

  await t.test("persisted nodeIndexFile", async () => {
    await withPersistedIndexFile(async (file) => {
      await verifySameVersionEnrichment(file);
    });
  });
});
