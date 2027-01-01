import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const DAY_THREE = "2027-01-01";
const DAY_TWO_MIDNIGHT = Date.UTC(2027, 0, 1);
const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
const source = "fixture-source";

function controlledClock(start) {
  let current = start;
  return {
    now: () => current,
    set(value) {
      assert.ok(value > current);
      current = value;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function memoryFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
    snapshot: () => JSON.parse(contents),
  };
}

function countKey(name, day) {
  return JSON.stringify([name, day]);
}

async function runLateCompletion(outcome) {
  const file = memoryFile();
  const clock = controlledClock(Date.UTC(2026, 11, 30, 23, 59, 58));
  const openCache = () => createSearchCache({ file, now: clock.now });
  const oldStarted = deferred();
  const oldResponse = deferred();
  const asks = { [source]: 0, "control-source": 0 };

  const oldCache = openCache();
  const oldCall = oldCache.search(
    source,
    { text: "yesterday query" },
    policy,
    async () => {
      asks[source]++;
      oldStarted.resolve();
      return oldResponse.promise;
    },
  );
  await oldStarted.promise;
  assert.deepEqual(file.snapshot().counts, {
    [countKey(source, DAY_ONE)]: 1,
  });

  clock.set(Date.UTC(2026, 11, 31, 0, 0, 1));
  const newFetchedAt = clock.now();
  const newCache = openCache();
  const newResult = await newCache.search(
    source,
    { text: "today query" },
    policy,
    async () => {
      asks[source]++;
      return { ok: true, results: ["today answer"] };
    },
  );
  assert.equal(newResult.fetchedAt, newFetchedAt);
  assert.deepEqual(newResult.results, ["today answer"]);
  assert.deepEqual(file.snapshot().counts, {
    [countKey(source, DAY_ONE)]: 1,
    [countKey(source, DAY_TWO)]: 1,
  });

  clock.set(Date.UTC(2026, 11, 31, 0, 0, 2));
  if (outcome === "success") {
    oldResponse.resolve({ ok: true, results: ["yesterday answer"] });
    const result = await oldCall;
    assert.deepEqual(result.results, ["yesterday answer"]);
  } else {
    oldResponse.resolve({
      ok: false,
      kind: "network-error",
      message: "synthetic failure",
    });
    const result = await oldCall;
    assert.equal(result.kind, "network-error");
  }

  const reopened = openCache();
  assert.deepEqual(file.snapshot().counts, {
    [countKey(source, DAY_ONE)]: 1,
    [countKey(source, DAY_TWO)]: 1,
  });

  const cachedToday = await reopened.search(
    source,
    { text: "today query" },
    policy,
    async () => {
      asks[source]++;
      return { ok: true, results: ["unexpected refetch"] };
    },
  );
  assert.equal(cachedToday.fromCache, true);
  assert.equal(cachedToday.fetchedAt, newFetchedAt);
  assert.deepEqual(cachedToday.results, ["today answer"]);

  const blockedToday = await reopened.search(
    source,
    { text: "another today query" },
    policy,
    async () => {
      asks[source]++;
      return { ok: true, results: ["unexpected extra request"] };
    },
  );
  assert.equal(blockedToday.kind, "limit-reached");
  assert.equal(blockedToday.retryAt, DAY_TWO_MIDNIGHT);

  const otherSource = await reopened.search(
    "control-source",
    { text: "control query" },
    policy,
    async () => {
      asks["control-source"]++;
      return { ok: true, results: ["control answer"] };
    },
  );
  assert.deepEqual(otherSource.results, ["control answer"]);
  assert.equal(otherSource.fetchedAt, clock.now());
  assert.deepEqual(asks, { [source]: 2, "control-source": 1 });

  clock.set(DAY_TWO_MIDNIGHT + 1);
  const nextDayCache = openCache();
  const permitted = await nextDayCache.search(
    source,
    { text: "next permitted query" },
    policy,
    async () => {
      asks[source]++;
      return { ok: true, results: ["next day answer"] };
    },
  );
  assert.deepEqual(permitted.results, ["next day answer"]);
  assert.equal(permitted.fetchedAt, clock.now());
  assert.deepEqual(file.snapshot().counts, {
    [countKey(source, DAY_ONE)]: 1,
    [countKey(source, DAY_TWO)]: 1,
    [countKey("control-source", DAY_TWO)]: 1,
    [countKey(source, DAY_THREE)]: 1,
  });
  assert.deepEqual(asks, { [source]: 3, "control-source": 1 });
}

test("late yesterday success preserves today's cache and quota after reopen", async () => {
  await runLateCompletion("success");
});

test("late yesterday failure preserves today's cache and quota after reopen", async () => {
  await runLateCompletion("failure");
});
