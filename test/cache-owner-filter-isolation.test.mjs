import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

test("owner filters isolate cached answers and share the source daily allowance", async (t) => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "cache-owner-filter-isolation-")),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));

  const file = nodeCacheFile(join(directory, "search-cache.json"));
  const dayStart = Date.UTC(2026, 11, 30);
  const lateDay = dayStart + 23 * 60 * 60 * 1_000 + 30 * 60 * 1_000;
  const nextDayAfterOldExpiry = dayStart + 25 * 60 * 60 * 1_000;
  let now = dayStart;
  const policy = {
    saveToDisk: true,
    keepMs: 25 * 60 * 60 * 1_000,
    dailyLimit: 7,
  };
  const calls = [];
  const cache = createSearchCache({ file, now: () => now });
  const ask = (owner, page) => async () => {
    calls.push({ owner, page });
    return {
      ok: true,
      results:
        owner === "bob" && page === 2
          ? []
          : [{ owner: owner ?? "unrestricted", page, call: calls.length }],
    };
  };
  const search = (instance, owner, page) =>
    instance.search(
      "fixture-source",
      { text: "shared query", ...(owner ? { owner } : {}), limit: 5, page },
      policy,
      ask(owner, page),
    );

  const unrestrictedPageOne = await search(cache, undefined, 1);
  now = lateDay;
  const alicePageOne = await search(cache, "alice", 1);
  const bobPageOne = await search(cache, "bob", 1);
  const unrestrictedPageTwo = await search(cache, undefined, 2);
  const alicePageTwo = await search(cache, "alice", 2);
  const bobEmptyPage = await search(cache, "bob", 2);
  const alicePageThree = await search(cache, "alice", 3);

  assert.deepEqual(calls, [
    { owner: undefined, page: 1 },
    { owner: "alice", page: 1 },
    { owner: "bob", page: 1 },
    { owner: undefined, page: 2 },
    { owner: "alice", page: 2 },
    { owner: "bob", page: 2 },
    { owner: "alice", page: 3 },
  ]);
  assert.deepEqual(unrestrictedPageOne.results, [
    { owner: "unrestricted", page: 1, call: 1 },
  ]);
  assert.deepEqual(alicePageOne.results, [
    { owner: "alice", page: 1, call: 2 },
  ]);
  assert.deepEqual(bobPageOne.results, [{ owner: "bob", page: 1, call: 3 }]);
  assert.deepEqual(unrestrictedPageTwo.results, [
    { owner: "unrestricted", page: 2, call: 4 },
  ]);
  assert.deepEqual(alicePageTwo.results, [
    { owner: "alice", page: 2, call: 5 },
  ]);
  assert.deepEqual(bobEmptyPage.results, []);
  assert.deepEqual(alicePageThree.results, [
    { owner: "alice", page: 3, call: 7 },
  ]);

  const reopened = createSearchCache({ file, now: () => now });
  const expectedCached = [
    [undefined, 1, unrestrictedPageOne.results],
    ["alice", 1, alicePageOne.results],
    ["bob", 1, bobPageOne.results],
    [undefined, 2, unrestrictedPageTwo.results],
    ["alice", 2, alicePageTwo.results],
    ["bob", 2, []],
    ["alice", 3, alicePageThree.results],
  ];
  for (const [owner, page, results] of expectedCached) {
    const hit = await search(reopened, owner, page);
    assert.equal(hit.fromCache, true);
    assert.deepEqual(hit.results, results);
  }
  assert.equal(calls.length, 7, "reopened valid answers consume no requests");

  const denied = await search(reopened, "carol", 1);
  assert.equal(denied.kind, "limit-reached");
  assert.equal(calls.length, 7, "a new owner cannot bypass the shared quota");

  now = nextDayAfterOldExpiry;
  const refreshedOldPage = await search(reopened, undefined, 1);
  assert.equal(refreshedOldPage.fromCache, undefined);
  assert.deepEqual(refreshedOldPage.results, [
    { owner: "unrestricted", page: 1, call: 8 },
  ]);
  const stillValidEmptyPage = await search(reopened, "bob", 2);
  assert.equal(stillValidEmptyPage.fromCache, true);
  assert.deepEqual(stillValidEmptyPage.results, []);
  assert.equal(
    calls.length,
    8,
    "only the expired entry is fetched after reset",
  );
});
