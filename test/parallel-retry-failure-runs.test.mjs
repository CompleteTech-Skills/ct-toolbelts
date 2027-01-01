import assert from "node:assert/strict";
import test from "node:test";
import { summarizeParallelRetryFailureRuns } from "../packages/core/src/parallel-retry-failure-runs.ts";

const skipped = (source, reason) => ({ source, reason, message: reason });
const found = (source, results = []) => ({ source, results, more: false });
const report = (foundEntries = [], skippedEntries = []) => ({
  found: foundEntries,
  skipped: skippedEntries,
});

test("separates continuous skipped stretches from changing reason runs", () => {
  const summary = summarizeParallelRetryFailureRuns([
    report([], [skipped("source", "timeout")]),
    report([], [skipped("source", "offline")]),
    report([], [skipped("source", "limit-reached")]),
  ]);

  assert.deepEqual(summary, [
    {
      source: "source",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 3,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "timeout", firstAttempt: 1, lastAttempt: 1 },
            { reason: "offline", firstAttempt: 2, lastAttempt: 2 },
            { reason: "limit-reached", firstAttempt: 3, lastAttempt: 3 },
          ],
        },
      ],
    },
  ]);
});

test("a successful empty answer ends a skipped stretch", () => {
  assert.deepEqual(
    summarizeParallelRetryFailureRuns([
      report([], [skipped("source", "offline")]),
      report([found("source")]),
    ]),
    [
      {
        source: "source",
        stretches: [
          {
            firstAttempt: 1,
            lastAttempt: 1,
            endedBySuccess: true,
            reasonRuns: [
              { reason: "offline", firstAttempt: 1, lastAttempt: 1 },
            ],
          },
        ],
      },
    ],
  );
});

test("interleaved healthy peers do not split another source's stretch", () => {
  assert.deepEqual(
    summarizeParallelRetryFailureRuns([
      report([found("healthy")], [skipped("source", "timeout")]),
      report(
        [found("healthy", [{ id: "item" }])],
        [skipped("source", "offline")],
      ),
    ]),
    [
      {
        source: "source",
        stretches: [
          {
            firstAttempt: 1,
            lastAttempt: 2,
            endedBySuccess: false,
            reasonRuns: [
              { reason: "timeout", firstAttempt: 1, lastAttempt: 1 },
              { reason: "offline", firstAttempt: 2, lastAttempt: 2 },
            ],
          },
        ],
      },
    ],
  );
});

test("an omitted source is a gap and starts a later stretch", () => {
  assert.deepEqual(
    summarizeParallelRetryFailureRuns([
      report([], [skipped("source", "timeout")]),
      report(),
      report([], [skipped("source", "offline")]),
    ]),
    [
      {
        source: "source",
        stretches: [
          {
            firstAttempt: 1,
            lastAttempt: 1,
            endedBySuccess: false,
            reasonRuns: [
              { reason: "timeout", firstAttempt: 1, lastAttempt: 1 },
            ],
          },
          {
            firstAttempt: 3,
            lastAttempt: 3,
            endedBySuccess: false,
            reasonRuns: [
              { reason: "offline", firstAttempt: 3, lastAttempt: 3 },
            ],
          },
        ],
      },
    ],
  );
});
