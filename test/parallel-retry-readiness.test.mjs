import test from "node:test";
import assert from "node:assert/strict";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { evaluateParallelRetryReadiness } from "../packages/core/src/parallel-retry-readiness.ts";

function makeFakeTimer() {
  const scheduled = [];
  const startTimer = (callback, ms) => {
    const entry = { callback, ms, cleared: false };
    scheduled.push(entry);
    return () => {
      entry.cleared = true;
    };
  };
  return { scheduled, startTimer };
}

test("returns empty readiness view with null nextRetryAt when no sources were skipped", () => {
  const now = 1_767_120_000_000;
  const view = evaluateParallelRetryReadiness([], now);

  assert.equal(view.now, now);
  assert.deepEqual(view.entries, []);
  assert.deepEqual(view.ready, []);
  assert.deepEqual(view.waiting, []);
  assert.deepEqual(view.unspecified, []);
  assert.equal(view.nextRetryAt, null);
  assert.equal(Object.isFrozen(view), true);
  assert.equal(Object.isFrozen(view.entries), true);
  assert.equal(Object.isFrozen(view.ready), true);
  assert.equal(Object.isFrozen(view.waiting), true);
  assert.equal(Object.isFrozen(view.unspecified), true);
});

test("handles partial success among four synthetic sources without inventing delays", async () => {
  const now = 1_767_120_000_000;
  const limitedRetryAt = now + 30_000;
  const timer = makeFakeTimer();

  const resultPromise = searchAllSources(
    [
      {
        source: "source-ok",
        search: async () => ({
          ok: true,
          results: [{ id: "item-1" }],
          more: false,
        }),
      },
      {
        source: "source-limited",
        search: async () => ({
          ok: false,
          kind: "limit-reached",
          message: "rate limited",
          retryAt: limitedRetryAt,
        }),
      },
      {
        source: "source-offline",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "offline",
        }),
      },
      {
        source: "source-timeout",
        search: () => new Promise(() => {}),
      },
    ],
    { query: "synthetic" },
    { timeLimitMs: 1_000, startTimer: timer.startTimer },
  );

  await Promise.resolve();
  await Promise.resolve();
  timer.scheduled[0].callback();
  const snapshot = await resultPromise;

  assert.equal(snapshot.found.length, 1);
  assert.equal(snapshot.found[0].source, "source-ok");

  const view = evaluateParallelRetryReadiness(snapshot.skipped, now);
  assert.equal(view.now, now);
  assert.equal(view.nextRetryAt, limitedRetryAt);
  assert.deepEqual(
    view.entries.map((entry) => entry.source),
    ["source-limited", "source-offline", "source-timeout"],
  );
  assert.equal(
    view.entries.some((entry) => entry.source === "source-ok"),
    false,
  );
  assert.deepEqual(view.ready, []);
  assert.deepEqual(view.waiting, [
    {
      source: "source-limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "waiting",
      retryAt: limitedRetryAt,
      remainingMs: 30_000,
    },
  ]);
  assert.deepEqual(view.unspecified, [
    {
      source: "source-offline",
      reason: "offline",
      message: "Source is offline.",
      status: "unspecified",
    },
    {
      source: "source-timeout",
      reason: "timeout",
      message: "Source search timed out.",
      status: "unspecified",
    },
  ]);

  for (const entry of view.unspecified) {
    assert.equal(Object.hasOwn(entry, "retryAt"), false);
    assert.equal(Object.hasOwn(entry, "remainingMs"), false);
  }
});

test("distinguishes one millisecond before, exactly at, and after the retry cutoff", () => {
  const retryAt = 1_767_120_010_000;
  const skipped = [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
    },
  ];

  const before = evaluateParallelRetryReadiness(skipped, retryAt - 1);
  assert.equal(before.nextRetryAt, retryAt);
  assert.equal(before.ready.length, 0);
  assert.deepEqual(before.waiting, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "waiting",
      retryAt,
      remainingMs: 1,
    },
  ]);

  const exact = evaluateParallelRetryReadiness(skipped, retryAt);
  assert.equal(exact.nextRetryAt, null);
  assert.equal(exact.waiting.length, 0);
  assert.deepEqual(exact.ready, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "ready",
      retryAt,
      remainingMs: 0,
    },
  ]);

  const after = evaluateParallelRetryReadiness(skipped, retryAt + 1);
  assert.equal(after.nextRetryAt, null);
  assert.equal(after.waiting.length, 0);
  assert.deepEqual(after.ready, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "ready",
      retryAt,
      remainingMs: 0,
    },
  ]);
});

