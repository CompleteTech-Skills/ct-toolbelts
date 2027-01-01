import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (id, options = {}) => ({
  id,
  name: options.name ?? id,
  kind: marked("skill"),
  sources: marked(options.sources ?? ["listing"]),
  private: options.private ?? false,
  mayBeSaved: options.mayBeSaved ?? true,
  ...(options.version === undefined ? {} : { version: options.version }),
  ...(options.description === undefined
    ? {}
    : { description: options.description }),
});

function createInjectedIndexFile(initial, { withLock = false } = {}) {
  let text = initial;
  const replacements = [];
  let lockChain = Promise.resolve();
  let lockEntries = 0;
  let lockReleases = 0;
  let activeLocks = 0;
  let onBeforeLockAcquire;

  const file = {
    async read() {
      return text;
    },
    async replace(nextText) {
      replacements.push(nextText);
      text = nextText;
    },
    ...(withLock
      ? {
          async withLock(operation) {
            if (onBeforeLockAcquire) {
              const hook = onBeforeLockAcquire;
              onBeforeLockAcquire = undefined;
              await hook();
            }
            const run = lockChain.then(async () => {
              lockEntries += 1;
              activeLocks += 1;
              try {
                return await operation();
              } finally {
                activeLocks -= 1;
                lockReleases += 1;
              }
            });
            lockChain = run.catch(() => undefined);
            return run;
          },
        }
      : {}),
  };

  return {
    file,
    replacements,
    get text() {
      return text;
    },
    setText(nextText) {
      text = nextText;
    },
    get lockEntries() {
      return lockEntries;
    },
    get lockReleases() {
      return lockReleases;
    },
    get activeLocks() {
      return activeLocks;
    },
    beforeNextLock(hook) {
      onBeforeLockAcquire = hook;
    },
  };
}

const V1_INITIAL = JSON.stringify({
  version: 1,
  records: [
    { scope: "saved", entry: entry("existing", { name: "Existing V1" }) },
  ],
});

const V2_BYTES = JSON.stringify(
  {
    version: 2,
    schema: "future-index-v2",
    records: [
      {
        scope: "future",
        entry: entry("newer", { name: "Newer Format Entry" }),
        metadata: { retention: "keep" },
      },
    ],
  },
  null,
  2,
);

test("preserves a newer format file across add, refresh, replaceScope, and replaceScopes", async () => {
  const operations = [
    ["add", (index) => index.add("saved", [entry("a")])],
    ["refresh", (index) => index.refresh("saved", [entry("b")])],
    ["replaceScope", (index) => index.replaceScope("saved", [entry("c")])],
    [
      "replaceScopes",
      (index) =>
        index.replaceScopes([
          { scope: "saved", entries: [entry("d")] },
          { scope: "other", entries: [entry("e")] },
        ]),
    ],
  ];

  for (const [label, run] of operations) {
    const store = createInjectedIndexFile(V1_INITIAL, { withLock: true });
    const index = await openLocalIndex(store.file);

    store.setText(V2_BYTES);

    await assert.rejects(
      () => run(index),
      /Incompatible local index format version 2.*expected 1/i,
      label,
    );
    assert.equal(store.replacements.length, 0, `${label} must not replace`);
    assert.equal(store.text, V2_BYTES, `${label} must retain exact bytes`);
    assert.equal(store.lockEntries, 1, `${label} must acquire lock`);
    assert.equal(store.lockReleases, 1, `${label} must release lock`);
    assert.equal(store.activeLocks, 0, `${label} must leave no active lock`);
    assert.deepEqual(
      index.all().map(({ id }) => id),
      ["existing"],
      `${label} must not mutate in-memory state after failure`,
    );
  }
});

test("locked writer race keeps newer format written by a second handle after open", async () => {
  const store = createInjectedIndexFile(V1_INITIAL, { withLock: true });
  const older = await openLocalIndex(store.file);
  const second = await openLocalIndex(store.file);

  // First handle opens at version 1. Before it acquires the lock to write,
  // a second writer upgrades the underlying file to a well-formed version 2.
  store.beforeNextLock(async () => {
    store.setText(V2_BYTES);
  });

  await assert.rejects(
    () => older.add("saved", [entry("stale-write")]),
    /Incompatible local index format version 2.*expected 1/i,
  );
  assert.equal(store.replacements.length, 0);
  assert.equal(store.text, V2_BYTES);
  assert.equal(store.lockEntries, 1);
  assert.equal(store.lockReleases, 1);
  assert.equal(older.get("stale-write"), undefined);

  // The second handle opened at version 1 must also refuse to overwrite v2.
  await assert.rejects(
    () => second.refresh("saved", [entry("other-stale-write")]),
    /Incompatible local index format version 2.*expected 1/i,
  );
  assert.equal(store.replacements.length, 0);
  assert.equal(store.text, V2_BYTES);
  assert.equal(store.lockEntries, 2);
  assert.equal(store.lockReleases, 2);
});

