import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

function createClock(startMs) {
  let current = startMs;
  return {
    now: () => current,
    advanceTo(nextMs) {
      assert.equal(
        nextMs > current,
        true,
        `expected clock to advance past ${current}, got ${nextMs}`,
      );
      current = nextMs;
      return current;
    },
  };
}

test("reopened store enforces owner-scoped pagination quota and preserves fresh entries across reset", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "quota-reopen-owner-pagination-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const cachePath = join(root, "search-cache.json");
  const resetAt = Date.UTC(2026, 11, 31, 0, 0, 0);
  const clock = createClock(Date.UTC(2026, 11, 30, 23, 59, 35));

  const policies = {
    "source-alpha": { saveToDisk: true, keepMs: 30_000, dailyLimit: 3 },
    "source-beta": { saveToDisk: true, keepMs: 30_000, dailyLimit: 2 },
  };

  const calls = [];
  const countsBySource = { "source-alpha": 0, "source-beta": 0 };
  const makeFakeAsk = (source, input) => async () => {
    countsBySource[source] += 1;
    const callNumber = countsBySource[source];
    calls.push({
      source,
      text: input.text,
      owner: input.owner,
      limit: input.limit,
      page: input.page,
      at: clock.now(),
      callNumber,
    });
    return {
      ok: true,
      results: [
        `${source}:${input.owner ?? "unfiltered"}:page-${input.page}:call-${callNumber}`,
      ],
    };
  };

  const openHandle = () =>
    createSearchCache({
      file: nodeCacheFile(cachePath),
      now: () => clock.now(),
    });

  const search = (handle, source, page, owner) => {
    const input = {
      text: "synthetic-tools",
      limit: 10,
      page,
      ...(owner === undefined ? {} : { owner }),
    };
    return handle.search(
      source,
      input,
      policies[source],
      makeFakeAsk(source, input),
    );
  };

  // First handle consumes source-alpha's 3 daily requests across owners and pages.
  const firstReader = openHandle();

  const ownerAPage1At = clock.now();
  const ownerAPage1 = await search(firstReader, "source-alpha", 1, "owner-a");
  assert.deepEqual(ownerAPage1, {
    ok: true,
    results: ["source-alpha:owner-a:page-1:call-1"],
    fetchedAt: ownerAPage1At,
  });

  const ownerBPage1At = clock.advanceTo(Date.UTC(2026, 11, 30, 23, 59, 45));
  const ownerBPage1 = await search(firstReader, "source-alpha", 1, "owner-b");
  assert.deepEqual(ownerBPage1, {
    ok: true,
    results: ["source-alpha:owner-b:page-1:call-2"],
    fetchedAt: ownerBPage1At,
  });

  // Final permitted request for source-alpha is owner-a page 2.
  const ownerAPage2At = clock.advanceTo(Date.UTC(2026, 11, 30, 23, 59, 55));
  const ownerAPage2 = await search(firstReader, "source-alpha", 2, "owner-a");
  assert.deepEqual(ownerAPage2, {
    ok: true,
    results: ["source-alpha:owner-a:page-2:call-3"],
    fetchedAt: ownerAPage2At,
  });
  assert.deepEqual(countsBySource, { "source-alpha": 3, "source-beta": 0 });

  // Reopen the same store from a second independent handle before reset.
  const secondReader = openHandle();
  const reopenAt = clock.advanceTo(Date.UTC(2026, 11, 30, 23, 59, 57));

  // Matching owner filter gets the warm cached page 2 answer.
  const warmOwnerAPage2 = await search(
    secondReader,
    "source-alpha",
    2,
    "owner-a",
  );
  assert.deepEqual(warmOwnerAPage2, {
    ok: true,
    results: ["source-alpha:owner-a:page-2:call-3"],
    fetchedAt: ownerAPage2At,
    fromCache: true,
  });

  // Different owner filter and unfiltered page 2 miss and are rejected with retryAt.
  const blockedOwnerBPage2 = await search(
    secondReader,
    "source-alpha",
    2,
    "owner-b",
  );
  assert.deepEqual(blockedOwnerBPage2, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-alpha",
    retryAt: resetAt,
  });

  const blockedUnfilteredPage2 = await search(secondReader, "source-alpha", 2);
  assert.deepEqual(blockedUnfilteredPage2, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-alpha",
    retryAt: resetAt,
  });
  assert.deepEqual(countsBySource, { "source-alpha": 3, "source-beta": 0 });

  // An independent source keeps working on the reopened handle.
  const betaPage2 = await search(secondReader, "source-beta", 2, "owner-b");
  assert.deepEqual(betaPage2, {
    ok: true,
    results: ["source-beta:owner-b:page-2:call-1"],
    fetchedAt: reopenAt,
  });
  assert.deepEqual(countsBySource, { "source-alpha": 3, "source-beta": 1 });

  // Advance 10s past UTC midnight reset:
  // - owner-a page 1 (fetched at 23:59:35, keepMs 30s) has expired
  // - owner-b page 1 (fetched at 23:59:45, keepMs 30s) is still fresh
  // - owner-a page 2 (fetched at 23:59:55, keepMs 30s) is still fresh
  const afterResetAt = clock.advanceTo(resetAt + 10_000);

  const freshOwnerAPage2 = await search(
    secondReader,
    "source-alpha",
    2,
    "owner-a",
  );
  assert.deepEqual(freshOwnerAPage2, {
    ok: true,
    results: ["source-alpha:owner-a:page-2:call-3"],
    fetchedAt: ownerAPage2At,
    fromCache: true,
  });

  const freshOwnerBPage1 = await search(
    firstReader,
    "source-alpha",
    1,
    "owner-b",
  );
  assert.deepEqual(freshOwnerBPage1, {
    ok: true,
    results: ["source-alpha:owner-b:page-1:call-2"],
    fetchedAt: ownerBPage1At,
    fromCache: true,
  });

  // Expired page 1 for owner-a refetches under the new UTC day's budget.
  const refreshedOwnerAPage1 = await search(
    secondReader,
    "source-alpha",
    1,
    "owner-a",
  );
  assert.deepEqual(refreshedOwnerAPage1, {
    ok: true,
    results: ["source-alpha:owner-a:page-1:call-4"],
    fetchedAt: afterResetAt,
  });

  // Previously blocked owner-b page 2 now succeeds under the reset budget.
  const allowedOwnerBPage2 = await search(
    firstReader,
    "source-alpha",
    2,
    "owner-b",
  );
  assert.deepEqual(allowedOwnerBPage2, {
    ok: true,
    results: ["source-alpha:owner-b:page-2:call-5"],
    fetchedAt: afterResetAt,
  });

  assert.deepEqual(countsBySource, { "source-alpha": 5, "source-beta": 1 });
  assert.deepEqual(calls, [
    {
      source: "source-alpha",
      text: "synthetic-tools",
      owner: "owner-a",
      limit: 10,
      page: 1,
      at: ownerAPage1At,
      callNumber: 1,
    },
    {
      source: "source-alpha",
      text: "synthetic-tools",
      owner: "owner-b",
      limit: 10,
      page: 1,
      at: ownerBPage1At,
      callNumber: 2,
    },
    {
      source: "source-alpha",
      text: "synthetic-tools",
      owner: "owner-a",
      limit: 10,
      page: 2,
      at: ownerAPage2At,
      callNumber: 3,
    },
    {
      source: "source-beta",
      text: "synthetic-tools",
      owner: "owner-b",
      limit: 10,
      page: 2,
      at: reopenAt,
      callNumber: 1,
    },
    {
      source: "source-alpha",
      text: "synthetic-tools",
      owner: "owner-a",
      limit: 10,
      page: 1,
      at: afterResetAt,
      callNumber: 4,
    },
    {
      source: "source-alpha",
      text: "synthetic-tools",
      owner: "owner-b",
      limit: 10,
      page: 2,
      at: afterResetAt,
      callNumber: 5,
    },
  ]);

  const persisted = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(persisted.counts, {
    [JSON.stringify(["source-alpha", "2026-12-30"])]: 3,
    [JSON.stringify(["source-beta", "2026-12-30"])]: 1,
    [JSON.stringify(["source-alpha", "2026-12-31"])]: 2,
  });
});
