import assert from "node:assert/strict";
import test from "node:test";
import { createIndexReader } from "../packages/core/src/index-reader-refresh-lag.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry(id, version, overrides = {}) {
  return {
    id,
    name: `${id} ${version}`,
    version,
    kind: marked("skill"),
    sources: marked(["synthetic-catalog"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function memoryFile(initialText) {
  let text = initialText;
  let writes = 0;
  let locks = 0;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        writes += 1;
        text = next;
      },
      async withLock(operation) {
        locks += 1;
        return operation();
      },
    },
    setText(next) {
      text = next;
    },
    getWrites() {
      return writes;
    },
    getLocks() {
      return locks;
    },
  };
}

async function measureDecodeWork(operation) {
  const originalParse = JSON.parse;
  const originalGetOwnPropertyNames = Object.getOwnPropertyNames;
  let parseCalls = 0;
  let entryChecks = 0;

  JSON.parse = function parseWithCount(...args) {
    parseCalls += 1;
    return originalParse.apply(this, args);
  };
  Object.getOwnPropertyNames = function ownNamesWithCount(target) {
    if (
      target !== null &&
      typeof target === "object" &&
      Object.hasOwn(target, "mayBeSaved")
    ) {
      entryChecks += 1;
    }
    return originalGetOwnPropertyNames.call(this, target);
  };

  try {
    const result = await operation();
    return { result, parseCalls, entryChecks };
  } finally {
    JSON.parse = originalParse;
    Object.getOwnPropertyNames = originalGetOwnPropertyNames;
  }
}

function buildTenThousandRecords() {
  const records = [];
  const total = 10_000;
  for (let i = 0; i < total; i += 1) {
    const scope =
      i < 200
        ? i < 100
          ? "belt-a"
          : "belt-b"
        : i % 2 === 0
          ? "belt-a"
          : "belt-b";
    // Include duplicate identities in separate scopes and private items.
    const idNumber = i < 200 ? i % 100 : i;
    const id = `skill:item-${String(idNumber).padStart(5, "0")}`;
    const isPrivate = i % 17 === 0;
    const sourceLabel = scope === "belt-a" ? "catalog-a" : "catalog-b";
    records.push({
      scope,
      entry: entry(id, "1.0.0", {
        private: isPrivate,
        sources: marked([sourceLabel]),
      }),
    });
  }
  return JSON.stringify({ version: 1, records });
}

test("10,000-entry strict refresh decodes once and matches an ordinary reopen", async () => {
  const emptyStored = memoryFile(undefined);
  const largeText = buildTenThousandRecords();

  const reader = await createIndexReader(emptyStored.file);
  emptyStored.setText(largeText);

  const refreshWork = await measureDecodeWork(() => reader.refresh());
  assert.deepEqual(refreshWork.result, { ok: true, published: true });
  assert.equal(refreshWork.parseCalls, 1);
  assert.equal(refreshWork.entryChecks, 10_000);
  assert.equal(emptyStored.getWrites(), 0);
  assert.equal(emptyStored.getLocks(), 0);

  const reopenStored = memoryFile(largeText);
  const reopenWork = await measureDecodeWork(() =>
    openLocalIndex(reopenStored.file),
  );
  assert.equal(reopenWork.parseCalls, 1);
  assert.equal(reopenWork.entryChecks, 10_000);

  const snapshot = reader.snapshot();
  const reopened = reopenWork.result;

  assert.equal(snapshot.all().length, reopened.all().length);
  assert.deepEqual(snapshot.all(), reopened.all());
  assert.deepEqual(snapshot.shareable(), reopened.shareable());

  // Verify duplicate identities across scopes merge identically.
  const sharedId = "skill:item-00000";
  assert.deepEqual(snapshot.get(sharedId), reopened.get(sharedId));
  assert.deepEqual(
    snapshot.getOutsideScope("belt-a", sharedId),
    reopened.getOutsideScope("belt-a", sharedId),
  );
  assert.deepEqual(
    snapshot.getOutsideScope("belt-b", sharedId),
    reopened.getOutsideScope("belt-b", sharedId),
  );
  assert.equal(snapshot.get(sharedId)?.private, true);
  assert.deepEqual(snapshot.get(sharedId)?.sources.value, [
    "catalog-a",
    "catalog-b",
  ]);
});

test("strict refresh validates non-persistent rows before swapping and excludes them from snapshots", async () => {
  const initialText = JSON.stringify({
    version: 1,
    records: [{ scope: "belt-a", entry: entry("skill:keep", "1") }],
  });
  const stored = memoryFile(initialText);
  const reader = await createIndexReader(stored.file);
  const initialSnapshot = reader.snapshot();

  const withValidEphemeral = JSON.stringify({
    version: 1,
    records: [
      { scope: "belt-a", entry: entry("skill:saved", "2") },
      {
        scope: "session",
        entry: entry("skill:ephemeral", "2", {
          mayBeSaved: false,
          private: true,
        }),
      },
    ],
  });
  stored.setText(withValidEphemeral);
  const okWork = await measureDecodeWork(() => reader.refresh());
  assert.deepEqual(okWork.result, { ok: true, published: true });
  assert.equal(okWork.parseCalls, 1);
  assert.equal(okWork.entryChecks, 2);
  assert.equal(reader.snapshot().get("skill:saved")?.version, "2");
  assert.equal(reader.snapshot().get("skill:ephemeral"), undefined);
  assert.equal(initialSnapshot.get("skill:keep")?.version, "1");

  const withMalformedEphemeral = JSON.stringify({
    version: 1,
    records: [
      { scope: "belt-a", entry: entry("skill:saved", "3") },
      {
        scope: "session",
        entry: {
          ...entry("skill:bad-ephemeral", "3", { mayBeSaved: false }),
          unknownField: "nope",
        },
      },
    ],
  });
  stored.setText(withMalformedEphemeral);
  const badWork = await measureDecodeWork(() => reader.refresh());
  assert.equal(badWork.result.ok, false);
  assert.equal(badWork.parseCalls, 1);
  assert.equal(badWork.entryChecks, 2);
  assert.equal(reader.snapshot().get("skill:saved")?.version, "2");
  assert.equal(stored.getWrites(), 0);
});

