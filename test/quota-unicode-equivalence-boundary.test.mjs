import assert from "node:assert/strict";
import test from "node:test";
import { searchTermKey } from "../packages/core/src/index-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function createMemoryCacheFile() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(text) {
      contents = text;
    },
  };
}

function expectedNextUtcMidnight(timestamp) {
  const date = new Date(timestamp);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
  );
}

const CASES = [
  {
    name: "composed and decomposed accents",
    source: "fixture-accents",
    first: "caf\u00e9",
    second: "cafe\u0301",
    firstRepeats: [
      " \t\r\ncaf\u00e9",
      "\f\v\u00a0caf\u00e9  ",
      "\ufeffcaf\u00e9",
    ],
    secondRepeats: [
      " \t\r\ncafe\u0301",
      "\f\v\u00a0cafe\u0301  ",
      "\ufeffcafe\u0301",
    ],
    newSpelling: "CAF\u00c9",
  },
  {
    name: "ASCII and fullwidth variants",
    source: "fixture-width",
    first: "tool 2",
    second: "\uff54\uff4f\uff4f\uff4c \uff12",
    firstRepeats: ["\t\r\n tool 2", "\f\v\u00a0tool 2 ", "\ufefftool 2"],
    secondRepeats: [
      "\t\r\n \uff54\uff4f\uff4f\uff4c \uff12",
      "\f\v\u00a0\uff54\uff4f\uff4f\uff4c \uff12 ",
      "\ufeff\uff54\uff4f\uff4f\uff4c \uff12",
    ],
    newSpelling: "\uff54\uff4f\uff4f\uff4c 2",
  },
];

for (const scenario of CASES) {
  test(`search cache keeps trimmed Unicode spellings distinct despite shared index normalization (${scenario.name})`, async () => {
    // Confirm the local index folds all three spellings into one key while
    // trimming alone keeps them distinct.
    const indexKey = searchTermKey(scenario.first);
    assert.equal(searchTermKey(scenario.second), indexKey);
    assert.equal(searchTermKey(scenario.newSpelling), indexKey);
    for (const repeat of [
      ...scenario.firstRepeats,
      ...scenario.secondRepeats,
    ]) {
      assert.equal(searchTermKey(repeat), indexKey);
    }
    assert.notEqual(scenario.first.trim(), scenario.second.trim());
    assert.notEqual(scenario.first.trim(), scenario.newSpelling.trim());
    assert.notEqual(scenario.second.trim(), scenario.newSpelling.trim());

    const baseNow = Date.UTC(2026, 11, 30, 12, 0, 0);
    const secondFetchedAt = baseNow + 2_000;
    const firstFetchedAt = baseNow + 5_000;
    const reopenNow = baseNow + 10_000;
    const expectedResetAt = expectedNextUtcMidnight(reopenNow);

    let now = baseNow;
    const file = createMemoryCacheFile();
    const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
    const cache = createSearchCache({ file, now: () => now });

    const calls = [];
    const pendingByQuery = new Map();
    const ask = (query) => async () => {
      calls.push(query);
      const entry = deferred();
      pendingByQuery.set(query, entry);
      return entry.promise;
    };

    const baseInput = { owner: "alice", limit: 5, page: 1 };

    // Start both Unicode spellings concurrently.
    const firstRequest = cache.search(
      scenario.source,
      { ...baseInput, text: scenario.first },
      policy,
      ask(scenario.first),
    );
    const secondRequest = cache.search(
      scenario.source,
      { ...baseInput, text: scenario.second },
      policy,
      ask(scenario.second),
    );

    // Wait until both source requests have been dispatched before settling.
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [scenario.first, scenario.second]);

    // Settle in reverse order with distinct timestamps.
    now = secondFetchedAt;
    pendingByQuery.get(scenario.second).resolve({
      ok: true,
      results: [{ id: "second-result", query: scenario.second }],
    });
    const secondLive = await secondRequest;
    assert.equal(secondLive.ok, true);
    assert.equal(secondLive.fromCache, undefined);
    assert.equal(secondLive.fetchedAt, secondFetchedAt);
    assert.deepEqual(secondLive.results, [
      { id: "second-result", query: scenario.second },
    ]);

    now = firstFetchedAt;
    pendingByQuery.get(scenario.first).resolve({
      ok: true,
      results: [{ id: "first-result", query: scenario.first }],
    });
    const firstLive = await firstRequest;
    assert.equal(firstLive.ok, true);
    assert.equal(firstLive.fromCache, undefined);
    assert.equal(firstLive.fetchedAt, firstFetchedAt);
    assert.deepEqual(firstLive.results, [
      { id: "first-result", query: scenario.first },
    ]);

    // Reopen from the same in-memory CacheFile at the exhausted daily limit.
    now = reopenNow;
    const reopened = createSearchCache({ file, now: () => now });
    const askAfterReopen = async () => {
      calls.push("unexpected-reopen-call");
      return { ok: true, results: [{ id: "wrong" }] };
    };

    // Exact spellings replay their own results and timestamps.
    const firstReplay = await reopened.search(
      scenario.source,
      { ...baseInput, text: scenario.first },
      policy,
      askAfterReopen,
    );
    assert.equal(firstReplay.ok, true);
    assert.equal(firstReplay.fromCache, true);
    assert.equal(firstReplay.fetchedAt, firstFetchedAt);
    assert.deepEqual(firstReplay.results, [
      { id: "first-result", query: scenario.first },
    ]);

    const secondReplay = await reopened.search(
      scenario.source,
      { ...baseInput, text: scenario.second },
      policy,
      askAfterReopen,
    );
    assert.equal(secondReplay.ok, true);
    assert.equal(secondReplay.fromCache, true);
    assert.equal(secondReplay.fetchedAt, secondFetchedAt);
    assert.deepEqual(secondReplay.results, [
      { id: "second-result", query: scenario.second },
    ]);

    // Leading whitespace controls trim to the same cache key and spend no requests.
    for (const repeat of scenario.firstRepeats) {
      const replay = await reopened.search(
        scenario.source,
        { ...baseInput, text: repeat },
        policy,
        askAfterReopen,
      );
      assert.equal(replay.ok, true);
      assert.equal(replay.fromCache, true);
      assert.equal(replay.fetchedAt, firstFetchedAt);
      assert.deepEqual(replay.results, [
        { id: "first-result", query: scenario.first },
      ]);
    }

    for (const repeat of scenario.secondRepeats) {
      const replay = await reopened.search(
        scenario.source,
        { ...baseInput, text: repeat },
        policy,
        askAfterReopen,
      );
      assert.equal(replay.ok, true);
      assert.equal(replay.fromCache, true);
      assert.equal(replay.fetchedAt, secondFetchedAt);
      assert.deepEqual(replay.results, [
        { id: "second-result", query: scenario.second },
      ]);
    }

    // A new spelling normalized together by the index still hits the daily limit.
    const blocked = await reopened.search(
      scenario.source,
      { ...baseInput, text: scenario.newSpelling },
      policy,
      askAfterReopen,
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, "limit-reached");
    assert.equal(blocked.retryAt, expectedResetAt);
    assert.match(blocked.message, new RegExp(scenario.source));

    assert.deepEqual(calls, [scenario.first, scenario.second]);
  });
}
