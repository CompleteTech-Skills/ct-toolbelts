import test from "node:test";
import assert from "node:assert/strict";

const SOURCE = "fixture-source";
const DAY = "2027-01-01";
const BASE = Date.UTC(2027, 0, 1, 12);

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sharedFile() {
  let contents;
  let chain = Promise.resolve();
  let delayNextLock;
  return {
    file: {
      async withLock(operation) {
        const delay = delayNextLock;
        delayNextLock = undefined;
        if (delay) {
          delay.entered.resolve();
          await delay.promise;
        }
        const next = chain.then(operation);
        chain = next.then(
          () => undefined,
          () => undefined,
        );
        return next;
      },
      async read() {
        return contents;
      },
      async replace(text) {
        contents = text;
      },
    },
    delayNextLock() {
      delayNextLock = { ...deferred(), entered: deferred() };
      return delayNextLock;
    },
    snapshot() {
      return JSON.parse(contents);
    },
  };
}

function countKey(source, day = DAY) {
  return JSON.stringify([source, day]);
}

async function runRace({ newerResults, newerKeepMs, oldKeepMs, owner }) {
  let now = BASE;
  let asks = 0;
  const store = sharedFile();
  // Separate module instances model independent cache handles with independent
  // in-process queues, while both use the same serialized store.
  const olderModule =
    await import("../packages/core/src/search-cache.ts?older");
  const newerModule =
    await import("../packages/core/src/search-cache.ts?newer");
  const older = olderModule.createSearchCache({
    file: store.file,
    now: () => now,
  });
  const newer = newerModule.createSearchCache({
    file: store.file,
    now: () => now,
  });
  const input = { text: "same search", owner, limit: 5, page: 1 };
  const oldResponse = deferred();
  const oldStarted = deferred();
  const oldCall = older.search(
    SOURCE,
    input,
    { saveToDisk: true, keepMs: oldKeepMs, dailyLimit: 5 },
    async () => {
      asks++;
      oldStarted.resolve();
      return oldResponse.promise;
    },
  );
  await oldStarted.promise;

  // The old answer records its fetch time before its persistence waits for the
  // shared lock. Let a later successful answer reach disk first.
  const oldFetchedAt = BASE + 1_000;
  now = oldFetchedAt;
  const oldWriteGate = store.delayNextLock();
  oldResponse.resolve({ ok: true, results: ["older page"] });
  await oldWriteGate.entered.promise;

  now = BASE + 2_000;
  const newFetchedAt = now;
  const newCall = newer.search(
    SOURCE,
    input,
    { saveToDisk: true, keepMs: newerKeepMs, dailyLimit: 5 },
    async () => {
      asks++;
      return { ok: true, results: newerResults };
    },
  );
  const newResult = await newCall;
  oldWriteGate.resolve();
  const oldResult = await oldCall;

  assert.equal(asks, 2);
  assert.deepEqual(oldResult.results, ["older page"]);
  assert.equal(oldResult.fetchedAt, oldFetchedAt);
  assert.deepEqual(newResult.results, newerResults);
  assert.equal(newResult.fetchedAt, newFetchedAt);

  return {
    store,
    now: () => now,
    setNow(value) {
      now = value;
    },
    input,
    asks: () => asks,
    expectedResults: newerResults,
    expectedFetchedAt: newFetchedAt,
    expectedKeepMs: newerKeepMs,
  };
}

test("a delayed success cannot replace a newer page, including an empty page", async (t) => {
  for (const newerResults of [["newer page"], []]) {
    await t.test(
      newerResults.length ? "nonempty page" : "empty page",
      async () => {
        const race = await runRace({
          newerResults,
          newerKeepMs: 20_000,
          oldKeepMs: 60_000,
          owner: "alice",
        });
        const persisted = race.store.snapshot().results;
        const entry = Object.values(persisted)[0];
        assert.equal(entry.fetchedAt, race.expectedFetchedAt);
        assert.equal(entry.keepMs, race.expectedKeepMs);
        assert.deepEqual(entry.answer.results, newerResults);
        assert.deepEqual(race.store.snapshot().counts, {
          [countKey(SOURCE)]: 2,
        });

        const reopenedModule =
          await import("../packages/core/src/search-cache.ts?reopened");
        const reopened = reopenedModule.createSearchCache({
          file: race.store.file,
          now: race.now,
        });
        const hit = await reopened.search(
          SOURCE,
          race.input,
          { saveToDisk: true, keepMs: 60_000, dailyLimit: 5 },
          async () => {
            throw new Error("a valid cached answer must avoid a new request");
          },
        );
        assert.equal(hit.fromCache, true);
        assert.equal(hit.fetchedAt, race.expectedFetchedAt);
        assert.deepEqual(hit.results, newerResults);
        assert.equal(race.asks(), 2);
      },
    );
  }
});

test("different owners keep separate answers and expired entries do not win", async () => {
  const race = await runRace({
    newerResults: ["owner-specific newer page"],
    newerKeepMs: 1_000,
    oldKeepMs: 60_000,
    owner: "alice",
  });
  race.setNow(race.expectedFetchedAt + race.expectedKeepMs);

  const freshModule =
    await import("../packages/core/src/search-cache.ts?fresh-owner");
  const cache = freshModule.createSearchCache({
    file: race.store.file,
    now: race.now,
  });
  const otherOwner = await cache.search(
    SOURCE,
    { ...race.input, owner: "bob" },
    { saveToDisk: true, keepMs: 60_000, dailyLimit: 5 },
    async () => ({ ok: true, results: ["bob page"] }),
  );
  assert.deepEqual(otherOwner.results, ["bob page"]);
  assert.equal(otherOwner.fromCache, undefined);

  const expired = await cache.search(
    SOURCE,
    race.input,
    { saveToDisk: true, keepMs: 60_000, dailyLimit: 5 },
    async () => ({ ok: true, results: ["replacement after expiry"] }),
  );
  assert.deepEqual(expired.results, ["replacement after expiry"]);
  assert.equal(expired.fromCache, undefined);
  assert.equal(race.asks(), 2);
});
