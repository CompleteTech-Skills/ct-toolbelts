import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

const makeEntry = ({
  id,
  name = id,
  version = "1",
  sources = ["fixture"],
  private: isPrivate = false,
  mayBeSaved = true,
  description,
  provider,
  category,
}) => {
  const entry = {
    id,
    name,
    version,
    kind: marked("skill"),
    sources: marked(sources),
    private: isPrivate,
    mayBeSaved,
  };
  if (description !== undefined) entry.description = description;
  if (provider !== undefined) entry.provider = marked(provider);
  if (category !== undefined) entry.category = marked(category);
  return entry;
};

function memoryIndexFile(initialText) {
  let text = initialText;
  let nextReplaceError;
  const replacements = [];

  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        if (nextReplaceError !== undefined) {
          const error = nextReplaceError;
          nextReplaceError = undefined;
          throw error;
        }
        replacements.push(value);
        text = value;
      },
    },
    replacements,
    get text() {
      return text;
    },
    failNextReplace(error) {
      nextReplaceError = error;
    },
  };
}

function captureView(index, scopes, ids) {
  const get = Object.fromEntries(ids.map((id) => [id, index.get(id)]));
  const getOutsideScope = Object.fromEntries(
    scopes.map((scope) => [
      scope,
      Object.fromEntries(
        ids.map((id) => [id, index.getOutsideScope(scope, id)]),
      ),
    ]),
  );
  return {
    all: index.all(),
    get,
    getOutsideScope,
    shareable: index.shareable(),
  };
}

function assertValidStoredDocument(raw, forbiddenSubstrings = []) {
  assert.equal(typeof raw, "string", "stored index must be serialized text");
  for (const token of forbiddenSubstrings) {
    assert.doesNotMatch(
      raw,
      new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `memory-only marker ${token} must not be saved`,
    );
  }
  const parsed = JSON.parse(raw);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.records));
  for (const record of parsed.records) {
    assert.equal(typeof record.scope, "string");
    assert.ok(record.scope.length > 0);
    assert.equal(record.entry.mayBeSaved, true);
  }
  return parsed;
}

async function seedPartiallyReadableText(scopeEntries, damagedRecord) {
  const seed = memoryIndexFile(undefined);
  const index = await openLocalIndex(seed.file);
  await index.replaceScopes(
    scopeEntries.map(({ scope, entries }) => ({ scope, entries })),
  );
  const document = JSON.parse(seed.text);
  document.records.push(damagedRecord);
  return JSON.stringify(document);
}

async function buildCleanIndex(scopeEntries) {
  const clean = memoryIndexFile(undefined);
  const index = await openLocalIndex(clean.file);
  if (scopeEntries.length > 0) {
    await index.replaceScopes(scopeEntries);
  }
  return index;
}

