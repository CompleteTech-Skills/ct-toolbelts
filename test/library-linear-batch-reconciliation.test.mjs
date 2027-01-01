import assert from "node:assert/strict";
import test from "node:test";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

function makeEntry(overrides) {
  return Object.freeze({
    id: "entry-id",
    origin: "saved",
    storedAt: "2026-06-01T12:00:00.000Z",
    name: "belt-name",
    version: "1.0.0",
    text: "body",
    ...overrides,
  });
}

function makeListing(entries, unreadable = []) {
  return Object.freeze({
    entries: Object.freeze(entries),
    unreadable: Object.freeze(unreadable),
  });
}

async function reconcileIndependently(selected, snapshot) {
  const reader = { list: async () => snapshot };
  return Promise.all(
    selected.map((entry) => reconcileLibraryRevisionSelection(entry, reader)),
  );
}

test("matches independent single selections across mixed saved and imported records", async () => {
  const alphaSaved = makeEntry({
    id: "saved-alpha",
    origin: "saved",
    name: "alpha",
    version: "2.0.0",
    text: "alpha-current",
  });
  const alphaImported = makeEntry({
    id: "imported-alpha",
    origin: "imported",
    name: "alpha",
    version: "1.5.0",
    text: "alpha-imported",
  });
  const dupFirst = makeEntry({
    id: "saved-dup-1",
    origin: "saved",
    name: "shared-name",
    version: "1.0.0",
    text: "first-match",
  });
  const dupSecond = makeEntry({
    id: "imported-dup-2",
    origin: "imported",
    name: "shared-name",
    version: "2.0.0",
    text: "second-match",
  });
  const betaImported = makeEntry({
    id: "imported-beta",
    origin: "imported",
    name: "beta",
    version: "3.0.0",
    text: "beta-body",
  });
  const protoSaved = makeEntry({
    id: "__proto__",
    origin: "saved",
    name: "constructor",
    version: "1.0.0",
    text: "proto-body",
  });

  // Put imported same-name before exact saved id, and duplicate ids to check first-match precedence.
  const duplicateIdFirst = makeEntry({
    id: "same-id",
    origin: "saved",
    name: "dup-id",
    version: "1.0.0",
    text: "first-id",
  });
  const duplicateIdSecond = makeEntry({
    id: "same-id",
    origin: "imported",
    name: "dup-id",
    version: "2.0.0",
    text: "second-id",
  });

  const snapshot = makeListing([
    alphaImported,
    dupFirst,
    dupSecond,
    alphaSaved,
    betaImported,
    protoSaved,
    duplicateIdFirst,
    duplicateIdSecond,
  ]);

  const selected = [
    // Exact saved ID appears after imported same-name; exact match must win.
    alphaSaved,
    // Revised text and version on exact ID.
    makeEntry({ ...alphaSaved, version: "1.0.0", text: "alpha-old" }),
    // Missing ID with two name matches; first listing entry must win.
    makeEntry({ id: "missing-dup", origin: "imported", name: "shared-name" }),
    // Repeated missing ID with two name matches.
    makeEntry({ id: "missing-dup", origin: "saved", name: "shared-name" }),
    // Completely missing ID and name.
    makeEntry({ id: "absent-id", origin: "saved", name: "no-such-belt" }),
    // Origin change on the same ID.
    makeEntry({ ...betaImported, origin: "saved" }),
    // Object.prototype property names in id and name.
    protoSaved,
    makeEntry({ id: "missing-ctor", origin: "imported", name: "constructor" }),
    // Duplicate IDs in listing; first entry must win.
    makeEntry({ ...duplicateIdFirst, version: "0.9.0" }),
  ];

  let reads = 0;
  const batch = await reopenLibraryBatch(selected, {
    async list() {
      reads += 1;
      return snapshot;
    },
  });
  const single = await reconcileIndependently(selected, snapshot);

  assert.equal(reads, 1);
  assert.deepEqual(batch, single);
  assert.deepEqual(batch[2], { status: "alternative", alternative: dupFirst });
  assert.deepEqual(batch[3], { status: "alternative", alternative: dupFirst });
  assert.equal(batch[0].status, "unchanged");
  assert.equal(batch[0].entry, alphaSaved);
  assert.deepEqual(batch[5], {
    status: "revised",
    entry: betaImported,
    differences: { text: false, version: false, origin: true },
  });
  assert.deepEqual(batch[8], {
    status: "revised",
    entry: duplicateIdFirst,
    differences: { text: false, version: true, origin: false },
  });
});

