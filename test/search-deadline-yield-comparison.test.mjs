import assert from "node:assert/strict";
import test from "node:test";
import { compareSearchDeadlineYield } from "../packages/core/src/search-deadline-yield-comparison.ts";

test("compares identical scheduled searches across deadlines and separates late copies", async () => {
  const comparison = await compareSearchDeadlineYield(
    [
      {
        source: "fast",
        afterMs: 2,
        answer: { ok: true, results: [{ id: "shared" }, { id: "fast-only" }] },
      },
      { source: "empty", afterMs: 1, answer: { ok: true, results: [] } },
      { source: "broken", afterMs: 0, error: new Error("private failure") },
      {
        source: "slow",
        afterMs: 8,
        answer: { ok: true, results: [{ id: "shared" }, { id: "slow-only" }] },
      },
      {
        source: "late",
        afterMs: 20,
        answer: { ok: true, results: [{ id: "late-only" }] },
      },
      { source: "stuck", afterMs: "pending" },
    ],
    [5, 10, 30],
  );

  assert.equal(comparison.baselineDeadlineMs, 30);
  assert.deepEqual(comparison.runs, [
    {
      deadlineMs: 5,
      completedSources: ["fast", "empty"],
      skipped: [
        { source: "broken", reason: "error", message: "Source search failed." },
        {
          source: "slow",
          reason: "timeout",
          message: "Source search timed out.",
        },
        {
          source: "late",
          reason: "timeout",
          message: "Source search timed out.",
        },
        {
          source: "stuck",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
      gainedIds: [],
      lostIds: ["late-only", "slow-only"],
      lateCopies: [{ id: "shared", sources: ["slow"] }],
    },
    {
      deadlineMs: 10,
      completedSources: ["fast", "empty", "slow"],
      skipped: [
        { source: "broken", reason: "error", message: "Source search failed." },
        {
          source: "late",
          reason: "timeout",
          message: "Source search timed out.",
        },
        {
          source: "stuck",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
      gainedIds: [],
      lostIds: ["late-only"],
      lateCopies: [],
    },
    {
      deadlineMs: 30,
      completedSources: ["fast", "empty", "slow", "late"],
      skipped: [
        { source: "broken", reason: "error", message: "Source search failed." },
        {
          source: "stuck",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
      gainedIds: [],
      lostIds: [],
      lateCopies: [],
    },
  ]);
});

test("uses the same schedule for each run, deduplicates deadlines, and rejects invalid input", async () => {
  const result = await compareSearchDeadlineYield(
    [
      {
        source: "only",
        afterMs: 0,
        answer: { ok: true, results: [{ id: "one" }] },
      },
    ],
    [2, 1, 2],
  );
  assert.deepEqual(
    result.runs.map(({ deadlineMs }) => deadlineMs),
    [1, 2],
  );
  assert.equal(result.runs[0].completedSources[0], "only");

  await assert.rejects(compareSearchDeadlineYield([], []), RangeError);
  await assert.rejects(
    compareSearchDeadlineYield([{ source: "bad", afterMs: 1 }], [2]),
    TypeError,
  );
});
