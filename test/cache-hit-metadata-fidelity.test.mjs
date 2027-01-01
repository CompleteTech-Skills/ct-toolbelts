import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const source = "synthetic-catalog";
const input = { text: "normalized cache fidelity", owner: "fixture", limit: 2 };
const fetchedAt = Date.UTC(2026, 11, 31, 12);
const resetAt = Date.UTC(2027, 0, 1);
const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };

function pageOne() {
  return {
    ok: true,
    results: [
      {
        source,
        name: "First listing",
        listingUrl: "https://items.example.test/first",
        description: "A normalized synthetic listing.",
        provider: "Example publisher",
        repo: "example/first",
        path: "skills/first",
        refAndPath: "v1:skills/first",
        sourceVersion: "v1",
        contentHash: "sha256:first",
        scores: [
          { label: "installs", value: 0 },
          { label: "rank", value: "0" },
        ],
        official: { basis: "publisher listing" },
        tags: ["automation", "automation", "offline"],
        categories: ["testing", "testing"],
      },
      {
        source,
        name: "Second listing",
        listingUrl: "https://items.example.test/second",
        scores: [{ label: "fit", value: 0.75, max: 1 }],
        tags: [],
        categories: [],
      },
    ],
    more: true,
    total: { count: 7, exact: true },
    dropped: 2,
  };
}

function pageTwo() {
  return {
    ok: true,
    results: [
      {
        source,
        name: "Estimated listing",
        listingUrl: "https://items.example.test/estimated",
        scores: [
          { label: "installs", value: 0 },
          { label: "trend", value: "0" },
        ],
        tags: ["cache", "cache"],
      },
    ],
    more: false,
    total: { count: 9, exact: false },
    dropped: 0,
  };
}

function payload(answer) {
  const {
    fetchedAt: _fetchedAt,
    fromCache: _fromCache,
    ...connectorResult
  } = answer;
  return connectorResult;
}

test("disk cache hits preserve complete normalized connector page metadata", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-hit-metadata-fidelity-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const file = nodeCacheFile(join(root, "cache.json"));
  let now = fetchedAt;
  let asks = 0;
  const open = () => createSearchCache({ file, now: () => now });
  const ask = async () => {
    asks += 1;
    if (asks === 1) return pageOne();
    if (asks === 2) return pageTwo();
    assert.fail("only the two initial pages may reach the source");
  };
  const firstCache = open();
  const first = await firstCache.search(
    source,
    { ...input, page: 1 },
    policy,
    ask,
  );
  assert.deepEqual(payload(first), pageOne());
  assert.equal(first.fetchedAt, fetchedAt);
  assert.equal(first.fromCache, undefined);

  const second = await firstCache.search(
    source,
    { ...input, page: 2 },
    policy,
    ask,
  );
  assert.deepEqual(payload(second), pageTwo());
  assert.equal(second.fetchedAt, fetchedAt);
  assert.equal(second.fromCache, undefined);
  assert.equal(asks, 2);

  // A new cache instance proves these results survive a disk reopen.
  const reopened = open();
  for (const [page, expected] of [
    [1, pageOne()],
    [2, pageTwo()],
  ]) {
    const cached = await reopened.search(
      source,
      { ...input, page },
      policy,
      () => assert.fail(`cached page ${page} must not invoke the source`),
    );
    assert.deepEqual(payload(cached), expected);
    assert.equal(cached.fetchedAt, fetchedAt);
    assert.equal(cached.fromCache, true);
  }

  const limited = await reopened.search(
    source,
    { ...input, page: 3 },
    policy,
    () => assert.fail("an uncached page beyond the allowance must be limited"),
  );
  assert.deepEqual(limited, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: resetAt,
  });
  assert.equal(asks, policy.dailyLimit);
});
