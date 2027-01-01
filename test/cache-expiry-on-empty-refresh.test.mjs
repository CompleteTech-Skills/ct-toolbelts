import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryStore() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(text) {
      contents = text;
    },
    inspect() {
      return contents;
    },
  };
}

test("an empty successful refresh replaces an expired page and survives reopen", async () => {
  let now = Date.UTC(2026, 0, 1, 23, 59, 45);
  let requests = 0;
  const store = memoryStore();
  const create = () => createSearchCache({ file: store, now: () => now });
  let cache = create();
  const pagePolicy = { saveToDisk: true, keepMs: 10_000, dailyLimit: 4 };
  const freshPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 4 };
  const search = (instance, input, policy, reply) =>
    instance.search("catalog", input, policy, async () => {
      requests++;
      return reply();
    });
  const pageOne = { text: "tools", owner: "one", limit: 5, page: 1 };
  const pageTwo = { ...pageOne, page: 2 };
  const otherOwner = { ...pageOne, owner: "two", page: 1 };

  await search(cache, pageOne, pagePolicy, () => ({
    ok: true,
    results: [{ name: "old listing" }],
  }));
  await search(cache, pageTwo, freshPolicy, () => ({
    ok: true,
    results: [{ name: "page two listing" }],
  }));
  await search(cache, otherOwner, freshPolicy, () => ({
    ok: true,
    results: [{ name: "other owner listing" }],
  }));
  assert.equal(requests, 3);

  now += 10_000;
  const refreshed = await search(cache, pageOne, pagePolicy, () => {
    now += 1_000;
    return { ok: true, results: [] };
  });
  assert.deepEqual(refreshed.results, []);
  assert.equal(refreshed.fetchedAt, Date.UTC(2026, 0, 1, 23, 59, 56));
  assert.equal(requests, 4);
  assert.ok(store.inspect().includes('"results":[]'));

  cache = create();
  const repeatedEmpty = await search(cache, pageOne, pagePolicy, () => {
    throw new Error("fresh empty result should be cached");
  });
  assert.deepEqual(repeatedEmpty.results, []);
  assert.equal(repeatedEmpty.fromCache, true);
  assert.equal(repeatedEmpty.fetchedAt, Date.UTC(2026, 0, 1, 23, 59, 56));

  const stillFreshPage = await search(cache, pageTwo, freshPolicy, () => {
    throw new Error("the second page should remain fresh");
  });
  const stillFreshOwner = await search(cache, otherOwner, freshPolicy, () => {
    throw new Error("the other owner query should remain fresh");
  });
  assert.deepEqual(stillFreshPage.results, [{ name: "page two listing" }]);
  assert.deepEqual(stillFreshOwner.results, [{ name: "other owner listing" }]);

  const exhausted = await search(
    cache,
    { text: "uncached", owner: "one" },
    pagePolicy,
    () => {
      throw new Error("the daily request limit should block this query");
    },
  );
  assert.equal(exhausted.kind, "limit-reached");
  assert.equal(exhausted.retryAt, Date.UTC(2026, 0, 2));
  assert.equal(requests, 4);

  now = Date.UTC(2026, 0, 2);
  const afterReset = await search(
    cache,
    { text: "after reset", owner: "one" },
    pagePolicy,
    () => ({ ok: true, results: [{ name: "new day listing" }] }),
  );
  assert.deepEqual(afterReset.results, [{ name: "new day listing" }]);
  assert.equal(requests, 5);

  now = Date.UTC(2026, 0, 2, 0, 0, 16);
  const expiredEmpty = await search(cache, pageOne, pagePolicy, () => ({
    ok: true,
    results: [{ name: "listing after empty expiry" }],
  }));
  assert.deepEqual(expiredEmpty.results, [
    { name: "listing after empty expiry" },
  ]);
  assert.equal(requests, 6);
});

test("a failed refresh is not cached as a successful empty result", async () => {
  let now = 1_000;
  let requests = 0;
  const cache = createSearchCache({ file: memoryStore(), now: () => now });
  const policy = { saveToDisk: true, keepMs: 10, dailyLimit: 5 };
  const input = { text: "failure control", owner: "one", page: 1 };
  const first = await cache.search("catalog", input, policy, async () => {
    requests++;
    return { ok: true, results: [{ name: "cached listing" }] };
  });
  assert.deepEqual(first.results, [{ name: "cached listing" }]);

  now = 1_010;
  const failed = await cache.search("catalog", input, policy, async () => {
    requests++;
    return { ok: false, kind: "offline", message: "source unavailable" };
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.kind, "offline");

  const recovered = await cache.search("catalog", input, policy, async () => {
    requests++;
    return { ok: true, results: [] };
  });
  assert.deepEqual(recovered.results, []);
  assert.equal(recovered.fetchedAt, 1_010);
  assert.equal(requests, 3);
});
