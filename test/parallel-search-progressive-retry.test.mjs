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

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

test("retries selected skips, replaces them once, and restores source order", async () => {
  const calls = [];
  const alpha = {
    source: "alpha",
    search: async () => ({ ok: true, results: [] }),
  };
  const betaResults = deferred();
  const beta = {
    source: "beta",
    search(_query, signal) {
      calls.push(["beta", signal]);
      return betaResults.promise;
    },
  };
  const gamma = {
    source: "gamma",
    search: async () => ({ ok: true, results: [] }),
  };
  const sources = [alpha, beta, gamma];
  const previous = {
    found: [
      { source: "alpha", results: [], more: false },
      { source: "gamma", results: [{ id: "kept" }], more: true },
    ],
    skipped: [{ source: "beta", reason: "timeout", message: "old timeout" }],
  };

  const timer = manualTimer();
  const firstRetry = retrySkippedSources(sources, "query", previous, ["beta"], {
    timeLimitMs: 25,
    startTimer: timer.startTimer,
  });
  assert.equal(calls.length, 1);
  timer.fire();
  const timedOut = await firstRetry;
  assert.deepEqual(timedOut.skipped, [
    { source: "beta", reason: "timeout", message: "Source search timed out." },
  ]);

  const changed = deferred();
  beta.search = (_query, signal) => {
    calls.push(["beta-again", signal]);
    return changed.promise;
  };
  const secondTimer = manualTimer();
  const secondRetry = retrySkippedSources(
    sources,
    "query",
    timedOut,
    ["beta"],
    { timeLimitMs: 25, startTimer: secondTimer.startTimer },
  );
  changed.resolve({
    ok: false,
    kind: "limit-reached",
    message: "caller detail is normalized",
    retryAt: 1234,
  });
  const limited = await secondRetry;
  assert.deepEqual(limited.skipped, [
    {
      source: "beta",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1234,
    },
  ]);

  const succeeded = deferred();
  beta.search = (_query, signal) => {
    calls.push(["beta-success", signal]);
    return succeeded.promise;
  };
  const thirdRetry = retrySkippedSources(sources, "query", limited, ["beta"], {
    timeLimitMs: 25,
    startTimer: manualTimer().startTimer,
  });
  succeeded.resolve({ ok: true, results: [{ id: "new" }], more: true });
  const final = await thirdRetry;
  assert.deepEqual(
    final.found.map(({ source }) => source),
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(final.found[0], {
    source: "alpha",
    results: [],
    more: false,
  });
  assert.deepEqual(final.found[1], {
    source: "beta",
    results: [{ id: "new" }],
    more: true,
  });
  assert.deepEqual(final.found[2], {
    source: "gamma",
    results: [{ id: "kept" }],
    more: true,
  });
  assert.deepEqual(final.skipped, []);
  assert.equal(calls.length, 3);
});

test("rejects mismatched or repeated selections before dispatch", async () => {
  let calls = 0;
  const sources = [
    {
      source: "alpha",
      search: async () => {
        calls += 1;
        return { ok: true, results: [] };
      },
    },
    {
      source: "beta",
      search: async () => {
        calls += 1;
        return { ok: true, results: [] };
      },
    },
  ];
  const previous = {
    found: [{ source: "alpha", results: [], more: false }],
    skipped: [{ source: "beta", reason: "offline", message: "offline" }],
  };

  await assert.rejects(
    retrySkippedSources(sources, "query", previous, ["missing"], {
      timeLimitMs: 25,
    }),
    /selected source/,
  );
  await assert.rejects(
    retrySkippedSources(sources, "query", previous, ["beta", "beta"], {
      timeLimitMs: 25,
    }),
    /unique/,
  );
  await assert.rejects(
    retrySkippedSources(sources, "query", previous, ["alpha"], {
      timeLimitMs: 25,
    }),
    /skipped/,
  );
  assert.equal(calls, 0);
});

test("cancellation leaves the prior snapshot usable and dispatches only selected sources", async () => {
  const waiting = deferred();
  const previous = {
    found: [{ source: "alpha", results: [{ id: "kept" }], more: true }],
    skipped: [
      { source: "beta", reason: "timeout", message: "prior" },
      { source: "gamma", reason: "offline", message: "leave as-is" },
    ],
  };
  let betaCalls = 0;
  let gammaCalls = 0;
  const sources = [
    {
      source: "alpha",
      search: async () => {
        throw new Error("must not run");
      },
    },
    {
      source: "beta",
      search(_query, signal) {
        betaCalls += 1;
        signal.addEventListener("abort", () => waiting.reject(signal.reason));
        return waiting.promise;
      },
    },
    {
      source: "gamma",
      search: async () => {
        gammaCalls += 1;
        return { ok: true, results: [] };
      },
    },
  ];
  const controller = new AbortController();
  const pending = retrySkippedSources(sources, "query", previous, ["beta"], {
    timeLimitMs: 25,
    signal: controller.signal,
    startTimer: () => () => {},
  });
  controller.abort(new Error("cancelled"));
  await assert.rejects(pending, /cancelled/);
  await flushMicrotasks();
  assert.equal(betaCalls, 1);
  assert.equal(gammaCalls, 0);
  assert.deepEqual(previous, {
    found: [{ source: "alpha", results: [{ id: "kept" }], more: true }],
    skipped: [
      { source: "beta", reason: "timeout", message: "prior" },
      { source: "gamma", reason: "offline", message: "leave as-is" },
    ],
  });
});