test("breaks ties deterministically across waiting and ready sources regardless of input order", () => {
  const now = 1_767_120_000_000;
  const elapsedTie = now - 5_000;
  const futureTie = now + 15_000;
  const later = now + 40_000;

  const firstOrder = [
    {
      source: "zeta-wait",
      reason: "limit-reached",
      message: "limit z",
      retryAt: futureTie,
    },
    {
      source: "beta-ready",
      reason: "limit-reached",
      message: "limit b",
      retryAt: elapsedTie,
    },
    {
      source: "alpha-wait",
      reason: "limit-reached",
      message: "limit a",
      retryAt: futureTie,
    },
    {
      source: "gamma-later",
      reason: "limit-reached",
      message: "limit g",
      retryAt: later,
    },
    {
      source: "alpha-ready",
      reason: "limit-reached",
      message: "limit ar",
      retryAt: elapsedTie,
    },
  ];

  const reversedOrder = [...firstOrder].reverse();
  const viewA = evaluateParallelRetryReadiness(firstOrder, now);
  const viewB = evaluateParallelRetryReadiness(reversedOrder, now);

  assert.deepEqual(viewA, viewB);
  assert.equal(viewA.nextRetryAt, futureTie);
  assert.deepEqual(
    viewA.ready.map((entry) => entry.source),
    ["alpha-ready", "beta-ready"],
  );
  assert.deepEqual(
    viewA.waiting.map((entry) => entry.source),
    ["alpha-wait", "zeta-wait", "gamma-later"],
  );
  assert.deepEqual(
    viewA.entries.map((entry) => entry.source),
    ["alpha-ready", "alpha-wait", "beta-ready", "gamma-later", "zeta-wait"],
  );
});

test("recomputes readiness cleanly when the clock moves forward and backward", () => {
  const base = 1_767_120_000_000;
  const t1 = base + 10_000;
  const t2 = base + 25_000;
  const skipped = [
    {
      source: "site-a",
      reason: "limit-reached",
      message: "limit a",
      retryAt: t1,
    },
    {
      source: "site-b",
      reason: "limit-reached",
      message: "limit b",
      retryAt: t2,
    },
    {
      source: "site-c",
      reason: "offline",
      message: "offline c",
    },
  ];

  const initial = evaluateParallelRetryReadiness(skipped, base);
  assert.equal(initial.nextRetryAt, t1);
  assert.deepEqual(
    initial.waiting.map((entry) => [entry.source, entry.remainingMs]),
    [
      ["site-a", 10_000],
      ["site-b", 25_000],
    ],
  );

  // Clock advances past t1 but before t2.
  const mid = evaluateParallelRetryReadiness(skipped, t1 + 5_000);
  assert.equal(mid.nextRetryAt, t2);
  assert.deepEqual(
    mid.ready.map((entry) => entry.source),
    ["site-a"],
  );
  assert.deepEqual(
    mid.waiting.map((entry) => [entry.source, entry.remainingMs]),
    [["site-b", 10_000]],
  );

  // Clock moves backward before t1 again.
  const steppedBack = evaluateParallelRetryReadiness(skipped, base - 5_000);
  assert.equal(steppedBack.nextRetryAt, t1);
  assert.deepEqual(steppedBack.ready, []);
  assert.deepEqual(
    steppedBack.waiting.map((entry) => [entry.source, entry.remainingMs]),
    [
      ["site-a", 15_000],
      ["site-b", 30_000],
    ],
  );
});

