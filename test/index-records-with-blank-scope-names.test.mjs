import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const makeEntry = (id, options = {}) => ({
  id,
  name: options.name ?? id,
  version: options.version ?? "1.0.0",
  kind: { value: "skill", origin: "stated" },
  sources: { value: options.sources ?? ["local"], origin: "stated" },
  private: options.private ?? false,
  mayBeSaved: options.mayBeSaved ?? true,
});

function memoryFile(initial) {
  let text = initial;
  const replacements = [];
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        replacements.push(value);
        text = value;
      },
    },
    replacements,
    get text() {
      return text;
    },
  };
}

test("reopening skips empty and whitespace-only scope records without affecting valid neighbors or trimming scopes", async () => {
  const initial = JSON.stringify({
    version: 1,
    records: [
      {
        scope: "",
        entry: makeEntry("empty-only", {
          name: "Empty scope record",
          sources: ["empty-source"],
        }),
      },
      {
        scope: "   ",
        entry: makeEntry("spaces-only", {
          name: "Spaces scope record",
          sources: ["spaces-source"],
        }),
      },
      {
        scope: "\t\n\r ",
        entry: makeEntry("mixed-ws-only", {
          name: "Mixed whitespace scope record",
          sources: ["mixed-ws-source"],
        }),
      },
      {
        scope: "\u00a0",
        entry: makeEntry("nbsp-only", {
          name: "NBSP scope record",
          sources: ["nbsp-source"],
        }),
      },
      {
        scope: "  ",
        entry: makeEntry("shared-id", {
          name: "Damaged blank-scope twin",
          version: "9.9.9",
          sources: ["blank-source"],
          private: true,
        }),
      },
      {
        scope: "listing",
        entry: makeEntry("shared-id", {
          name: "Valid public twin",
          version: "1.0.0",
          sources: ["listing-source"],
          private: false,
        }),
      },
      {
        scope: "listing",
        entry: makeEntry("b-trimmed", {
          name: "Exact scope entry",
          sources: ["exact-scope"],
        }),
      },
      {
        scope: " listing ",
        entry: makeEntry("a-spaced", {
          name: "Spaced scope entry",
          sources: ["spaced-scope"],
        }),
      },
      {
        scope: "listing",
        entry: makeEntry("c-private", {
          name: "Private valid entry",
          sources: ["private-source"],
          private: true,
        }),
      },
      {
        scope: null,
        entry: makeEntry("null-scope"),
      },
      {
        scope: "listing",
        entry: { id: "malformed-entry" },
      },
    ],
  });

  const stored = memoryFile(initial);
  const index = await openLocalIndex(stored.file);

  // Opening alone writes nothing.
  assert.equal(stored.replacements.length, 0);
  assert.equal(stored.text, initial);

  // Blank-scope-only records are skipped.
  assert.equal(index.get("empty-only"), undefined);
  assert.equal(index.get("spaces-only"), undefined);
  assert.equal(index.get("mixed-ws-only"), undefined);
  assert.equal(index.get("nbsp-only"), undefined);
  assert.equal(index.get("null-scope"), undefined);
  assert.equal(index.get("malformed-entry"), undefined);

  // Shared ID keeps only the valid record's metadata, sources, version, and privacy.
  const shared = index.get("shared-id");
  assert.ok(shared);
  assert.equal(shared.name, "Valid public twin");
  assert.equal(shared.version, "1.0.0");
  assert.equal(shared.private, false);
  assert.deepEqual(shared.sources.value, ["listing-source"]);
  assert.equal(index.getOutsideScope("listing", "shared-id"), undefined);

  // Two valid scopes differing by surrounding spaces stay distinct and untrimmed.
  assert.equal(
    index.getOutsideScope("listing", "a-spaced")?.name,
    "Spaced scope entry",
  );
  assert.equal(index.getOutsideScope(" listing ", "a-spaced"), undefined);
  assert.equal(
    index.getOutsideScope(" listing ", "b-trimmed")?.name,
    "Exact scope entry",
  );
  assert.equal(index.getOutsideScope("listing", "b-trimmed"), undefined);

  // all() and shareable() preserve ordering and privacy.
  assert.deepEqual(
    index.all().map(({ id }) => id),
    ["a-spaced", "b-trimmed", "c-private", "shared-id"],
  );
  assert.deepEqual(
    index.shareable().map(({ id }) => id),
    ["a-spaced", "b-trimmed", "shared-id"],
  );

  // Unrelated refresh publishes only valid records without republishing blank scopes.
  await index.refresh("other", [
    makeEntry("d-other", { name: "Other scope entry", sources: ["other"] }),
  ]);
  assert.equal(stored.replacements.length, 1);

  const persisted = JSON.parse(stored.text);
  assert.equal(persisted.version, 1);
  assert.deepEqual(
    persisted.records.map(({ scope, entry }) => ({
      scope,
      id: entry.id,
      private: entry.private,
    })),
    [
      { scope: "listing", id: "shared-id", private: false },
      { scope: "listing", id: "b-trimmed", private: false },
      { scope: "listing", id: "c-private", private: true },
      { scope: " listing ", id: "a-spaced", private: false },
      { scope: "other", id: "d-other", private: false },
    ],
  );

  // Another reopen matches the persisted valid state.
  const reopened = await openLocalIndex(stored.file);
  assert.equal(stored.replacements.length, 1);
  assert.equal(reopened.get("empty-only"), undefined);
  assert.equal(reopened.get("spaces-only"), undefined);
  assert.equal(reopened.get("mixed-ws-only"), undefined);
  assert.equal(reopened.get("nbsp-only"), undefined);
  assert.equal(reopened.get("shared-id")?.private, false);
  assert.equal(reopened.get("shared-id")?.name, "Valid public twin");
  assert.equal(
    reopened.getOutsideScope("listing", "a-spaced")?.name,
    "Spaced scope entry",
  );
  assert.equal(reopened.getOutsideScope(" listing ", "a-spaced"), undefined);
  assert.deepEqual(
    reopened.all().map(({ id }) => id),
    ["a-spaced", "b-trimmed", "c-private", "d-other", "shared-id"],
  );
  assert.deepEqual(
    reopened.shareable().map(({ id }) => id),
    ["a-spaced", "b-trimmed", "d-other", "shared-id"],
  );
});

