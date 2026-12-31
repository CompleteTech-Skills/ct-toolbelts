import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function countedSignal(reason = new Error("caller cancelled")) {
  const listeners = new Set();
  let added = 0;
  let removed = 0;
  return {
    signal: {
      aborted: false,
      reason,
      addEventListener(type, listener) {
        if (type === "abort") {
          added += 1;
          listeners.add(listener);
        }
      },
      removeEventListener(type, listener) {
        if (type === "abort") {
          removed += 1;
          listeners.delete(listener);
        }
      },
      dispatchAbort() {
        for (const listener of listeners)
          listener.call(this, new Event("abort"));
      },
    },
    get added() {
      return added;
    },
    get removed() {
      return removed;
    },
  };
}

function source(name, calls, answer = { ok: true, results: [name] }) {
  return {
    source: name,
    search() {
      calls.push(name);
      return answer;
    },
  };
}

test("deadline setup failures and synchronous outcomes clean up and allow signal reuse", async (t) => {
  const cases = [
    {
      name: "throws during timer setup",
      setup(_callback) {
        throw new Error("timer setup failed");
      },
      assertFailure: async (promise) =>
        assert.rejects(promise, /timer setup failed/),
      expectedCalls: [],
    },
    {
      name: "times out during timer setup",
      setup(callback, counts) {
        callback();
        counts.signal.dispatchAbort();
        return () => {
          counts.disposed += 1;
        };
      },
      assertFailure: async (promise) =>
        assert.deepEqual(await promise, {
          found: [],
          skipped: [
            {
              source: "first",
              reason: "timeout",
              message: "Source search timed out.",
            },
            {
              source: "second",
              reason: "timeout",
              message: "Source search timed out.",
            },
          ],
        }),
      expectedCalls: [],
    },
    {
      name: "caller cancellation during timer setup",
      setup(callback, counts) {
        counts.signal.dispatchAbort();
        callback();
        return () => {
          counts.disposed += 1;
        };
      },
      assertFailure: async (promise, reason) =>
        assert.rejects(promise, (error) => error === reason),
      expectedCalls: [],
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const counts = countedSignal();
      counts.disposed = 0;
      const calls = [];
      const sources = [source("first", calls), source("second", calls)];
      const setupFailure = scenario.setup;
      const pending = searchAllSources(sources, "query", {
        timeLimitMs: 25,
        signal: counts.signal,
        startTimer: (callback) => setupFailure(callback, counts),
      });

      await scenario.assertFailure(pending, counts.signal.reason);
      assert.deepEqual(calls, scenario.expectedCalls);
      assert.equal(counts.added, 1);
      assert.equal(counts.removed, 1);
      assert.equal(
        counts.disposed,
        scenario.name === "throws during timer setup" ? 0 : 1,
      );

      const healthy = await searchAllSources(
        [source("healthy", calls)],
        "next",
        {
          timeLimitMs: 25,
          signal: counts.signal,
          startTimer: () => () => {
            counts.disposed += 1;
          },
        },
      );
      assert.deepEqual(healthy, {
        found: [{ source: "healthy", results: ["healthy"], more: false }],
        skipped: [],
      });
      assert.deepEqual(calls, ["healthy"]);
      assert.equal(counts.added, 2);
      assert.equal(counts.removed, 2);
      assert.equal(
        counts.disposed,
        scenario.name === "throws during timer setup" ? 1 : 2,
      );
    });
  }
});