test("first publication after reopening a partially readable index preserves healthy records and matches a clean rebuild", async (t) => {
  const scopes = ["unrelated", "shared", "affected", "ephemeral"];
  const allIds = [
    "skill:unrelated-healthy",
    "skill:unrelated-refreshed",
    "skill:shared-item",
    "skill:affected-healthy",
    "skill:damaged-record",
    "skill:memory-only-public",
    "skill:memory-only-private",
    "skill:affected-memory-only",
  ];

  const unrelatedHealthy = makeEntry({
    id: "skill:unrelated-healthy",
    name: "Unrelated healthy",
    sources: ["unrelated-catalog"],
    category: "software-development",
  });
  const sharedV1 = makeEntry({
    id: "skill:shared-item",
    name: "Shared item",
    version: "1",
    sources: ["shared-catalog"],
    provider: "Shared publisher",
  });
  const affectedHealthy = makeEntry({
    id: "skill:affected-healthy",
    name: "Affected healthy",
    sources: ["affected-catalog"],
    category: "testing-and-quality",
  });
  const affectedSharedV1 = makeEntry({
    id: "skill:shared-item",
    name: "Shared item",
    version: "1",
    sources: ["affected-catalog"],
    description: "Older copy in affected scope",
  });

  // Valid JSON envelope with one ordinary record left incomplete.
  const incompleteRecord = {
    scope: "affected",
    entry: {
      id: "skill:damaged-record",
      name: "Incomplete ordinary record",
    },
  };

  const seededText = await seedPartiallyReadableText(
    [
      { scope: "unrelated", entries: [unrelatedHealthy] },
      { scope: "shared", entries: [sharedV1] },
      { scope: "affected", entries: [affectedHealthy, affectedSharedV1] },
    ],
    incompleteRecord,
  );

  const stored = memoryIndexFile(seededText);
  const index = await openLocalIndex(stored.file);

  await t.test(
    "reopen omits the incomplete record without rewriting the file",
    async () => {
      assert.equal(stored.replacements.length, 0);
      assert.equal(stored.text, seededText);

      const expected = await buildCleanIndex([
        { scope: "unrelated", entries: [unrelatedHealthy] },
        { scope: "shared", entries: [sharedV1] },
        { scope: "affected", entries: [affectedHealthy, affectedSharedV1] },
      ]);

      assert.equal(index.get("skill:damaged-record"), undefined);
      assert.deepEqual(
        captureView(index, scopes, allIds),
        captureView(expected, scopes, allIds),
      );
    },
  );

  const unrelatedRefreshed = makeEntry({
    id: "skill:unrelated-refreshed",
    name: "Unrelated refreshed",
    sources: ["unrelated-catalog-v2"],
    category: "documents-and-files",
  });

  await t.test(
    "failed unrelated refresh leaves state intact and retry publishes cleanly",
    async () => {
      const beforeView = captureView(index, scopes, allIds);
      const writeError = new Error("simulated replace failure");
      stored.failNextReplace(writeError);

      await assert.rejects(
        index.refresh("unrelated", [unrelatedRefreshed]),
        (error) => error === writeError,
      );

      assert.equal(stored.replacements.length, 0);
      assert.equal(stored.text, seededText);
      assert.deepEqual(captureView(index, scopes, allIds), beforeView);

      await index.refresh("unrelated", [unrelatedRefreshed]);
      assert.equal(stored.replacements.length, 1);

      const savedDoc = assertValidStoredDocument(stored.text, [
        "skill:damaged-record",
      ]);
      assert.equal(savedDoc.records.length, 4);

      const reopened = await openLocalIndex(stored.file);
      const expected = await buildCleanIndex([
        { scope: "unrelated", entries: [unrelatedRefreshed] },
        { scope: "shared", entries: [sharedV1] },
        { scope: "affected", entries: [affectedHealthy, affectedSharedV1] },
      ]);

      assert.deepEqual(
        captureView(reopened, scopes, allIds),
        captureView(expected, scopes, allIds),
      );
      assert.equal(reopened.get("skill:unrelated-healthy"), undefined);
      assert.equal(reopened.get("skill:damaged-record"), undefined);
    },
  );

  const memoryOnlyPublic = makeEntry({
    id: "skill:memory-only-public",
    name: "Memory-only public",
    sources: ["ephemeral-public"],
    private: false,
    mayBeSaved: false,
  });
  const memoryOnlyPrivate = makeEntry({
    id: "skill:memory-only-private",
    name: "Memory-only private",
    sources: ["ephemeral-private"],
    private: true,
    mayBeSaved: false,
  });

  await t.test(
    "memory-only entries stay out of storage and disappear on reopen",
    async () => {
      await index.add("ephemeral", [memoryOnlyPublic, memoryOnlyPrivate]);

      assert.ok(index.get("skill:memory-only-public"));
      assert.ok(index.get("skill:memory-only-private"));
      assert.equal(
        index.getOutsideScope("other", "skill:memory-only-public"),
        undefined,
      );
      assert.equal(
        index.getOutsideScope("other", "skill:memory-only-private"),
        undefined,
      );
      assert.ok(
        index
          .shareable()
          .some((entry) => entry.id === "skill:memory-only-public"),
      );
      assert.ok(
        !index
          .shareable()
          .some((entry) => entry.id === "skill:memory-only-private"),
      );

      assertValidStoredDocument(stored.text, [
        "skill:memory-only-public",
        "skill:memory-only-private",
        "ephemeral-public",
        "ephemeral-private",
      ]);

      const reopened = await openLocalIndex(stored.file);
      const expected = await buildCleanIndex([
        { scope: "unrelated", entries: [unrelatedRefreshed] },
        { scope: "shared", entries: [sharedV1] },
        { scope: "affected", entries: [affectedHealthy, affectedSharedV1] },
      ]);

      assert.deepEqual(
        captureView(reopened, scopes, allIds),
        captureView(expected, scopes, allIds),
      );
    },
  );

  const repairedRecord = makeEntry({
    id: "skill:damaged-record",
    name: "Repaired record",
    version: "1",
    sources: ["affected-fixture"],
    category: "security",
  });
  const sharedPrivateV2 = makeEntry({
    id: "skill:shared-item",
    name: "Shared item",
    version: "2",
    sources: ["affected-fixture"],
    private: true,
    mayBeSaved: true,
    description: "New private version from fixture rebuild",
  });
  const affectedMemoryOnly = makeEntry({
    id: "skill:affected-memory-only",
    name: "Affected memory-only",
    sources: ["affected-ephemeral"],
    private: false,
    mayBeSaved: false,
  });

  await t.test(
    "rebuilding affected scope retires old overlapping version, repairs damaged entry, and keeps memory-only entries transient",
    async () => {
      await index.refresh("affected", [
        affectedHealthy,
        repairedRecord,
        sharedPrivateV2,
        affectedMemoryOnly,
      ]);

      // Live handle sees memory-only entries, while outside-scope lookups exclude them.
      assert.ok(index.get("skill:affected-memory-only"));
      assert.equal(
        index.getOutsideScope("shared", "skill:affected-memory-only"),
        undefined,
      );
      assert.equal(index.get("skill:shared-item")?.version, "2");
      assert.equal(index.get("skill:shared-item")?.private, true);
      assert.ok(
        !index.shareable().some((entry) => entry.id === "skill:shared-item"),
      );

      const savedDoc = assertValidStoredDocument(stored.text, [
        "skill:memory-only-public",
        "skill:memory-only-private",
        "skill:affected-memory-only",
        "affected-ephemeral",
        "Older copy in affected scope",
      ]);
      assert.equal(
        savedDoc.records.filter(
          (record) => record.entry.id === "skill:shared-item",
        ).length,
        1,
      );
      assert.equal(
        savedDoc.records.find(
          (record) => record.entry.id === "skill:shared-item",
        )?.entry.version,
        "2",
      );

      const reopened = await openLocalIndex(stored.file);
      const expected = await buildCleanIndex([
        { scope: "unrelated", entries: [unrelatedRefreshed] },
        { scope: "shared", entries: [sharedV1] },
        {
          scope: "affected",
          entries: [affectedHealthy, repairedRecord, sharedPrivateV2],
        },
      ]);

      assert.deepEqual(
        captureView(reopened, scopes, allIds),
        captureView(expected, scopes, allIds),
      );
      assert.equal(reopened.get("skill:affected-memory-only"), undefined);
      assert.equal(reopened.get("skill:shared-item")?.version, "2");
      assert.equal(reopened.get("skill:shared-item")?.private, true);
      assert.equal(
        reopened.getOutsideScope("affected", "skill:shared-item"),
        undefined,
      );
    },
  );
});

