import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

test("cached continuation keeps owner pages and quota across reopen and UTC reset", async (t) => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "cached-continuation-owner-quota-")),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));

  const sourceName = "synthetic-source";
  const text = "same synthetic text";
  const limit = 4;
  const dayOne = Date.UTC(2026, 11, 30, 23, 59, 53);
  const dayTwo = Date.UTC(2026, 11, 31);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 };
  const calls = [];
  let now = dayOne;
  const connector = {
    source: sourceName,
    async search(input) {
      calls.push({ owner: input.owner, page: input.page, at: now });
      return {
        ok: true,
        results: [
          {
            name: `${input.owner}-page-${input.page}`,
            updatedAt: `timestamp-${input.owner}-${input.page}`,
          },
        ],
        more: input.page < 3,
      };
    },
  };
  const openSource = () =>
    createCachedSourceSearch(
      connector,
      createSearchCache({
        file: nodeCacheFile(join(directory, "search-cache.json")),
        now: () => now,
      }),
      policy,
    );
  const inputFor = (owner) => ({ text, owner, limit });
  const start = async (source, owner) => {
    const first = await source.search({ ...inputFor(owner), page: 1 });
    assert.equal(first.ok, true);
    return {
      progress: [
        {
          source: sourceName,
          page: 1,
          results: first.results,
          more: first.more,
        },
      ],
      skipped: [],
    };
  };

  let source = openSource();
  let alice = await start(source, "alice");
  now += 1_000;
  let bob = await start(source, "bob");
  assert.deepEqual(calls, [
    { owner: "alice", page: 1, at: dayOne },
    { owner: "bob", page: 1, at: dayOne + 1_000 },
  ]);

  now += 1_000;
  alice = await continueSourcePages([source], inputFor("alice"), alice, {
    timeLimitMs: 30_000,
  });
  assert.deepEqual(alice.progress[0], {
    source: sourceName,
    page: 2,
    results: [
      { name: "alice-page-1", updatedAt: "timestamp-alice-1" },
      { name: "alice-page-2", updatedAt: "timestamp-alice-2" },
    ],
    more: true,
  });
  now += 1_000;
  bob = await continueSourcePages([source], inputFor("bob"), bob, {
    timeLimitMs: 30_000,
  });
  assert.deepEqual(bob.skipped, [
    {
      source: sourceName,
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: dayTwo,
    },
  ]);
  assert.deepEqual(bob.progress[0], {
    source: sourceName,
    page: 1,
    results: [{ name: "bob-page-1", updatedAt: "timestamp-bob-1" }],
    more: false,
  });
  assert.deepEqual(calls, [
    { owner: "alice", page: 1, at: dayOne },
    { owner: "bob", page: 1, at: dayOne + 1_000 },
    { owner: "alice", page: 2, at: dayOne + 2_000 },
  ]);

  // Reopen disk state and replay both owners' fresh pages without connector calls.
  source = openSource();
  const alicePageOneReplay = await source.search({
    ...inputFor("alice"),
    page: 1,
  });
  const alicePageTwoReplay = await source.search({
    ...inputFor("alice"),
    page: 2,
  });
  const bobPageOneReplay = await source.search({ ...inputFor("bob"), page: 1 });
  assert.deepEqual(
    [alicePageOneReplay.results[0], alicePageTwoReplay.results[0]],
    [
      { name: "alice-page-1", updatedAt: "timestamp-alice-1" },
      { name: "alice-page-2", updatedAt: "timestamp-alice-2" },
    ],
  );
  assert.deepEqual(bobPageOneReplay.results, [
    { name: "bob-page-1", updatedAt: "timestamp-bob-1" },
  ]);
  assert.equal(alicePageOneReplay.more, true);
  assert.equal(alicePageTwoReplay.more, true);
  assert.equal(bobPageOneReplay.more, true);
  assert.deepEqual(calls.length, 3);

  // Replaying Alice's continuation stays cached; Bob's uncached page is still skipped.
  const aliceReplayState = await continueSourcePages(
    [source],
    inputFor("alice"),
    {
      progress: [
        {
          source: sourceName,
          page: 1,
          results: alicePageOneReplay.results,
          more: alicePageOneReplay.more,
        },
      ],
      skipped: [],
    },
    { timeLimitMs: 30_000 },
  );
  assert.equal(aliceReplayState.progress[0].page, 2);
  assert.equal(aliceReplayState.progress[0].more, true);
  const bobReplayState = await continueSourcePages(
    [source],
    inputFor("bob"),
    {
      progress: [
        {
          source: sourceName,
          page: 1,
          results: bobPageOneReplay.results,
          more: bobPageOneReplay.more,
        },
      ],
      skipped: [],
    },
    { timeLimitMs: 30_000 },
  );
  assert.deepEqual(bobReplayState.skipped, bob.skipped);
  assert.deepEqual(calls.length, 3);

  // The next UTC day resets the allowance without aging out Alice's page two.
  now = dayTwo + 1_000;
  source = openSource();
  const freshAlicePageTwo = await source.search({
    ...inputFor("alice"),
    page: 2,
  });
  assert.equal(freshAlicePageTwo.more, true);
  assert.deepEqual(freshAlicePageTwo.results, [
    { name: "alice-page-2", updatedAt: "timestamp-alice-2" },
  ]);
  const aliceAfterReset = await continueSourcePages(
    [source],
    inputFor("alice"),
    aliceReplayState,
    { timeLimitMs: 30_000 },
  );
  assert.deepEqual(aliceAfterReset.progress[0], {
    source: sourceName,
    page: 3,
    results: [
      { name: "alice-page-1", updatedAt: "timestamp-alice-1" },
      { name: "alice-page-2", updatedAt: "timestamp-alice-2" },
      { name: "alice-page-3", updatedAt: "timestamp-alice-3" },
    ],
    more: false,
  });
  const bobAfterReset = await continueSourcePages(
    [source],
    inputFor("bob"),
    {
      progress: [
        {
          source: sourceName,
          page: 1,
          results: bobPageOneReplay.results,
          more: bobPageOneReplay.more,
        },
      ],
      skipped: [],
    },
    { timeLimitMs: 30_000 },
  );
  assert.deepEqual(bobAfterReset.progress[0], {
    source: sourceName,
    page: 2,
    results: [
      { name: "bob-page-1", updatedAt: "timestamp-bob-1" },
      { name: "bob-page-2", updatedAt: "timestamp-bob-2" },
    ],
    more: true,
  });
  assert.deepEqual(calls.slice(3), [
    { owner: "alice", page: 3, at: dayTwo + 1_000 },
    { owner: "bob", page: 2, at: dayTwo + 1_000 },
  ]);
});
