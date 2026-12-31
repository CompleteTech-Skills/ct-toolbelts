import assert from "node:assert/strict";
import test from "node:test";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const start = Date.UTC(2026, 0, 1, 12);
const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
const input = { text: "shared query" };

for (const failure of [
  { ok: false, kind: "limit-reached", message: "Wait", retryAt: start + 5000 },
  { ok: false, kind: "offline", message: "Unavailable" },
]) {
  test(`joined callers receive independent ${failure.kind} answers and can retry`, async () => {
    let now = start;
    let contents;
    const file = {
      read: async () => contents,
      async replace(text) {
        contents = text;
      },
    };
    const open = () => createSearchCache({ file, now: () => now });
    const cache = open();
    const state = () => JSON.parse(contents);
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
      const before = contents;
      const blocked = await open().search("alpha", input, policy, unexpected);
      assert.equal(blocked.kind, "limit-reached");
      assert.equal(blocked.retryAt, failure.retryAt);
      assert.equal(contents, before);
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
