import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const SHARED_QUERY = {
  text: "shared synthetic query",
  limit: 10,
  page: 1,
};
const DAY_ONE_LATE = Date.UTC(2026, 11, 30, 23);
const NEXT_DAY_ONE = Date.UTC(2026, 11, 31, 1);
const SOURCE_B_RETRY = Date.UTC(2026, 11, 31, 3);

function observableStore() {
  let contents;
  let lock = Promise.resolve();
  const writes = [];
  return {
    writes,
    async withLock(operation) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
      writes.push(next);
    },
  };
}

function success(...results) {
  return { ok: true, results };
}

test("reopened disk and memory searches keep source quotas and retry windows independent", async () => {
  const store = observableStore();
  let now = DAY_ONE_LATE;
  const cache = () => createSearchCache({ file: store, now: () => now });
  const policyA = {
    saveToDisk: true,
    keepMs: 2 * 60 * 60 * 1000,
    dailyLimit: 1,
  };
  const policyB = { saveToDisk: false, keepMs: 30 * 60 * 1000, dailyLimit: 3 };
  const calls = { "source-a": 0, "source-b": 0 };
  const connectorA = {
    source: "source-a",
    async search(input) {
      calls["source-a"]++;
      return success({
        source: "source-a",
        text: input.text,
        call: calls["source-a"],
      });
    },
  };
  const connectorB = {
    source: "source-b",
    async search(input) {
      calls["source-b"]++;
      if (input.text === "retry query" && calls["source-b"] === 2) {
        return {
          ok: false,
          kind: "limit-reached",
          message: "Synthetic source pause",
          retryAt: SOURCE_B_RETRY,
        };
      }
      return success();
    },
  };
  const sources = (handle) => [
    createCachedSourceSearch(connectorA, handle, policyA),
    createCachedSourceSearch(connectorB, handle, policyB),
  ];

  const initial = cache();
  const first = await searchAllSources(sources(initial), SHARED_QUERY, {
    timeLimitMs: 1_000,
  });
  assert.deepEqual(
    first.found.map(({ source, results }) => [source, results]),
    [
      ["source-a", [{ source: "source-a", text: SHARED_QUERY.text, call: 1 }]],
      ["source-b", []],
    ],
  );
  assert.deepEqual(first.skipped, []);

  const exhaustedA = await initial.search(
    "source-a",
    { ...SHARED_QUERY, text: "different query" },
    policyA,
    async () => {
      calls["source-a"]++;
      return success("unexpected");
    },
  );
  assert.equal(exhaustedA.kind, "limit-reached");
  assert.equal(calls["source-a"], 1);

  now += 15 * 60 * 1000;
  const retryAnswer = await initial.search(
    "source-b",
    { ...SHARED_QUERY, text: "retry query" },
    policyB,
    async () => {
      calls["source-b"]++;
      return {
        ok: false,
        kind: "limit-reached",
        message: "Synthetic source pause",
        retryAt: SOURCE_B_RETRY,
      };
    },
  );
  assert.equal(retryAnswer.retryAt, SOURCE_B_RETRY);

  // Reopening preserves A's disk hit and B's request count, while B's
  // memory-only empty answer must be fetched again. Run B first this time.
  now += 5 * 60 * 1000;
  const reopened = cache();
  const replay = await searchAllSources(
    sources(reopened).reverse(),
    SHARED_QUERY,
    {
      timeLimitMs: 1_000,
    },
  );
  assert.deepEqual(
    replay.found.map(({ source, results }) => [source, results]),
    [["source-a", [{ source: "source-a", text: SHARED_QUERY.text, call: 1 }]]],
  );
  assert.deepEqual(replay.skipped, [
    {
      source: "source-b",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: SOURCE_B_RETRY,
    },
  ]);
  assert.deepEqual(calls, { "source-a": 1, "source-b": 2 });

  const blockedB = await searchAllSources(
    sources(reopened),
    { ...SHARED_QUERY, text: "retry query" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(blockedB.found, []);
  assert.deepEqual(blockedB.skipped, [
    {
      source: "source-a",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: Date.UTC(2026, 11, 31),
    },
    {
      source: "source-b",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: SOURCE_B_RETRY,
    },
  ]);
  assert.equal(calls["source-a"], 1);
  assert.equal(calls["source-b"], 2);

  // A's cached shared answer expires before B's source-specific retry. A has
  // a fresh day's allowance; B remains blocked without spending another one.
  now = NEXT_DAY_ONE;
  const duringWait = await searchAllSources(
    sources(reopened).reverse(),
    SHARED_QUERY,
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    duringWait.found.map(({ source, results }) => [source, results]),
    [["source-a", [{ source: "source-a", text: SHARED_QUERY.text, call: 2 }]]],
  );
  assert.deepEqual(duringWait.skipped, [
    {
      source: "source-b",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: SOURCE_B_RETRY,
    },
  ]);
  assert.deepEqual(calls, { "source-a": 2, "source-b": 2 });

  const stillBlocked = await reopened.search(
    "source-b",
    { ...SHARED_QUERY, text: "retry query" },
    policyB,
    async () => {
      calls["source-b"]++;
      return success("unexpected");
    },
  );
  assert.equal(stillBlocked.kind, "limit-reached");
  assert.equal(stillBlocked.retryAt, SOURCE_B_RETRY);
  assert.equal(calls["source-b"], 2);

  now = SOURCE_B_RETRY;
  const afterRetry = await reopened.search(
    "source-b",
    { ...SHARED_QUERY, text: "retry query" },
    policyB,
    async () => {
      calls["source-b"]++;
      return success("after retry");
    },
  );
  assert.deepEqual(afterRetry.results, ["after retry"]);
  assert.equal(calls["source-b"], 3);

  assert.ok(store.writes.length > 0);
  const persisted = JSON.parse(store.writes.at(-1));
  assert.equal(persisted.counts['["source-a","2026-12-30"]'], 1);
  assert.equal(persisted.counts['["source-b","2026-12-30"]'], 2);
  assert.equal(persisted.counts['["source-a","2026-12-31"]'], 1);
  assert.equal(persisted.counts['["source-b","2026-12-31"]'], 1);
});
