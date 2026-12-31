import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSourcesWithSuccessTimeBreakdown } from "../packages/core/src/source-success-time-breakdown.ts";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function manualTimer() {
  let callback;
  let delayMs;
  let cleared = 0;
  return {
    startTimer(next, ms) {
      callback = next;
      delayMs = ms;
      return () => {
        cleared += 1;
      };
    },
    fire() {
      callback();
    },
    get delayMs() {
      return delayMs;
    },
    get cleared() {
      return cleared;
    },
  };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

test("reports completed source timings and final skips without retaining listings", async () => {
  let now = 10;
  const timer = manualTimer();
  const delayed = deferred();
  const unresolved = deferred();
  const sources = [
    {
      source: "empty",
      search: async () => ({ ok: true, results: [] }),
    },
    { source: "delayed", search: () => delayed.promise },
    {
      source: "failure",
      search: async () => ({
        ok: false,
        kind: "offline",
        message: "private provider detail",
      }),
    },
    { source: "pending", search: () => unresolved.promise },
  ];

  const run = searchAllSourcesWithSuccessTimeBreakdown(
    sources,
    {
      privateQuery: "must not be retained",
    },
    {
      timeLimitMs: 80,
      startTimer: timer.startTimer,
      monotonicNow: () => now,
    },
  );

  await flushMicrotasks();
  now = 25;
  delayed.resolve({ ok: true, results: [{ secretListingText: "private" }] });
  await flushMicrotasks();
  now = 90;
  timer.fire();

  const report = await run;
  const snapshot = structuredClone(report);
  assert.equal(timer.delayMs, 80);
  assert.equal(timer.cleared, 1);
  assert.deepEqual(report.timeline, [
    { source: "empty", status: "completed", elapsedMs: 0, resultCount: 0 },
    { source: "delayed", status: "completed", elapsedMs: 15, resultCount: 1 },
    { source: "failure", status: "skipped", reason: "offline" },
    { source: "pending", status: "skipped", reason: "timeout" },
  ]);
  assert.equal(JSON.stringify(report).includes("private"), false);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.timeline), true);

  unresolved.resolve({ ok: true, results: [{ late: true }] });
  await flushMicrotasks();
  assert.deepEqual(report, snapshot);
});
