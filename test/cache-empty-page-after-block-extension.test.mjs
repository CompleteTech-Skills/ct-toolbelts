import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

function chart(source) {
  return {
    source,
    name: "chart",
    listingUrl: `https://example.test/${source}/chart`,
    scores: [],
  };
}

test("an empty page expires during an extended source block and refreshes at the later deadline", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "empty-page-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "cache.json");
  const readState = async () => JSON.parse(await readFile(path, "utf8"));
  const start = Date.UTC(2026, 11, 30, 12);
  const shortRetry = start + 10_000;
  const longRetry = start + 30_000;
  const policy = { saveToDisk: true, keepMs: 15_000, dailyLimit: 4 };
  const expires = start + policy.keepMs;
  let now = start;
  const open = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => now });
  const cache = open();
  const page = { text: "charts", page: 2, limit: 10 };
  const catalogDay = JSON.stringify(["catalog", "2026-12-30"]);
  const otherDay = JSON.stringify(["other", "2026-12-30"]);

  const empty = { ok: true, results: [], more: false };
  const seeded = await cache.search("catalog", page, policy, async () => empty);
  assert.deepEqual(seeded, { ...empty, fetchedAt: start });

  // Wait for each callback to start so both reservations precede either reply.
  async function holdQuery(text) {
    const started = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const request = cache.search("catalog", { text }, policy, () => {
      started.resolve();
      return reply.promise;
    });
    await started.promise;
    return async (retryAt) => {
      const failure = {
        ok: false,
        kind: "limit-reached",
        message: text,
        retryAt,
      };
      reply.resolve(failure);
      assert.deepEqual(await request, failure);
    };
  }

  const finishFirst = await holdQuery("maps");
  const finishSecond = await holdQuery("tables");
  assert.deepEqual((await readState()).counts, { [catalogDay]: 3 });

  now = start + 1_000;
  await finishSecond(shortRetry);
  assert.deepEqual((await readState()).blocks, { catalog: shortRetry });

  now = start + 2_000;
  await finishFirst(longRetry);
  assert.deepEqual((await readState()).blocks, { catalog: longRetry });

  const refresh = t.mock.fn(async () => ({
    ok: true,
    results: [chart("catalog")],
    more: false,
    dropped: 0,
  }));
  const lookup = (handle) => handle.search("catalog", page, policy, refresh);
  const hit = { ...empty, fetchedAt: start, fromCache: true };
  assert.deepEqual(await lookup(cache), hit);
  now = expires - 1;
  assert.deepEqual(await lookup(cache), hit);
  assert.deepEqual((await readState()).counts, { [catalogDay]: 3 });

  now = expires;
  const blocked = {
    ok: false,
    kind: "limit-reached",
    message: "Search source catalog asked to wait",
    retryAt: longRetry,
  };
  assert.deepEqual(await lookup(cache), blocked);
  const expired = await readState();
  assert.deepEqual(expired.results, {});
  assert.deepEqual(expired.counts, { [catalogDay]: 3 });

  // The shorter wait has elapsed. Reopening must preserve the extension even
  // after the expired page has been removed from the file.
  now = expires + 1;
  const reopened = open();
  assert.deepEqual(await lookup(reopened), blocked);
  const other = t.mock.fn(async () => ({
    ok: true,
    results: [chart("other")],
    more: false,
    dropped: 0,
  }));
  const sources = [
    createCachedSourceSearch(
      { source: "catalog", search: refresh },
      reopened,
      policy,
    ),
    createCachedSourceSearch(
      { source: "other", search: other },
      reopened,
      policy,
    ),
  ];
  const { found, skipped } = await searchAllSources(sources, page, {
    timeLimitMs: 1_000,
    startTimer: () => () => {},
  });
  assert.deepEqual(skipped, [
    {
      source: "catalog",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: longRetry,
    },
  ]);
  assert.deepEqual(found, [
    { source: "other", results: [chart("other")], more: false },
  ]);
  assert.equal(other.mock.callCount(), 1);

  now = longRetry - 1;
  assert.deepEqual(await lookup(reopened), blocked);
  assert.equal(refresh.mock.callCount(), 0);
  assert.deepEqual((await readState()).counts, {
    [catalogDay]: 3,
    [otherDay]: 1,
  });

  // Only the first permitted refresh can spend the final daily request.
  now = longRetry;
  const fresh = await lookup(reopened);
  assert.deepEqual(fresh, {
    ok: true,
    results: [chart("catalog")],
    more: false,
    dropped: 0,
    fetchedAt: longRetry,
  });
  now += 1;
  assert.deepEqual(await lookup(open()), { ...fresh, fromCache: true });
  assert.equal(refresh.mock.callCount(), 1);
  const final = await readState();
  assert.deepEqual(final.counts, { [catalogDay]: 4, [otherDay]: 1 });
  assert.deepEqual(final.blocks, {});
});
