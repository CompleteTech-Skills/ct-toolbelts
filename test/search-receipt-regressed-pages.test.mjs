import assert from "node:assert/strict";
import test from "node:test";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";

function snapshot(round, progress, skipped = []) {
  return {
    round,
    hasMore: progress.some(
      (entry) =>
        entry.more && !skipped.some((skip) => skip.source === entry.source),
    ),
    progress,
    skipped,
    found: progress.map(({ source, results, more }) => ({
      source,
      results,
      more,
    })),
  };
}

function page(source, number, resultCount, more = true) {
  return {
    source,
    page: number,
    results: Array.from({ length: resultCount }, (_, index) => ({
      id: `${source}-${index + 1}`,
    })),
    more,
  };
}

test("rejects a changed older page after several successful advances", () => {
  const first = snapshot(1, [page("source", 1, 1)]);
  const second = snapshot(2, [page("source", 2, 2)]);
  const third = snapshot(3, [page("source", 3, 3)]);
  const stale = snapshot(4, [
    { ...page("source", 1, 1), results: [{ id: "different-result" }] },
  ]);

  assert.throws(
    () => buildSearchSourcePageReceipts([first, second, third, stale]),
    /cumulative/,
  );
});

test("accepts empty page advances with equal cumulative counts", () => {
  const receipts = buildSearchSourcePageReceipts([
    snapshot(1, [page("empty", 1, 0)]),
    snapshot(2, [page("empty", 2, 0)]),
    snapshot(3, [page("empty", 3, 0, false)]),
  ]);

  assert.equal(receipts.summary.totalResults, 0);
  assert.deepEqual(
    receipts.summary.sources.map(({ source, resultCount, skipReason }) => ({
      source,
      resultCount,
      skipReason,
    })),
    [{ source: "empty", resultCount: 0, skipReason: undefined }],
  );
  assert.deepEqual(receipts.sources, [
    {
      source: "empty",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 3,
      steps: [
        { page: 1, newResultCount: 0 },
        { page: 2, newResultCount: 0 },
        { page: 3, newResultCount: 0 },
      ],
    },
  ]);
});

test("accepts unchanged progress while another source fails", () => {
  const unchanged = page("steady", 1, 2, false);
  const receipts = buildSearchSourcePageReceipts([
    snapshot(1, [unchanged, page("flaky", 1, 1)]),
    snapshot(
      2,
      [unchanged],
      [{ source: "flaky", reason: "offline", message: "Source is offline." }],
    ),
  ]);

  assert.equal(receipts.summary.totalResults, 2);
  assert.equal(receipts.summary.partialFailureCount, 0);
  assert.deepEqual(
    receipts.summary.sources.map(({ source, resultCount, skipReason }) => ({
      source,
      resultCount,
      skipReason,
    })),
    [
      { source: "flaky", resultCount: 0, skipReason: "offline" },
      { source: "steady", resultCount: 2, skipReason: undefined },
    ],
  );
  assert.deepEqual(receipts.sources, [
    {
      source: "flaky",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 1 }],
      skipReason: "offline",
      skipMessage: "Source is offline.",
    },
    {
      source: "steady",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
    },
  ]);
});

test("accepts a successful page advance after a timeout snapshot", () => {
  const first = page("retry", 1, 2);
  const timedOut = snapshot(
    2,
    [first],
    [
      {
        source: "retry",
        reason: "timeout",
        message: "Source search timed out.",
        retryAt: 1234,
      },
    ],
  );
  const retried = snapshot(3, [page("retry", 2, 3, false)]);
  const receipts = buildSearchSourcePageReceipts([
    snapshot(1, [first]),
    timedOut,
    retried,
  ]);

  assert.equal(receipts.summary.totalResults, 3);
  assert.equal(receipts.summary.partialFailureCount, 0);
  assert.deepEqual(
    receipts.summary.sources.map(({ source, resultCount, skipReason }) => ({
      source,
      resultCount,
      skipReason,
    })),
    [{ source: "retry", resultCount: 3, skipReason: undefined }],
  );
  assert.deepEqual(receipts.sources, [
    {
      source: "retry",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 2 },
        { page: 2, newResultCount: 1 },
      ],
    },
  ]);
});
