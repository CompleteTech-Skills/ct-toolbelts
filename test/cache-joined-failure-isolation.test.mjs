import assert from "node:assert/strict";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const start = Date.UTC(2026, 0, 1, 12);
const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
const input = { text: "shared query" };

function memoryFile() {
  return {
    async read() {
      return this.contents;
    },
    async replace(text) {
      this.contents = text;
    },
  };
}

test("joined callers keep the failure fields and independent details of an Error", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 1 });
  const failure = Object.assign(new Error("Wait"), {
    ok: false,
    kind: "limit-reached",
    retryAt: 50,
    details: { remaining: 0 },
  });
  let calls = 0;
  const ask = async () => {
    calls++;
    return failure;
  };
  const [first, second] = await Promise.all([
    cache.search("alpha", input, policy, ask),
    cache.search("alpha", input, policy, ask),
  ]);
  assert.equal(calls, 1);
  const expected = {
    ok: false,
    kind: "limit-reached",
    message: "Wait",
    retryAt: 50,
    details: { remaining: 0 },
  };
  assert.deepEqual(first, expected);
  first.message = "edited";
  first.retryAt = 1;
  first.details.remaining++;
  assert.deepEqual(second, expected);
  assert.equal(failure.message, "Wait");
  assert.equal(failure.retryAt, 50);
  assert.equal(failure.details.remaining, 0);
  assert.equal(JSON.parse(file.contents).blocks.alpha, 50);
});

test("the cached source receives inherited and non-enumerable failure fields", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1 });
  const failure = Object.create(
    { ok: false, kind: "limit-reached" },
    { message: { value: "Wait" }, retryAt: { value: 50 } },
  );
  const source = createCachedSourceSearch(
    { source: "alpha", search: async () => failure },
    cache,
    policy,
  );
  assert.deepEqual(await source.search(input), {
    ok: false,
    kind: "limit-reached",
    message: "Wait",
    retryAt: 50,
  });
});

for (const failure of [
  { ok: false, kind: "limit-reached", message: "Wait", retryAt: start + 5000 },
  { ok: false, kind: "offline", message: "Unavailable" },
]) {
  test(`joined callers receive independent ${failure.kind} answers and can retry`, async () => {
    let now = start;
    const file = memoryFile();
    const open = () => createSearchCache({ file, now: () => now });
    const cache = open();
    const state = () => JSON.parse(file.contents);
    const day = JSON.stringify(["alpha", "2026-01-01"]);

    async function joined(answer, expectedCount) {
      const started = Promise.withResolvers();
      const pending = Promise.withResolvers();
      let calls = 0;
      function ask() {
        calls++;
        started.resolve();
        return pending.promise;
      }

      const first = cache.search("alpha", input, policy, ask);
      const second = cache.search("alpha", input, policy, ask);
      await started.promise;
      assert.equal(state().counts[day], expectedCount);
      pending.resolve(answer);
      const pair = await Promise.all([first, second]);
      assert.equal(calls, 1);
      assert.equal(state().counts[day], expectedCount);
      return pair;
    }

    const supplied = { ...failure };
    const [first, second] = await joined(supplied, 1);
    assert.deepEqual(first, failure);
    first.kind = "changed";
    first.message = "edited locally";
    first.retryAt = now;
    assert.deepEqual(second, failure);
    assert.deepEqual(supplied, failure);
    assert.notStrictEqual(second, supplied);
    assert.deepEqual(state().results, {});

    const unexpected = () => assert.fail("unexpected source request");
    if (failure.retryAt !== undefined) {
      assert.equal(state().blocks.alpha, failure.retryAt);
      now = failure.retryAt - 1;
      const before = file.contents;
      const blocked = await open().search("alpha", input, policy, unexpected);
      assert.equal(blocked.kind, "limit-reached");
      assert.equal(blocked.retryAt, failure.retryAt);
      assert.equal(file.contents, before);
      now = failure.retryAt;
    } else {
      assert.deepEqual(state().blocks, {});
    }

    const success = { ok: true, results: [{ name: "original" }] };
    const [retry, peer] = await joined(success, 2);
    const expected = {
      ok: true,
      results: [{ name: "original" }],
      fetchedAt: now,
    };
    assert.deepEqual(retry, expected);
    retry.results[0].name = "edited locally";
    assert.deepEqual(peer, expected);
    assert.equal(success.results[0].name, "original");
    assert.deepEqual(state().blocks, {});
    const hit = await open().search("alpha", input, policy, unexpected);
    assert.deepEqual(hit, { ...expected, fromCache: true });
    assert.equal(state().counts[day], 2);
  });
}
