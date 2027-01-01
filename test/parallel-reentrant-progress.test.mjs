import test from "node:test";
import assert from "node:assert/strict";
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

function fakeTimers() {
  let nextId = 0;
  const active = new Map();
  const cleared = [];
  return {
    active,
    cleared,
    start(callback, ms) {
      const id = ++nextId;
      active.set(id, { callback, ms });
      return () => {
        if (active.delete(id)) cleared.push(id);
      };
    },
    fire(id) {
      const timer = active.get(id);
      assert.ok(timer, `timer ${id} is active`);
      timer.callback();
    },
  };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function runCase({ order, original, innerError = false }) {
  const timers = fakeTimers();
  const replies = {
    innerAlpha: deferred(),
    innerBeta: deferred(),
    outerBeta: deferred(),
  };
  const signals = new Map();
  const calls = [];
  const callbacks = { outer: [], inner: [] };
  let innerPromise;

  const sources = ["alpha", "beta"].map((name) => ({
    source: name,
    search(query, signal) {
      calls.push(`${query}:${name}`);
      signals.set(`${query}:${name}`, signal);
      if (query === "outer" && name === "alpha") {
        return Promise.resolve({
          ok: true,
          results: ["outer-alpha"],
          more: true,
        });
      }
      if (query === "outer" && name === "beta") {
        return replies.outerBeta.promise;
      }
      if (query === "inner" && name === "beta" && innerError) {
        throw new Error("private sync detail");
      }
      return replies[name === "alpha" ? "innerAlpha" : "innerBeta"].promise;
    },
  }));

  const outerPromise = searchAllSources(sources, "outer", {
    timeLimitMs: 11,
    startTimer: timers.start,
    onSource(outcome) {
      callbacks.outer.push(outcome);
      if (outcome.source === "alpha") {
        innerPromise = searchAllSources(sources, "inner", {
          timeLimitMs: 29,
          startTimer: timers.start,
          onSource(innerOutcome) {
            callbacks.inner.push(innerOutcome);
          },
        });
      }
    },
  });

  await settle();
  assert.ok(innerPromise, "outer progress starts the inner query");
  assert.deepEqual(
    [...timers.active.values()].map(({ ms }) => ms),
    [11, 29],
  );

  const innerReplies = {
    innerAlpha: { ok: true, results: ["inner-alpha"], more: false },
    innerBeta: { ok: true, results: ["inner-beta"], more: true },
  };
  for (const key of order) {
    if (innerError && key === "innerBeta") continue;
    replies[key].resolve(innerReplies[key]);
    await settle();
  }
  const innerResult = await innerPromise;
  assert.equal(timers.active.size, 1, "inner completion clears only its timer");
  assert.deepEqual(timers.cleared, [2]);

  if (original === "timeout") {
    timers.fire(1);
  } else {
    replies.outerBeta.resolve({
      ok: true,
      results: ["outer-beta"],
      more: false,
    });
  }
  const outerResult = await outerPromise;
  assert.equal(timers.active.size, 0);
  assert.deepEqual(timers.cleared.sort(), [1, 2]);

  const expectedInner = {
    found: [
      ...(innerError
        ? [{ source: "alpha", results: ["inner-alpha"], more: false }]
        : [
            { source: "alpha", results: ["inner-alpha"], more: false },
            { source: "beta", results: ["inner-beta"], more: true },
          ]),
    ],
    skipped: innerError
      ? [{ source: "beta", reason: "error", message: "Source search failed." }]
      : [],
  };
  assert.deepEqual(innerResult, expectedInner);
  assert.deepEqual(outerResult, {
    found: [
      { source: "alpha", results: ["outer-alpha"], more: true },
      ...(original === "complete"
        ? [{ source: "beta", results: ["outer-beta"], more: false }]
        : []),
    ],
    skipped:
      original === "timeout"
        ? [
            {
              source: "beta",
              reason: "timeout",
              message: "Source search timed out.",
            },
          ]
        : [],
  });
  assert.deepEqual(calls, [
    "outer:alpha",
    "outer:beta",
    "inner:alpha",
    "inner:beta",
  ]);
  assert.equal(callbacks.outer.length, 2);
  assert.equal(callbacks.inner.length, 2);
  assert.deepEqual(
    callbacks.inner.map(({ status, source, results, more, reason }) =>
      status === "skipped"
        ? { status, source, reason }
        : { status, source, results, more },
    ),
    innerError
      ? [
          { status: "skipped", source: "beta", reason: "error" },
          {
            status: "found",
            source: "alpha",
            results: ["inner-alpha"],
            more: false,
          },
        ]
      : order.map((key) => ({
          status: "found",
          source: key === "innerAlpha" ? "alpha" : "beta",
          results: [key === "innerAlpha" ? "inner-alpha" : "inner-beta"],
          more: key === "innerBeta",
        })),
  );
  assert.equal(signals.get("outer:beta").aborted, original === "timeout");
  assert.equal(signals.get("inner:alpha").aborted, false);
  assert.equal(signals.get("inner:beta").aborted, false);

  // A late original reply cannot alter either settled result or emit progress again.
  replies.outerBeta.resolve({ ok: true, results: ["late-owner"], more: true });
  await settle();
  assert.deepEqual(
    outerResult.found.map(({ results }) => results.flat()),
    original === "complete"
      ? [["outer-alpha"], ["outer-beta"]]
      : [["outer-alpha"]],
  );
  assert.equal(callbacks.outer.length, 2);
  assert.equal(callbacks.inner.length, 2);
}

test("reentrant progress keeps overlapping source searches, deadlines, and results isolated", async (t) => {
  await t.test(
    "inner sources complete alpha then beta while outer times out",
    async () => {
      await runCase({
        order: ["innerAlpha", "innerBeta"],
        original: "timeout",
      });
    },
  );
  await t.test(
    "inner sources complete beta then alpha while outer completes",
    async () => {
      await runCase({
        order: ["innerBeta", "innerAlpha"],
        original: "complete",
      });
    },
  );
  await t.test(
    "a synchronous source error stays with the nested query",
    async () => {
      await runCase({
        order: ["innerAlpha", "innerBeta"],
        original: "timeout",
        innerError: true,
      });
    },
  );
});
