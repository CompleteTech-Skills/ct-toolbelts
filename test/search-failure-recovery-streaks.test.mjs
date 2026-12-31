import test from "node:test";
import assert from "node:assert/strict";
import { summarizeSearchFailureRecoveryStreaks } from "../packages/core/src/search-failure-recovery-streaks.ts";

const answer = (source, results = []) => ({ source, results, more: false });
const failure = (source, reason) => ({
  source,
  reason,
  message: `${reason} message`,
});
const attempt = (found = [], skipped = []) => ({ found, skipped });

test("summarizes mixed failures and preserves first appearance order", () => {
  const result = summarizeSearchFailureRecoveryStreaks([
    [
      attempt([answer("alpha", [{ id: 1 }])], [failure("beta", "timeout")]),
      attempt([answer("beta")], [failure("alpha", "offline")]),
      attempt([], [failure("alpha", "timeout"), failure("beta", "error")]),
    ],
  ]);

  assert.deepEqual(result, [
    {
      sources: [
        {
          source: "alpha",
          latestOutcome: {
            kind: "failed",
            failure: failure("alpha", "timeout"),
          },
          consecutiveFailures: 2,
          failureReasons: ["offline", "timeout"],
        },
        {
          source: "beta",
          latestOutcome: {
            kind: "failed",
            failure: failure("beta", "error"),
          },
          consecutiveFailures: 1,
          failureReasons: ["error"],
        },
      ],
    },
  ]);
});

test("a quota skip followed by an empty answer recovers and resets the streak", () => {
  const result = summarizeSearchFailureRecoveryStreaks([
    [
      attempt([], [failure("quota", "limit-reached")]),
      attempt([answer("quota")]),
      attempt([], [failure("quota", "timeout")]),
    ],
  ]);

  assert.deepEqual(result[0].sources[0], {
    source: "quota",
    latestOutcome: {
      kind: "failed",
      failure: failure("quota", "timeout"),
    },
    consecutiveFailures: 1,
    failureReasons: ["timeout"],
  });
});

test("reordered sources and missing participation do not alter per-source history", () => {
  const result = summarizeSearchFailureRecoveryStreaks([
    [
      attempt([], [failure("first", "offline"), failure("second", "timeout")]),
      attempt([answer("second")]),
      attempt([], [failure("first", "error")]),
    ],
    [
      attempt([], [failure("second", "limit-reached")]),
      attempt([answer("first")]),
    ],
  ]);

  assert.deepEqual(result, [
    {
      sources: [
        {
          source: "first",
          latestOutcome: { kind: "failed", failure: failure("first", "error") },
          consecutiveFailures: 2,
          failureReasons: ["offline", "error"],
        },
        {
          source: "second",
          latestOutcome: { kind: "answered", resultCount: 0, more: false },
          consecutiveFailures: 0,
          failureReasons: [],
        },
      ],
    },
    {
      sources: [
        {
          source: "second",
          latestOutcome: {
            kind: "failed",
            failure: failure("second", "limit-reached"),
          },
          consecutiveFailures: 1,
          failureReasons: ["limit-reached"],
        },
        {
          source: "first",
          latestOutcome: { kind: "answered", resultCount: 0, more: false },
          consecutiveFailures: 0,
          failureReasons: [],
        },
      ],
    },
  ]);
});