test("uses linear property reads on a large synthetic listing without timing assertions", async () => {
  const entryCount = 2000;
  let idReads = 0;
  let nameReads = 0;
  const entries = [];

  for (let i = 0; i < entryCount; i += 1) {
    const id = `belt-${i}`;
    const name = i < 2 ? "duplicate-name" : `name-${i}`;
    const origin = i % 2 === 0 ? "saved" : "imported";
    entries.push({
      get id() {
        idReads += 1;
        return id;
      },
      get name() {
        nameReads += 1;
        return name;
      },
      origin,
      storedAt: "2026-06-01T12:00:00.000Z",
      version: "1.0.0",
      text: `text-${i}`,
    });
  }

  const selected = [];
  for (let i = 0; i < 200; i += 1) {
    // Mix missing IDs, exact matches near the end, and name alternatives.
    if (i % 4 === 0) {
      selected.push(
        makeEntry({ id: `missing-${i}`, origin: "saved", name: `absent-${i}` }),
      );
    } else if (i % 4 === 1) {
      selected.push(
        makeEntry({
          id: `missing-dup-${i}`,
          origin: "imported",
          name: "duplicate-name",
        }),
      );
    } else {
      const target = entryCount - 1 - i;
      selected.push(
        makeEntry({
          id: `belt-${target}`,
          origin: target % 2 === 0 ? "saved" : "imported",
          name: `name-${target}`,
          version: "1.0.0",
          text: `text-${target}`,
        }),
      );
    }
  }

  let listCalls = 0;
  const results = await reopenLibraryBatch(selected, {
    async list() {
      listCalls += 1;
      return { entries, unreadable: [] };
    },
  });

  assert.equal(listCalls, 1);
  assert.equal(results.length, selected.length);
  assert.equal(idReads, entryCount);
  assert.equal(nameReads, entryCount);

  assert.equal(results[0].status, "missing");
  assert.equal(results[1].status, "alternative");
  assert.equal(results[2].status, "unchanged");
});

test("retains error classification and independent unreadable lists", async () => {
  const selected = [
    makeEntry({ id: "a", name: "alpha" }),
    makeEntry({ id: "b", name: "beta" }),
    makeEntry({ id: "c", name: "gamma" }),
  ];

  const sourceUnreadable = ["broken-1.json", "broken-2.json"];
  const unreadableResults = await reopenLibraryBatch(selected, {
    async list() {
      return {
        entries: [selected[0]],
        unreadable: sourceUnreadable,
      };
    },
  });

  assert.equal(unreadableResults.length, 3);
  for (const row of unreadableResults) {
    assert.deepEqual(row, {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: ["broken-1.json", "broken-2.json"],
    });
  }
  // Mutating one returned unreadable list must not affect others or source.
  unreadableResults[0].unreadable.push("mutated.json");
  assert.deepEqual(sourceUnreadable, ["broken-1.json", "broken-2.json"]);
  assert.deepEqual(unreadableResults[1].unreadable, [
    "broken-1.json",
    "broken-2.json",
  ]);
  assert.notEqual(
    unreadableResults[0].unreadable,
    unreadableResults[1].unreadable,
  );

  // Sync throw and async rejection both classify as read-failed with independent arrays.
  const syncFail = await reopenLibraryBatch(selected, {
    list() {
      throw new Error("sync boom");
    },
  });
  for (const row of syncFail) {
    assert.deepEqual(row, {
      status: "incomplete",
      reason: "read-failed",
      unreadable: [],
    });
  }
  syncFail[0].unreadable.push("mutated.json");
  assert.deepEqual(syncFail[1].unreadable, []);

  const asyncFail = await reopenLibraryBatch(selected, {
    async list() {
      throw new Error("async boom");
    },
  });
  for (const row of asyncFail) {
    assert.deepEqual(row, {
      status: "incomplete",
      reason: "read-failed",
      unreadable: [],
    });
  }
});

test("reads the library once even for an empty batch and skips scanning entries", async () => {
  let idReads = 0;
  let listCalls = 0;
  const entries = [
    {
      get id() {
        idReads += 1;
        return "belt-0";
      },
      name: "belt-0",
      origin: "saved",
      storedAt: "2026-06-01T12:00:00.000Z",
      version: "1.0.0",
      text: "body",
    },
  ];

  const result = await reopenLibraryBatch([], {
    async list() {
      listCalls += 1;
      return { entries, unreadable: [] };
    },
  });

  assert.deepEqual(result, []);
  assert.equal(listCalls, 1);
  assert.equal(idReads, 0);
});
