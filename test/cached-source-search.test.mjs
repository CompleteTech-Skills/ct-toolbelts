import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${name}`,
    scores: [],
  };
}

test("caches by source and full input, expires, and keeps live pagination", async () => {
  let now = 100;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const calls = { alpha: [], beta: [] };
  const connectors = ["alpha", "beta"].map((source) => ({
    source,
    async search(input) {
      calls[source].push(input);
      return {
        ok: true,
        results: [listing(source, `${input.owner}-${input.page}`)],
        more: input.page === 2,
        dropped: 0,
      };
    },
  }));
  const policy = { saveToDisk: false, keepMs: 50 };
  const sources = connectors.map((connector) =>
    createCachedSourceSearch(connector, cache, policy),
  );
  const input = { text: "query", owner: "alice", limit: 5, page: 2 };
  const first = await searchAllSources(sources, input, { timeLimitMs: 1000 });
  const repeated = await searchAllSources(sources, input, {
    timeLimitMs: 1000,
  });
  assert.deepEqual(calls.alpha, [input]);
  assert.deepEqual(calls.beta, [input]);
  assert.equal(first.found[0].more, true);
  assert.equal(repeated.found[0].more, true);

  await searchAllSources(
    sources,
    { ...input, owner: "bob" },
    { timeLimitMs: 1000 },
  );
  await searchAllSources(sources, { ...input, page: 3 }, { timeLimitMs: 1000 });
  assert.equal(calls.alpha.length, 3);
  now = 150;
  await searchAllSources(sources, input, { timeLimitMs: 1000 });
  assert.equal(calls.alpha.length, 4);
  assert.equal(calls.beta.length, 4);
});

test("keeps inherited and non-enumerable filters in cache keys", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1000 });
  const calls = [];
  const source = createCachedSourceSearch(
    {
      source: "filtered",
      async search(input) {
        calls.push(input);
        return {
          ok: true,
          results: [listing("filtered", input.owner ?? "unfiltered")],
          more: false,
          dropped: 0,
        };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 1000 },
  );
  const inheritedOwner = Object.defineProperty(
    Object.create({
      get owner() {
        return "north";
      },
    }),
    "text",
    { value: "draft", enumerable: false },
  );
  const filtered = await source.search(inheritedOwner);
  const unfiltered = await source.search({ text: "draft" });

  assert.equal(filtered.results[0].name, "north");
  assert.equal(unfiltered.results[0].name, "unfiltered");
  assert.equal(calls.length, 2);
});

test("passes cancellation to connector queries and reports one exhausted source", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1000 });
  let alphaCalls = 0;
  let betaCalls = 0;
  let receivedSignal;
  const alpha = {
    source: "alpha",
    async search(input, signal) {
      alphaCalls++;
      receivedSignal = signal;
      if (input.text === "pending") return new Promise(() => {});
      return {
        ok: true,
        results: [listing("alpha", "ok")],
        more: false,
        dropped: 0,
      };
    },
  };
  const beta = {
    source: "beta",
    async search() {
      betaCalls++;
      return {
        ok: true,
        results: [listing("beta", "ok")],
        more: true,
        dropped: 0,
      };
    },
  };
  const sources = [
    createCachedSourceSearch(alpha, cache, {
      saveToDisk: false,
      keepMs: 10,
      dailyLimit: 1,
    }),
    createCachedSourceSearch(beta, cache, {
      saveToDisk: false,
      keepMs: 10,
    }),
  ];
  const result = await searchAllSources(
    sources,
    { text: "first" },
    {
      timeLimitMs: 1000,
    },
  );
  assert.deepEqual(
    result.found.map(({ source, more }) => [source, more]),
    [
      ["alpha", false],
      ["beta", true],
    ],
  );
  const exhausted = await searchAllSources(
    sources,
    { text: "second" },
    { timeLimitMs: 1000 },
  );
  assert.deepEqual(
    exhausted.found.map(({ source }) => source),
    ["beta"],
  );
  assert.deepEqual(
    exhausted.skipped.map(({ source, reason }) => [source, reason]),
    [["alpha", "limit-reached"]],
  );
  assert.equal(alphaCalls, 1);
  assert.equal(betaCalls, 2);

  const controller = new AbortController();
  let observedSignal;
  const waiting = createCachedSourceSearch(
    {
      source: "cancel",
      search(_input, signal) {
        observedSignal = signal;
        return new Promise(() => {});
      },
    },
    cache,
    { saveToDisk: false, keepMs: 10 },
  );
  const pending = searchAllSources(
    [waiting],
    { text: "pending" },
    {
      timeLimitMs: 1000,
      signal: controller.signal,
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort(new Error("cancel"));
  await assert.rejects(pending, /cancel/);
  assert.equal(observedSignal.aborted, true);
});

test("one cancelled caller does not cancel a shared source search", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1000 });
  let calls = 0;
  let connectorSignal;
  let finishSearch;
  const connector = {
    source: "shared",
    search(_input, signal) {
      calls++;
      connectorSignal = signal;
      return new Promise((resolve) => {
        finishSearch = () =>
          resolve({
            ok: true,
            results: [listing("shared", "done")],
            more: false,
            dropped: 0,
          });
      });
    },
  };
  const policy = { saveToDisk: false, keepMs: 10 };
  const source = createCachedSourceSearch(connector, cache, policy);
  const otherAdapter = createCachedSourceSearch(connector, cache, policy);
  const firstController = new AbortController();
  const first = source.search({ text: "same" }, firstController.signal);
  const second = otherAdapter.search(
    { text: "same" },
    new AbortController().signal,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  firstController.abort(new Error("first caller cancelled"));
  await assert.rejects(first, /first caller cancelled/);
  assert.equal(connectorSignal.aborted, false);
  finishSearch();
  assert.equal((await second).ok, true);
  assert.equal(calls, 1);
});

test("a cache clear gives the replacement request independent cancellation", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1000 });
  const calls = [];
  const connector = {
    source: "cleared-shared",
    search(_input, signal) {
      return new Promise((resolve) => {
        calls.push({
          signal,
          finish: () =>
            resolve({
              ok: true,
              results: [listing("cleared-shared", `request-${calls.length}`)],
              more: false,
              dropped: 0,
            }),
        });
      });
    },
  };
  const source = createCachedSourceSearch(connector, cache, {
    saveToDisk: false,
    keepMs: 10,
  });
  const input = { text: "same after clear" };
  const firstController = new AbortController();
  const first = source.search(input, firstController.signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);

  await cache.clear();
  const secondController = new AbortController();
  const second = source.search(input, secondController.signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  calls[0].finish();
  assert.equal((await first).ok, true);

  const third = source.search(input, new AbortController().signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  secondController.abort(new Error("second caller cancelled"));
  await assert.rejects(second, /second caller cancelled/);
  assert.equal(calls[1].signal.aborted, false);
  calls[1].finish();
  assert.equal((await third).ok, true);
});

test("a private joiner prevents a shared result from being saved to disk", async () => {
  let stored;
  const file = {
    read: async () => stored,
    replace: async (next) => {
      stored = next;
    },
  };
  const cache = createSearchCache({ file, now: () => 1000 });
  let finishSearch;
  const connector = {
    source: "policy-shared",
    search() {
      return new Promise((resolve) => {
        finishSearch = () =>
          resolve({
            ok: true,
            results: [listing("policy-shared", "private")],
            more: false,
            dropped: 0,
          });
      });
    },
  };
  const publicSource = createCachedSourceSearch(connector, cache, {
    saveToDisk: true,
    keepMs: 100,
  });
  const privateSource = createCachedSourceSearch(connector, cache, {
    saveToDisk: false,
    keepMs: 100,
  });

  const publicSearch = publicSource.search({ text: "same" });
  await new Promise((resolve) => setImmediate(resolve));
  const privateSearch = privateSource.search({ text: "same" });
  await new Promise((resolve) => setImmediate(resolve));
  finishSearch();
  await Promise.all([publicSearch, privateSearch]);

  assert.deepEqual(JSON.parse(stored).results, {});
});

test("a caller after the last cancellation waits for a fresh request", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1000 });
  let calls = 0;
  let firstSignal;
  let finishAborted;
  const connector = {
    source: "retry-after-abort",
    search(_input, signal) {
      calls++;
      if (calls === 1) {
        firstSignal = signal;
        return new Promise((resolve) => {
          finishAborted = () =>
            resolve({
              ok: false,
              kind: "offline",
              message: "aborted request finished",
            });
        });
      }
      return Promise.resolve({
        ok: true,
        results: [listing("retry-after-abort", "fresh")],
        more: true,
        dropped: 0,
      });
    },
  };
  const firstSource = createCachedSourceSearch(connector, cache, {
    saveToDisk: false,
    keepMs: 10,
  });
  const secondSource = createCachedSourceSearch(connector, cache, {
    saveToDisk: false,
    keepMs: 10,
  });
  const controller = new AbortController();
  const first = firstSource.search({ text: "same" }, controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort(new Error("first caller cancelled"));
  await assert.rejects(first, /first caller cancelled/);
  assert.equal(firstSignal.aborted, true);

  const second = secondSource.search({ text: "same" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  finishAborted();
  assert.deepEqual(await second, {
    ok: true,
    results: [listing("retry-after-abort", "fresh")],
    more: true,
  });
  assert.equal(calls, 2);
});

test("cached pagination survives adapter and disk cache recreation", async () => {
  const file = memoryFile();
  const policy = { saveToDisk: true, keepMs: 100 };
  let calls = 0;
  const connector = {
    source: "pagination-cache",
    async search() {
      calls++;
      return {
        ok: true,
        results: [listing("pagination-cache", "page")],
        more: true,
        dropped: 0,
      };
    },
  };
  const firstCache = createSearchCache({ file, now: () => 1000 });
  const firstAdapter = createCachedSourceSearch(connector, firstCache, policy);
  assert.equal((await firstAdapter.search({ text: "query" })).more, true);

  const recreatedAdapter = createCachedSourceSearch(
    connector,
    firstCache,
    policy,
  );
  assert.equal((await recreatedAdapter.search({ text: "query" })).more, true);

  const reloadedCache = createSearchCache({ file, now: () => 1000 });
  const reloadedAdapter = createCachedSourceSearch(
    connector,
    reloadedCache,
    policy,
  );
  assert.equal((await reloadedAdapter.search({ text: "query" })).more, true);
  assert.equal(calls, 1);
});

test("a failed connector query is retried and can recover", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 42 });
  let calls = 0;
  const source = createCachedSourceSearch(
    {
      source: "recovering",
      async search() {
        calls++;
        if (calls === 1) throw new Error("temporary failure");
        return {
          ok: true,
          results: [listing("recovering", "recovered")],
          more: false,
          dropped: 0,
        };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 100 },
  );
  const failed = await searchAllSources(
    [source],
    { text: "query" },
    {
      timeLimitMs: 1000,
    },
  );
  assert.equal(failed.skipped[0].reason, "error");
  const recovered = await searchAllSources(
    [source],
    { text: "query" },
    {
      timeLimitMs: 1000,
    },
  );
  assert.equal(recovered.found[0].results[0].name, "recovered");
  assert.equal(calls, 2);
});
