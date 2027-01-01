import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

const source = "fixture-catalog";
const query = { text: "cache lifetime", owner: "example", limit: 5 };
const pageOne = { ...query, page: 1 };
const pageTwo = { ...query, page: 2 };
const shortPolicy = { saveToDisk: true, keepMs: 10_000, dailyLimit: 5 };
const longPolicy = { saveToDisk: true, keepMs: 90_000_000, dailyLimit: 5 };

function answer(name) {
  return { ok: true, results: [{ name }] };
}

function projection(entries, now, policy = shortPolicy) {
  return explainCacheHitRefreshDue({
    entries,
    originalPolicy: policy,
    currentPolicy: policy,
    now: () => now,
  });
}

test("failed refreshes do not renew expired page lifetime when a cache is reopened", async (t) => {
  await t.test(
    "quota refusal preserves the old expiry and permits later replacement",
    async () => {
      const file = memoryFile();
      let now = Date.UTC(2026, 5, 1, 12);
      const requests = [];
      const createCache = () => createSearchCache({ file, now: () => now });
      const cache = createCache();
      const ask = (page, result) => async () => {
        requests.push({ page, at: now });
        return answer(result);
      };

      const firstSeed = await cache.search(
        source,
        pageOne,
        shortPolicy,
        ask(1, "p1-v1"),
      );
      now += 5_000;
      const secondSeed = await cache.search(
        source,
        pageTwo,
        longPolicy,
        ask(2, "p2-v1"),
      );
      now += 1_000;
      const first = await cache.search(
        source,
        pageOne,
        shortPolicy,
        ask(1, "unexpected-p1"),
      );
      const second = await cache.search(
        source,
        pageTwo,
        longPolicy,
        ask(2, "unexpected-p2"),
      );
      assert.equal(first.fromCache, true);
      assert.equal(first.fetchedAt, firstSeed.fetchedAt);
      assert.equal(second.fromCache, true);
      assert.equal(second.fetchedAt, secondSeed.fetchedAt);
      await cache.search(
        source,
        { ...query, page: 3 },
        shortPolicy,
        ask(3, "p3-v1"),
      );
      const oldExpiry = first.fetchedAt + shortPolicy.keepMs;
      now = oldExpiry;

      const cappedPolicy = { ...shortPolicy, dailyLimit: 3 };
      const refused = await cache.search(
        source,
        pageOne,
        cappedPolicy,
        async () => {
          requests.push({ page: 1, at: now, unexpected: true });
          return answer("must-not-run");
        },
      );
      assert.equal(refused.ok, false);
      assert.equal(refused.kind, "limit-reached");
      assert.equal(refused.fetchedAt, undefined);
      assert.equal(requests.length, 3);

      now += 1_000;
      const reopened = createCache();
      const expiredProjection = projection(
        [{ source, page: 1, answer: first }],
        now,
      );
      const freshProjection = projection(
        [{ source, page: 2, answer: second }],
        now,
        longPolicy,
      );
      assert.deepEqual(
        {
          expired: {
            status: expiredProjection.pages[0].status,
            fetchedAt: expiredProjection.pages[0].fetchedAt,
            expiresAt: expiredProjection.pages[0].expiresAt,
          },
          fresh: {
            status: freshProjection.pages[0].status,
            fetchedAt: freshProjection.pages[0].fetchedAt,
            expiresAt: freshProjection.pages[0].expiresAt,
          },
        },
        {
          expired: {
            status: "cached-expired",
            fetchedAt: first.fetchedAt,
            expiresAt: oldExpiry,
          },
          fresh: {
            status: "cached-fresh",
            fetchedAt: second.fetchedAt,
            expiresAt: second.fetchedAt + longPolicy.keepMs,
          },
        },
      );

      const stillExpired = await reopened.search(
        source,
        pageOne,
        cappedPolicy,
        async () => {
          requests.push({ page: 1, at: now, unexpected: true });
          return answer("must-not-run");
        },
      );
      assert.equal(stillExpired.kind, "limit-reached");
      const cachedSecond = await reopened.search(
        source,
        pageTwo,
        longPolicy,
        async () => {
          requests.push({ page: 2, at: now, unexpected: true });
          return answer("must-not-run");
        },
      );
      assert.equal(cachedSecond.fromCache, true);
      assert.equal(cachedSecond.fetchedAt, second.fetchedAt);
      assert.equal(requests.length, 3);

      now = Date.UTC(2026, 5, 2, 12);
      const nextDay = await reopened.search(
        source,
        pageOne,
        cappedPolicy,
        ask(1, "p1-v2"),
      );
      assert.equal(nextDay.ok, true);
      assert.equal(nextDay.fetchedAt, now);
      assert.deepEqual(nextDay.results, [{ name: "p1-v2" }]);
      assert.equal(requests.length, 4);
      assert.equal(
        projection([{ source, page: 1, answer: nextDay }], now).pages[0]
          .fetchedAt,
        now,
      );
    },
  );

  await t.test(
    "temporary failure leaves the expired page due until a successful replacement",
    async () => {
      const file = memoryFile();
      let now = Date.UTC(2026, 5, 3, 12);
      const requests = [];
      const createCache = () => createSearchCache({ file, now: () => now });
      const cache = createCache();
      const ask = (page, result) => async () => {
        requests.push({ page, at: now });
        return answer(result);
      };

      const firstSeed = await cache.search(
        source,
        pageOne,
        shortPolicy,
        ask(1, "p1-v1"),
      );
      now += 5_000;
      const secondSeed = await cache.search(
        source,
        pageTwo,
        longPolicy,
        ask(2, "p2-v1"),
      );
      now += 1_000;
      const first = await cache.search(
        source,
        pageOne,
        shortPolicy,
        ask(1, "unexpected-p1"),
      );
      const second = await cache.search(
        source,
        pageTwo,
        longPolicy,
        ask(2, "unexpected-p2"),
      );
      assert.equal(first.fromCache, true);
      assert.equal(first.fetchedAt, firstSeed.fetchedAt);
      assert.equal(second.fromCache, true);
      assert.equal(second.fetchedAt, secondSeed.fetchedAt);
      now = first.fetchedAt + shortPolicy.keepMs;
      const temporaryFailure = await cache.search(
        source,
        pageOne,
        shortPolicy,
        async () => {
          requests.push({ page: 1, at: now, result: "temporary-failure" });
          return { ok: false, kind: "offline", message: "fixture unavailable" };
        },
      );
      assert.deepEqual(temporaryFailure, {
        ok: false,
        kind: "offline",
        message: "fixture unavailable",
      });
      assert.equal(requests.length, 3);

      now += 1_000;
      const reopened = createCache();
      const expiredProjection = projection(
        [{ source, page: 1, answer: first }],
        now,
      );
      const freshProjection = projection(
        [{ source, page: 2, answer: second }],
        now,
        longPolicy,
      );
      assert.equal(expiredProjection.pages[0].status, "cached-expired");
      assert.equal(expiredProjection.pages[0].fetchedAt, first.fetchedAt);
      assert.equal(
        expiredProjection.pages[0].expiresAt,
        first.fetchedAt + shortPolicy.keepMs,
      );
      assert.equal(freshProjection.pages[0].status, "cached-fresh");

      const retriedFailure = await reopened.search(
        source,
        pageOne,
        shortPolicy,
        async () => {
          requests.push({ page: 1, at: now, result: "temporary-failure" });
          return { ok: false, kind: "offline", message: "fixture unavailable" };
        },
      );
      assert.equal(retriedFailure.ok, false);
      assert.equal(retriedFailure.fetchedAt, undefined);
      assert.equal(requests.length, 4);

      const cachedSecond = await reopened.search(
        source,
        pageTwo,
        longPolicy,
        async () => {
          requests.push({ page: 2, at: now, unexpected: true });
          return answer("must-not-run");
        },
      );
      assert.equal(cachedSecond.fromCache, true);
      assert.equal(cachedSecond.fetchedAt, second.fetchedAt);
      assert.equal(requests.length, 4);

      now += 1_000;
      const replacement = await reopened.search(
        source,
        pageOne,
        shortPolicy,
        ask(1, "p1-v2"),
      );
      assert.equal(replacement.ok, true);
      assert.equal(replacement.fetchedAt, now);
      assert.deepEqual(replacement.results, [{ name: "p1-v2" }]);
      assert.equal(requests.length, 5);

      const afterReplacement = projection(
        [{ source, page: 1, answer: replacement }],
        now,
      );
      const secondAfterReplacement = projection(
        [{ source, page: 2, answer: cachedSecond }],
        now,
        longPolicy,
      );
      assert.equal(afterReplacement.pages[0].status, "fresh-noncached");
      assert.equal(afterReplacement.pages[0].fetchedAt, replacement.fetchedAt);
      assert.equal(secondAfterReplacement.pages[0].status, "cached-fresh");
      assert.equal(secondAfterReplacement.pages[0].fetchedAt, second.fetchedAt);
    },
  );
});
