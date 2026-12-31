import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const midnight = Date.UTC(2026, 11, 31);
const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 4 };
const all = { text: "check spelling", limit: 1, page: 1 };
const alice = { ...all, owner: "alice" };
const bob = { ...all, owner: "bob" };
const aliceNext = { ...alice, page: 2 };
const bobNext = { ...bob, page: 2 };

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${source}/${name}`,
    scores: [],
  };
}

test("reopened searches keep owner pages separate while sharing the source's daily limit", async (t) => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "cache-owner-budget-")),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "search.json");
  let now = midnight - 75_000;
  const calls = [];

  function openSources() {
    const cache = createSearchCache({
      file: nodeCacheFile(path),
      now: () => now,
    });
    function cached(source) {
      return createCachedSourceSearch(
        {
          source,
          async search(input) {
            calls.push({ source, ...input, at: now });
            const name = `${input.owner ?? "all"}-${input.page}-v${calls.length}`;
            return {
              ok: true,
              results: [listing(source, name)],
              more: input.page === 1,
              dropped: 0,
            };
          },
        },
        cache,
        policy,
      );
    }
    return { primary: cached("primary"), control: cached("control") };
  }

  async function expectPage(source, input, name) {
    assert.deepEqual(await source.search(input), {
      ok: true,
      results: [listing(source.source, name)],
      more: input.page === 1,
    });
  }

  const initial = openSources();
  await expectPage(initial.primary, alice, "alice-1-v1");
  now = midnight - 45_000;
  await expectPage(initial.primary, bob, "bob-1-v2");
  now = midnight - 35_000;
  await expectPage(initial.primary, all, "all-1-v3");
  await expectPage(initial.control, bob, "bob-1-v4");

  // Replaying the first pages must leave one request for Alice's continuation.
  now = midnight - 25_000;
  const { primary, control } = openSources();
  await expectPage(primary, all, "all-1-v3");
  await expectPage(primary, bob, "bob-1-v2");
  await expectPage(primary, alice, "alice-1-v1");
  await expectPage(primary, aliceNext, "alice-2-v5");

  const exhausted = {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for primary",
    retryAt: midnight,
  };
  assert.deepEqual(await primary.search(bobNext), exhausted);
  await expectPage(primary, bob, "bob-1-v2");
  await expectPage(control, bob, "bob-1-v4");
  const combined = await searchAllSources([primary, control], bobNext, {
    timeLimitMs: 10_000,
  });
  assert.deepEqual(combined.found, [
    {
      source: "control",
      results: [listing("control", "bob-2-v6")],
      more: false,
    },
  ]);
  assert.deepEqual(combined.skipped, [
    {
      source: "primary",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: midnight,
    },
  ]);

  // Only Alice's first page expires before the UTC reset.
  now = midnight - 15_001;
  await expectPage(primary, alice, "alice-1-v1");
  now += 1;
  assert.deepEqual(await primary.search(alice), exhausted);
  await expectPage(primary, aliceNext, "alice-2-v5");
  await expectPage(primary, all, "all-1-v3");
  await expectPage(primary, bob, "bob-1-v2");

  const reopened = openSources();
  now = midnight - 1;
  assert.deepEqual(await reopened.primary.search(bobNext), exhausted);
  assert.equal(calls.length, 6);

  now = midnight;
  await expectPage(reopened.primary, bobNext, "bob-2-v7");
  await expectPage(reopened.primary, alice, "alice-1-v8");
  await expectPage(reopened.primary, aliceNext, "alice-2-v5");
  await expectPage(reopened.primary, bob, "bob-1-v2");
  await expectPage(reopened.primary, all, "all-1-v3");
  await expectPage(reopened.control, bobNext, "bob-2-v6");

  // Bob's original page ages out independently of his new continuation.
  now = midnight + 15_000;
  await expectPage(reopened.primary, bob, "bob-1-v9");
  await expectPage(reopened.primary, bobNext, "bob-2-v7");
  await expectPage(reopened.primary, all, "all-1-v3");

  now = midnight + 25_000;
  await expectPage(reopened.primary, all, "all-1-v10");
  await expectPage(reopened.primary, aliceNext, "alice-2-v5");
  now = midnight + 35_000;
  assert.deepEqual(await reopened.primary.search(aliceNext), {
    ...exhausted,
    retryAt: Date.UTC(2027, 0, 1),
  });
  await expectPage(reopened.primary, alice, "alice-1-v8");

  assert.deepEqual(calls, [
    { source: "primary", ...alice, at: midnight - 75_000 },
    { source: "primary", ...bob, at: midnight - 45_000 },
    { source: "primary", ...all, owner: undefined, at: midnight - 35_000 },
    { source: "control", ...bob, at: midnight - 35_000 },
    { source: "primary", ...aliceNext, at: midnight - 25_000 },
    { source: "control", ...bobNext, at: midnight - 25_000 },
    { source: "primary", ...bobNext, at: midnight },
    { source: "primary", ...alice, at: midnight },
    { source: "primary", ...bob, at: midnight + 15_000 },
    { source: "primary", ...all, owner: undefined, at: midnight + 25_000 },
  ]);
});
