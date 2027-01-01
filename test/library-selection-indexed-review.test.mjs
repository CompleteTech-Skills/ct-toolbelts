import assert from "node:assert/strict";
import test from "node:test";
import { reviewLibrarySelectionBatch } from "../packages/core/src/library-selection-batch-review.ts";

function makeEntry({
  id,
  name,
  origin = "saved",
  version = "1.0.0",
  text = `belt:${name}:${version}:${origin}`,
  storedAt = "2026-06-01T12:00:00.000Z",
}) {
  return { id, name, origin, version, text, storedAt };
}

function linearScanReview(selected, entries) {
  return selected.map((selection) => {
    const current = entries.find((entry) => entry.id === selection.id);
    if (current) {
      const differences = {
        text: current.text !== selection.text,
        version: current.version !== selection.version,
        origin: current.origin !== selection.origin,
      };
      return {
        status:
          differences.text || differences.version || differences.origin
            ? "revised"
            : "unchanged",
        entry: current,
        differences,
      };
    }
    const alternative = entries.find((entry) => entry.name === selection.name);
    return alternative
      ? { status: "alternative", alternative }
      : { status: "missing" };
  });
}

function countListingVisits(entries) {
  let visits = 0;
  const proxy = new Proxy(entries, {
    get(target, prop, receiver) {
      if (prop === Symbol.iterator) {
        return function* () {
          for (let i = 0; i < target.length; i += 1) {
            visits += 1;
            yield target[i];
          }
        };
      }
      if (typeof prop === "string" && /^(0|[1-9]\d*)$/.test(prop)) {
        visits += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    entries: proxy,
    get visits() {
      return visits;
    },
  };
}

test("matches linear scan for namesakes, origins, missing, revised, duplicate ids, and repeats", async () => {
  const savedShared = makeEntry({
    id: "saved-shared",
    name: "shared",
    origin: "saved",
  });
  const importedShared = makeEntry({
    id: "imported-shared",
    name: "shared",
    origin: "imported",
  });
  const firstDupId = makeEntry({
    id: "dup-id",
    name: "first-name",
    origin: "saved",
    version: "1.0.0",
  });
  const secondDupId = makeEntry({
    id: "dup-id",
    name: "second-name",
    origin: "imported",
    version: "9.9.9",
  });
  const revisedAll = makeEntry({
    id: "revised-all",
    name: "rev-all",
    origin: "imported",
    version: "2.0.0",
    text: "updated",
  });
  const revisedText = makeEntry({
    id: "revised-text",
    name: "rev-text",
    origin: "saved",
    version: "1.0.0",
    text: "new-text",
  });
  const revisedVersion = makeEntry({
    id: "revised-ver",
    name: "rev-ver",
    origin: "saved",
    version: "1.1.0",
    text: "same-text",
  });
  const revisedOrigin = makeEntry({
    id: "revised-origin",
    name: "rev-origin",
    origin: "imported",
    version: "1.0.0",
    text: "same-text",
  });
  const protoName = makeEntry({
    id: "proto-1",
    name: "constructor",
    origin: "saved",
  });
  const toStringName = makeEntry({
    id: "proto-2",
    name: "toString",
    origin: "imported",
  });

  const listingEntries = [
    savedShared,
    importedShared,
    firstDupId,
    secondDupId,
    revisedAll,
    revisedText,
    revisedVersion,
    revisedOrigin,
    protoName,
    toStringName,
  ];

  const selected = [
    savedShared,
    importedShared,
    makeEntry({ id: "absent-shared", name: "shared", origin: "imported" }),
    makeEntry({ id: "missing-id", name: "does-not-exist", origin: "saved" }),
    makeEntry({
      id: "dup-id",
      name: "first-name",
      origin: "saved",
      version: "1.0.0",
    }),
    makeEntry({
      id: "revised-all",
      name: "rev-all",
      origin: "saved",
      version: "1.0.0",
      text: "old",
    }),
    makeEntry({
      id: "revised-text",
      name: "rev-text",
      origin: "saved",
      version: "1.0.0",
      text: "old-text",
    }),
    makeEntry({
      id: "revised-ver",
      name: "rev-ver",
      origin: "saved",
      version: "1.0.0",
      text: "same-text",
    }),
    makeEntry({
      id: "revised-origin",
      name: "rev-origin",
      origin: "saved",
      version: "1.0.0",
      text: "same-text",
    }),
    makeEntry({ id: "absent-proto", name: "constructor", origin: "imported" }),
    makeEntry({ id: "absent-tostring", name: "toString", origin: "saved" }),
    savedShared,
    makeEntry({ id: "missing-id", name: "does-not-exist", origin: "saved" }),
    makeEntry({ id: "absent-shared", name: "shared", origin: "saved" }),
  ];

  let listCalls = 0;
  const actual = await reviewLibrarySelectionBatch(selected, {
    async list() {
      listCalls += 1;
      return { entries: listingEntries, unreadable: [] };
    },
  });

  const expected = linearScanReview(selected, listingEntries);
  assert.equal(listCalls, 1);
  assert.deepEqual(actual, expected);
  assert.equal(actual[0].entry.origin, "saved");
  assert.equal(actual[1].entry.origin, "imported");
  assert.equal(actual[2].status, "alternative");
  assert.equal(actual[2].alternative, savedShared);
  assert.equal(actual[4].entry, firstDupId);
  assert.equal(actual[9].status, "alternative");
  assert.equal(actual[9].alternative, protoName);
  assert.equal(actual[10].status, "alternative");
  assert.equal(actual[10].alternative, toStringName);
});

test("preserves listing order for alternative copy lookup when imported comes first", async () => {
  const imported = makeEntry({
    id: "imp-1",
    name: "belt-a",
    origin: "imported",
  });
  const saved = makeEntry({ id: "sav-1", name: "belt-a", origin: "saved" });
  const selected = [
    makeEntry({ id: "old-id", name: "belt-a", origin: "saved" }),
  ];

  const entries = [imported, saved];
  const actual = await reviewLibrarySelectionBatch(selected, {
    async list() {
      return { entries, unreadable: [] };
    },
  });
  assert.deepEqual(actual, linearScanReview(selected, entries));
  assert.equal(actual[0].status, "alternative");
  assert.equal(actual[0].alternative.origin, "imported");
});

test("visits a large synthetic listing once regardless of selection count", async () => {
  const entryCount = 2000;
  const selectionCount = 500;
  const rawEntries = [];
  for (let i = 0; i < entryCount; i += 1) {
    rawEntries.push(
      makeEntry({
        id: `entry-${i}`,
        name: `belt-${i % 1000}`,
        origin: i < 1000 ? "saved" : "imported",
        version: "1.0.0",
      }),
    );
  }

  const selected = [];
  for (let i = 0; i < selectionCount; i += 1) {
    if (i % 5 === 0) {
      selected.push(
        makeEntry({ id: `missing-${i}`, name: `nope-${i}`, origin: "saved" }),
      );
    } else if (i % 5 === 1) {
      selected.push(
        makeEntry({
          id: `renamed-${i}`,
          name: `belt-${entryCount / 2 - 1}`,
          origin: "imported",
        }),
      );
    } else if (i % 5 === 2) {
      selected.push(
        makeEntry({
          id: `entry-${entryCount - 1}`,
          name: "belt-999",
          origin: "saved",
          version: "0.9.0",
        }),
      );
    } else {
      selected.push(rawEntries[(i * 7) % entryCount]);
    }
  }

  const counted = countListingVisits(rawEntries);
  let listCalls = 0;
  const actual = await reviewLibrarySelectionBatch(selected, {
    async list() {
      listCalls += 1;
      return { entries: counted.entries, unreadable: [] };
    },
  });

  assert.equal(listCalls, 1);
  assert.equal(counted.visits, entryCount);
  assert.equal(actual.length, selectionCount);
  assert.deepEqual(actual, linearScanReview(selected, rawEntries));
});

test("does not visit listing entries when selection list is empty", async () => {
  const counted = countListingVisits([makeEntry({ id: "one", name: "one" })]);
  let listCalls = 0;
  const actual = await reviewLibrarySelectionBatch([], {
    async list() {
      listCalls += 1;
      return { entries: counted.entries, unreadable: [] };
    },
  });
  assert.equal(listCalls, 1);
  assert.equal(counted.visits, 0);
  assert.deepEqual(actual, []);
});

test("returns incomplete results when listing fails or has unreadable records", async () => {
  const selected = [
    makeEntry({ id: "a", name: "a" }),
    makeEntry({ id: "b", name: "b" }),
  ];
  const failed = await reviewLibrarySelectionBatch(selected, {
    async list() {
      throw new Error("disk unavailable");
    },
  });
  assert.deepEqual(
    failed,
    selected.map(() => ({
      status: "incomplete",
      reason: "read-failed",
      unreadable: [],
    })),
  );

  const unreadable = ["bad.json"];
  const partial = await reviewLibrarySelectionBatch(selected, {
    async list() {
      return { entries: [], unreadable };
    },
  });
  assert.deepEqual(
    partial,
    selected.map(() => ({
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: ["bad.json"],
    })),
  );
});
