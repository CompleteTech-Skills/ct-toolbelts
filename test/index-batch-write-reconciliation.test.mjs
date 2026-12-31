import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { ingestSearchBatchWithReconciliation } from "../packages/core/src/index-batch-write-reconciliation.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function memoryFile() {
  let text;
  let rejectNextWrite = false;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        if (rejectNextWrite) {
          rejectNextWrite = false;
          throw new Error("write rejected");
        }
        text = next;
      },
    },
    rejectWrite() {
      rejectNextWrite = true;
    },
    get text() {
      return text;
    },
  };
}

function page({ name = "alpha", description, version, invalid = false } = {}) {
  return combineSearchResults({
    found: [
      {
        source: "catalog",
        more: true,
        results: [
          {
            source: "catalog",
            name,
            listingUrl: invalid ? " " : `https://catalog.example/${name}`,
            scores: [],
            ...(description === undefined ? {} : { description }),
            ...(version === undefined ? {} : { sourceVersion: version }),
          },
        ],
      },
    ],
    skipped: [
      {
        source: "offline-catalog",
        reason: "offline",
        message: "Source is offline.",
      },
    ],
  });
}

const permissions = { mayBeSaved: true, private: true };

test("reports new, repeated, metadata and version changes with storage recovery", async () => {
  const storage = memoryFile();
  const index = await openLocalIndex(storage.file);

  const first = await ingestSearchBatchWithReconciliation(
    index,
    storage.file,
    "search:catalog",
    page({ description: "first", version: "1.0.0" }),
    permissions,
  );
  assert.equal(first.newlyDiscoverable.length, 1);
  assert.equal(first.newlyDiscoverable[0].visibility, "recoverable");
  assert.equal(first.newlyDiscoverable[0].after.private, true);
  assert.equal(first.newlyDiscoverable[0].after.mayBeSaved, true);
  assert.deepEqual(
    first.skipped.map((source) => source.source),
    ["offline-catalog"],
  );
  assert.deepEqual(first.moreSources, ["catalog"]);

  const repeated = await ingestSearchBatchWithReconciliation(
    index,
    storage.file,
    "search:catalog",
    page({ description: "first", version: "1.0.0" }),
    permissions,
  );
  assert.equal(repeated.unchanged.length, 1);
  assert.equal(repeated.unchanged[0].before.description, "first");

  const metadata = await ingestSearchBatchWithReconciliation(
    index,
    storage.file,
    "search:catalog",
    page({ description: "metadata revised", version: "1.0.0" }),
    permissions,
  );
  assert.equal(metadata.updated.length, 1);
  assert.equal(metadata.updated[0].before.description, "first");
  assert.equal(metadata.updated[0].after.description, "metadata revised");
  assert.deepEqual(metadata.updated[0].freshHandle, metadata.updated[0].after);

  const revision = await ingestSearchBatchWithReconciliation(
    index,
    storage.file,
    "search:catalog",
    page({ description: "new revision", version: "2.0.0" }),
    permissions,
  );
  assert.equal(revision.updated.length, 1);
  assert.equal(revision.updated[0].before.version, "1.0.0");
  assert.equal(revision.updated[0].after.version, "2.0.0");
  assert.deepEqual(revision.updated[0].freshHandle, revision.updated[0].after);
});

test("distinguishes session-only entries, rejected rows and failed writes", async () => {
  const storage = memoryFile();
  const index = await openLocalIndex(storage.file);
  const transient = await ingestSearchBatchWithReconciliation(
    index,
    storage.file,
    "search:session",
    page({ name: "session-only" }),
    { mayBeSaved: false, private: true },
  );
  assert.equal(transient.newlyDiscoverable.length, 1);
  assert.equal(transient.newlyDiscoverable[0].visibility, "session-only");
  assert.equal(transient.newlyDiscoverable[0].freshHandle, undefined);
  assert.equal(transient.newlyDiscoverable[0].after.private, true);
  assert.equal(transient.newlyDiscoverable[0].after.mayBeSaved, false);

  const rejected = await ingestSearchBatchWithReconciliation(
    index,
    storage.file,
    "search:catalog",
    page({ name: "bad-row", invalid: true }),
    permissions,
  );
  assert.equal(rejected.rejected.length, 1);
  assert.equal(rejected.newlyDiscoverable.length, 0);

  const before = storage.text;
  storage.rejectWrite();
  await assert.rejects(
    ingestSearchBatchWithReconciliation(
      index,
      storage.file,
      "search:catalog",
      page({ name: "write-fails" }),
      permissions,
    ),
    /write rejected/,
  );
  assert.equal(storage.text, before);
  assert.equal(index.get('skill:"write-fails"'), undefined);
});
