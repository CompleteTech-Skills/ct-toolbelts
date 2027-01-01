import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const RETRY_AT = 1_800_000_060_000;
const SOURCE_NAMES = [
  "empty",
  "paged",
  "limited",
  "offline",
  "rejected",
  "late",
];

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

function controlledTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: 0, fired: 0 };
      timers.push(timer);
      return () => {
        timer.cleared += 1;
      };
    },
    fire() {
      const timer = timers[0];
      assert.ok(timer);
      timer.fired += 1;
      timer.callback();
    },
  };
}

function makeSources(pending) {
  return SOURCE_NAMES.map((source) => ({
    source,
    search() {
      return pending.get(source).promise;
    },
  }));
}

function indexBySource(entries) {
  return new Map(entries.map((entry) => [entry.source, entry]));
}

async function runOrder(completionOrder) {
  const pending = new Map(SOURCE_NAMES.map((name) => [name, deferred()]));
  const timer = controlledTimer();
  const observed = [];
  const search = searchAllSources(makeSources(pending), "query", {
    timeLimitMs: 500,
    startTimer: timer.startTimer,
    onSource(outcome) {
      observed.push(outcome);
    },
  });

  const answers = new Map([
    ["empty", { ok: true, results: [] }],
    ["paged", { ok: true, results: [{ id: "row-1" }], more: true }],
    [
      "limited",
      {
        ok: false,
        kind: "limit-reached",
        message: "connector wording is normalized",
        retryAt: RETRY_AT,
      },
    ],
    ["offline", { ok: false, kind: "offline", message: "ignored text" }],
  ]);
  for (const source of completionOrder) {
    if (source === "rejected")
      pending.get(source).reject(new Error("synthetic"));
    else pending.get(source).resolve(answers.get(source));
    await flushMicrotasks();
  }

  assert.equal(observed.length, completionOrder.length);
  timer.fire();
  const result = await search;
  pending.get("late").resolve({
    ok: false,
    kind: "sign-in-needed",
    message: "late failure",
    retryAt: RETRY_AT + 1,
  });
  await flushMicrotasks();
  return { result, observed, timer };
}

test("onSource skip details match final skips across completion orders and timeout", async () => {
  const orders = [
    ["empty", "paged", "limited", "offline", "rejected"],
    ["rejected", "offline", "limited", "paged", "empty"],
  ];

  for (const completionOrder of orders) {
    const { result, observed, timer } = await runOrder(completionOrder);
    assert.deepEqual(
      observed.map(({ source }) => source),
      [...completionOrder, "late"],
    );
    assert.equal(timer.timers.length, 1);
    assert.equal(timer.timers[0].ms, 500);
    assert.equal(timer.timers[0].fired, 1);
    assert.equal(timer.timers[0].cleared, 1);

    const progress = indexBySource(observed);
    const skipped = indexBySource(result.skipped);
    assert.deepEqual(
      [...skipped.keys()],
      SOURCE_NAMES.filter(
        (source) =>
          source === "limited" ||
          source === "offline" ||
          source === "rejected" ||
          source === "late",
      ),
    );
    for (const source of skipped.keys()) {
      const { status: _status, ...progressSkip } = progress.get(source);
      assert.deepEqual(progressSkip, skipped.get(source));
    }
    assert.deepEqual(skipped.get("limited"), {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: RETRY_AT,
    });
    assert.deepEqual(skipped.get("offline"), {
      source: "offline",
      reason: "offline",
      message: "Source is offline.",
    });
    assert.deepEqual(skipped.get("rejected"), {
      source: "rejected",
      reason: "error",
      message: "Source search failed.",
    });
    assert.deepEqual(skipped.get("late"), {
      source: "late",
      reason: "timeout",
      message: "Source search timed out.",
    });

    const found = indexBySource(result.found);
    assert.deepEqual(found.get("empty"), {
      source: "empty",
      results: [],
      more: false,
    });
    assert.deepEqual(found.get("paged"), {
      source: "paged",
      results: [{ id: "row-1" }],
      more: true,
    });
    assert.equal(observed.filter(({ source }) => source === "late").length, 1);
    assert.equal(observed.length, SOURCE_NAMES.length);
  }
});

test("caller cancellation rejects without terminal observations for pending sources", async () => {
  const pending = new Map(SOURCE_NAMES.map((name) => [name, deferred()]));
  const timer = controlledTimer();
  const observed = [];
  const controller = new AbortController();
  const reason = new Error("caller cancelled");
  const search = searchAllSources(makeSources(pending), "query", {
    timeLimitMs: 500,
    signal: controller.signal,
    startTimer: timer.startTimer,
    onSource(outcome) {
      observed.push(outcome);
    },
  });

  pending.get("empty").resolve({ ok: true, results: [] });
  await flushMicrotasks();
  controller.abort(reason);
  await assert.rejects(search, (error) => error === reason);
  pending.get("late").resolve({ ok: true, results: [{ id: "late" }] });
  await flushMicrotasks();

  assert.deepEqual(observed, [
    { status: "found", source: "empty", results: [], more: false },
  ]);
  assert.equal(timer.timers[0].cleared, 1);
});
