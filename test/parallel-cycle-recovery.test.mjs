import assert from "node:assert/strict";
import test from "node:test";
import { analyzeParallelCycleRecovery } from "../packages/core/src/parallel-cycle-recovery.ts";

const byId = (item) => item.id;
const result = (...ids) => ids.map((id) => ({ id }));

function snapshot(round, progress, skipped = []) {
  return {
    round,
    progress,
    skipped,
    found: progress.map(({ source, results, more }) => ({
      source,
      results,
      more,
    })),
    hasMore: progress.some((entry) => entry.more),
  };
}

function source(report, name) {
  const entry = report.sources.find((item) => item.source === name);
  assert.ok(entry, `expected source ${name}`);
  return entry;
}

test("finds recovery after an alternating page cycle and keeps the healthy source", () => {
  const snapshots = [
    snapshot(1, [
      { source: "cycling", page: 1, results: result("a"), more: true },
      { source: "healthy", page: 1, results: result("h1"), more: true },
    ]),
    snapshot(2, [
      { source: "cycling", page: 2, results: result("a", "b"), more: true },
      { source: "healthy", page: 2, results: result("h1", "h2"), more: true },
    ]),
    snapshot(3, [
      {
        source: "cycling",
        page: 3,
        results: result("a", "b", "a"),
        more: true,
      },
      {
        source: "healthy",
        page: 3,
        results: result("h1", "h2", "h3"),
        more: false,
      },
    ]),
    snapshot(4, [
      {
        source: "cycling",
        page: 4,
        results: result("a", "b", "a", "b"),
        more: true,
      },
      {
        source: "healthy",
        page: 3,
        results: result("h1", "h2", "h3"),
        more: false,
      },
    ]),
    snapshot(5, [
      {
        source: "cycling",
        page: 5,
        results: result("a", "b", "a", "b", "c"),
        more: false,
      },
      {
        source: "healthy",
        page: 3,
        results: result("h1", "h2", "h3"),
        more: false,
      },
    ]),
  ];

  const report = analyzeParallelCycleRecovery(snapshots, byId);
  const cycling = source(report, "cycling");
  assert.equal(cycling.cycleDetected, true);
  assert.deepEqual(cycling.firstRepeatedSpan.firstSpan.pages, [1, 2]);
  assert.deepEqual(cycling.firstRepeatedSpan.repeatedSpan.pages, [3, 4]);
  assert.equal(cycling.firstSuccessfulPageAfterCycle.page, 5);
  assert.deepEqual(cycling.firstSuccessfulPageAfterCycle.newIdentities, ["c"]);
  assert.deepEqual(cycling.newIdentities, ["a", "b", "c"]);
  assert.deepEqual(cycling.latestOutcome, {
    status: "found",
    page: 5,
    more: false,
  });

  const healthy = source(report, "healthy");
  assert.equal(healthy.firstSuccessfulPageAfterCycle, null);
  assert.deepEqual(healthy.newIdentities, ["h1", "h2", "h3"]);
  assert.equal(healthy.totalResultCount, 3);
  assert.equal(report.recoveredCount, 1);
});

test("ignores empty pages and reordered old rows when locating genuine recovery", () => {
  const snapshots = [
    snapshot(1, [
      { source: "retrying", page: 1, results: result("x", "y"), more: true },
    ]),
    snapshot(2, [
      {
        source: "retrying",
        page: 2,
        results: result("x", "y", "x", "y"),
        more: true,
      },
    ]),
    snapshot(3, [
      {
        source: "retrying",
        page: 3,
        results: result("x", "y", "y", "x"),
        more: true,
      },
    ]),
    snapshot(4, [
      {
        source: "retrying",
        page: 4,
        results: result("x", "y", "y", "x"),
        more: true,
      },
    ]),
    snapshot(5, [
      {
        source: "retrying",
        page: 5,
        results: result("x", "y", "y", "x", "z"),
        more: true,
      },
    ]),
  ];
  // The cycle pages contain the same identities in a different order, and page 4 is empty.
  snapshots[1].progress[0].results = result("x", "y", "y", "x");
  const report = analyzeParallelCycleRecovery(snapshots, byId);
  const retrying = source(report, "retrying");
  assert.equal(retrying.cycleDetected, true);
  assert.equal(retrying.pages[2].empty, true);
  assert.equal(retrying.pages[3].hasNewIdentities, false);
  assert.equal(retrying.firstSuccessfulPageAfterCycle.page, 5);
  assert.deepEqual(retrying.firstSuccessfulPageAfterCycle.newIdentities, ["z"]);
});

test("retains a timeout before a mixed old and new retry page", () => {
  const snapshots = [
    snapshot(1, [
      { source: "flaky", page: 1, results: result("old"), more: true },
    ]),
    snapshot(2, [
      { source: "flaky", page: 2, results: result("old", "other"), more: true },
    ]),
    snapshot(3, [
      {
        source: "flaky",
        page: 3,
        results: result("old", "other", "old"),
        more: true,
      },
    ]),
    snapshot(4, [
      {
        source: "flaky",
        page: 4,
        results: result("old", "other", "old", "other"),
        more: true,
      },
    ]),
    snapshot(
      5,
      [],
      [
        {
          source: "flaky",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    ),
    snapshot(6, [
      {
        source: "flaky",
        page: 5,
        results: result("old", "other", "old", "other", "old", "new"),
        more: false,
      },
    ]),
  ];

  const report = analyzeParallelCycleRecovery(snapshots, byId);
  const flaky = source(report, "flaky");
  assert.equal(flaky.cycleDetected, true);
  assert.equal(flaky.failed, true);
  assert.equal(flaky.firstSuccessfulPageAfterCycle.page, 5);
  assert.deepEqual(flaky.firstSuccessfulPageAfterCycle.newIdentities, ["new"]);
  assert.deepEqual(flaky.intermediateSkips, [
    { source: "flaky", reason: "timeout", message: "Source search timed out." },
  ]);
  assert.deepEqual(flaky.latestOutcome, {
    status: "found",
    page: 5,
    more: false,
  });
  assert.deepEqual(report.history.skipped, [
    { source: "flaky", reason: "timeout", message: "Source search timed out." },
  ]);
});
