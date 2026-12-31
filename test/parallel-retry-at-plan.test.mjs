import test from "node:test";
import assert from "node:assert/strict";
import { planParallelRetryAt } from "../packages/core/src/parallel-retry-at-plan.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

test("orders staggered future retryAt deadlines and excludes successful and empty sources", () => {
  const result = {
    found: [
      { source: "items-ok", results: [{ id: "a" }], more: false },
      { source: "empty-ok", results: [], more: false },
    ],
    skipped: [
      {
        source: "later",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 5000,
      },
      {
        source: "earliest",
        reason: "offline",
        message: "Source is offline.",
        retryAt: 2000,
      },
      {
        source: "middle",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 3500,
      },
    ],
  };

  const plan = planParallelRetryAt(result, 1000);

  assert.deepEqual(plan, {
    nowMs: 1000,
    waiting: [
      {
        source: "earliest",
        reason: "offline",
        message: "Source is offline.",
        retryAt: 2000,
        status: "waiting",
        waitMs: 1000,
        delayKnown: true,
        deadlineElapsed: false,
        permissionToSend: false,
      },
      {
        source: "middle",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 3500,
        status: "waiting",
        waitMs: 2500,
        delayKnown: true,
        deadlineElapsed: false,
        permissionToSend: false,
      },
      {
        source: "later",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 5000,
        status: "waiting",
        waitMs: 4000,
        delayKnown: true,
        deadlineElapsed: false,
        permissionToSend: false,
      },
    ],
    elapsed: [],
    noRetryTime: [],
    nextRetryAt: 2000,
    grantsPermission: false,
    schedulesTimers: false,
    sendsRequests: false,
  });
});

