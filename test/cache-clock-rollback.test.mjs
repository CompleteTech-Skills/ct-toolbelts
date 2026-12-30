import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const input = (text) => ({ text });
const answer = (value) => ({ ok: true, results: [value] });

function controlledFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
    contents: () => text,
  };
}

test("clock rollback expires future answers without resetting limits or blocks", async () => {
  const file = controlledFile();
  let now = Date.UTC(2026, 11, 30, 12);
  const persistedPolicy = {
    saveToDisk: true,
    keepMs: 60_000,
    dailyLimit: 3,
  };
  const initial = createSearchCache({ file, now: () => now });
  let asks = 0;

  await initial.search(
    "source",
    input("neighbour"),
    persistedPolicy,
    async () => {
      asks++;
      return answer("still valid");
    },
  );
  now += 10_000;
  await initial.search(
    "source",
    input("rollback"),
    persistedPolicy,
    async () => {
      asks++;
      return answer("from the future");
    },
  );

  now -= 5_000;
  const reopened = createSearchCache({ file, now: () => now });
  const neighbour = await reopened.search(
    "source",
    input("neighbour"),
    persistedPolicy,
    async () => {
      asks++;
      return answer("unexpected neighbour refresh");
    },
  );
  const refreshed = await reopened.search(
    "source",
    input("rollback"),
    persistedPolicy,
    async () => {
      asks++;
      return answer("refreshed");
    },
  );
  assert.equal(neighbour.fromCache, true);
  assert.deepEqual(neighbour.results, ["still valid"]);
  assert.deepEqual(refreshed.results, ["refreshed"]);
  assert.equal(asks, 3);

  const quotaFile = controlledFile();
  now = Date.UTC(2026, 11, 30, 14);
  const limitedPolicy = { ...persistedPolicy, dailyLimit: 1 };
  const quotaCache = createSearchCache({ file: quotaFile, now: () => now });
  await quotaCache.search(
    "quota",
    input("counted"),
    limitedPolicy,
    async () => {
      asks++;
      return answer("counted answer");
    },
  );
  now -= 1_000;
  const quotaReopened = createSearchCache({
    file: quotaFile,
    now: () => now,
  });
  const blockedByQuota = await quotaReopened.search(
    "quota",
    input("counted"),
    limitedPolicy,
    async () => {
      asks++;
      return answer("must not ask");
    },
  );
  assert.equal(blockedByQuota.kind, "limit-reached");
  assert.equal(asks, 4);

  const retryFile = controlledFile();
  now = Date.UTC(2026, 11, 30, 16);
  const retryCache = createSearchCache({ file: retryFile, now: () => now });
  await retryCache.search(
    "retry",
    input("first"),
    persistedPolicy,
    async () => ({
      ok: false,
      kind: "slow-down",
      message: "wait",
      retryAt: now + 10_000,
    }),
  );
  now -= 1_000;
  const retryReopened = createSearchCache({
    file: retryFile,
    now: () => now,
  });
  const stillBlocked = await retryReopened.search(
    "retry",
    input("after rollback"),
    persistedPolicy,
    async () => {
      asks++;
      return answer("too early");
    },
  );
  assert.equal(stillBlocked.kind, "limit-reached");
  assert.equal(stillBlocked.retryAt, Date.UTC(2026, 11, 30, 16) + 10_000);
  now = stillBlocked.retryAt;
  const afterDeadline = await retryReopened.search(
    "retry",
    input("after rollback"),
    persistedPolicy,
    async () => {
      asks++;
      return answer("allowed after deadline");
    },
  );
  assert.deepEqual(afterDeadline.results, ["allowed after deadline"]);

  const memoryFile = controlledFile();
  now = Date.UTC(2026, 11, 30, 18);
  const memoryCache = createSearchCache({ file: memoryFile, now: () => now });
  await memoryCache.search(
    "memory",
    input("rollback"),
    { ...persistedPolicy, saveToDisk: false },
    async () => answer("memory future"),
  );
  now -= 1_000;
  const memoryRefresh = await memoryCache.search(
    "memory",
    input("rollback"),
    { ...persistedPolicy, saveToDisk: false },
    async () => answer("memory refreshed"),
  );
  assert.deepEqual(memoryRefresh.results, ["memory refreshed"]);
});
