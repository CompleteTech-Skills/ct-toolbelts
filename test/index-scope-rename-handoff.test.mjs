import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const OLD_SCOPE = "local-index:before-rename";
const NEW_SCOPE = "local-index:after-rename";
const SHARED_SCOPE = "public-index:shared";
const SHARED_ID = "skill:scope-rename-shared";
const RETIRED_ID = "skill:scope-rename-retired";
const VERSIONED_ID = "skill:scope-rename-versioned";
const MEMORY_ID = "skill:scope-rename-memory-only";

const field = (value) => ({ value, origin: "stated" });

function entry(id, options = {}) {
  return {
    id,
    name: options.name ?? id,
    kind: field("skill"),
    sources: field(options.sources ?? ["rename-test"]),
    private: options.private ?? false,
    mayBeSaved: options.mayBeSaved ?? true,
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
  };
}

function memoryIndexFile() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(value) {
      contents = value;
    },
  };
}

function assertViewsMatch(actual, expected, ids, scopes, label) {
  assert.deepEqual(actual.all(), expected.all(), `${label}: all()`);
  assert.deepEqual(
    actual.shareable(),
    expected.shareable(),
    `${label}: shareable()`,
  );
  for (const id of ids) {
    for (const scope of scopes) {
      assert.deepEqual(
        actual.getOutsideScope(scope, id),
        expected.getOutsideScope(scope, id),
        `${label}: getOutsideScope(${scope}, ${id})`,
      );
    }
  }
}

test("renaming a complete local index scope hands off atomically and preserves shared entries", async () => {
  const file = memoryIndexFile();
  const before = await openLocalIndex(file);
  const oldShared = entry(SHARED_ID, {
    name: "shared listing",
    sources: ["old-local-source"],
    version: "1",
    description: "shared item from the old local scope",
  });
  const otherShared = entry(SHARED_ID, {
    name: "shared listing",
    sources: ["other-scope-source"],
    version: "1",
    description: "shared item from another scope",
  });
  const retired = entry(RETIRED_ID, {
    name: "retired listing",
    sources: ["old-local-source"],
    version: "1",
  });
  const versionOne = entry(VERSIONED_ID, {
    name: "versioned listing",
    sources: ["old-local-source"],
    version: "1",
    description: "before update",
  });
  const versionTwo = entry(VERSIONED_ID, {
    name: "versioned listing",
    sources: ["new-local-source"],
    version: "2",
    description: "after update",
  });
  const memoryOnly = entry(MEMORY_ID, {
    name: "temporary listing",
    sources: ["in-memory-observation"],
    version: "1",
    description: "must disappear after reopen",
    private: true,
    mayBeSaved: false,
  });

  await before.replaceScopes([
    { scope: OLD_SCOPE, entries: [oldShared, retired, versionOne] },
    { scope: SHARED_SCOPE, entries: [otherShared] },
  ]);
  const reader = await openLocalIndex(file);
  const beforeState = await openLocalIndex(memoryIndexFile());
  await beforeState.replaceScopes([
    { scope: OLD_SCOPE, entries: [oldShared, retired, versionOne] },
    { scope: SHARED_SCOPE, entries: [otherShared] },
  ]);

  let failNextWrite = true;
  const failure = new Error("simulated replacement write failure");
  const failingFile = {
    async read() {
      return file.read();
    },
    async replace(value) {
      if (failNextWrite) {
        failNextWrite = false;
        throw failure;
      }
      return file.replace(value);
    },
  };
  const writer = await openLocalIndex(failingFile);
  const ids = [SHARED_ID, RETIRED_ID, VERSIONED_ID, MEMORY_ID];
  const scopes = [OLD_SCOPE, NEW_SCOPE, SHARED_SCOPE];

  await assert.rejects(
    writer.replaceScopes([
      { scope: OLD_SCOPE, entries: [] },
      {
        scope: NEW_SCOPE,
        entries: [otherShared, versionTwo, memoryOnly],
      },
    ]),
    failure,
  );
  assertViewsMatch(
    writer,
    beforeState,
    ids,
    scopes,
    "writer after failed write",
  );
  const reopenedAfterFailure = await openLocalIndex(file);
  assertViewsMatch(
    reopenedAfterFailure,
    beforeState,
    ids,
    scopes,
    "reopened after failed write",
  );
  assertViewsMatch(
    reader,
    beforeState,
    ids,
    scopes,
    "independent reader after failed write",
  );

  await writer.replaceScopes([
    { scope: OLD_SCOPE, entries: [] },
    {
      scope: NEW_SCOPE,
      entries: [otherShared, versionTwo, memoryOnly],
    },
  ]);

  const reopened = await openLocalIndex(file);
  const cleanFile = memoryIndexFile();
  const clean = await openLocalIndex(cleanFile);
  await clean.replaceScopes([
    { scope: NEW_SCOPE, entries: [otherShared, versionTwo] },
    { scope: SHARED_SCOPE, entries: [otherShared] },
  ]);

  assert.equal(writer.get(RETIRED_ID), undefined);
  assert.equal(writer.get(VERSIONED_ID)?.version, "2");
  assert.equal(
    writer.get(MEMORY_ID)?.description,
    "must disappear after reopen",
  );
  assert.equal(reopened.get(MEMORY_ID), undefined);
  assert.deepEqual(reopened.getOutsideScope(OLD_SCOPE, SHARED_ID), otherShared);
  assert.deepEqual(reopened.getOutsideScope(NEW_SCOPE, SHARED_ID), otherShared);
  assert.equal(reopened.get(RETIRED_ID), undefined);
  assert.equal(reopened.get(VERSIONED_ID)?.version, "2");
  assertViewsMatch(reopened, clean, ids, scopes, "reopened final state");
});