test("recovers on the same handle after a supported file returns", async () => {
  const store = createInjectedIndexFile(V1_INITIAL, { withLock: true });
  const index = await openLocalIndex(store.file);

  store.setText(V2_BYTES);
  await assert.rejects(
    () => index.add("saved", [entry("blocked")]),
    /Incompatible local index format version 2/i,
  );
  assert.equal(store.replacements.length, 0);
  assert.equal(store.text, V2_BYTES);

  // A supported version 1 file returns (for example with a private entry).
  const restored = JSON.stringify({
    version: 1,
    records: [
      {
        scope: "saved",
        entry: entry("restored", { private: true }),
      },
    ],
  });
  store.setText(restored);

  await index.add("extra", [
    entry("saved-extra", { description: "after recovery" }),
    entry("ephemeral", {
      mayBeSaved: false,
      private: true,
      description: "memory only secret",
    }),
  ]);

  assert.equal(store.replacements.length, 1);
  const persisted = JSON.parse(store.text);
  assert.equal(persisted.version, 1);
  assert.deepEqual(persisted.records.map((record) => record.entry.id).sort(), [
    "restored",
    "saved-extra",
  ]);
  assert.equal(store.text.includes("memory only secret"), false);
  assert.equal(index.get("restored").private, true);
  assert.equal(index.get("ephemeral").private, true);
  assert.equal(index.get("ephemeral").mayBeSaved, false);
  assert.deepEqual(
    index.shareable().map(({ id }) => id),
    ["saved-extra"],
  );

  // Also verify recovery when the file is removed (undefined) after an incompatibility error.
  store.setText(V2_BYTES);
  await assert.rejects(
    () => index.refresh("extra", [entry("blocked-again")]),
    /Incompatible local index format version 2/i,
  );
  assert.equal(store.replacements.length, 1);
  assert.equal(store.text, V2_BYTES);

  store.setText(undefined);
  await index.replaceScope("other", [entry("rebuilt")]);
  assert.equal(store.replacements.length, 2);
  assert.equal(JSON.parse(store.text).version, 1);
  assert.deepEqual(
    JSON.parse(store.text).records.map((record) => record.entry.id),
    ["rebuilt"],
  );
  // Private ephemeral entry from memory survives in its own scope and stays off disk.
  assert.equal(index.get("ephemeral").private, true);
  assert.equal(index.get("ephemeral").mayBeSaved, false);
  assert.equal(store.text.includes("memory only secret"), false);
});

test("preserves other unsupported versions written after opening a supported index", async () => {
  for (const version of [0, 3, "2", null, {}, []]) {
    const store = createInjectedIndexFile(V1_INITIAL, { withLock: true });
    const index = await openLocalIndex(store.file);
    const futureBytes = JSON.stringify({
      version,
      records: [{ scope: "other", entry: entry("other") }],
    });
    store.setText(futureBytes);

    await assert.rejects(
      () => index.add("saved", [entry("blocked")]),
      /Incompatible local index format version/i,
      `version ${JSON.stringify(version)}`,
    );
    assert.equal(store.replacements.length, 0);
    assert.equal(store.text, futureBytes);
  }
});

test("preserves newer format after opening an unversioned legacy or missing index", async () => {
  const legacyStore = createInjectedIndexFile(
    JSON.stringify({
      records: [{ scope: "legacy", entry: entry("old") }],
    }),
    { withLock: true },
  );
  const legacyIndex = await openLocalIndex(legacyStore.file);
  legacyStore.setText(V2_BYTES);
  await assert.rejects(
    () => legacyIndex.add("legacy", [entry("new")]),
    /Incompatible local index format version 2/i,
  );
  assert.equal(legacyStore.replacements.length, 0);
  assert.equal(legacyStore.text, V2_BYTES);

  const missingStore = createInjectedIndexFile(undefined, { withLock: true });
  const missingIndex = await openLocalIndex(missingStore.file);
  await missingIndex.add("initial", [entry("first")]);
  assert.equal(missingStore.replacements.length, 1);

  missingStore.setText(V2_BYTES);
  await assert.rejects(
    () => missingIndex.replaceScopes([{ scope: "initial", entries: [] }]),
    /Incompatible local index format version 2/i,
  );
  assert.equal(missingStore.replacements.length, 1);
  assert.equal(missingStore.text, V2_BYTES);
});

test("preserves damaged-record recovery alongside valid neighboring records and privacy/storage flags", async () => {
  const mixed = JSON.stringify({
    version: 1,
    records: [
      { scope: "saved", entry: { id: "damaged-missing-fields" } },
      { scope: "", entry: entry("empty-scope") },
      null,
      {
        scope: "saved",
        entry: entry("valid-private", { private: true }),
      },
      {
        scope: "saved",
        entry: entry("valid-public", { private: false }),
      },
      {
        scope: "saved",
        entry: entry("unsavable-ignored-on-read", { mayBeSaved: false }),
      },
    ],
  });

  const store = createInjectedIndexFile(mixed, { withLock: true });
  const index = await openLocalIndex(store.file);

  assert.deepEqual(
    index.all().map(({ id }) => id),
    ["valid-private", "valid-public"],
  );
  assert.equal(index.get("valid-private").private, true);
  assert.deepEqual(
    index.shareable().map(({ id }) => id),
    ["valid-public"],
  );
  assert.equal(index.get("unsavable-ignored-on-read"), undefined);
  assert.equal(store.replacements.length, 0);
  assert.equal(store.text, mixed);

  // If the file is replaced with version 2, valid records remain readable in memory
  // and the newer file stays intact.
  store.setText(V2_BYTES);
  await assert.rejects(
    () => index.add("saved", [entry("blocked")]),
    /Incompatible local index format version 2/i,
  );
  assert.equal(store.replacements.length, 0);
  assert.equal(store.text, V2_BYTES);
  assert.equal(index.get("valid-private").private, true);
  assert.deepEqual(
    index.shareable().map(({ id }) => id),
    ["valid-public"],
  );
});
