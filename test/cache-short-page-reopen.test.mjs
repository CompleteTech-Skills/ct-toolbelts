import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function serializedFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

test("reopened short and final pages retain continuation at the daily limit", async () => {
  const source = "fixture";
  const text = "identical search text";
  const dayStart = Date.UTC(2026, 11, 30, 12);
  const resetAt = Date.UTC(2026, 11, 31);
  const file = serializedFile();
  const fetches = [];
  let now = dayStart;
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 4 };
  const open = () => createSearchCache({ file, now: () => now });
  const owners = ["alice", "bob"];

  async function fetchPage(owner, page) {
    fetches.push({ owner, page, at: now });
    if (page === 1) {
      return {
        ok: true,
        results: [`${owner}-first-a`, `${owner}-first-b`],
        more: true,
        nextPage: 2,
      };
    }
    return {
      ok: true,
      results: Array.from(
        { length: 5 },
        (_, index) => `${owner}-final-${index + 1}`,
      ),
      more: false,
      nextPage: undefined,
    };
  }

  const fetched = new Map();
  for (const owner of owners) {
    let cache = open();
    now += 1_000;
    fetched.set(
      `${owner}:1`,
      await cache.search(
        source,
        { text, owner, limit: 5, page: 1 },
        policy,
        () => fetchPage(owner, 1),
      ),
    );

    // Reopen between requests so page two is fetched from persisted state.
    cache = open();
    now += 1_000;
    fetched.set(
      `${owner}:2`,
      await cache.search(
        source,
        { text, owner, limit: 5, page: 2 },
        policy,
        () => fetchPage(owner, 2),
      ),
    );
  }

  assert.equal(fetches.length, policy.dailyLimit);
  const replay = open();
  for (const owner of owners) {
    for (const page of [1, 2]) {
      const original = fetched.get(`${owner}:${page}`);
      const cached = await replay.search(
        source,
        { text, owner, limit: 5, page },
        policy,
        () => assert.fail("a cached page must not invoke the source"),
      );
      assert.equal(cached.fromCache, true);
      assert.equal(cached.fetchedAt, original.fetchedAt);
      assert.deepEqual(cached.results, original.results);
      assert.equal(cached.more, page === 1);
      assert.equal(cached.nextPage, page === 1 ? 2 : undefined);
      assert.deepEqual(
        cached.results,
        page === 1
          ? [`${owner}-first-a`, `${owner}-first-b`]
          : Array.from(
              { length: 5 },
              (_, index) => `${owner}-final-${index + 1}`,
            ),
      );
    }
  }

  const blocked = await replay.search(
    source,
    { text, owner: "alice", limit: 5, page: 3 },
    policy,
    () => assert.fail("a limited uncached page must not invoke the source"),
  );
  assert.deepEqual(blocked, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: resetAt,
  });
  assert.deepEqual(fetches, [
    { owner: "alice", page: 1, at: dayStart + 1_000 },
    { owner: "alice", page: 2, at: dayStart + 2_000 },
    { owner: "bob", page: 1, at: dayStart + 3_000 },
    { owner: "bob", page: 2, at: dayStart + 4_000 },
  ]);
});
