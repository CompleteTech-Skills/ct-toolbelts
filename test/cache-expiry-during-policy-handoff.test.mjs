import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

test("shortening keepMs spends the last daily request once on the older page", async () => {
  const source = "sample-catalog";
  const original = { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 };
  const shorter = { ...original, keepMs: 10_000 };
  const firstAt = Date.UTC(2026, 5, 10, 12);
  const secondAt = firstAt + 5_000;
  const exhausted = {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: Date.UTC(2026, 5, 11),
  };

  let now = firstAt;
  let contents;
  const file = {
    async read() {
      return contents;
    },
    async replace(text) {
      contents = text;
    },
  };

  const calls = [];
  function open(policy) {
    const cache = createSearchCache({ file, now: () => now });
    return (page, ask) =>
      cache.search(source, { text: "sample", page }, policy, async () => {
        calls.push(page);
        if (!ask) assert.fail(`Unexpected request for page ${page}`);
        return ask();
      });
  }

  const seed = open(original);
  const first = { ok: true, results: ["original first page"] };
  const second = { ok: true, results: ["second page"] };
  assert.deepEqual(await seed(1, async () => first), {
    ...first,
    fetchedAt: firstAt,
  });
  now = secondAt;
  assert.deepEqual(await seed(2, async () => second), {
    ...second,
    fetchedAt: secondAt,
  });
  assert.deepEqual(calls, [1, 2]);

  // Only the first page has reached the shorter period.
  now = firstAt + shorter.keepMs;
  const search = open(shorter);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const refresh = search(1, () => {
    started.resolve();
    return release.promise;
  });
  await Promise.race([started.promise, refresh]);
  assert.deepEqual(calls, [1, 2, 1]);

  // A second reader joins the refresh while the other page is still usable.
  const joined = search(1);
  const cachedSecond = { ...second, fetchedAt: secondAt, fromCache: true };
  assert.deepEqual(await search(2), cachedSecond);
  const otherReader = open(shorter);
  const reserved = contents;
  assert.deepEqual(await otherReader(3), exhausted);
  assert.equal(contents, reserved);
  assert.deepEqual(calls, [1, 2, 1]);

  now += 1_000;
  const replacement = { ok: true, results: ["updated first page"] };
  release.resolve(replacement);
  const refreshed = { ...replacement, fetchedAt: now };
  assert.deepEqual(await Promise.all([refresh, joined]), [
    refreshed,
    refreshed,
  ]);

  // The original would still be fresh under the longer policy.
  now = refreshed.fetchedAt + shorter.keepMs - 1;
  const restored = open(original);
  assert.deepEqual(await restored(1), { ...refreshed, fromCache: true });
  assert.deepEqual(await restored(2), cachedSecond);
  assert.deepEqual(await restored(3), exhausted);

  // Expiring the replacement must not uncover the original or extend its life.
  now += 1;
  assert.deepEqual(await restored(1), exhausted);
  assert.deepEqual(await restored(2), cachedSecond);
  assert.deepEqual(calls, [1, 2, 1]);
});
