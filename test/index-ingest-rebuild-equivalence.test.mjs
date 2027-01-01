import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
} from "../packages/core/src/index-search-batches.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const PUBLIC_SCOPE = "search:public";
const PRIVATE_SCOPE = "search:private";
const UNSAVED_SCOPE = "search:unsaved";
const PUBLIC = { mayBeSaved: true, private: false };
const PRIVATE = { mayBeSaved: true, private: true };
const UNSAVED = { mayBeSaved: false, private: false };

const repo = "github.com/example/index-replay";
const mergedPath = "skills/merged";
const mergedId = `skill:${JSON.stringify(["repo", repo, mergedPath])}`;
const privatePath = "skills/private";
const privateId = `skill:${JSON.stringify(["repo", repo, privatePath])}`;
const unsavedPath = "skills/unsaved";
const unsavedId = `skill:${JSON.stringify(["repo", repo, unsavedPath])}`;

function listing(source, path, values = {}) {
  return {
    source,
    name: path.split("/").at(-1),
    listingUrl: `https://${source}.example/${path.split("/").at(-1)}`,
    repo,
    path,
    scores: [],
    ...values,
  };
}

function batch(source, results, more = false) {
  return combineSearchResults({
    found: [{ source, more, results }],
    skipped: [],
  });
}

function views(index) {
  return {
    get: {
      merged: index.get(mergedId),
      private: index.get(privateId),
      unsaved: index.get(unsavedId),
    },
    all: index.all(),
    shareable: index.shareable(),
  };
}

function assertEquivalent(actual, expected, label) {
  assert.deepEqual(actual.get, expected.get, `${label}: get()`);
  assert.deepEqual(actual.all, expected.all, `${label}: all()`);
  assert.deepEqual(
    actual.shareable,
    expected.shareable,
    `${label}: shareable()`,
  );
}

async function withFolder(run) {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-rebuild-equivalence-")),
  );
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("incremental ingest matches clean replay through page growth and scope refresh", async () => {
  await withFolder(async (folder) => {
    const incrementalFile = nodeIndexFile(
      path.join(folder, "incremental.json"),
    );
    const replayFile = nodeIndexFile(path.join(folder, "replay.json"));
    let incremental = await openLocalIndex(incrementalFile);
    let replay = await openLocalIndex(replayFile);

    const pageOne = batch(
      "alpha",
      [
        listing("alpha", mergedPath, {
          name: "Merged skill",
          sourceVersion: "1.4.0",
          description: "Stated description from alpha.",
          provider: "example-provider",
          tags: ["alpha-tag"],
          categories: ["security"],
        }),
      ],
      true,
    );
    const pageTwo = batch("beta", [
      listing("beta", mergedPath, {
        name: "Merged skill",
        sourceVersion: "1.4.0",
        description: "Stated description from beta.",
        tags: ["beta-tag"],
      }),
    ]);
    const privateBatch = batch("private-source", [
      listing("private-source", privatePath, {
        name: "Private skill",
        sourceVersion: "8.2.1",
        description: "Private entry must not be shared.",
      }),
    ]);
    const unsavedBatch = batch("temporary-source", [
      listing("temporary-source", unsavedPath, {
        name: "Temporary skill",
        sourceVersion: "0.1.0",
        description: "This entry may not be saved.",
      }),
    ]);

    const initialBatches = [
      { scope: PUBLIC_SCOPE, batch: pageOne, permissions: PUBLIC },
      { scope: PUBLIC_SCOPE, batch: pageTwo, permissions: PUBLIC },
      { scope: PRIVATE_SCOPE, batch: privateBatch, permissions: PRIVATE },
      { scope: UNSAVED_SCOPE, batch: unsavedBatch, permissions: UNSAVED },
    ];

    for (const item of initialBatches) {
      await ingestSearchBatch(
        incremental,
        item.scope,
        item.batch,
        item.permissions,
      );
    }

    assert.deepEqual(incremental.get(mergedId)?.sources, {
      value: ["alpha", "beta"],
      origin: "stated",
    });
    assert.equal(incremental.get(mergedId)?.version, "1.4.0");
    assert.deepEqual(incremental.get(mergedId)?.provider, {
      value: "example-provider",
      origin: "stated",
    });
    assert.deepEqual(incremental.get(mergedId)?.category, {
      value: "security",
      origin: "stated",
    });
    assert.equal(incremental.get(privateId)?.private, true);
    assert.ok(incremental.get(unsavedId));
    assert.ok(!incremental.shareable().some((entry) => entry.id === privateId));

    incremental = await openLocalIndex(incrementalFile);
    for (const item of initialBatches) {
      await ingestSearchBatch(replay, item.scope, item.batch, item.permissions);
      replay = await openLocalIndex(replayFile);
    }
    assertEquivalent(views(incremental), views(replay), "initial replay");
    assert.equal(incremental.get(unsavedId), undefined);
    assert.ok(!incremental.shareable().some((entry) => entry.private));

    const refreshedPublic = batch("alpha", [
      listing("alpha", mergedPath, {
        name: "Merged skill",
        sourceVersion: "2.0.0",
        description: "Updated description from alpha.",
        provider: "example-provider",
        categories: ["security"],
      }),
    ]);
    await incremental.replaceScope(
      PUBLIC_SCOPE,
      entriesFromSearchResults(refreshedPublic, PUBLIC),
    );
    await replay.replaceScope(
      PUBLIC_SCOPE,
      entriesFromSearchResults(refreshedPublic, PUBLIC),
    );
    incremental = await openLocalIndex(incrementalFile);
    replay = await openLocalIndex(replayFile);
    assertEquivalent(
      views(incremental),
      views(replay),
      "after public scope refresh",
    );

    const refreshed = incremental.get(mergedId);
    assert.equal(refreshed?.version, "2.0.0");
    assert.deepEqual(refreshed?.sources, {
      value: ["alpha"],
      origin: "stated",
    });
    assert.equal(refreshed?.description, "Updated description from alpha.");
    assert.deepEqual(refreshed?.provider, {
      value: "example-provider",
      origin: "stated",
    });
    assert.deepEqual(refreshed?.category, {
      value: "security",
      origin: "stated",
    });
    assert.ok(incremental.get(privateId));
    assert.ok(!incremental.shareable().some((entry) => entry.id === privateId));
    assert.ok(!incremental.shareable().some((entry) => entry.id === unsavedId));
  });
});