test("malformed final record and incompatible version fail refresh without losing previous snapshot", async () => {
  const validText = JSON.stringify({
    version: 1,
    records: [{ scope: "belt-a", entry: entry("skill:one", "1") }],
  });
  const stored = memoryFile(validText);
  const reader = await createIndexReader(stored.file);
  const before = reader.snapshot();

  // Malformed final record after valid records.
  stored.setText(
    JSON.stringify({
      version: 1,
      records: [
        { scope: "belt-a", entry: entry("skill:one", "2") },
        { scope: "belt-a", entry: entry("skill:two", "2") },
        { scope: "belt-a", entry: { id: "skill:broken" } },
      ],
    }),
  );
  const malformedFinal = await reader.refresh();
  assert.equal(malformedFinal.ok, false);
  assert.equal(reader.snapshot(), before);
  assert.equal(reader.snapshot().get("skill:one")?.version, "1");

  // Incompatible version.
  stored.setText(
    JSON.stringify({
      version: 2,
      records: [{ scope: "belt-a", entry: entry("skill:one", "3") }],
    }),
  );
  const incompatible = await reader.refresh();
  assert.equal(incompatible.ok, false);
  assert.equal(reader.snapshot(), before);
  assert.equal(reader.snapshot().get("skill:one")?.version, "1");

  // Missing version envelope.
  stored.setText(
    JSON.stringify({
      records: [{ scope: "belt-a", entry: entry("skill:one", "4") }],
    }),
  );
  const missingVersion = await reader.refresh();
  assert.equal(missingVersion.ok, false);
  assert.equal(reader.snapshot(), before);
  assert.equal(reader.snapshot().get("skill:one")?.version, "1");

  assert.equal(stored.getWrites(), 0);
  assert.equal(stored.getLocks(), 0);
});

test("normal startup recovery preserves valid records from partially damaged files", async () => {
  const damagedText = JSON.stringify({
    version: 1,
    records: [
      { scope: "belt-a", entry: entry("skill:valid-first", "1") },
      { scope: "belt-a", entry: { id: "skill:broken" } },
      { scope: "", entry: entry("skill:empty-scope", "1") },
      { scope: "belt-b", entry: entry("skill:valid-last", "1") },
    ],
  });
  const stored = memoryFile(damagedText);
  const reader = await createIndexReader(stored.file);
  assert.deepEqual(
    reader
      .snapshot()
      .all()
      .map((item) => item.id),
    ["skill:valid-first", "skill:valid-last"],
  );

  // Strict refresh rejects the exact same partially damaged file.
  const refreshed = await reader.refresh();
  assert.equal(refreshed.ok, false);
  assert.deepEqual(
    reader
      .snapshot()
      .all()
      .map((item) => item.id),
    ["skill:valid-first", "skill:valid-last"],
  );
});

test("deletion clears snapshot on refresh while retaining earlier snapshots", async () => {
  const initialText = JSON.stringify({
    version: 1,
    records: [{ scope: "belt-a", entry: entry("skill:one", "1") }],
  });
  const stored = memoryFile(initialText);
  const reader = await createIndexReader(stored.file);
  const before = reader.snapshot();
  assert.equal(before.all().length, 1);

  stored.setText(undefined);
  const deleted = await reader.refresh();
  assert.deepEqual(deleted, { ok: true, published: true });
  assert.deepEqual(reader.snapshot().all(), []);
  assert.equal(before.get("skill:one")?.version, "1");
  assert.equal(stored.getWrites(), 0);
});

test("overlapping reads prevent a slower earlier refresh from replacing a newer snapshot", async () => {
  const initialText = JSON.stringify({
    version: 1,
    records: [{ scope: "belt-a", entry: entry("skill:one", "1") }],
  });
  const firstText = JSON.stringify({
    version: 1,
    records: [{ scope: "belt-a", entry: entry("skill:one", "2") }],
  });
  const secondText = JSON.stringify({
    version: 1,
    records: [{ scope: "belt-a", entry: entry("skill:one", "3") }],
  });

  const firstStarted = deferred();
  const releaseFirst = deferred();
  let readIndex = 0;
  let writes = 0;

  const reader = await createIndexReader({
    async read() {
      const current = readIndex;
      readIndex += 1;
      if (current === 0) return initialText;
      if (current === 1) {
        firstStarted.resolve();
        await releaseFirst.promise;
        return firstText;
      }
      return secondText;
    },
    async replace() {
      writes += 1;
      throw new Error("refresh must not write");
    },
  });

  const earlier = reader.refresh();
  await firstStarted.promise;

  const later = await reader.refresh();
  assert.deepEqual(later, { ok: true, published: true });
  assert.equal(reader.snapshot().get("skill:one")?.version, "3");

  releaseFirst.resolve();
  assert.deepEqual(await earlier, { ok: true, published: false });
  assert.equal(reader.snapshot().get("skill:one")?.version, "3");
  assert.equal(writes, 0);
});
