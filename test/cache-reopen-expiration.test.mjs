import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const source = "skills.sh";
const quotaDay = "2026-06-01";
const startTime = Date.UTC(2026, 5, 1, 12, 0, 0);
const nextUtcMidnight = Date.UTC(2026, 5, 2, 0, 0, 0);
const firstKeepMs = 60_000;
const secondKeepMs = 300_000;
const dailyLimit = 2;
const dayKey = JSON.stringify([source, quotaDay]);
const input = {
  text: "cache reopen expiration",
  owner: "alice",
  limit: 10,
  page: 1,
};

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-reopen-expiration-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function readStoredState(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function runReopenExpirationScenario(t, { initialPage, refreshedPage }) {
  const path = join(await sandbox(t), "cache.json");
  let now = startTime;
  let asks = 0;
  const pages = [initialPage, refreshedPage];
  const ask = async () => {
    const page = pages[asks];
    assert.ok(page, "unexpected upstream request");
    asks++;
    return structuredClone(page);
  };
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => now });

  const firstPolicy = { saveToDisk: true, keepMs: firstKeepMs, dailyLimit };
  const secondPolicy = { saveToDisk: true, keepMs: secondKeepMs, dailyLimit };

  // Populate a disk-eligible result with the shorter lifetime.
  const first = openCache();
  const populated = await first.search(source, input, firstPolicy, ask);
  assert.equal(populated.ok, true);
  assert.equal(populated.fromCache, undefined);
  assert.equal(populated.fetchedAt, startTime);
  assert.deepEqual(populated.results, initialPage.results);
  assert.equal(asks, 1);

  const afterPopulate = await readStoredState(path);
  const originalCount = afterPopulate.counts[dayKey];
  assert.equal(originalCount, 1);
  const storedKeys = Object.keys(afterPopulate.results);
  assert.equal(storedKeys.length, 1);
  const [entryKey] = storedKeys;
  assert.equal(afterPopulate.results[entryKey].fetchedAt, startTime);
  assert.equal(afterPopulate.results[entryKey].keepMs, firstKeepMs);

  // Reopen shortly before expiry with a longer lifetime; reading must not extend expiry.
  now = startTime + firstKeepMs - 1_000;
  const second = openCache();
  const hitBeforeExpiry = await second.search(source, input, secondPolicy, ask);
  assert.equal(hitBeforeExpiry.ok, true);
  assert.equal(hitBeforeExpiry.fromCache, true);
  assert.equal(hitBeforeExpiry.fetchedAt, startTime);
  assert.deepEqual(hitBeforeExpiry.results, initialPage.results);
  assert.equal(hitBeforeExpiry.nextPage, initialPage.nextPage);
  assert.equal(hitBeforeExpiry.totalIsExact, initialPage.totalIsExact);
  assert.equal(asks, 1);

  const afterRead = await readStoredState(path);
  assert.equal(afterRead.counts[dayKey], originalCount);
  assert.equal(afterRead.results[entryKey].fetchedAt, startTime);
  assert.equal(afterRead.results[entryKey].keepMs, firstKeepMs);

  // Advance beyond the original lifetime (still inside secondPolicy.keepMs and the same quota day).
  const refreshTime = startTime + firstKeepMs + 1_000;
  now = refreshTime;
  assert.ok(now - startTime < secondKeepMs);
  const refreshed = await second.search(source, input, secondPolicy, ask);
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.fromCache, undefined);
  assert.equal(refreshed.fetchedAt, refreshTime);
  assert.deepEqual(refreshed.results, refreshedPage.results);
  assert.equal(refreshed.nextPage, refreshedPage.nextPage);
  assert.equal(refreshed.totalIsExact, refreshedPage.totalIsExact);
  assert.equal(asks, originalCount + 1);

  const afterRefresh = await readStoredState(path);
  assert.equal(afterRefresh.counts[dayKey], originalCount + 1);
  assert.equal(afterRefresh.results[entryKey].fetchedAt, refreshTime);
  assert.equal(afterRefresh.results[entryKey].keepMs, secondKeepMs);

  // A fresh opener sees the new page from cache and the updated daily reservation count.
  const reopened = openCache();
  const seenAfterReopen = await reopened.search(
    source,
    input,
    secondPolicy,
    ask,
  );
  assert.equal(seenAfterReopen.ok, true);
  assert.equal(seenAfterReopen.fromCache, true);
  assert.equal(seenAfterReopen.fetchedAt, refreshTime);
  assert.deepEqual(seenAfterReopen.results, refreshedPage.results);
  assert.equal(seenAfterReopen.nextPage, refreshedPage.nextPage);
  assert.equal(seenAfterReopen.totalIsExact, refreshedPage.totalIsExact);
  assert.equal(asks, originalCount + 1);

  const blocked = await reopened.search(
    source,
    { ...input, page: 2 },
    secondPolicy,
    ask,
  );
  assert.deepEqual(blocked, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: nextUtcMidnight,
  });
  assert.equal(asks, originalCount + 1);
  assert.equal(new Date(now).toISOString().slice(0, 10), quotaDay);
}

test("reopening before expiry does not extend a disk-eligible result lifetime", async (t) => {
  await runReopenExpirationScenario(t, {
    initialPage: {
      ok: true,
      results: [{ id: "old-item", title: "Initial result" }],
      nextPage: 2,
      totalIsExact: false,
    },
    refreshedPage: {
      ok: true,
      results: [{ id: "new-item", title: "Refreshed result" }],
      nextPage: 3,
      totalIsExact: true,
    },
  });
});

test("reopening before expiry does not extend an empty successful page lifetime", async (t) => {
  await runReopenExpirationScenario(t, {
    initialPage: {
      ok: true,
      results: [],
      totalIsExact: true,
    },
    refreshedPage: {
      ok: true,
      results: [{ id: "arrived-item", title: "Refreshed non-empty result" }],
      nextPage: 2,
      totalIsExact: false,
    },
  });
});
