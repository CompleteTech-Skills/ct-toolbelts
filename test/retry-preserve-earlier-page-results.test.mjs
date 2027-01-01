import assert from "node:assert/strict";
import test from "node:test";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function manualTimer() {
  let callback;
  return {
    startTimer(next, ms) {
      assert.equal(ms, 25);
      callback = next;
      return () => {};
    },
    fire() {
      callback();
    },
  };
}

function makeFixture() {
  const alphaRow1 = { id: "alpha-1", title: "Alpha One" };
  const alphaRow2 = { id: "alpha-2", title: "Alpha Two" };
  const deltaRow = { id: "delta-1", title: "Delta One" };

  const previous = {
    found: [
      { source: "alpha", results: [alphaRow1, alphaRow2], more: false },
      { source: "delta", results: [deltaRow], more: true },
    ],
    skipped: [
      {
        source: "beta",
        reason: "timeout",
        message: "Source search timed out.",
        retryAt: 1000,
      },
      {
        source: "gamma",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 5000,
      },
    ],
  };

  return { previous, alphaRow1, alphaRow2, deltaRow };
}

function mutatePrevious(previous) {
  previous.found[0].results.length = 0;
  previous.found[0].results.push({ id: "corrupted", title: "Corrupted" });
  previous.found[0].more = true;
  previous.found[0].source = "renamed-alpha";

  previous.found[1].results.pop();
  previous.found[1].more = false;

  previous.skipped[0].reason = "offline";
  previous.skipped[0].message = "edited selected skip";
  previous.skipped[0].retryAt = 99999;

  previous.skipped[1].reason = "sign-in-needed";
  previous.skipped[1].message = "edited unselected skip";
  previous.skipped[1].retryAt = 77777;
  previous.skipped[1].source = "renamed-gamma";

  previous.found.length = 0;
  previous.skipped.length = 0;
}

function makeSources(betaSearch, calls) {
  return [
    {
      source: "alpha",
      search: async () => {
        calls.push("alpha");
        throw new Error("alpha must not be called");
      },
    },
    {
      source: "beta",
      search(input, signal) {
        calls.push(["beta", input]);
        return betaSearch(input, signal);
      },
    },
    {
      source: "gamma",
      search: async () => {
        calls.push("gamma");
        throw new Error("gamma must not be called");
      },
    },
    {
      source: "delta",
      search: async () => {
        calls.push("delta");
        throw new Error("delta must not be called");
      },
    },
  ];
}

test("successful retry preserves earlier found rows, metadata, and unselected skip reason when caller mutates original arrays", async () => {
  const mutatedFixture = makeFixture();
  const controlFixture = makeFixture();
  const mutatedCalls = [];
  const controlCalls = [];
  const betaMutated = deferred();
  const betaControl = deferred();
  const betaRow = { id: "beta-1", title: "Beta Recovered" };

  const selected = ["beta"];
  const mutatedPromise = retrySkippedSources(
    makeSources(() => betaMutated.promise, mutatedCalls),
    "query",
    mutatedFixture.previous,
    selected,
    { timeLimitMs: 25, startTimer: manualTimer().startTimer },
  );
  const controlPromise = retrySkippedSources(
    makeSources(() => betaControl.promise, controlCalls),
    "query",
    controlFixture.previous,
    ["beta"],
    { timeLimitMs: 25, startTimer: manualTimer().startTimer },
  );

  mutatePrevious(mutatedFixture.previous);
  selected.push("alpha");

  betaMutated.resolve({ ok: true, results: [betaRow], more: true });
  betaControl.resolve({ ok: true, results: [betaRow], more: true });

  const [actual, expected] = await Promise.all([
    mutatedPromise,
    controlPromise,
  ]);

  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.found.map(({ source }) => source),
    ["alpha", "beta", "delta"],
  );
  assert.equal(actual.found[0].results[0], mutatedFixture.alphaRow1);
  assert.equal(actual.found[0].results[1], mutatedFixture.alphaRow2);
  assert.equal(actual.found[1].results[0], betaRow);
  assert.equal(actual.found[2].results[0], mutatedFixture.deltaRow);
  assert.deepEqual(actual.skipped, [
    {
      source: "gamma",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 5000,
    },
  ]);
  assert.deepEqual(mutatedCalls, [["beta", "query"]]);
  assert.deepEqual(controlCalls, [["beta", "query"]]);
});