test("replaces view from each new snapshot so recovered sources disappear and later limits replace earlier ones", () => {
  const now = 1_767_120_000_000;
  const firstLimit = now + 20_000;
  const laterLimit = now + 90_000;

  const snapshot1Skipped = [
    {
      source: "site-recovered",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: now + 5_000,
    },
    {
      source: "site-limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: firstLimit,
    },
    {
      source: "site-timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ];

  const view1 = evaluateParallelRetryReadiness(snapshot1Skipped, now);
  assert.equal(view1.nextRetryAt, now + 5_000);
  assert.deepEqual(
    view1.entries.map((entry) => entry.source),
    ["site-limited", "site-recovered", "site-timeout"],
  );

  // Snapshot 2: site-recovered is now absent (recovered), and site-limited received a later retryAt.
  const snapshot2Skipped = [
    {
      source: "site-limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: laterLimit,
    },
    {
      source: "site-timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ];

  const view2 = evaluateParallelRetryReadiness(snapshot2Skipped, now + 6_000);
  assert.equal(
    view2.entries.some((entry) => entry.source === "site-recovered"),
    false,
  );
  assert.equal(view2.nextRetryAt, laterLimit);
  assert.deepEqual(view2.waiting, [
    {
      source: "site-limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "waiting",
      retryAt: laterLimit,
      remainingMs: 84_000,
    },
  ]);
  assert.deepEqual(view2.unspecified, [
    {
      source: "site-timeout",
      reason: "timeout",
      message: "Source search timed out.",
      status: "unspecified",
    },
  ]);
});

test("retains every valid skip reason and leaves nextRetryAt null when only unspecified entries remain", () => {
  const now = 1_767_120_000_000;
  const skipped = [
    { source: "s-offline", reason: "offline", message: "offline" },
    { source: "s-limit", reason: "limit-reached", message: "limited" },
    { source: "s-signin", reason: "sign-in-needed", message: "sign in" },
    { source: "s-bad", reason: "bad-response", message: "bad response" },
    { source: "s-missing", reason: "not-installed", message: "not installed" },
    { source: "s-timeout", reason: "timeout", message: "timed out" },
    { source: "s-error", reason: "error", message: "failed" },
  ];

  const view = evaluateParallelRetryReadiness(skipped, now);
  assert.equal(view.nextRetryAt, null);
  assert.deepEqual(view.ready, []);
  assert.deepEqual(view.waiting, []);
  assert.equal(view.unspecified.length, 7);
  assert.deepEqual(
    view.unspecified.map((entry) => entry.reason),
    [
      "bad-response",
      "error",
      "limit-reached",
      "not-installed",
      "offline",
      "sign-in-needed",
      "timeout",
    ],
  );
});

test("does not mutate inputs and freezes returned objects and arrays", () => {
  const now = 1_767_120_000_000;
  const entry = {
    source: "site-a",
    reason: "limit-reached",
    message: "limit a",
    retryAt: now + 5_000,
  };
  const skipped = [entry];
  const snapshotBefore = structuredClone(skipped);

  const view = evaluateParallelRetryReadiness(skipped, now);
  assert.deepEqual(skipped, snapshotBefore);
  assert.equal(Object.isFrozen(view), true);
  assert.equal(Object.isFrozen(view.entries), true);
  assert.equal(Object.isFrozen(view.entries[0]), true);
  assert.equal(Object.isFrozen(view.waiting), true);
  assert.equal(Object.isFrozen(view.waiting[0]), true);
  assert.notEqual(view.waiting[0], entry);
});

test("rejects invalid clock values and malformed skipped source records", () => {
  const now = 1_767_120_000_000;

  assert.throws(
    () => evaluateParallelRetryReadiness([], Number.NaN),
    RangeError,
  );
  assert.throws(
    () => evaluateParallelRetryReadiness([], Number.POSITIVE_INFINITY),
    RangeError,
  );
  assert.throws(() => evaluateParallelRetryReadiness("nope", now), TypeError);
  assert.throws(
    () =>
      evaluateParallelRetryReadiness(
        [
          {
            source: "",
            reason: "offline",
            message: "offline",
          },
        ],
        now,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      evaluateParallelRetryReadiness(
        [
          {
            source: "site-a",
            reason: "unknown-reason",
            message: "oops",
          },
        ],
        now,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      evaluateParallelRetryReadiness(
        [
          {
            source: "site-a",
            reason: "limit-reached",
            message: "limit",
            retryAt: Number.NaN,
          },
        ],
        now,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      evaluateParallelRetryReadiness(
        [
          { source: "site-a", reason: "offline", message: "offline" },
          {
            source: "site-a",
            reason: "limit-reached",
            message: "limit",
            retryAt: now + 1000,
          },
        ],
        now,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      evaluateParallelRetryReadiness(
        [{ source: "site-a", reason: "offline", message: 123 }],
        now,
      ),
    RangeError,
  );
});
