import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
}

test("summarizes cache hit, expiry, budget skip, and UTC reset without effects", async () => {
  let now = Date.UTC(2026, 0, 1, 23, 59, 59);
  let asks = 0;
  let reads = 0;
  const file = memoryFile();
  const trackedFile = {
    async read() {
      reads++;
      return file.read();
    },
    async replace(text) {
      return file.replace(text);
    },
  };
  const cache = createSearchCache({ file: trackedFile, now: () => now });
  const policy = { saveToDisk: true, keepMs: 1000, dailyLimit: 1 };
  const request = (results) => async () => {
    asks++;
    return { ok: true, results };
  };

  const first = await cache.search(
    "alpha",
    { text: "private query", page: 1 },
    policy,
    request([]),
  );
  now += 500;
  const hit = await cache.search(
    "alpha",
    { text: "private query", page: 1 },
    policy,
    request(["wrong"]),
  );
  now += 501;
  const expired = await cache.search(
    "alpha",
    { text: "private query", page: 1 },
    policy,
    request(["body secret"]),
  );
  const skipped = await cache.search(
    "alpha",
    { text: "another query", page: 2 },
    policy,
    request(["wrong"]),
  );
  const resetAt = skipped.retryAt;
  now = resetAt;
  const afterReset = await cache.search(
    "alpha",
    { text: "another query", page: 2 },
    policy,
    request(["fresh"]),
  );

  const beforeSummary = reads;
  const summary = summarizeCacheResultAges(
    [
      { source: "alpha", page: 1, answer: first },
      { source: "alpha", page: 1, answer: hit },
      { source: "alpha", page: 1, answer: expired },
      { source: "alpha", page: 2, answer: skipped },
      { source: "alpha", page: 2, answer: afterReset },
    ],
    now,
  );
  assert.equal(reads, beforeSummary);
  assert.equal(asks, 3);
  assert.equal(summary.sources[0].oldestFetchedAt, first.fetchedAt);
  assert.equal(summary.sources[0].newestFetchedAt, afterReset.fetchedAt);
  assert.equal(summary.pages.find((entry) => entry.page === 1).empty, true);
  assert.equal(
    summary.pages.find(
      (entry) => entry.page === 2 && entry.outcome === "skipped",
    ).retryAt,
    resetAt,
  );
  assert.doesNotMatch(JSON.stringify(summary), /private query|body secret/);
});

test("unknown age is used for absent, future, or inconsistent timestamps", () => {
  for (const answers of [
    [{ ok: true, results: [] }],
    [{ ok: true, results: [], fetchedAt: 200, fromCache: true }],
    [
      { ok: true, results: [], fetchedAt: 50 },
      { ok: true, results: [], fromCache: true },
    ],
  ]) {
    const summary = summarizeCacheResultAges(
      answers.map((answer, page) => ({ source: "s", page: page + 1, answer })),
      100,
    );
    assert.equal(summary.sources[0].oldestFetchedAt, null);
    assert.equal(summary.sources[0].newestFetchedAt, null);
    assert.equal(summary.sources[0].ageMs, null);
  }
});
