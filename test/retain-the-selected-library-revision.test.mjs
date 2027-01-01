import assert from "node:assert/strict";
import test from "node:test";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";
import {
  reconcileLibraryRevisionSelection,
  resolveLibraryRevisionSelection,
} from "../packages/core/src/library-revision-selection.ts";

function makeEntry(overrides = {}) {
  return {
    id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    origin: "saved",
    storedAt: "2026-06-01T12:00:00.000Z",
    name: "shared",
    version: "1.0.0",
    text: "format_version: 1\nname: shared\nversion: 1.0.0\n",
    ...overrides,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("reconcileLibraryIndividualRead compares against the selection at call time and detaches returned records", async () => {
  const originalSaved = makeEntry();
  const savedCopy = makeEntry();
  const importedSameContent = makeEntry({
    id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    origin: "imported",
  });

  // 1. Mutate caller's selection while readOrThrow is pending; reuse reader record after completion.
  const selected = { ...originalSaved };
  const readerRecord = { ...savedCopy };
  const calls = [];
  let wait = deferred();
  const reader = {
    async readOrThrow(id) {
      calls.push(id);
      await wait.promise;
      return readerRecord;
    },
  };

  const pending = reconcileLibraryIndividualRead(selected, reader);

  // Change every field on the caller's selection while awaiting the reader.
  selected.id = importedSameContent.id;
  selected.origin = "imported";
  selected.storedAt = "2026-06-02T00:00:00.000Z";
  selected.name = "renamed";
  selected.version = "2.0.0";
  selected.text = "changed by caller during wait";

  wait.resolve();
  const firstResult = await pending;
  assert.deepEqual(calls, [originalSaved.id]);
  assert.deepEqual(firstResult, {
    status: "unchanged",
    entry: originalSaved,
  });

  // Reader reuses and mutates its record after the first reconciliation completes.
  readerRecord.version = "1.1.0";
  readerRecord.text = "updated by reader after completion";
  readerRecord.storedAt = "2026-06-03T00:00:00.000Z";

  // Earlier result must stay detached from the reused reader record.
  assert.deepEqual(firstResult, {
    status: "unchanged",
    entry: originalSaved,
  });

  // Subsequent comparison sees the updated selection and the reused reader record.
  const secondSelected = { ...originalSaved };
  wait = deferred();
  const secondPending = reconcileLibraryIndividualRead(secondSelected, reader);
  wait.resolve();
  const secondResult = await secondPending;
  assert.deepEqual(calls, [originalSaved.id, originalSaved.id]);
  assert.deepEqual(secondResult, {
    status: "new-version",
    entry: {
      ...originalSaved,
      version: "1.1.0",
      text: "updated by reader after completion",
      storedAt: "2026-06-03T00:00:00.000Z",
    },
  });

  // Compare with the caller's mutated selection (version 2.0.0, different text).
  const thirdReader = {
    async readOrThrow(id) {
      calls.push(id);
      return { ...importedSameContent, version: "2.0.0" };
    },
  };
  assert.deepEqual(
    await reconcileLibraryIndividualRead(selected, thirdReader),
    {
      status: "different-text",
      entry: { ...importedSameContent, version: "2.0.0" },
    },
  );
  assert.equal(calls.length, 3);
  assert.equal(calls[2], importedSameContent.id);
});

test("reconcileLibraryIndividualRead rejects a mismatched ID and preserves distinct outcomes", async () => {
  const saved = makeEntry();
  const importedSameContent = makeEntry({
    id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    origin: "imported",
  });
  let calls = 0;

  // Different ID must fail to establish a match even when text and version agree.
  const mismatchReader = {
    async readOrThrow(id) {
      calls += 1;
      assert.equal(id, saved.id);
      return { ...importedSameContent };
    },
  };
  assert.deepEqual(
    await reconcileLibraryIndividualRead(saved, mismatchReader),
    {
      status: "read-failed",
    },
  );
  assert.equal(calls, 1);

  // Missing outcome preserved.
  const missingReader = {
    async readOrThrow(id) {
      calls += 1;
      assert.equal(id, saved.id);
      return undefined;
    },
  };
  assert.deepEqual(await reconcileLibraryIndividualRead(saved, missingReader), {
    status: "missing",
  });
  assert.equal(calls, 2);

  // Read failure outcome preserved.
  const throwingReader = {
    async readOrThrow(id) {
      calls += 1;
      assert.equal(id, saved.id);
      throw new Error("disk error");
    },
  };
  assert.deepEqual(
    await reconcileLibraryIndividualRead(saved, throwingReader),
    { status: "read-failed" },
  );
  assert.equal(calls, 3);

  // Different-text outcome preserved.
  const revisedText = { ...saved, text: "revised text" };
  const textReader = {
    async readOrThrow(id) {
      calls += 1;
      assert.equal(id, saved.id);
      return revisedText;
    },
  };
  const textResult = await reconcileLibraryIndividualRead(saved, textReader);
  revisedText.text = "mutated after read";
  assert.deepEqual(textResult, {
    status: "different-text",
    entry: { ...saved, text: "revised text" },
  });
  assert.equal(calls, 4);
});

test("reconcileLibraryRevisionSelection compares against call-time selection, keeps exact ID precedence, and detaches records", async () => {
  const originalSaved = makeEntry();
  const originalImported = makeEntry({
    id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    origin: "imported",
    text: "format_version: 1\nname: shared\nversion: 1.0.0\n# imported\n",
  });

  // Put same-name imported entry BEFORE saved entry to verify exact ID precedence.
  const readerImported = { ...originalImported };
  const readerSaved = { ...originalSaved };
  let calls = 0;
  let wait = deferred();
  const reader = {
    async list() {
      calls += 1;
      await wait.promise;
      return { entries: [readerImported, readerSaved], unreadable: [] };
    },
  };

  const selected = { ...originalSaved };
  const pending = reconcileLibraryRevisionSelection(selected, reader);

  // Mutate caller's selection during the wait.
  selected.id = originalImported.id;
  selected.origin = "imported";
  selected.name = "other-name";
  selected.version = "9.9.9";
  selected.text = "mutated during wait";

  wait.resolve();
  const firstResult = await pending;
  assert.equal(calls, 1);
  assert.deepEqual(firstResult, {
    status: "unchanged",
    entry: originalSaved,
    differences: { text: false, version: false, origin: false },
  });

  // Reader reuses and mutates its entry after completion.
  readerSaved.text = "saved text changed later";
  readerSaved.version = "1.2.0";

  // Earlier result must remain untouched.
  assert.deepEqual(firstResult, {
    status: "unchanged",
    entry: originalSaved,
    differences: { text: false, version: false, origin: false },
  });

  // Subsequent comparison against the original selection sees the revised record.
  wait = deferred();
  const secondPending = reconcileLibraryRevisionSelection(
    { ...originalSaved },
    reader,
  );
  wait.resolve();
  const secondResult = await secondPending;
  assert.equal(calls, 2);
  assert.deepEqual(secondResult, {
    status: "revised",
    entry: {
      ...originalSaved,
      text: "saved text changed later",
      version: "1.2.0",
    },
    differences: { text: true, version: true, origin: false },
  });

  // Subsequent comparison using the caller's mutated selection finds imported by exact ID.
  wait = deferred();
  const thirdPending = reconcileLibraryRevisionSelection(selected, reader);
  wait.resolve();
  const thirdResult = await thirdPending;
  assert.equal(calls, 3);
  assert.deepEqual(thirdResult, {
    status: "revised",
    entry: originalImported,
    differences: { text: true, version: true, origin: false },
  });
});

test("reconcileLibraryRevisionSelection retains original name for same-name alternative and detaches alternative", async () => {
  const originalSaved = makeEntry();
  const originalImported = makeEntry({
    id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    origin: "imported",
  });

  const readerImported = { ...originalImported };
  const wait = deferred();
  let calls = 0;
  const reader = {
    async list() {
      calls += 1;
      await wait.promise;
      return { entries: [readerImported], unreadable: [] };
    },
  };

  const selected = { ...originalSaved };
  const pending = reconcileLibraryRevisionSelection(selected, reader);

  // Mutate both id (to match imported) and name (to miss shared) during wait.
  selected.id = originalImported.id;
  selected.name = "missing-name";
  selected.origin = "imported";

  wait.resolve();
  const result = await pending;
  assert.equal(calls, 1);
  assert.deepEqual(result, {
    status: "alternative",
    alternative: originalImported,
  });

  // Mutate reader's reused alternative record after completion.
  readerImported.text = "mutated alternative";
  readerImported.version = "3.0.0";
  assert.deepEqual(result, {
    status: "alternative",
    alternative: originalImported,
  });

  // Subsequent call with the mutated selection (matching imported id) sees the mutated record.
  assert.deepEqual(await reconcileLibraryRevisionSelection(selected, reader), {
    status: "revised",
    entry: {
      ...originalImported,
      text: "mutated alternative",
      version: "3.0.0",
    },
    differences: { text: true, version: true, origin: false },
  });
  assert.equal(calls, 2);
});

test("reconcileLibraryRevisionSelection preserves missing, unreadable, and read-failed outcomes", async () => {
  const saved = makeEntry();
  const unreadable = ["damaged.json"];

  assert.deepEqual(
    await reconcileLibraryRevisionSelection(saved, {
      async list() {
        return { entries: [], unreadable: [] };
      },
    }),
    { status: "missing" },
  );

  const unreadableResult = await reconcileLibraryRevisionSelection(saved, {
    async list() {
      return { entries: [saved], unreadable };
    },
  });
  unreadable.push("another.json");
  assert.deepEqual(unreadableResult, {
    status: "incomplete",
    reason: "unreadable-records",
    unreadable: ["damaged.json"],
  });

  assert.deepEqual(
    await reconcileLibraryRevisionSelection(saved, {
      async list() {
        throw new Error("list failed");
      },
    }),
    {
      status: "incomplete",
      reason: "read-failed",
      unreadable: [],
    },
  );
});

test("resolveLibraryRevisionSelection detaches current and alternative records", () => {
  const selected = makeEntry();
  const current = makeEntry({ version: "1.0.1" });
  const alt = makeEntry({
    id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    origin: "imported",
  });

  const resolvedCurrent = resolveLibraryRevisionSelection(
    selected,
    current,
    alt,
  );
  current.version = "9.9.9";
  assert.deepEqual(resolvedCurrent, {
    status: "revised",
    entry: makeEntry({ version: "1.0.1" }),
    differences: { text: false, version: true, origin: false },
  });

  const resolvedAlt = resolveLibraryRevisionSelection(selected, undefined, alt);
  alt.version = "8.8.8";
  assert.deepEqual(resolvedAlt, {
    status: "alternative",
    alternative: makeEntry({
      id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      origin: "imported",
    }),
  });
});
