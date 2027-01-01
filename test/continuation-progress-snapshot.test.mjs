import test from "node:test";
import assert from "node:assert/strict";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("retains request-time page state when caller reuses state for another query while one source succeeds and another times out", async () => {
  const alphaFirst = deferred();
  const betaFirst = deferred();
  const alphaSecond = deferred();
  const betaSignalRef = { signal: undefined };
  let firstTimer;
  let secondTimer;
  let timerCount = 0;

  const alphaItem0 = { id: "alpha-0", kind: "skill" };
  const alphaItem1 = { id: "alpha-1", kind: "skill" };
  const betaItem0 = { id: "beta-0", kind: "tool" };
  const doneItem0 = { id: "done-0", kind: "skill" };
  const otherItem0 = { id: "other-0", kind: "skill" };
  const otherItem1 = { id: "other-1", kind: "skill" };
  const priorFailure = {
    source: "offline-prior",
    reason: "offline",
    message: "Source is offline.",
  };

  const sources = [
    {
      source: "alpha",
      search(input) {
        if (input.text === "first-query") return alphaFirst.promise;
        return alphaSecond.promise;
      },
    },
    {
      source: "beta",
      search(input, signal) {
        if (input.text === "first-query") {
          betaSignalRef.signal = signal;
          return betaFirst.promise;
        }
        return Promise.resolve({
          ok: true,
          results: [{ id: "beta-other" }],
          more: false,
        });
      },
    },
    {
      source: "done",
      search() {
        throw new Error("done source should not be dispatched");
      },
    },
  ];

  const sharedState = {
    progress: [
      { source: "alpha", page: 1, results: [alphaItem0], more: true },
      { source: "beta", page: 2, results: [betaItem0], more: true },
      { source: "done", page: 3, results: [doneItem0], more: false },
    ],
    skipped: [priorFailure],
    lastSuccessfulMoreBySource: {
      "offline-prior": true,
      alpha: true,
    },
  };

  const firstPending = continueSourcePages(
    sources,
    { text: "first-query" },
    sharedState,
    {
      timeLimitMs: 10,
      startTimer(callback) {
        timerCount += 1;
        if (timerCount === 1) firstTimer = callback;
        else secondTimer = callback;
        return () => {};
      },
    },
  );

  // Reuse and heavily mutate caller's state for a different query while first is pending.
  const reusedResults = sharedState.progress[0].results;
  reusedResults.push(otherItem0);
  sharedState.progress[0].page = 9;
  sharedState.progress[0].more = false;
  sharedState.progress[1].results.push({ id: "beta-mutated" });
  sharedState.progress[1].page = 7;
  sharedState.progress[1].more = false;
  sharedState.progress[2].results.push({ id: "done-mutated" });
  sharedState.progress[2].page = 8;
  sharedState.progress.push({
    source: "extra",
    page: 5,
    results: [otherItem1],
    more: true,
  });
  sharedState.skipped[0].message = "mutated failure message";
  sharedState.skipped.push({
    source: "beta",
    reason: "limit-reached",
    message: "Source rate limit reached.",
  });
  sharedState.lastSuccessfulMoreBySource["offline-prior"] = false;
  sharedState.lastSuccessfulMoreBySource.beta = false;
  sharedState.lastSuccessfulMoreBySource.alpha = false;
  sharedState.lastSuccessfulMoreBySource.extra = true;

  // Dispatch a second request reusing the caller's progress object for a different query.
  const secondState = {
    progress: [
      {
        source: "alpha",
        page: sharedState.progress[0].page,
        results: sharedState.progress[0].results,
        more: true,
      },
    ],
    skipped: [],
    lastSuccessfulMoreBySource: sharedState.lastSuccessfulMoreBySource,
  };
  const secondPending = continueSourcePages(
    sources,
    { text: "second-query" },
    secondState,
    {
      timeLimitMs: 10,
      startTimer(callback) {
        timerCount += 1;
        if (timerCount === 1) firstTimer = callback;
        else secondTimer = callback;
        return () => {};
      },
    },
  );
  assert.equal(typeof secondTimer, "function");
  alphaSecond.resolve({ ok: true, results: [otherItem1], more: false });
  const secondResult = await secondPending;
  assert.equal(secondResult.progress[0].page, 10);
  assert.deepEqual(secondResult.progress[0].results, [
    alphaItem0,
    otherItem0,
    otherItem1,
  ]);

  // Now complete first request: alpha succeeds, beta times out.
  alphaFirst.resolve({ ok: true, results: [alphaItem1], more: false });
  await new Promise((resolve) => setImmediate(resolve));
  firstTimer();
  const firstResult = await firstPending;

  assert.equal(betaSignalRef.signal.aborted, true);

  assert.deepEqual(
    firstResult.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["alpha", 2, false],
      ["beta", 2, false],
      ["done", 3, false],
    ],
  );
  assert.deepEqual(firstResult.progress[0].results, [alphaItem0, alphaItem1]);
  assert.deepEqual(firstResult.progress[1].results, [betaItem0]);
  assert.deepEqual(firstResult.progress[2].results, [doneItem0]);

  assert.deepEqual(firstResult.found, [
    { source: "alpha", results: [alphaItem0, alphaItem1], more: false },
    { source: "beta", results: [betaItem0], more: false },
    { source: "done", results: [doneItem0], more: false },
  ]);

  // Preserve generic result object references.
  assert.equal(firstResult.progress[0].results[0], alphaItem0);
  assert.equal(firstResult.progress[0].results[1], alphaItem1);
  assert.equal(firstResult.progress[1].results[0], betaItem0);
  assert.equal(firstResult.progress[2].results[0], doneItem0);
  assert.equal(firstResult.found[0].results[0], alphaItem0);
  assert.equal(firstResult.found[1].results[0], betaItem0);
  assert.equal(firstResult.found[2].results[0], doneItem0);

  // Named failures and retained flags belong strictly to the original request.
  assert.deepEqual(firstResult.skipped, [
    {
      source: "offline-prior",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(firstResult.lastSuccessfulMoreBySource, {
    "offline-prior": true,
    beta: true,
  });

  // Late reply for timed-out beta must be ignored.
  betaFirst.resolve({ ok: true, results: [{ id: "beta-late" }], more: true });
  await Promise.resolve();
  assert.deepEqual(firstResult.progress[1].results, [betaItem0]);
  assert.deepEqual(firstResult.found[1].results, [betaItem0]);
});

test("post-settlement mutations in either direction leave caller and returned arrays intact", async () => {
  const betaPending = deferred();
  let timer;
  const alphaItem = { id: "a" };
  const betaItem = { id: "b" };
  const doneItem = { id: "d" };

  const state = {
    progress: [
      { source: "alpha", page: 1, results: [alphaItem], more: true },
      { source: "beta", page: 1, results: [betaItem], more: true },
      { source: "done", page: 1, results: [doneItem], more: false },
    ],
    skipped: [
      { source: "prior", reason: "offline", message: "Source is offline." },
    ],
    lastSuccessfulMoreBySource: { prior: true },
  };

  const pending = continueSourcePages(
    [
      {
        source: "alpha",
        async search() {
          return { ok: true, results: [{ id: "a2" }], more: false };
        },
      },
      {
        source: "beta",
        search() {
          return betaPending.promise;
        },
      },
      {
        source: "done",
        async search() {
          throw new Error("done should not run");
        },
      },
    ],
    { text: "q" },
    state,
    {
      timeLimitMs: 10,
      startTimer(callback) {
        timer = callback;
        return () => {};
      },
    },
  );
  // Wait for alpha's promise to settle before timing out beta.
  await new Promise((resolve) => setImmediate(resolve));
  timer();
  const result = await pending;

  // All returned results arrays must be distinct from caller arrays and from each other.
  for (let i = 0; i < state.progress.length; i += 1) {
    assert.notEqual(result.progress[i].results, state.progress[i].results);
    assert.notEqual(result.found[i].results, state.progress[i].results);
    assert.notEqual(result.found[i].results, result.progress[i].results);
  }
  assert.notEqual(result.skipped, state.skipped);
  assert.notEqual(result.skipped[0], state.skipped[0]);
  assert.notEqual(
    result.lastSuccessfulMoreBySource,
    state.lastSuccessfulMoreBySource,
  );

  // Mutate caller arrays after settlement.
  state.progress[0].results.push({ id: "caller-a" });
  state.progress[1].results.push({ id: "caller-b" });
  state.progress[2].results.push({ id: "caller-d" });
  state.skipped[0].message = "caller-changed";
  state.skipped.push({
    source: "caller-extra",
    reason: "error",
    message: "Source search failed.",
  });
  state.lastSuccessfulMoreBySource.prior = false;

  assert.deepEqual(
    result.progress.map((entry) => entry.results.map((r) => r.id)),
    [["a", "a2"], ["b"], ["d"]],
  );
  assert.deepEqual(
    result.found.map((entry) => entry.results.map((r) => r.id)),
    [["a", "a2"], ["b"], ["d"]],
  );
  assert.equal(result.skipped.length, 2);
  assert.equal(result.skipped[0].message, "Source is offline.");
  assert.deepEqual(result.lastSuccessfulMoreBySource, {
    prior: true,
    beta: true,
  });

  // Mutate returned arrays after settlement.
  result.progress[0].results.push({ id: "ret-p-a" });
  result.progress[1].results.push({ id: "ret-p-b" });
  result.progress[2].results.push({ id: "ret-p-d" });
  result.found[1].results.push({ id: "ret-f-b" });
  result.skipped[0].message = "ret-changed";
  result.skipped.push({
    source: "ret-extra",
    reason: "error",
    message: "Source search failed.",
  });

  assert.deepEqual(
    state.progress.map((entry) => entry.results.map((r) => r.id)),
    [
      ["a", "caller-a"],
      ["b", "caller-b"],
      ["d", "caller-d"],
    ],
  );
  assert.deepEqual(
    result.progress[1].results.map((r) => r.id),
    ["b", "ret-p-b"],
  );
  assert.deepEqual(
    result.found[1].results.map((r) => r.id),
    ["b", "ret-f-b"],
  );
  assert.equal(state.skipped[0].message, "caller-changed");
  assert.equal(state.skipped.length, 2);
  assert.equal(state.lastSuccessfulMoreBySource.prior, false);

  betaPending.resolve({ ok: true, results: [{ id: "b-late" }], more: true });
});

test("preserves existing deadline and caller abort semantics", async () => {
  const controller = new AbortController();
  const pending = deferred();
  const abortReason = new Error("stop");
  let sourceSignal;

  const state = {
    progress: [{ source: "slow", page: 1, results: [{ id: "1" }], more: true }],
    skipped: [],
  };

  const result = continueSourcePages(
    [
      {
        source: "slow",
        search(_input, signal) {
          sourceSignal = signal;
          return pending.promise;
        },
      },
    ],
    { text: "q" },
    state,
    { timeLimitMs: 100, signal: controller.signal },
  );

  // Mutating state before abort must not disturb rejection or abort behavior.
  state.progress[0].results.push({ id: "2" });
  state.progress.length = 0;
  controller.abort(abortReason);

  await assert.rejects(result, (error) => error === abortReason);
  assert.equal(sourceSignal.aborted, true);
  pending.resolve({ ok: true, results: [], more: false });
});
