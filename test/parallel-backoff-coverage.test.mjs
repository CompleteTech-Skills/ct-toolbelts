import test from "node:test";
import assert from "node:assert/strict";
import { compareParallelRetryAt } from "../packages/core/src/parallel-backoff-coverage.ts";

const skipped = (source, retryAt, reason = "limit-reached") => ({
  source,
  reason,
  message: `${source} ${reason}`,
  ...(retryAt === undefined ? {} : { retryAt }),
});
const found = (source) => ({ source, results: [], more: false });

test("matches reordered sources and reports deadline shifts and result transitions", () => {
  const comparison = compareParallelRetryAt(
    {
      found: [found("was-found")],
      skipped: [
        skipped("earlier", 3000),
        skipped("later", 4000),
        skipped("same", 5000),
        skipped("succeeded", 6000),
        skipped("lost", 7000),
        skipped("omitted", 8000),
      ],
    },
    {
      found: [found("succeeded")],
      skipped: [
        skipped("new", 2500, "offline"),
        skipped("same", 5000),
        skipped("later", 6000),
        skipped("lost", undefined, "timeout"),
        skipped("earlier", 2000),
        skipped("was-found", 9000, "offline"),
      ],
    },
    1000,
  );

  assert.deepEqual(comparison.movedEarlier, [
    { source: "earlier", previousRetryAt: 3000, retryAt: 2000 },
  ]);
  assert.deepEqual(comparison.movedLater, [
    { source: "later", previousRetryAt: 4000, retryAt: 6000 },
  ]);
  assert.deepEqual(comparison.unchanged, [
    {
      source: "same",
      retryAt: 5000,
      previousStatus: "waiting",
      status: "waiting",
      waitMs: 4000,
    },
  ]);
  assert.deepEqual(comparison.succeeded, ["succeeded"]);
  assert.deepEqual(comparison.newlySkipped, [
    { source: "new", reason: "offline", retryAt: 2500 },
    { source: "was-found", reason: "offline", retryAt: 9000 },
  ]);
  assert.deepEqual(comparison.lostRetryTime, [
    { source: "lost", previousRetryAt: 7000, reason: "timeout" },
  ]);
  assert.deepEqual(comparison.omitted, [
    { source: "omitted", previousStatus: "skipped", previousRetryAt: 8000 },
  ]);
  assert.deepEqual(comparison.futureDeadlines, [
    { retryAt: 2000, sources: ["earlier"], elapsedWaitCount: 1 },
    { retryAt: 2500, sources: ["new"], elapsedWaitCount: 2 },
    { retryAt: 5000, sources: ["same"], elapsedWaitCount: 3 },
    { retryAt: 6000, sources: ["later"], elapsedWaitCount: 4 },
    { retryAt: 9000, sources: ["was-found"], elapsedWaitCount: 5 },
  ]);
});

test("keeps equal and opposite shifts, coincident future deadlines, and zero distinct from missing time", () => {
  const comparison = compareParallelRetryAt(
    {
      found: [],
      skipped: [
        skipped("up", 3000),
        skipped("down", 5000),
        skipped("cohort-a", 4500),
        skipped("no-time", undefined),
      ],
    },
    {
      found: [],
      skipped: [
        skipped("cohort-b", 4500),
        skipped("cohort-a", 4500),
        skipped("down", 3000),
        skipped("up", 5000),
        skipped("zero", 1000),
        skipped("no-time", undefined, "timeout"),
      ],
    },
    1000,
  );

  assert.deepEqual(comparison.movedEarlier, [
    { source: "down", previousRetryAt: 5000, retryAt: 3000 },
  ]);
  assert.deepEqual(comparison.movedLater, [
    { source: "up", previousRetryAt: 3000, retryAt: 5000 },
  ]);
  assert.deepEqual(comparison.lostRetryTime, []);
  assert.deepEqual(comparison.newlySkipped, [
    { source: "cohort-b", reason: "limit-reached", retryAt: 4500 },
    { source: "zero", reason: "limit-reached", retryAt: 1000 },
  ]);
  assert.deepEqual(comparison.futureDeadlines, [
    { retryAt: 3000, sources: ["down"], elapsedWaitCount: 2 },
    { retryAt: 4500, sources: ["cohort-a", "cohort-b"], elapsedWaitCount: 4 },
    { retryAt: 5000, sources: ["up"], elapsedWaitCount: 5 },
  ]);
  assert.equal(
    comparison.current.elapsed.some((entry) => entry.source === "zero"),
    true,
  );
  assert.equal(
    comparison.current.noRetryTime.some((entry) => entry.source === "no-time"),
    true,
  );
});

test("reports an unchanged absolute deadline with less remaining wait at a later observation time", () => {
  const comparison = compareParallelRetryAt(
    { found: [], skipped: [skipped("steady", 5000)] },
    { found: [], skipped: [skipped("steady", 5000)] },
    6000,
  );
  assert.deepEqual(comparison.unchanged, [
    {
      source: "steady",
      retryAt: 5000,
      previousStatus: "elapsed",
      status: "elapsed",
      overdueMs: 1000,
    },
  ]);
});