test("failed retry preserves earlier found rows, metadata, and unselected skip reason when caller mutates original arrays", async () => {
  const mutatedFixture = makeFixture();
  const controlFixture = makeFixture();
  const mutatedCalls = [];
  const controlCalls = [];
  const betaMutated = deferred();
  const betaControl = deferred();

  const mutatedPromise = retrySkippedSources(
    makeSources(() => betaMutated.promise, mutatedCalls),
    "query",
    mutatedFixture.previous,
    ["beta"],
    { timeLimitMs: 25, startTimer: manualTimer().startTimer },
  );
  const controlPromise = retrySkippedSources(
    makeSources(() => betaControl.promise, controlCalls),
    "query",
    controlFixture.previous,
    ["beta"],
    { timeLimitMs: 25, startTimer: manualTimer().startTimer },
  );

  mutatePrevious(mutatedFixture.previous);

  const failure = {
    ok: false,
    kind: "limit-reached",
    message: "caller detail normalized",
    retryAt: 9000,
  };
  betaMutated.resolve(failure);
  betaControl.resolve(failure);

  const [actual, expected] = await Promise.all([
    mutatedPromise,
    controlPromise,
  ]);

  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.found.map(({ source }) => source),
    ["alpha", "delta"],
  );
  assert.equal(actual.found[0].results[0], mutatedFixture.alphaRow1);
  assert.equal(actual.found[0].results[1], mutatedFixture.alphaRow2);
  assert.equal(actual.found[1].results[0], mutatedFixture.deltaRow);
  assert.deepEqual(
    actual.skipped.map(({ source, reason, retryAt }) => ({
      source,
      reason,
      retryAt,
    })),
    [
      { source: "beta", reason: "limit-reached", retryAt: 9000 },
      { source: "gamma", reason: "limit-reached", retryAt: 5000 },
    ],
  );
  assert.deepEqual(mutatedCalls, [["beta", "query"]]);
  assert.deepEqual(controlCalls, [["beta", "query"]]);
});

test("timed-out retry preserves earlier found rows, metadata, and unselected skip reason when caller mutates original arrays", async () => {
  const mutatedFixture = makeFixture();
  const controlFixture = makeFixture();
  const mutatedCalls = [];
  const controlCalls = [];
  const betaMutated = deferred();
  const betaControl = deferred();
  const mutatedTimer = manualTimer();
  const controlTimer = manualTimer();

  const mutatedPromise = retrySkippedSources(
    makeSources(() => betaMutated.promise, mutatedCalls),
    "query",
    mutatedFixture.previous,
    ["beta"],
    { timeLimitMs: 25, startTimer: mutatedTimer.startTimer },
  );
  const controlPromise = retrySkippedSources(
    makeSources(() => betaControl.promise, controlCalls),
    "query",
    controlFixture.previous,
    ["beta"],
    { timeLimitMs: 25, startTimer: controlTimer.startTimer },
  );

  mutatePrevious(mutatedFixture.previous);
  mutatedTimer.fire();
  controlTimer.fire();

  const [actual, expected] = await Promise.all([
    mutatedPromise,
    controlPromise,
  ]);

  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.found.map(({ source }) => source),
    ["alpha", "delta"],
  );
  assert.equal(actual.found[0].results[0], mutatedFixture.alphaRow1);
  assert.equal(actual.found[0].results[1], mutatedFixture.alphaRow2);
  assert.equal(actual.found[1].results[0], mutatedFixture.deltaRow);
  assert.deepEqual(actual.skipped, [
    { source: "beta", reason: "timeout", message: "Source search timed out." },
    {
      source: "gamma",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 5000,
    },
  ]);
  assert.deepEqual(mutatedCalls, [["beta", "query"]]);
  assert.deepEqual(controlCalls, [["beta", "query"]]);
});

test("empty selection returns an isolated snapshot with preserved row objects and starts no requests", async () => {
  const fixture = makeFixture();
  const calls = [];
  const result = await retrySkippedSources(
    makeSources(() => deferred().promise, calls),
    "query",
    fixture.previous,
    [],
    { timeLimitMs: 25, startTimer: manualTimer().startTimer },
  );

  mutatePrevious(fixture.previous);

  assert.deepEqual(calls, []);
  assert.deepEqual(
    result.found.map(({ source }) => source),
    ["alpha", "delta"],
  );
  assert.equal(result.found[0].results[0], fixture.alphaRow1);
  assert.equal(result.found[0].results[1], fixture.alphaRow2);
  assert.equal(result.found[1].results[0], fixture.deltaRow);
  assert.deepEqual(result.skipped, [
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
      retryAt: 1000,
    },
    {
      source: "gamma",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 5000,
    },
  ]);
});

test("validation and cancellation behavior stay intact without contacting successful sources", async () => {
  const fixture = makeFixture();
  const calls = [];
  const sources = makeSources((_input, signal) => {
    const waiting = deferred();
    signal.addEventListener("abort", () => waiting.reject(signal.reason), {
      once: true,
    });
    return waiting.promise;
  }, calls);

  await assert.rejects(
    retrySkippedSources(sources, "query", fixture.previous, ["alpha"], {
      timeLimitMs: 25,
      startTimer: manualTimer().startTimer,
    }),
    /skipped/,
  );
  await assert.rejects(
    retrySkippedSources(sources, "query", fixture.previous, ["missing"], {
      timeLimitMs: 25,
      startTimer: manualTimer().startTimer,
    }),
    /selected source/,
  );
  await assert.rejects(
    retrySkippedSources(sources, "query", fixture.previous, ["beta", "beta"], {
      timeLimitMs: 25,
      startTimer: manualTimer().startTimer,
    }),
    /unique/,
  );
  assert.deepEqual(calls, []);

  const controller = new AbortController();
  const pending = retrySkippedSources(
    sources,
    "query",
    fixture.previous,
    ["beta"],
    {
      timeLimitMs: 25,
      signal: controller.signal,
      startTimer: manualTimer().startTimer,
    },
  );
  mutatePrevious(fixture.previous);
  controller.abort(new Error("cancelled by user"));
  await assert.rejects(pending, /cancelled by user/);
  assert.deepEqual(calls, [["beta", "query"]]);
});