test("places a shared retryAt === nowMs boundary in elapsed with zero overdueMs", () => {
  const result = {
    found: [{ source: "empty-ok", results: [], more: false }],
    skipped: [
      {
        source: "past",
        reason: "offline",
        message: "Source is offline.",
        retryAt: 999,
      },
      {
        source: "exact",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 1000,
      },
      {
        source: "future",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 1001,
      },
    ],
  };

  const plan = planParallelRetryAt(result, 1000);

  assert.deepEqual(plan.elapsed, [
    {
      source: "past",
      reason: "offline",
      message: "Source is offline.",
      retryAt: 999,
      status: "elapsed",
      overdueMs: 1,
      delayKnown: true,
      deadlineElapsed: true,
      permissionToSend: false,
    },
    {
      source: "exact",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1000,
      status: "elapsed",
      overdueMs: 0,
      delayKnown: true,
      deadlineElapsed: true,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(plan.waiting, [
    {
      source: "future",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1001,
      status: "waiting",
      waitMs: 1,
      delayKnown: true,
      deadlineElapsed: false,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(plan.noRetryTime, []);
  assert.equal(plan.nextRetryAt, 1001);
});

test("distinguishes unknown delay from permission to send another request and preserves skip reasons", () => {
  const result = {
    found: [],
    skipped: [
      {
        source: "timed-out",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "auth",
        reason: "sign-in-needed",
        message: "Source requires sign-in.",
      },
      {
        source: "broken",
        reason: "error",
        message: "Source search failed.",
      },
    ],
  };

  const plan = planParallelRetryAt(result, 2000);

  assert.deepEqual(plan.waiting, []);
  assert.deepEqual(plan.elapsed, []);
  assert.equal(plan.nextRetryAt, null);
  assert.equal(plan.grantsPermission, false);
  assert.equal(plan.schedulesTimers, false);
  assert.equal(plan.sendsRequests, false);
  assert.deepEqual(plan.noRetryTime, [
    {
      source: "timed-out",
      reason: "timeout",
      message: "Source search timed out.",
      status: "no-retry-time",
      delayKnown: false,
      deadlineElapsed: false,
      permissionToSend: false,
    },
    {
      source: "auth",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
      status: "no-retry-time",
      delayKnown: false,
      deadlineElapsed: false,
      permissionToSend: false,
    },
    {
      source: "broken",
      reason: "error",
      message: "Source search failed.",
      status: "no-retry-time",
      delayKnown: false,
      deadlineElapsed: false,
      permissionToSend: false,
    },
  ]);
});

test("handles a clock correction moving backwards and forwards without mutating original results", () => {
  const result = Object.freeze({
    found: Object.freeze([
      Object.freeze({ source: "ok", results: Object.freeze([]), more: false }),
    ]),
    skipped: Object.freeze([
      Object.freeze({
        source: "alpha",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 5000,
      }),
      Object.freeze({
        source: "beta",
        reason: "offline",
        message: "Source is offline.",
        retryAt: 4000,
      }),
    ]),
  });

  const beforeCorrection = planParallelRetryAt(result, 4500);
  const correctedEarlier = planParallelRetryAt(result, 3500);
  const movedForward = planParallelRetryAt(result, 6000);

  assert.deepEqual(
    beforeCorrection.elapsed.map((entry) => [entry.source, entry.overdueMs]),
    [["beta", 500]],
  );
  assert.deepEqual(
    beforeCorrection.waiting.map((entry) => [entry.source, entry.waitMs]),
    [["alpha", 500]],
  );

  assert.deepEqual(correctedEarlier.elapsed, []);
  assert.deepEqual(
    correctedEarlier.waiting.map((entry) => [entry.source, entry.waitMs]),
    [
      ["beta", 500],
      ["alpha", 1500],
    ],
  );
  assert.equal(correctedEarlier.nextRetryAt, 4000);

  assert.deepEqual(movedForward.waiting, []);
  assert.deepEqual(
    movedForward.elapsed.map((entry) => [entry.source, entry.overdueMs]),
    [
      ["alpha", 1000],
      ["beta", 2000],
    ],
  );
  assert.equal(movedForward.nextRetryAt, null);
});

test("re-evaluates a second search where one source succeeds and another gives a later retryAt", async () => {
  let firstCalls = 0;
  let secondCalls = 0;
  const firstSearch = await searchAllSources(
    [
      {
        source: "alpha",
        search: async () => {
          firstCalls += 1;
          return {
            ok: false,
            kind: "limit-reached",
            message: "retry alpha",
            retryAt: 1500,
          };
        },
      },
      {
        source: "beta",
        search: async () => {
          firstCalls += 1;
          return {
            ok: false,
            kind: "offline",
            message: "retry beta",
            retryAt: 2000,
          };
        },
      },
      {
        source: "gamma",
        search: async () => {
          firstCalls += 1;
          return { ok: true, results: [] };
        },
      },
    ],
    "query",
    { timeLimitMs: 1000 },
  );

  const firstSnapshot = structuredClone(firstSearch);
  const firstPlan = planParallelRetryAt(firstSearch, 1600);

  assert.deepEqual(
    firstPlan.elapsed.map((entry) => entry.source),
    ["alpha"],
  );
  assert.deepEqual(
    firstPlan.waiting.map((entry) => [entry.source, entry.retryAt]),
    [["beta", 2000]],
  );
  assert.deepEqual(firstPlan.noRetryTime, []);

  const secondSearch = await searchAllSources(
    [
      {
        source: "alpha",
        search: async () => {
          secondCalls += 1;
          return { ok: true, results: [] };
        },
      },
      {
        source: "beta",
        search: async () => {
          secondCalls += 1;
          return {
            ok: false,
            kind: "limit-reached",
            message: "retry beta later",
            retryAt: 4000,
          };
        },
      },
    ],
    "query",
    { timeLimitMs: 1000 },
  );

  const secondSnapshot = structuredClone(secondSearch);
  const secondPlan = planParallelRetryAt(secondSearch, 2100);

  assert.equal(firstCalls, 3);
  assert.equal(secondCalls, 2);
  assert.deepEqual(secondPlan.elapsed, []);
  assert.deepEqual(secondPlan.noRetryTime, []);
  assert.deepEqual(secondPlan.waiting, [
    {
      source: "beta",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 4000,
      status: "waiting",
      waitMs: 1900,
      delayKnown: true,
      deadlineElapsed: false,
      permissionToSend: false,
    },
  ]);
  assert.equal(secondPlan.nextRetryAt, 4000);
  assert.deepEqual(firstSearch, firstSnapshot);
  assert.deepEqual(secondSearch, secondSnapshot);
  assert.deepEqual(
    firstPlan.waiting.map((entry) => [entry.source, entry.retryAt]),
    [["beta", 2000]],
  );
});

test("returns frozen empty preview when every source succeeds and rejects invalid inputs", () => {
  const plan = planParallelRetryAt(
    {
      found: [
        { source: "one", results: ["x"], more: false },
        { source: "two", results: [], more: false },
      ],
      skipped: [],
    },
    100,
  );
  assert.deepEqual(plan, {
    nowMs: 100,
    waiting: [],
    elapsed: [],
    noRetryTime: [],
    nextRetryAt: null,
    grantsPermission: false,
    schedulesTimers: false,
    sendsRequests: false,
  });
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.waiting), true);
  assert.equal(Object.isFrozen(plan.elapsed), true);
  assert.equal(Object.isFrozen(plan.noRetryTime), true);

  for (const nowMs of [NaN, Infinity, -Infinity]) {
    assert.throws(
      () => planParallelRetryAt({ found: [], skipped: [] }, nowMs),
      RangeError,
    );
  }
  assert.throws(() => planParallelRetryAt(null, 0), TypeError);
  assert.throws(
    () =>
      planParallelRetryAt(
        {
          found: [],
          skipped: [
            {
              source: "bad",
              reason: "limit-reached",
              message: "Source rate limit reached.",
              retryAt: NaN,
            },
          ],
        },
        0,
      ),
    RangeError,
  );
});
