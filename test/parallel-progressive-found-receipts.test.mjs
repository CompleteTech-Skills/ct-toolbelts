import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSourcesWithProgress } from "../packages/core/src/parallel-progressive-found-receipts.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function controlledTimer() {
  let callback;
  let clears = 0;
  return {
    startTimer(next, ms) {
      assert.equal(ms, 100);
      callback = next;
      return () => {
        clears += 1;
        callback = undefined;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
    get clears() {
      return clears;
    },
  };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

test("reports reverse completion in configured order and keeps snapshots stable", async () => {
  const first = deferred();
  const second = deferred();
  const timer = controlledTimer();
  const run = searchAllSourcesWithProgress(
    [
      { source: "first", search: () => first.promise },
      { source: "second", search: () => second.promise },
    ],
    "query",
    { timeLimitMs: 100, startTimer: timer.startTimer },
  );
  const initial = run.snapshot();
  second.resolve({ ok: true, results: ["two"] });
  await flush();
  const middle = run.snapshot();
  first.resolve({ ok: true, results: ["one"] });
  const result = await run.result;

  assert.deepEqual(initial, {
    found: [],
    skipped: [],
    pending: ["first", "second"],
    cancelled: false,
  });
  assert.deepEqual(middle, {
    found: [{ source: "second", results: ["two"], more: false }],
    skipped: [],
    pending: ["first"],
    cancelled: false,
  });
  assert.deepEqual(run.snapshot(), {
    found: [
      { source: "first", results: ["one"], more: false },
      { source: "second", results: ["two"], more: false },
    ],
    skipped: [],
    pending: [],
    cancelled: false,
  });
  assert.deepEqual(result, {
    found: run.snapshot().found,
    skipped: [],
  });
  assert.equal(timer.clears, 1);
  assert.ok(Object.isFrozen(initial));
  assert.ok(Object.isFrozen(middle.found[0].results));
});

test("names immediate failures and preserves successful empty responses", async () => {
  const later = deferred();
  const timer = controlledTimer();
  const run = searchAllSourcesWithProgress(
    [
      {
        source: "broken",
        search() {
          throw new Error("private detail");
        },
      },
      {
        source: "empty",
        search: () => Promise.resolve({ ok: true, results: [] }),
      },
      { source: "later", search: () => later.promise },
    ],
    "query",
    { timeLimitMs: 100, startTimer: timer.startTimer },
  );
  await flush();
  const snapshot = run.snapshot();
  assert.deepEqual(snapshot, {
    found: [{ source: "empty", results: [], more: false }],
    skipped: [
      { source: "broken", reason: "error", message: "Source search failed." },
    ],
    pending: ["later"],
    cancelled: false,
  });
  timer.fire();
  assert.deepEqual(await run.result, {
    found: [{ source: "empty", results: [], more: false }],
    skipped: [
      { source: "broken", reason: "error", message: "Source search failed." },
      {
        source: "later",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  later.resolve({ ok: true, results: ["too late"] });
  await flush();
  assert.deepEqual(run.snapshot(), {
    found: [{ source: "empty", results: [], more: false }],
    skipped: [
      { source: "broken", reason: "error", message: "Source search failed." },
      {
        source: "later",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
    pending: [],
    cancelled: false,
  });
  assert.deepEqual(snapshot.pending, ["later"]);
});

test("keeps two sources pending at the deadline as named skips", async () => {
  const a = deferred();
  const b = deferred();
  const timer = controlledTimer();
  const run = searchAllSourcesWithProgress(
    [
      { source: "a", search: () => a.promise },
      { source: "b", search: () => b.promise },
    ],
    "query",
    { timeLimitMs: 100, startTimer: timer.startTimer },
  );
  timer.fire();
  const snapshot = run.snapshot();
  assert.deepEqual(snapshot, {
    found: [],
    skipped: [
      { source: "a", reason: "timeout", message: "Source search timed out." },
      { source: "b", reason: "timeout", message: "Source search timed out." },
    ],
    pending: [],
    cancelled: false,
  });
  assert.deepEqual(await run.result, {
    found: [],
    skipped: snapshot.skipped,
  });
  a.resolve({ ok: true, results: ["late"] });
  b.resolve({ ok: true, results: ["late"] });
  await flush();
  assert.deepEqual(run.snapshot(), snapshot);
});

test("caller cancellation rejects and clears genuinely pending sources", async () => {
  const pending = deferred();
  const timer = controlledTimer();
  const controller = new AbortController();
  const run = searchAllSourcesWithProgress(
    [{ source: "pending", search: () => pending.promise }],
    "query",
    {
      timeLimitMs: 100,
      startTimer: timer.startTimer,
      signal: controller.signal,
    },
  );
  const reason = new Error("caller stopped");
  const rejected = assert.rejects(run.result, (error) => error === reason);
  controller.abort(reason);
  await rejected;
  assert.deepEqual(run.snapshot(), {
    found: [],
    skipped: [],
    pending: [],
    cancelled: true,
  });
  assert.equal(timer.clears, 1);
  pending.resolve({ ok: true, results: ["late"] });
  await flush();
  assert.equal(run.snapshot().cancelled, true);
  assert.deepEqual(run.snapshot().found, []);
});
