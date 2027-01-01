import assert from "node:assert/strict";
import test from "node:test";
import { compareSearchDeadlineContinuationYield } from "../packages/core/src/deadline-continuation-yield.ts";

test("measures continuation recovery, duplicate copies, completed and empty pages, and skipped peers", async () => {
  const previous = {
    progress: [
      { source: "alpha", page: 1, results: [{ id: "old" }], more: true },
      { source: "beta", page: 2, results: [{ id: "beta-old" }], more: true },
      { source: "done", page: 4, results: [{ id: "done-old" }], more: false },
      { source: "empty", page: 1, results: [], more: true },
      { source: "peer", page: 1, results: [], more: true },
    ],
    skipped: [{ source: "prior-fail", reason: "offline", message: "Offline" }],
  };
  const result = await compareSearchDeadlineContinuationYield(
    previous,
    [
      {
        source: "alpha",
        page: 2,
        afterMs: 4,
        answer: {
          ok: true,
          results: [{ id: "old" }, { id: "new" }],
          more: false,
        },
      },
      {
        source: "beta",
        page: 3,
        afterMs: 9,
        answer: { ok: true, results: [{ id: "beta-new" }], more: false },
      },
      {
        source: "empty",
        page: 2,
        afterMs: 2,
        answer: { ok: true, results: [], more: false },
      },
      { source: "peer", page: 2, afterMs: "pending" },
    ],
    [3, 12],
  );

  assert.equal(result.baselineDeadlineMs, 12);
  assert.deepEqual(result.runs[0].gainedIds, []);
  assert.deepEqual(result.runs[0].lostIds, ["beta-new", "new"]);
  assert.deepEqual(result.runs[0].lateCopies, []);
  assert.deepEqual(result.runs[0].completedSources, ["done", "empty"]);
  assert.deepEqual(
    result.runs[0].skipped.map(({ source, reason }) => [source, reason]),
    [
      ["prior-fail", "offline"],
      ["alpha", "timeout"],
      ["beta", "timeout"],
      ["peer", "timeout"],
    ],
  );
  assert.deepEqual(result.runs[1].gainedIds, ["beta-new", "new"]);
  assert.deepEqual(result.runs[1].lateCopies, [
    { id: "old", sources: ["alpha"] },
  ]);
  assert.deepEqual(result.runs[1].completedSources, [
    "alpha",
    "beta",
    "done",
    "empty",
  ]);
  assert.deepEqual(
    result.runs[1].skipped.map(({ source, reason }) => [source, reason]),
    [
      ["prior-fail", "offline"],
      ["peer", "timeout"],
    ],
  );
});

test("rejects malformed page schedules", async () => {
  const previous = {
    progress: [{ source: "x", page: 1, results: [], more: true }],
    skipped: [],
  };
  await assert.rejects(
    compareSearchDeadlineContinuationYield(previous, [], [1]),
    RangeError,
  );
  await assert.rejects(
    compareSearchDeadlineContinuationYield(
      previous,
      [{ source: "x", page: 1, afterMs: 1, answer: { ok: true, results: [] } }],
      [1],
    ),
    RangeError,
  );
});
