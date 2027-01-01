import assert from "node:assert/strict";
import test from "node:test";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const saved = Object.freeze({
  id: "saved-shared",
  origin: "saved",
  storedAt: "2026-06-01T12:00:00.000Z",
  name: "shared",
  version: "2.0.0",
  text: "current",
});
const imported = Object.freeze({
  ...saved,
  id: "imported-shared",
  origin: "imported",
});
const missing = Object.freeze({ ...saved, id: "saved-other", name: "other" });

function listing(entries, unreadable = []) {
  return Object.freeze({
    entries: Object.freeze(entries),
    unreadable: Object.freeze(unreadable),
  });
}

async function reconcileSeparately(selected, snapshot) {
  const reader = { list: async () => snapshot };
  return Promise.all(
    selected.map((entry) => reconcileLibraryRevisionSelection(entry, reader)),
  );
}

test("one fresh read per batch keeps repeated selections and older revisions in order", async () => {
  const previous = Object.freeze({ ...saved, version: "1.0.0", text: "first" });
  const edited = Object.freeze({ ...saved, text: "draft" });
  const selected = Object.freeze([previous, imported, edited, previous, saved]);
  const first = listing([imported, saved]);
  const next = listing([imported]);
  let reads = 0;
  const library = {
    async list() {
      return ++reads === 1 ? first : next;
    },
  };

  const result = await reopenLibraryBatch(selected, library);
  assert.equal(reads, 1);
  assert.deepEqual(result, await reconcileSeparately(selected, first));
  assert.deepEqual(
    result.map((row) => row.status),
    ["revised", "unchanged", "revised", "revised", "unchanged"],
  );
  assert.deepEqual(result[0].differences, {
    text: true,
    version: true,
    origin: false,
  });
  assert.deepEqual(result[2].differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.equal(result[1].entry.origin, "imported");
  assert.equal(result[4].entry.origin, "saved");

  const reopened = await reopenLibraryBatch(selected, library);
  assert.equal(reads, 2);
  assert.deepEqual(reopened, await reconcileSeparately(selected, next));
  assert.deepEqual(reopened[0], {
    status: "alternative",
    alternative: imported,
  });
});

test("overlapping batches keep missing copies and same-name alternatives separate", async () => {
  const selected = [saved, missing, imported];
  const savedOnly = listing([saved]);
  const importedOnly = listing([imported]);
  const pending = Promise.withResolvers();
  let reads = 0;
  const library = {
    async list() {
      return ++reads === 1 ? pending.promise : importedOnly;
    },
  };

  const first = reopenLibraryBatch(selected, library);
  const second = reopenLibraryBatch(selected, library);
  pending.resolve(savedOnly);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(reads, 2);
  assert.deepEqual(a, await reconcileSeparately(selected, savedOnly));
  assert.deepEqual(b, await reconcileSeparately(selected, importedOnly));
  assert.deepEqual(a[1], { status: "missing" });
  assert.deepEqual(a[2], { status: "alternative", alternative: saved });
  assert.deepEqual(b[0], { status: "alternative", alternative: imported });
});

test("unreadable records make every selection incomplete even with an exact match", async (t) => {
  const selected = [saved, imported, missing];
  const snapshot = listing([saved], ["broken.json", "partial.json"]);
  const list = t.mock.fn(async () => snapshot);
  const result = await reopenLibraryBatch(selected, { list });

  assert.equal(list.mock.callCount(), 1);
  assert.deepEqual(result, await reconcileSeparately(selected, snapshot));
  for (const row of result) {
    assert.deepEqual(row, {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: snapshot.unreadable,
    });
  }
});

test("a thrown or rejected read applies to the whole batch without retries", async (t) => {
  const selected = [saved, imported, saved];
  const list = t.mock.fn(() => {
    throw new Error("unavailable");
  });
  list.mock.mockImplementationOnce(async () => {
    throw new Error("interrupted");
  });
  const expected = selected.map(() => ({
    status: "incomplete",
    reason: "read-failed",
    unreadable: [],
  }));

  assert.deepEqual(await reopenLibraryBatch(selected, { list }), expected);
  assert.equal(list.mock.callCount(), 1);
  assert.deepEqual(await reopenLibraryBatch(selected, { list }), expected);
  assert.equal(list.mock.callCount(), 2);
});
