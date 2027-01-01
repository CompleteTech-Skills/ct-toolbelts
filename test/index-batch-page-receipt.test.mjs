import assert from "node:assert/strict";
import test from "node:test";
import { ingestSearchBatch } from "../packages/core/src/index-search-batches.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeIndex(onAdd) {
  const calls = [];
  return {
    calls,
    getOutsideScope() {
      return undefined;
    },
    async add(scope, entries) {
      calls.push({ scope, entries: entries.map((entry) => ({ ...entry })) });
      if (onAdd) await onAdd(scope, entries, calls.length);
    },
  };
}

function makeMemoryFile(onReplace) {
  let text;
  let writes = 0;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        writes += 1;
        if (onReplace) await onReplace(next, writes);
        text = next;
      },
    },
    get text() {
      return text;
    },
    get writes() {
      return writes;
    },
  };
}

test("first receipt keeps its entries, rejected items, continuations, and skipped sources when caller reuses page object mid-write", async () => {
  const firstWriteEntered = deferred();
  const releaseFirstWrite = deferred();
  const index = makeFakeIndex(async (_scope, _entries, callNumber) => {
    if (callNumber === 1) {
      firstWriteEntered.resolve();
      await releaseFirstWrite.promise;
    }
  });

  const sharedSkipped = {
    source: "alpha-catalog",
    reason: "limit-reached",
    message: "Source rate limit reached.",
    retryAt: 1700000100000,
  };
  const sharedPage = {
    results: [
      {
        name: "first-skill",
        origin: {
          repo: "github.com/example/first-skills",
          path: "skills/first",
        },
        foundOn: ["catalog-one"],
        listings: [
          {
            source: "catalog-one",
            name: "first-skill",
            listingUrl: "https://catalog-one.example/first-skill",
            description: "First page skill",
            sourceVersion: "1.0.0",
            scores: [],
          },
        ],
      },
      {
        name: "bad-first-skill",
        origin: null,
        foundOn: ["catalog-one"],
        listings: [
          {
            source: "catalog-one",
            name: "bad-first-skill",
            listingUrl: "   ",
            scores: [],
          },
        ],
      },
    ],
    moreSources: ["catalog-one", "catalog-extra"],
    skipped: [sharedSkipped],
  };

  const firstPromise = ingestSearchBatch(index, "search:page", sharedPage, {
    mayBeSaved: true,
    private: true,
  });
  await firstWriteEntered.promise;

  // Reuse the same input object and nested skipped entry for a second page.
  sharedPage.results.splice(0, sharedPage.results.length, {
    name: "second-skill",
    origin: {
      repo: "github.com/example/second-skills",
      path: "skills/second",
    },
    foundOn: ["catalog-two"],
    listings: [
      {
        source: "catalog-two",
        name: "second-skill",
        listingUrl: "https://catalog-two.example/second-skill",
        description: "Second page skill",
        sourceVersion: "2.0.0",
        scores: [],
      },
    ],
  });
  sharedPage.moreSources.splice(
    0,
    sharedPage.moreSources.length,
    "catalog-two",
  );
  sharedSkipped.source = "beta-catalog";
  sharedSkipped.reason = "timeout";
  sharedSkipped.message = "Source search timed out.";
  sharedSkipped.retryAt = 1700000999000;
  sharedPage.skipped.push({
    source: "gamma-catalog",
    reason: "offline",
    message: "Source is offline.",
  });

  const secondReceipt = await ingestSearchBatch(
    index,
    "search:page",
    sharedPage,
    { mayBeSaved: true, private: false },
  );

  releaseFirstWrite.resolve();
  const firstReceipt = await firstPromise;

  assert.equal(firstReceipt.entries.length, 1);
  assert.equal(firstReceipt.entries[0].name, "first-skill");
  assert.equal(firstReceipt.entries[0].mayBeSaved, true);
  assert.equal(firstReceipt.entries[0].private, true);
  assert.deepEqual(firstReceipt.rejected, [
    {
      skill: "bad-first-skill",
      reason: "merged skill must have a non-empty listingUrl",
    },
  ]);
  assert.deepEqual(firstReceipt.moreSources, ["catalog-one", "catalog-extra"]);
  assert.deepEqual(firstReceipt.skipped, [
    {
      source: "alpha-catalog",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1700000100000,
    },
  ]);

  assert.equal(secondReceipt.entries.length, 1);
  assert.equal(secondReceipt.entries[0].name, "second-skill");
  assert.equal(secondReceipt.entries[0].mayBeSaved, true);
  assert.equal(secondReceipt.entries[0].private, false);
  assert.deepEqual(secondReceipt.rejected, []);
  assert.deepEqual(secondReceipt.moreSources, ["catalog-two"]);
  assert.deepEqual(secondReceipt.skipped, [
    {
      source: "beta-catalog",
      reason: "timeout",
      message: "Source search timed out.",
      retryAt: 1700000999000,
    },
    {
      source: "gamma-catalog",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);

  // Mutating the first receipt afterwards does not change the caller's object.
  firstReceipt.moreSources.push("mutated-after");
  firstReceipt.skipped[0].reason = "bad-response";
  assert.deepEqual(sharedPage.moreSources, ["catalog-two"]);
  assert.equal(sharedSkipped.reason, "timeout");
});

test("empty page receipt keeps its own continuations and skipped metadata when page object is reused mid-write", async () => {
  const firstWriteEntered = deferred();
  const releaseFirstWrite = deferred();
  const index = makeFakeIndex(async (_scope, _entries, callNumber) => {
    if (callNumber === 1) {
      firstWriteEntered.resolve();
      await releaseFirstWrite.promise;
    }
  });

  const sharedSkipped = {
    source: "empty-source",
    reason: "sign-in-needed",
    message: "Source requires sign-in.",
    retryAt: 1700000200000,
  };
  const sharedPage = {
    results: [],
    moreSources: ["empty-source-next"],
    skipped: [sharedSkipped],
  };

  const firstPromise = ingestSearchBatch(index, "search:empty", sharedPage, {
    mayBeSaved: false,
    private: true,
  });
  await firstWriteEntered.promise;

  sharedPage.results.push({
    name: "later-skill",
    origin: null,
    foundOn: ["later-source"],
    listings: [
      {
        source: "later-source",
        name: "later-skill",
        listingUrl: "https://later-source.example/later-skill",
        scores: [],
      },
    ],
  });
  sharedPage.moreSources.splice(
    0,
    sharedPage.moreSources.length,
    "later-source-next",
  );
  sharedSkipped.reason = "error";
  sharedSkipped.message = "Source search failed.";
  delete sharedSkipped.retryAt;

  releaseFirstWrite.resolve();
  const firstReceipt = await firstPromise;

  assert.deepEqual(firstReceipt.entries, []);
  assert.deepEqual(firstReceipt.rejected, []);
  assert.deepEqual(firstReceipt.moreSources, ["empty-source-next"]);
  assert.deepEqual(firstReceipt.skipped, [
    {
      source: "empty-source",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
      retryAt: 1700000200000,
    },
  ]);
});

test("incremental indexing and privacy flags are preserved with LocalIndex when page object is reused mid-write", async () => {
  const firstWriteEntered = deferred();
  const releaseFirstWrite = deferred();
  const storage = makeMemoryFile(async (_next, writeNumber) => {
    if (writeNumber === 1) {
      firstWriteEntered.resolve();
      await releaseFirstWrite.promise;
    }
  });
  const index = await openLocalIndex(storage.file);

  const sharedSkipped = {
    source: "source-a",
    reason: "offline",
    message: "Source is offline.",
    retryAt: 1700000300000,
  };
  const sharedPage = {
    results: [
      {
        name: "kept-private-skill",
        origin: {
          repo: "github.com/example/private-skills",
          path: "skills/kept",
        },
        foundOn: ["catalog-a"],
        listings: [
          {
            source: "catalog-a",
            name: "kept-private-skill",
            listingUrl: "https://catalog-a.example/kept-private-skill",
            sourceVersion: "1.0.0",
            scores: [],
          },
        ],
      },
    ],
    moreSources: ["catalog-a"],
    skipped: [sharedSkipped],
  };

  const firstPromise = ingestSearchBatch(index, "search:catalog", sharedPage, {
    mayBeSaved: true,
    private: true,
  });
  await firstWriteEntered.promise;

  sharedPage.results.splice(0, sharedPage.results.length, {
    name: "second-public-skill",
    origin: {
      repo: "github.com/example/public-skills",
      path: "skills/second",
    },
    foundOn: ["catalog-b"],
    listings: [
      {
        source: "catalog-b",
        name: "second-public-skill",
        listingUrl: "https://catalog-b.example/second-public-skill",
        sourceVersion: "1.1.0",
        scores: [],
      },
    ],
  });
  sharedPage.moreSources.splice(0, sharedPage.moreSources.length, "catalog-b");
  sharedSkipped.source = "source-b";
  sharedSkipped.reason = "limit-reached";
  sharedSkipped.message = "Source rate limit reached.";
  sharedSkipped.retryAt = 1700000600000;

  releaseFirstWrite.resolve();
  const firstReceipt = await firstPromise;
  const secondReceipt = await ingestSearchBatch(
    index,
    "search:catalog",
    sharedPage,
    { mayBeSaved: true, private: false },
  );

  assert.deepEqual(firstReceipt.moreSources, ["catalog-a"]);
  assert.deepEqual(firstReceipt.skipped, [
    {
      source: "source-a",
      reason: "offline",
      message: "Source is offline.",
      retryAt: 1700000300000,
    },
  ]);
  assert.equal(firstReceipt.entries[0].private, true);
  assert.equal(firstReceipt.entries[0].mayBeSaved, true);

  assert.deepEqual(secondReceipt.moreSources, ["catalog-b"]);
  assert.deepEqual(secondReceipt.skipped, [
    {
      source: "source-b",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1700000600000,
    },
  ]);
  assert.equal(secondReceipt.entries[0].private, false);
  assert.equal(secondReceipt.entries[0].mayBeSaved, true);

  const stored = index.all();
  const byName = new Map(stored.map((entry) => [entry.name, entry]));
  assert.equal(byName.size, 2);
  assert.equal(byName.get("kept-private-skill").private, true);
  assert.equal(byName.get("kept-private-skill").mayBeSaved, true);
  assert.equal(byName.get("second-public-skill").private, false);
  assert.equal(byName.get("second-public-skill").mayBeSaved, true);
  assert.deepEqual(
    index.shareable().map((entry) => entry.name),
    ["second-public-skill"],
  );
});