test("invalid replacement batches with empty or whitespace-only scopes fail before publication", async () => {
  const initial = JSON.stringify({
    version: 1,
    records: [
      { scope: "listing", entry: makeEntry("keep-me", { name: "Keep me" }) },
    ],
  });
  const stored = memoryFile(initial);
  const index = await openLocalIndex(stored.file);

  for (const badScope of ["", "   ", "\t\n ", "\u00a0"]) {
    await assert.rejects(index.add(badScope, [makeEntry("bad")]), TypeError);
    await assert.rejects(
      index.refresh(badScope, [makeEntry("bad")]),
      TypeError,
    );
    await assert.rejects(
      index.replaceScope(badScope, [makeEntry("bad")]),
      TypeError,
    );
    await assert.rejects(
      index.replaceScopes([
        { scope: "listing", entries: [makeEntry("replaced")] },
        { scope: badScope, entries: [makeEntry("bad")] },
      ]),
      TypeError,
    );
  }

  assert.equal(stored.replacements.length, 0);
  assert.equal(stored.text, initial);
  assert.deepEqual(
    index.all().map(({ id }) => id),
    ["keep-me"],
  );
});

test("version handling stays intact while unversioned envelopes also skip blank scopes", async () => {
  const unsupportedText = JSON.stringify({
    version: 2,
    records: [{ scope: "listing", entry: makeEntry("future") }],
  });
  const unsupported = memoryFile(unsupportedText);
  const futureIndex = await openLocalIndex(unsupported.file);
  assert.deepEqual(futureIndex.all(), []);
  assert.equal(unsupported.replacements.length, 0);
  assert.equal(unsupported.text, unsupportedText);

  const legacyText = JSON.stringify({
    records: [
      { scope: "   ", entry: makeEntry("legacy-blank") },
      { scope: "listing", entry: makeEntry("legacy-good") },
    ],
  });
  const legacy = memoryFile(legacyText);
  const legacyIndex = await openLocalIndex(legacy.file);
  assert.equal(legacy.replacements.length, 0);
  assert.equal(legacy.text, legacyText);
  assert.deepEqual(
    legacyIndex.all().map(({ id }) => id),
    ["legacy-good"],
  );
});
