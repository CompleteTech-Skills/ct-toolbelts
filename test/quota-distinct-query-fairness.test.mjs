import assert from "node:assert/strict";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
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

function memoryFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
  };
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    scores: [],
  };
}

test("duplicate bursts do not starve distinct searches or reusable answers", async () => {
  const file = memoryFile();
  const now = () => Date.UTC(2026, 11, 30, 12);
  const cache = createSearchCache({ file, now });
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const pending = new Map();
  const asks = [];
  const connector = {
    source: "fixture-quota",
    search(input) {
      asks.push(input.text);
      const answer = deferred();
      pending.set(input.text, answer);
      return answer.promise;
    },
  };
  const search = () => createCachedSourceSearch(connector, cache, policy);
  const input = (text) => ({ text, limit: 5, page: 1 });

  const burst = [search(), search(), search(), search()].map((source) =>
    source.search(input("same search")),
  );
  const distinct = search().search(input("different search"));
  const exhausted = await search().search(input("another distinct search"));

  assert.deepEqual(asks, ["same search", "different search"]);
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.kind, "limit-reached");
  assert.match(exhausted.message, /fixture-quota/);

  // Complete in reverse order: the distinct request settles before the burst.
  pending.get("different search").resolve({
    ok: true,
    results: [listing("fixture-quota", "different-result")],
    more: false,
  });
  pending.get("same search").resolve({
    ok: true,
    results: [listing("fixture-quota", "shared-result")],
    more: false,
  });
  assert.deepEqual(
    (await distinct).results.map(({ name }) => name),
    ["different-result"],
  );
  for (const result of await Promise.all(burst)) {
    assert.deepEqual(
      result.results.map(({ name }) => name),
      ["shared-result"],
    );
  }
  assert.deepEqual(asks, ["same search", "different search"]);

  const reopened = createCachedSourceSearch(
    connector,
    createSearchCache({ file, now }),
    policy,
  );
  assert.deepEqual(
    (await reopened.search(input("same search"))).results.map(
      ({ name }) => name,
    ),
    ["shared-result"],
  );
  assert.equal(
    (await reopened.search(input("different search"))).results[0].name,
    "different-result",
  );
  assert.deepEqual(asks, ["same search", "different search"]);
});

test("shared failures spend one slot, empty answers persist, and limits stay per source", async () => {
  const file = memoryFile();
  const now = () => Date.UTC(2026, 11, 30, 12);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const cache = createSearchCache({ file, now });
  const failure = deferred();
  const empty = deferred();
  const asks = [];
  const quotaConnector = {
    source: "fixture-failing-quota",
    search(input) {
      asks.push(["fixture-failing-quota", input.text]);
      return input.text === "failure" ? failure.promise : empty.promise;
    },
  };
  const independentConnector = {
    source: "fixture-independent",
    async search(input) {
      asks.push(["fixture-independent", input.text]);
      return {
        ok: true,
        results: [listing("fixture-independent", input.text)],
        more: false,
      };
    },
  };
  const quotaSearch = () =>
    createCachedSourceSearch(quotaConnector, cache, policy);
  const input = (text) => ({ text, limit: 5, page: 1 });

  const failedBurst = [quotaSearch(), quotaSearch(), quotaSearch()].map(
    (source) => source.search(input("failure")),
  );
  const emptyResult = quotaSearch().search(input("empty"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asks, [
    ["fixture-failing-quota", "failure"],
    ["fixture-failing-quota", "empty"],
  ]);

  empty.resolve({ ok: true, results: [], more: false });
  const settledEmpty = await emptyResult;
  assert.deepEqual(settledEmpty.results, []);
  failure.reject(new Error("synthetic source failure"));
  for (const result of await Promise.allSettled(failedBurst)) {
    assert.equal(result.status, "rejected");
    assert.match(result.reason.message, /synthetic source failure/);
  }

  const reopenedCache = createSearchCache({ file, now });
  const reopenedQuota = createCachedSourceSearch(
    quotaConnector,
    reopenedCache,
    policy,
  );
  const reusedEmpty = await reopenedQuota.search(input("empty"));
  assert.deepEqual(reusedEmpty.results, []);

  const exhausted = await reopenedQuota.search(input("third query"));
  assert.equal(exhausted.kind, "limit-reached");
  assert.match(exhausted.message, /fixture-failing-quota/);

  const independent = createCachedSourceSearch(
    independentConnector,
    reopenedCache,
    { ...policy, dailyLimit: 1 },
  );
  assert.equal((await independent.search(input("still usable"))).ok, true);
  assert.deepEqual(asks, [
    ["fixture-failing-quota", "failure"],
    ["fixture-failing-quota", "empty"],
    ["fixture-independent", "still usable"],
  ]);
});
