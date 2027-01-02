import assert from "node:assert/strict";
import test from "node:test";
import { compareDeadlineResultRedundancy } from "../packages/core/src/deadline-result-redundancy-loss.ts";

test("detects redundancy loss on duplicate-only late pages and deduplicates repeated IDs per source", async () => {
  const report = await compareDeadlineResultRedundancy(
    [
      {
        source: "fast",
        afterMs: 2,
        answer: {
          ok: true,
          results: [{ id: "shared" }, { id: "shared" }, { id: "fast-only" }],
        },
      },
      {
        source: "late-duplicate",
        afterMs: 8,
        answer: {
          ok: true,
          results: [{ id: "shared" }, { id: "shared" }],
        },
      },
    ],
    [5, 10],
  );

  assert.equal(report.baselineDeadlineMs, 10);
  assert.equal(report.comparisons.length, 1);
  const [comparison] = report.comparisons;
  assert.equal(comparison.shorterDeadlineMs, 5);
  assert.equal(comparison.longerDeadlineMs, 10);
  assert.equal(comparison.sameDistinctIds, true);
  assert.deepEqual(comparison.lostIds, []);
  assert.deepEqual(comparison.gainedIds, []);
  assert.deepEqual(comparison.lostRedundancyIds, ["shared"]);
  assert.deepEqual(comparison.results, [
    {
      id: "fast-only",
      shorterSources: ["fast"],
      longerSources: ["fast"],
      firstDeadlineWithAnyCopyMs: 5,
      missingSources: [],
      lostAtShorter: false,
      lostRedundancy: false,
    },
    {
      id: "shared",
      shorterSources: ["fast"],
      longerSources: ["fast", "late-duplicate"],
      firstDeadlineWithAnyCopyMs: 5,
      missingSources: [
        {
          source: "late-duplicate",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
      lostAtShorter: false,
      lostRedundancy: true,
    },
  ]);
});

test("handles simultaneous replies before and exactly at the shorter deadline", async () => {
  const report = await compareDeadlineResultRedundancy(
    [
      {
        source: "early-a",
        afterMs: 4,
        answer: { ok: true, results: [{ id: "shared" }] },
      },
      {
        source: "early-b",
        afterMs: 4,
        answer: { ok: true, results: [{ id: "shared" }] },
      },
      {
        source: "boundary-a",
        afterMs: 5,
        answer: { ok: true, results: [{ id: "shared" }] },
      },
      {
        source: "boundary-b",
        afterMs: 5,
        answer: { ok: true, results: [{ id: "shared" }] },
      },
    ],
    [5, 10],
  );

  const [comparison] = report.comparisons;
  assert.equal(comparison.sameDistinctIds, true);
  assert.deepEqual(comparison.completedSourcesAtShorter, [
    "early-a",
    "early-b",
  ]);
  assert.deepEqual(comparison.completedSourcesAtLonger, [
    "early-a",
    "early-b",
    "boundary-a",
    "boundary-b",
  ]);
  assert.deepEqual(comparison.results, [
    {
      id: "shared",
      shorterSources: ["early-a", "early-b"],
      longerSources: ["early-a", "early-b", "boundary-a", "boundary-b"],
      firstDeadlineWithAnyCopyMs: 5,
      missingSources: [
        {
          source: "boundary-a",
          reason: "timeout",
          message: "Source search timed out.",
        },
        {
          source: "boundary-b",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
      lostAtShorter: false,
      lostRedundancy: true,
    },
  ]);
});

test("keeps indefinitely pending sources, unique late results, failures, and empty pages distinct", async () => {
  const report = await compareDeadlineResultRedundancy(
    [
      {
        source: "fast",
        afterMs: 2,
        answer: { ok: true, results: [{ id: "shared" }] },
      },
      { source: "empty", afterMs: 1, answer: { ok: true, results: [] } },
      { source: "thrown", afterMs: 0, error: new Error("private failure") },
      {
        source: "offline",
        afterMs: 1,
        answer: { ok: false, kind: "offline", message: "private detail" },
      },
      {
        source: "slow-copy",
        afterMs: 8,
        answer: { ok: true, results: [{ id: "shared" }] },
      },
      {
        source: "unique-late",
        afterMs: 20,
        answer: { ok: true, results: [{ id: "late-only" }] },
      },
      { source: "stuck", afterMs: "pending" },
    ],
    [5, 10, 30],
  );

  assert.equal(report.baselineDeadlineMs, 30);
  assert.equal(report.comparisons.length, 2);

  const [atFive, atTen] = report.comparisons;
  assert.equal(atFive.shorterDeadlineMs, 5);
  assert.equal(atFive.sameDistinctIds, false);
  assert.deepEqual(atFive.lostIds, ["late-only"]);
  assert.deepEqual(atFive.emptySourcesAtShorter, ["empty"]);
  assert.deepEqual(atFive.emptySourcesAtLonger, ["empty"]);
  assert.deepEqual(atFive.skippedAtShorter, [
    { source: "thrown", reason: "error", message: "Source search failed." },
    { source: "offline", reason: "offline", message: "Source is offline." },
    {
      source: "slow-copy",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "unique-late",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "stuck",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(atFive.skippedAtLonger, [
    { source: "thrown", reason: "error", message: "Source search failed." },
    { source: "offline", reason: "offline", message: "Source is offline." },
    {
      source: "stuck",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(atFive.lostRedundancyIds, ["shared"]);
  assert.deepEqual(atFive.results, [
    {
      id: "late-only",
      shorterSources: [],
      longerSources: ["unique-late"],
      firstDeadlineWithAnyCopyMs: 30,
      missingSources: [
        {
          source: "unique-late",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
      lostAtShorter: true,
      lostRedundancy: false,
    },
    {
      id: "shared",
      shorterSources: ["fast"],
      longerSources: ["fast", "slow-copy"],
      firstDeadlineWithAnyCopyMs: 5,
      missingSources: [
        {
          source: "slow-copy",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
      lostAtShorter: false,
      lostRedundancy: true,
    },
  ]);

  assert.equal(atTen.shorterDeadlineMs, 10);
  assert.equal(atTen.sameDistinctIds, false);
  assert.deepEqual(atTen.lostIds, ["late-only"]);
  assert.deepEqual(atTen.lostRedundancyIds, []);
  assert.deepEqual(atTen.results[0], {
    id: "late-only",
    shorterSources: [],
    longerSources: ["unique-late"],
    firstDeadlineWithAnyCopyMs: 30,
    missingSources: [
      {
        source: "unique-late",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
    lostAtShorter: true,
    lostRedundancy: false,
  });
});

test("returns empty comparisons for a single deduplicated deadline and rejects invalid input", async () => {
  const report = await compareDeadlineResultRedundancy(
    [
      {
        source: "only",
        afterMs: 0,
        answer: { ok: true, results: [{ id: "one" }] },
      },
    ],
    [5, 5],
  );
  assert.deepEqual(report, { baselineDeadlineMs: 5, comparisons: [] });

  await assert.rejects(compareDeadlineResultRedundancy([], []), RangeError);
  await assert.rejects(
    compareDeadlineResultRedundancy([{ source: "bad", afterMs: 1 }], [2]),
    TypeError,
  );
});
