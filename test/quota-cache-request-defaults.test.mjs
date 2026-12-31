import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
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

function makeListing(source, label) {
  return {
    source,
    name: label,
    listingUrl: `https://example.test/${source}/${encodeURIComponent(label)}`,
    scores: [],
  };
}

test("equivalent default pagination shares one fetch across reopen while distinct pages and sizes stay separate", async () => {
  const file = memoryFile();
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 };
  const calls = [];
  const connector = {
    source: "fixture-source",
    async search(input) {
      calls.push({ ...input });
      const label = `req-${calls.length}-limit-${input.limit ?? 10}-page-${input.page ?? 1}`;
      return {
        ok: true,
        results: [makeListing("fixture-source", label)],
        more: (input.page ?? 1) === 1,
        dropped: 0,
      };
    },
  };

  const firstCache = createSearchCache({ file, now: () => now });
  const firstAdapter = createCachedSourceSearch(connector, firstCache, policy);

  const initial = await firstAdapter.search({ text: "default-query" });
  assert.equal(initial.ok, true);
  assert.equal(calls.length, 1);

  const equivalentInputs = [
    { text: "default-query", limit: 10 },
    { text: "default-query", page: 1 },
    { text: "default-query", limit: 10, page: 1 },
    { text: "  default-query  " },
  ];

  for (const input of equivalentInputs) {
    const hit = await firstAdapter.search(input);
    assert.deepEqual(hit, initial);
  }
  assert.equal(calls.length, 1);

  const page2 = await firstAdapter.search({
    text: "default-query",
    limit: 10,
    page: 2,
  });
  const size5 = await firstAdapter.search({
    text: "default-query",
    limit: 5,
    page: 1,
  });
  assert.equal(page2.ok, true);
  assert.equal(size5.ok, true);
  assert.equal(calls.length, 3);
  assert.notEqual(page2.results[0].name, initial.results[0].name);
  assert.notEqual(size5.results[0].name, initial.results[0].name);
  assert.notEqual(page2.results[0].name, size5.results[0].name);

  const reopenedCache = createSearchCache({ file, now: () => now });
  const reopenedAdapter = createCachedSourceSearch(
    connector,
    reopenedCache,
    policy,
  );

  for (const input of [{ text: "default-query" }, ...equivalentInputs]) {
    const hit = await reopenedAdapter.search(input);
    assert.deepEqual(hit, initial);
  }
  assert.deepEqual(
    await reopenedAdapter.search({ text: "default-query", page: 2 }),
    page2,
  );
  assert.deepEqual(
    await reopenedAdapter.search({ text: "default-query", limit: 5 }),
    size5,
  );
  assert.equal(calls.length, 3);

  const blocked = await reopenedAdapter.search({
    text: "default-query",
    limit: 10,
    page: 3,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, "limit-reached");
  assert.equal(calls.length, 3);
});

test("concurrent equivalent default callers share the final quota slot without double charging", async () => {
  const file = memoryFile();
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const calls = [];
  let releaseFinal;
  const finalGate = new Promise((resolve) => {
    releaseFinal = resolve;
  });
  const connector = {
    source: "quota-source",
    async search(input) {
      calls.push({ ...input });
      if (calls.length === 2) {
        await finalGate;
      }
      return {
        ok: true,
        results: [makeListing("quota-source", `fetch-${calls.length}`)],
        more: false,
        dropped: 0,
      };
    },
  };

  const cache = createSearchCache({ file, now: () => now });
  const adapter = createCachedSourceSearch(connector, cache, policy);

  const warm = await adapter.search({ text: "warm-slot" });
  assert.equal(warm.ok, true);
  assert.equal(calls.length, 1);

  const equivalentCalls = [
    adapter.search({ text: "final-slot" }),
    adapter.search({ text: "final-slot", limit: 10 }),
    adapter.search({ text: "final-slot", page: 1 }),
    adapter.search({ text: "final-slot", limit: 10, page: 1 }),
  ];
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);

  releaseFinal();
  const answers = await Promise.all(equivalentCalls);
  for (const answer of answers) {
    assert.deepEqual(answer, {
      ok: true,
      results: [makeListing("quota-source", "fetch-2")],
      more: false,
    });
  }
  assert.equal(calls.length, 2);

  const reopened = createCachedSourceSearch(
    connector,
    createSearchCache({ file, now: () => now }),
    policy,
  );
  assert.deepEqual(
    await reopened.search({ text: "final-slot", limit: 10, page: 1 }),
    {
      ok: true,
      results: [makeListing("quota-source", "fetch-2")],
      more: false,
    },
  );
  const denied = await reopened.search({ text: "final-slot", page: 2 });
  assert.equal(denied.ok, false);
  assert.equal(denied.kind, "limit-reached");
  assert.equal(calls.length, 2);
});

test("failed first fetch is not cached and a subsequent equivalent retry succeeds within quota", async () => {
  const file = memoryFile();
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const calls = [];
  const connector = {
    source: "retry-source",
    async search(input) {
      calls.push({ ...input });
      if (calls.length === 1) {
        return {
          ok: false,
          kind: "offline",
          message: "temporary failure",
        };
      }
      return {
        ok: true,
        results: [makeListing("retry-source", "recovered")],
        more: false,
        dropped: 0,
      };
    },
  };

  const cache = createSearchCache({ file, now: () => now });
  const adapter = createCachedSourceSearch(connector, cache, policy);

  const failed = await adapter.search({ text: "flaky-query" });
  assert.deepEqual(failed, {
    ok: false,
    kind: "offline",
    message: "temporary failure",
  });
  assert.equal(calls.length, 1);

  const retried = await adapter.search({
    text: "flaky-query",
    limit: 10,
    page: 1,
  });
  assert.deepEqual(retried, {
    ok: true,
    results: [makeListing("retry-source", "recovered")],
    more: false,
  });
  assert.equal(calls.length, 2);

  const reopened = createCachedSourceSearch(
    connector,
    createSearchCache({ file, now: () => now }),
    policy,
  );
  assert.deepEqual(
    await reopened.search({ text: "flaky-query", limit: 10 }),
    retried,
  );
  assert.deepEqual(
    await reopened.search({ text: "flaky-query", page: 1 }),
    retried,
  );
  assert.equal(calls.length, 2);

  const denied = await reopened.search({ text: "flaky-query", page: 2 });
  assert.equal(denied.ok, false);
  assert.equal(denied.kind, "limit-reached");
  assert.equal(calls.length, 2);
});
