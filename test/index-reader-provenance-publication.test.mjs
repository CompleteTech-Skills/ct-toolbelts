import assert from "node:assert/strict";
import test from "node:test";
import { diffIndexEntryProvenance } from "../packages/core/src/index-entry-provenance-diff.ts";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { createIndexReader } from "../packages/core/src/index-reader-refresh-lag.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const task = { verb: "convert", object: "a PDF to text" };

function inferredRevision(version, isPrivate, description) {
  return inferFields(
    entryFromListing(
      {
        name: description ? "PDF text converter" : "Document helper",
        listingUrl: "https://synthetic.test/pdf-text-converter",
        sources: ["synthetic-catalog"],
        ...(description ? { description } : {}),
        version,
      },
      { mayBeSaved: true, private: isPrivate },
    ),
  );
}

const publicEntry = {
  id: "skill:public-control",
  name: "Public control skill",
  version: "public-1",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-catalog"], origin: "stated" },
  private: false,
  mayBeSaved: true,
};

function memoryFile() {
  let text;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        text = next;
      },
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function assertSnapshot(snapshot, expected, expectedShareable, label) {
  assert.deepEqual(
    snapshot.get(expected.id),
    expected,
    `${label}: direct lookup`,
  );
  assert.deepEqual(
    snapshot.get(publicEntry.id),
    publicEntry,
    `${label}: public control lookup`,
  );
  assert.deepEqual(
    snapshot.all(),
    [expected, publicEntry].sort((left, right) =>
      left.id.localeCompare(right.id),
    ),
    `${label}: complete entries`,
  );
  assert.deepEqual(
    snapshot.shareable(),
    expectedShareable,
    `${label}: shareable entries`,
  );
}

test("independent readers publish provenance, version, privacy, and removal as complete snapshots", async () => {
  const storage = memoryFile();
  const writer = await openLocalIndex(storage.file);
  const original = inferredRevision("1", false, "Converts a PDF to text.");
  const privateRevision = {
    ...inferredRevision("2", true, "Converts a PDF to text."),
    tasks: { value: [task], origin: "stated" },
  };
  const removedRevision = inferredRevision("3", true, undefined);
  assert.deepEqual(original.tasks, { value: [task], origin: "worked-out" });
  assert.deepEqual(removedRevision.tasks, undefined);

  await writer.replaceScope("saved", [original, publicEntry]);
  let failRead = false;
  let pauseRead = false;
  let readStarted;
  let releaseRead;
  const readerFile = {
    ...storage.file,
    async read() {
      if (failRead) throw new Error("synthetic temporary read failure");
      if (pauseRead) {
        pauseRead = false;
        readStarted.resolve();
        await releaseRead.promise;
      }
      return storage.file.read();
    },
  };
  const heldReader = await createIndexReader(readerFile);
  const refreshingReader = await createIndexReader(readerFile);
  const originalHeld = heldReader.snapshot();
  assertSnapshot(originalHeld, original, [original, publicEntry], "original");

  await writer.replaceScope("saved", [privateRevision, publicEntry]);
  assert.deepEqual(diffIndexEntryProvenance(original, privateRevision), {
    id: original.id,
    values: {},
    origins: { tasks: { from: "worked-out", to: "stated" } },
  });
  readStarted = deferred();
  releaseRead = deferred();
  pauseRead = true;
  const pendingRefresh = refreshingReader.refresh();
  await readStarted.promise;
  assertSnapshot(
    refreshingReader.snapshot(),
    original,
    [original, publicEntry],
    "while private revision refresh is pending",
  );
  releaseRead.resolve();
  assert.deepEqual(await pendingRefresh, {
    ok: true,
    published: true,
  });
  const privateSnapshot = refreshingReader.snapshot();
  assertSnapshot(
    privateSnapshot,
    privateRevision,
    [publicEntry],
    "private revision",
  );
  assert.deepEqual(
    originalHeld.get(original.id),
    original,
    "held reader remains original",
  );

  await writer.replaceScope("saved", [removedRevision, publicEntry]);
  assert.deepEqual(diffIndexEntryProvenance(privateRevision, removedRevision), {
    id: privateRevision.id,
    values: { tasks: { removed: [task] } },
    origins: {},
  });
  assert.deepEqual(await refreshingReader.refresh(), {
    ok: true,
    published: true,
  });
  const removedSnapshot = refreshingReader.snapshot();
  assertSnapshot(
    removedSnapshot,
    removedRevision,
    [publicEntry],
    "removed task",
  );
  assertSnapshot(
    privateSnapshot,
    privateRevision,
    [publicEntry],
    "retained private revision",
  );

  failRead = true;
  const failed = await heldReader.refresh();
  assert.equal(failed.ok, false);
  if (!failed.ok)
    assert.match(String(failed.error), /synthetic temporary read failure/);
  assertSnapshot(
    heldReader.snapshot(),
    original,
    [original, publicEntry],
    "after failed refresh",
  );

  failRead = false;
  assert.deepEqual(await heldReader.refresh(), { ok: true, published: true });
  assertSnapshot(
    heldReader.snapshot(),
    removedRevision,
    [publicEntry],
    "after recovery",
  );
  assertSnapshot(
    originalHeld,
    original,
    [original, publicEntry],
    "retained original after recovery",
  );
  assertSnapshot(
    removedSnapshot,
    removedRevision,
    [publicEntry],
    "retained latest snapshot",
  );
});
