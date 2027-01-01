import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { compareParallelRetryAt } from "../packages/core/src/parallel-backoff-coverage.ts";
import { summarizeParallelRetryFailureRuns } from "../packages/core/src/parallel-retry-failure-runs.ts";

function failure(kind, retryAt) {
  return {
    ok: false,
    kind,
    message: "Synthetic failure",
    ...(retryAt === undefined ? {} : { retryAt }),
  };
}

test("a shared retry deadline keeps each source's skip reason and failure history distinct", async () => {
  const calls = { west: 0, east: 0, local: 0 };
  function source(name, answer) {
    return {
      source: name,
      async search() {
        calls[name]++;
        return answer;
      },
    };
  }

  const attempts = [];
  for (const [west, east] of [
    [failure("limit-reached", 4000), failure("limit-reached", 6000)],
    [failure("offline", 4000), failure("limit-reached", 4000)],
    [failure("offline", 5000), failure("limit-reached", 3000)],
    [failure("offline", 5000), failure("limit-reached")],
    [{ ok: true, results: [] }, failure("limit-reached")],
  ]) {
    const position = attempts.length + 1;
    const result = await searchAllSources(
      [
        source("west", west),
        source("east", east),
        source("local", { ok: true, results: [`guide-${position}`] }),
      ],
      { text: "guide" },
      { timeLimitMs: 50, startTimer: () => () => {} },
    );
    assert.deepEqual(
      result.found.find(({ source }) => source === "local"),
      {
        source: "local",
        results: [`guide-${position}`],
        more: false,
      },
    );
    attempts.push(result);
  }

  const snapshot = structuredClone(attempts);
  const [initial, together, apart, missingHint, recovered] = attempts;

  // West changes only its reason. East changes only its deadline.
  const merged = compareParallelRetryAt(initial, together, 1000);
  assert.deepEqual(merged.movedEarlier, [
    { source: "east", previousRetryAt: 6000, retryAt: 4000 },
  ]);
  assert.deepEqual(merged.unchanged, [
    {
      source: "west",
      retryAt: 4000,
      previousStatus: "waiting",
      status: "waiting",
      waitMs: 3000,
    },
  ]);
  assert.deepEqual(merged.futureDeadlines, [
    { retryAt: 4000, sources: ["east", "west"], elapsedWaitCount: 2 },
  ]);
  assert.deepEqual(
    merged.current.waiting.map(({ source, reason, message, retryAt }) => ({
      source,
      reason,
      message,
      retryAt,
    })),
    [
      {
        source: "west",
        reason: "offline",
        message: "Source is offline.",
        retryAt: 4000,
      },
      {
        source: "east",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 4000,
      },
    ],
  );

  const split = compareParallelRetryAt(together, apart, 2000);
  assert.deepEqual(split.movedEarlier, [
    { source: "east", previousRetryAt: 4000, retryAt: 3000 },
  ]);
  assert.deepEqual(split.movedLater, [
    { source: "west", previousRetryAt: 4000, retryAt: 5000 },
  ]);
  assert.deepEqual(split.futureDeadlines, [
    { retryAt: 3000, sources: ["east"], elapsedWaitCount: 1 },
    { retryAt: 5000, sources: ["west"], elapsedWaitCount: 2 },
  ]);

  // Advance only the observation time, without another search.
  const atDeadline = compareParallelRetryAt(together, apart, 3000);
  assert.deepEqual(atDeadline.futureDeadlines, [
    { retryAt: 5000, sources: ["west"], elapsedWaitCount: 2 },
  ]);
  assert.equal(atDeadline.current.nextRetryAt, 5000);
  assert.deepEqual(
    atDeadline.current.elapsed.map(({ source, overdueMs }) => [
      source,
      overdueMs,
    ]),
    [["east", 0]],
  );

  const lost = compareParallelRetryAt(apart, missingHint, 3500);
  assert.deepEqual(lost.lostRetryTime, [
    { source: "east", previousRetryAt: 3000, reason: "limit-reached" },
  ]);
  assert.deepEqual(lost.current.noRetryTime, [
    {
      source: "east",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "no-retry-time",
      delayKnown: false,
      deadlineElapsed: false,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(lost.futureDeadlines, [
    { retryAt: 5000, sources: ["west"], elapsedWaitCount: 1 },
  ]);
  assert.deepEqual(lost.succeeded, []);

  const recovery = compareParallelRetryAt(missingHint, recovered, 5000);
  assert.deepEqual(recovery.succeeded, ["west"]);
  assert.deepEqual(recovery.futureDeadlines, []);
  assert.equal(recovery.current.nextRetryAt, null);
  assert.deepEqual(recovery.current.elapsed, []);
  assert.deepEqual(recovery.current.noRetryTime, lost.current.noRetryTime);
  assert.deepEqual(recovered.found, [
    { source: "west", results: [], more: false },
    { source: "local", results: ["guide-5"], more: false },
  ]);

  assert.deepEqual(summarizeParallelRetryFailureRuns(attempts), [
    {
      source: "west",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 4,
          endedBySuccess: true,
          reasonRuns: [
            { reason: "limit-reached", firstAttempt: 1, lastAttempt: 1 },
            { reason: "offline", firstAttempt: 2, lastAttempt: 4 },
          ],
        },
      ],
    },
    {
      source: "east",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 5,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "limit-reached", firstAttempt: 1, lastAttempt: 5 },
          ],
        },
      ],
    },
  ]);

  for (const { current } of [merged, split, atDeadline, lost, recovery]) {
    assert.equal(current.grantsPermission, false);
    assert.equal(current.schedulesTimers, false);
    assert.equal(current.sendsRequests, false);
  }
  assert.deepEqual(calls, { west: 5, east: 5, local: 5 });
  assert.deepEqual(attempts, snapshot);
});
