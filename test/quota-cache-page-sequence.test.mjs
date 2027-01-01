import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

test("reopened page navigation preserves cached answers and per-source daily limits", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "quota-cache-page-sequence-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const cachePath = join(root, "search-cache.json");
  const dayOne = Date.UTC(2026, 11, 30, 23, 59, 40);
  const resetAt = Date.UTC(2026, 11, 31, 0, 0, 0);
  let now = dayOne;
  const policy = {
    "source-a": { saveToDisk: true, keepMs: 15_000, dailyLimit: 3 },
    "source-b": { saveToDisk: true, keepMs: 15_000, dailyLimit: 2 },
  };
  const callbacks = [];
  const fetch = (source) => async (input) => {
    callbacks.push({ source, ...input, fetchedAt: now });
    return {
      ok: true,
      results: [`${source}:${input.owner ?? "all"}:page-${input.page}`],
    };
  };
  const sources = {
    "source-a": fetch("source-a"),
    "source-b": fetch("source-b"),
  };
  const ask = async (source, input) => {
    const cache = createSearchCache({
      file: nodeCacheFile(cachePath),
      now: () => now,
    });
    return cache.search(source, input, policy[source], () =>
      sources[source](input),
    );
  };
  const query = { text: "synthetic search", limit: 5 };
  const request = (source, page, owner) =>
    ask(source, { ...query, page, ...(owner === undefined ? {} : { owner }) });

  // The first two pages are fetched for both sources on the same day.
  const pageOneAt = now;
  const a1 = await request("source-a", 1);
  const b1 = await request("source-b", 1);
  now += 10_000;
  const pageTwoAt = now;
  const a2 = await request("source-a", 2);
  const b2 = await request("source-b", 2);
  assert.deepEqual(
    [a1.fetchedAt, b1.fetchedAt, a2.fetchedAt, b2.fetchedAt],
    [pageOneAt, pageOneAt, pageTwoAt, pageTwoAt],
  );

  // Paging back works from disk even when source-b has used its entire budget.
  now += 1_000;
  const backA = await request("source-a", 1);
  const backB = await request("source-b", 1);
  assert.deepEqual(
    [backA.fromCache, backB.fromCache, backA.fetchedAt, backB.fetchedAt],
    [true, true, pageOneAt, pageOneAt],
  );

  // A changed owner is a distinct request. It is source-a's last daily slot;
  // source-b is already at its limit. Page two for that owner is also distinct.
  now += 2_000;
  const changedOwnerAt = now;
  const changedA1 = await request("source-a", 1, "team-red");
  const changedB1 = await request("source-b", 1, "team-red");
  const changedA2 = await request("source-a", 2, "team-red");
  const changedB2 = await request("source-b", 2, "team-red");
  assert.deepEqual(changedA1, {
    ok: true,
    results: ["source-a:team-red:page-1"],
    fetchedAt: changedOwnerAt,
  });
  for (const blocked of [changedB1, changedA2, changedB2]) {
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, "limit-reached");
    assert.equal(blocked.retryAt, resetAt);
  }

  // Only the oldest page has expired. It cannot be refetched before reset,
  // while the newer page remains replayable from the reopened persistent store.
  now = pageOneAt + policy["source-a"].keepMs;
  const expiredA1 = await request("source-a", 1);
  const expiredB1 = await request("source-b", 1);
  const stillA2 = await request("source-a", 2);
  const stillB2 = await request("source-b", 2);
  for (const blocked of [expiredA1, expiredB1]) {
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, "limit-reached");
    assert.equal(blocked.retryAt, resetAt);
  }
  assert.deepEqual(
    [
      stillA2.fromCache,
      stillB2.fromCache,
      stillA2.fetchedAt,
      stillB2.fetchedAt,
    ],
    [true, true, pageTwoAt, pageTwoAt],
  );

  // Cross UTC midnight: the newer page is still fresh, and the expired page
  // can now be fetched with the new day's allowance.
  now = resetAt + 1_000;
  const pageTwoAfterResetA = await request("source-a", 2);
  const pageTwoAfterResetB = await request("source-b", 2);
  const refreshedA1 = await request("source-a", 1);
  const refreshedB1 = await request("source-b", 1);
  assert.deepEqual(
    [pageTwoAfterResetA.fromCache, pageTwoAfterResetB.fromCache],
    [true, true],
  );
  assert.deepEqual(
    [pageTwoAfterResetA.fetchedAt, pageTwoAfterResetB.fetchedAt],
    [pageTwoAt, pageTwoAt],
  );
  assert.deepEqual([refreshedA1.fetchedAt, refreshedB1.fetchedAt], [now, now]);

  assert.deepEqual(callbacks, [
    { source: "source-a", ...query, page: 1, fetchedAt: pageOneAt },
    { source: "source-b", ...query, page: 1, fetchedAt: pageOneAt },
    { source: "source-a", ...query, page: 2, fetchedAt: pageTwoAt },
    { source: "source-b", ...query, page: 2, fetchedAt: pageTwoAt },
    {
      source: "source-a",
      ...query,
      page: 1,
      owner: "team-red",
      fetchedAt: changedOwnerAt,
    },
    { source: "source-a", ...query, page: 1, fetchedAt: now },
    { source: "source-b", ...query, page: 1, fetchedAt: now },
  ]);
});
