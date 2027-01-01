import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeTimer(expectedMs) {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      assert.equal(ms, expectedMs);
      const entry = {
        callback,
        ms,
        fired: false,
        cleared: false,
        fire() {
          assert.equal(entry.fired, false);
          entry.fired = true;
          entry.callback();
        },
      };
      timers.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
  };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeListing(source, tag) {
  return {
    source,
    name: `skill-${tag}`,
    listingUrl: `https://${source}.example/${tag}`,
    repo: `github.com/example-org/${tag}`,
    path: `skills/${tag}`,
    scores: [],
  };
}

test("retains original skipped details when a connector reuses a mutable failure record across overlapping searches", async () => {
  const firstRetryAt = 1_767_200_010_000;
  const secondRetryAt = 1_767_200_099_000;
  const identicalRawMessage = "shared provider failure detail";

  // One mutable failure object reused by the connector across queries.
  const sharedFailure = {
    ok: false,
    kind: "limit-reached",
    message: identicalRawMessage,
    retryAt: firstRetryAt,
  };

  const q1 = {
    reused: deferred(),
    offline: deferred(),
    signIn: deferred(),
    empty: deferred(),
    stalled: deferred(),
  };
  const q2 = {
    reused: deferred(),
    empty: deferred(),
    sibling: deferred(),
  };

  const signals = { q1Stalled: undefined, q2Sibling: undefined };
  const timer = makeFakeTimer(250);

  const q1Sources = [
    { source: "reused-source", search: () => q1.reused.promise },
    { source: "same-msg-offline", search: () => q1.offline.promise },
    { source: "same-msg-signin", search: () => q1.signIn.promise },
    { source: "empty-ok", search: () => q1.empty.promise },
    {
      source: "slow-timeout",
      search(_input, signal) {
        signals.q1Stalled = signal;
        return q1.stalled.promise;
      },
    },
  ];

  const q2Sources = [
    { source: "reused-source", search: () => q2.reused.promise },
    { source: "empty-ok", search: () => q2.empty.promise },
    {
      source: "slow-sibling",
      search(_input, signal) {
        signals.q2Sibling = signal;
        return q2.sibling.promise;
      },
    },
  ];

  const q1Promise = searchAllSources(
    q1Sources,
    { text: "query-one" },
    { timeLimitMs: 250, startTimer: timer.startTimer },
  );
  const q2Promise = searchAllSources(
    q2Sources,
    { text: "query-two" },
    { timeLimitMs: 250, startTimer: timer.startTimer },
  );

  assert.equal(timer.timers.length, 2);
  const [q1Timer, q2Timer] = timer.timers;

  // Complete Query 1's reused failure while its slower siblings are still pending.
  q1.reused.resolve(sharedFailure);
  await flushMicrotasks();
  assert.equal(q1Timer.cleared, false);
  assert.equal(q2Timer.cleared, false);

  // Prepare a different failure in the same mutable object for Query 2.
  sharedFailure.kind = "offline";
  sharedFailure.message = "reused for query two";
  sharedFailure.retryAt = secondRetryAt;

  q2.reused.resolve(sharedFailure);
  q2.empty.resolve({ ok: true, results: [], more: false });
  await flushMicrotasks();

  // Mutate the record again before finishing Query 2 and Query 1.
  sharedFailure.kind = "bad-response";
  sharedFailure.message = "mutated after q2 failure settled";
  sharedFailure.retryAt = 1_767_200_555_000;

  q2.sibling.resolve({
    ok: true,
    results: [makeListing("slow-sibling", "q2")],
    more: false,
  });
  const q2Result = await q2Promise;
  assert.equal(q2Timer.cleared, true);
  assert.equal(q1Timer.cleared, false);
  assert.equal(signals.q2Sibling.aborted, false);

  // Finish Query 1's remaining sources: two failures share an identical raw message
  // but have different causes, one succeeds with an empty page, and one times out.
  q1.offline.resolve({
    ok: false,
    kind: "offline",
    message: identicalRawMessage,
  });
  q1.signIn.resolve({
    ok: false,
    kind: "sign-in-needed",
    message: identicalRawMessage,
  });
  q1.empty.resolve({ ok: true, results: [], more: false });
  await flushMicrotasks();

  assert.equal(signals.q1Stalled.aborted, false);
  assert.equal(q1Timer.cleared, false);

  q1Timer.fire();
  assert.equal(signals.q1Stalled.aborted, true);

  const q1Result = await q1Promise;
  assert.equal(q1Timer.cleared, true);

  const q1ExpectedSkipped = [
    {
      source: "reused-source",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: firstRetryAt,
    },
    {
      source: "same-msg-offline",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "same-msg-signin",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
    {
      source: "slow-timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ];

  const q2ExpectedSkipped = [
    {
      source: "reused-source",
      reason: "offline",
      message: "Source is offline.",
      retryAt: secondRetryAt,
    },
  ];

  assert.deepEqual(q1Result.found, [
    { source: "empty-ok", results: [], more: false },
  ]);
  assert.deepEqual(q1Result.skipped, q1ExpectedSkipped);
  assert.equal(
    Object.hasOwn(q1Result.skipped[1], "retryAt"),
    false,
    "offline failure must not inherit retryAt",
  );
  assert.equal(
    Object.hasOwn(q1Result.skipped[2], "retryAt"),
    false,
    "sign-in-needed failure must not inherit retryAt",
  );
  assert.equal(
    Object.hasOwn(q1Result.skipped[3], "retryAt"),
    false,
    "timeout failure must not inherit retryAt",
  );

  assert.deepEqual(q2Result.found, [
    { source: "empty-ok", results: [], more: false },
    {
      source: "slow-sibling",
      results: [makeListing("slow-sibling", "q2")],
      more: false,
    },
  ]);
  assert.deepEqual(q2Result.skipped, q2ExpectedSkipped);

  const q1Combined = combineSearchResults(q1Result);
  const q2Combined = combineSearchResults(q2Result);
  assert.deepEqual(q1Combined.skipped, q1ExpectedSkipped);
  assert.deepEqual(q2Combined.skipped, q2ExpectedSkipped);

  // Confirm raw provider messages never leak into either summary.
  const serialized = JSON.stringify({
    q1Result,
    q2Result,
    q1Combined,
    q2Combined,
  });
  assert.equal(serialized.includes(identicalRawMessage), false);
  assert.equal(serialized.includes("reused for query two"), false);
  assert.equal(serialized.includes("mutated after q2 failure settled"), false);

  // Confirm mutating the combined summary cannot revise searchAllSources output.
  q1Combined.skipped[0].reason = "error";
  q1Combined.skipped[0].message = "overwritten";
  q1Combined.skipped[0].retryAt = 0;
  assert.deepEqual(q1Result.skipped, q1ExpectedSkipped);

  // Late completion of the timed-out source and further mutation of the reused
  // failure record must not revise already returned summaries.
  q1.stalled.resolve({
    ok: true,
    results: [makeListing("slow-timeout", "late-q1")],
    more: true,
  });
  sharedFailure.ok = true;
  sharedFailure.results = [makeListing("reused-source", "late-mutated")];
  delete sharedFailure.kind;
  delete sharedFailure.message;
  delete sharedFailure.retryAt;
  await flushMicrotasks();

  assert.deepEqual(q1Result.found, [
    { source: "empty-ok", results: [], more: false },
  ]);
  assert.deepEqual(q1Result.skipped, q1ExpectedSkipped);
  assert.deepEqual(q2Result.skipped, q2ExpectedSkipped);
});

test("preserves presence or absence of retryAt when a reused record drops retry metadata between searches", async () => {
  const originalRetryAt = 1_767_300_001_000;
  const sharedMessage = "Source unavailable";
  const reusableRecord = {
    ok: false,
    kind: "limit-reached",
    message: sharedMessage,
    retryAt: originalRetryAt,
  };

  const first = {
    reused: deferred(),
    otherCause: deferred(),
    empty: deferred(),
    pendingTimeout: deferred(),
  };
  const second = {
    reused: deferred(),
    otherCause: deferred(),
  };
  const timer = makeFakeTimer(100);

  const firstPromise = searchAllSources(
    [
      { source: "reused", search: () => first.reused.promise },
      { source: "other-cause", search: () => first.otherCause.promise },
      { source: "empty", search: () => first.empty.promise },
      { source: "timed-out", search: () => first.pendingTimeout.promise },
    ],
    { text: "retry-drop-1" },
    { timeLimitMs: 100, startTimer: timer.startTimer },
  );

  first.reused.resolve(reusableRecord);
  await flushMicrotasks();

  // Reuse the same record with the same message, a different cause, and no retryAt.
  reusableRecord.kind = "not-installed";
  delete reusableRecord.retryAt;

  const secondPromise = searchAllSources(
    [
      { source: "reused", search: () => second.reused.promise },
      { source: "other-cause", search: () => second.otherCause.promise },
    ],
    { text: "retry-drop-2" },
    { timeLimitMs: 100, startTimer: timer.startTimer },
  );

  second.reused.resolve(reusableRecord);
  second.otherCause.resolve({
    ok: false,
    kind: "sign-in-needed",
    message: sharedMessage,
  });

  const secondResult = await secondPromise;
  assert.equal(timer.timers[1].cleared, true);
  assert.equal(timer.timers[0].cleared, false);

  first.otherCause.resolve({
    ok: false,
    kind: "sign-in-needed",
    message: sharedMessage,
  });
  first.empty.resolve({ ok: true, results: [], more: false });
  await flushMicrotasks();

  timer.timers[0].fire();
  const firstResult = await firstPromise;
  assert.equal(timer.timers[0].cleared, true);

  assert.deepEqual(firstResult.found, [
    { source: "empty", results: [], more: false },
  ]);
  assert.deepEqual(firstResult.skipped, [
    {
      source: "reused",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: originalRetryAt,
    },
    {
      source: "other-cause",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
    {
      source: "timed-out",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  assert.deepEqual(secondResult.found, []);
  assert.deepEqual(secondResult.skipped, [
    {
      source: "reused",
      reason: "not-installed",
      message: "Source is not installed.",
    },
    {
      source: "other-cause",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
  ]);
  assert.equal(Object.hasOwn(secondResult.skipped[0], "retryAt"), false);

  // Late rejection from the timed-out source cannot revise the summary.
  first.pendingTimeout.reject(new Error("late failure detail"));
  await flushMicrotasks();

  assert.deepEqual(firstResult.skipped[2], {
    source: "timed-out",
    reason: "timeout",
    message: "Source search timed out.",
  });
  assert.equal(
    JSON.stringify(firstResult).includes("late failure detail"),
    false,
  );
});
