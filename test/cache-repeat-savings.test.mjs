import test from "node:test";
import assert from "node:assert/strict";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function fixtureStore() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

function sourceCounts(observer, source) {
  return observer.snapshot().bySource[source];
}

test("counts searches by source across bursts, pages, retry, expiry, and quota", async () => {
  let now = Date.UTC(2026, 0, 1);
  const cache = createSearchCache({ file: fixtureStore(), now: () => now });
  const observed = createCacheRepeatSavings(cache);
  const policy = { saveToDisk: false, keepMs: 100, dailyLimit: 5 };
  let calls = 0;
  const ask = async (input) => {
    calls++;
    if (input.text === "fails" && calls === 3)
      return { ok: false, kind: "offline", message: "offline" };
    return { ok: true, results: [{ page: input.page ?? 1 }] };
  };

  const first = await observed.search("alpha", { text: "burst" }, policy, () =>
    ask({ text: "burst" }),
  );
  const repeats = await Promise.all(
    Array.from({ length: 5 }, () =>
      observed.search("alpha", { text: "burst" }, policy, () =>
        ask({ text: "burst" }),
      ),
    ),
  );
  assert.deepEqual(first.results, [{ page: 1 }]);
  assert.ok(repeats.every((answer) => answer.ok));
  assert.equal(calls, 1);

  await observed.search("alpha", { text: "burst", page: 2 }, policy, () =>
    ask({ text: "burst", page: 2 }),
  );
  assert.equal(calls, 2);

  const failed = await observed.search("alpha", { text: "fails" }, policy, () =>
    ask({ text: "fails" }),
  );
  assert.equal(failed.kind, "offline");
  const retry = await observed.search("alpha", { text: "fails" }, policy, () =>
    ask({ text: "fails" }),
  );
  assert.equal(retry.ok, true);
  assert.equal(calls, 4);

  now += 100;
  await observed.search("alpha", { text: "burst" }, policy, () =>
    ask({ text: "burst" }),
  );
  assert.equal(calls, 5);

  const cachedBeforeLimit = await observed.search(
    "beta",
    { text: "usable" },
    { ...policy, dailyLimit: 1 },
    () => ask({ text: "usable" }),
  );
  assert.equal(cachedBeforeLimit.ok, true);
  const stillUsable = await observed.search(
    "beta",
    { text: "usable" },
    { ...policy, dailyLimit: 1 },
    () => ask({ text: "usable" }),
  );
  assert.equal(stillUsable.fromCache, true);
  const limited = await observed.search(
    "beta",
    { text: "other" },
    { ...policy, dailyLimit: 1 },
    () => ask({ text: "other" }),
  );
  assert.equal(limited.kind, "limit-reached");

  assert.deepEqual(sourceCounts(observed, "alpha"), {
    askInvocations: 5,
    cacheHits: 5,
    limitResponses: 0,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });
  assert.deepEqual(sourceCounts(observed, "beta"), {
    askInvocations: 1,
    cacheHits: 1,
    limitResponses: 1,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });
  assert.equal(JSON.stringify(observed.snapshot()).includes("burst"), false);
  assert.equal(JSON.stringify(observed.snapshot()).includes("usable"), false);
});

test("separates callers sharing an outstanding answer from the underlying invocation", async () => {
  const cache = createSearchCache({ file: fixtureStore(), now: () => 1000 });
  const observed = createCacheRepeatSavings(cache);
  let calls = 0;
  let resolveAnswer;
  const ask = () => {
    calls++;
    return new Promise((resolve) => {
      resolveAnswer = () =>
        resolve({ ok: true, results: [{ value: "fixture" }] });
    });
  };
  const input = { text: "shared" };
  const first = observed.search(
    "alpha",
    input,
    { saveToDisk: false, keepMs: 10 },
    ask,
  );
  await new Promise((resolve) => setImmediate(resolve));
  const second = observed.search(
    "alpha",
    input,
    { saveToDisk: false, keepMs: 10 },
    ask,
  );
  await new Promise((resolve) => setImmediate(resolve));
  resolveAnswer();
  assert.deepEqual(await first, await second);
  assert.equal(calls, 1);
  assert.deepEqual(sourceCounts(observed, "alpha"), {
    askInvocations: 1,
    cacheHits: 0,
    limitResponses: 0,
    sharedAnswers: 1,
    ambiguousOutcomes: 0,
  });
});

test("keeps unmarked outcomes ambiguous without inferring an invocation", async () => {
  const cache = {
    async search() {
      return { ok: false, kind: "offline", message: "unknown" };
    },
    async clear() {},
  };
  const observed = createCacheRepeatSavings(cache);
  const answer = await observed.search(
    "alpha",
    { text: "unmarked" },
    { saveToDisk: false, keepMs: 10 },
    async () => ({ ok: true, results: [] }),
  );
  assert.equal(answer.kind, "offline");
  assert.deepEqual(sourceCounts(observed, "alpha"), {
    askInvocations: 0,
    cacheHits: 0,
    limitResponses: 0,
    sharedAnswers: 0,
    ambiguousOutcomes: 1,
  });
});