test("failed replacement of the affected scope after reopen can be retried without reviving old versions", async () => {
  const scopes = ["catalog", "affected"];
  const ids = ["skill:keep", "skill:overlap"];

  const keep = makeEntry({
    id: "skill:keep",
    name: "Keep me",
    sources: ["catalog"],
  });
  const overlapV1 = makeEntry({
    id: "skill:overlap",
    name: "Overlap item",
    version: "1",
    sources: ["catalog"],
  });
  const overlapPrivateV2 = makeEntry({
    id: "skill:overlap",
    name: "Overlap item",
    version: "2",
    sources: ["affected-fixture"],
    private: true,
    mayBeSaved: true,
  });

  const seededText = await seedPartiallyReadableText(
    [
      { scope: "catalog", entries: [keep, overlapV1] },
      { scope: "affected", entries: [overlapV1] },
    ],
    {
      scope: "affected",
      entry: { id: "skill:partial", sources: ["broken"] },
    },
  );

  const stored = memoryIndexFile(seededText);
  const index = await openLocalIndex(stored.file);

  const failure = new Error("disk busy");
  stored.failNextReplace(failure);
  await assert.rejects(
    index.replaceScope("affected", [overlapPrivateV2]),
    (error) => error === failure,
  );

  assert.equal(index.get("skill:overlap")?.version, "1");
  assert.equal(index.get("skill:overlap")?.private, false);
  assert.equal(stored.text, seededText);

  await index.replaceScope("affected", [overlapPrivateV2]);
  assertValidStoredDocument(stored.text, ["skill:partial"]);

  const reopened = await openLocalIndex(stored.file);
  const clean = await buildCleanIndex([
    { scope: "catalog", entries: [keep, overlapV1] },
    { scope: "affected", entries: [overlapPrivateV2] },
  ]);

  assert.deepEqual(
    captureView(reopened, scopes, ids),
    captureView(clean, scopes, ids),
  );
  assert.equal(reopened.get("skill:overlap")?.version, "2");
  assert.equal(reopened.get("skill:overlap")?.private, true);
  assert.equal(
    reopened.getOutsideScope("affected", "skill:overlap"),
    undefined,
  );
});
