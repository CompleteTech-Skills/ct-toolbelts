import assert from "node:assert/strict";
import test from "node:test";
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

async function flushMicrotasks(turns = 4) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function createManualTimers() {
  const timers = [];
  let active = 0;
  return {
    timers,
    activeCount: () => active,
    startTimer(callback, ms) {
      let cleared = false;
      const entry = { callback, ms, cleared: 0 };
      timers.push(entry);
      active += 1;
      return () => {
        if (cleared) return;
        cleared = true;
        entry.cleared += 1;
        active -= 1;
      };
    },
    fire(index) {
      const entry = timers[index];
      assert.ok(entry, `expected manual timer at index ${index}`);
      entry.callback();
    },
  };
}

const TIMEOUT_SKIP = {
  source: "paged",
  reason: "timeout",
  message: "Source search timed out.",
};

for (const { label, staleMore, retryMore } of [
  {
    label: "stale more=true and retry more=false",
    staleMore: true,
    retryMore: false,
  },
  {
    label: "stale more=false and retry more=true",
    staleMore: false,
    retryMore: true,
  },
]) {
  test(`late first page reply arriving during retry stays skipped (${label})`, async () => {
    const timers = createManualTimers();
    const fastPage1 = deferred();
    const fastPage2 = deferred();
    const oldPage = deferred();
    const retryPage = deferred();
    const calls = [];
    const signals = [];

    const sources = [
      {
        source: "fast",
        search(input) {
          calls.push(["fast", input.page]);
          return input.page === 1 ? fastPage1.promise : fastPage2.promise;
        },
      },
      {
        source: "paged",
        search(input, signal) {
          calls.push(["paged", input.page]);
          signals.push(signal);
          // First request ignores abort so its late answer can still arrive.
          return signals.length === 1 ? oldPage.promise : retryPage.promise;
        },
      },
    ];

    const firstProgress = [];
    const firstCall = searchAllSources(
      sources,
      { text: "query", page: 1 },
      {
        timeLimitMs: 100,
        startTimer: timers.startTimer,
        onSource: (outcome) => firstProgress.push(outcome),
      },
    );

    assert.deepEqual(calls, [
      ["fast", 1],
      ["paged", 1],
    ]);
    assert.equal(timers.activeCount(), 1);
    assert.equal(timers.timers[0].ms, 100);

    fastPage1.resolve({
      ok: true,
      results: ["fast-page-1"],
      more: true,
    });
    await flushMicrotasks();

    assert.deepEqual(firstProgress, [
      {
        status: "found",
        source: "fast",
        results: ["fast-page-1"],
        more: true,
      },
    ]);
    assert.equal(signals[0].aborted, false);

    // Timeout the first page and immediately start the second page request.
    timers.fire(0);

    const retryProgress = [];
    const retryCall = searchAllSources(
      sources,
      { text: "query", page: 2 },
      {
        timeLimitMs: 100,
        startTimer: timers.startTimer,
        onSource: (outcome) => retryProgress.push(outcome),
      },
    );

    const firstResult = await firstCall;
    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, false);
    assert.equal(timers.timers[0].cleared, 1);
    assert.equal(timers.activeCount(), 1);
    assert.equal(timers.timers[1].ms, 100);
    assert.deepEqual(calls, [
      ["fast", 1],
      ["paged", 1],
      ["fast", 2],
      ["paged", 2],
    ]);

    const expectedFirstResult = {
      found: [{ source: "fast", results: ["fast-page-1"], more: true }],
      skipped: [TIMEOUT_SKIP],
    };
    const expectedFirstProgress = [
      {
        status: "found",
        source: "fast",
        results: ["fast-page-1"],
        more: true,
      },
      { status: "skipped", ...TIMEOUT_SKIP },
    ];
    assert.deepEqual(firstResult, expectedFirstResult);
    assert.deepEqual(firstProgress, expectedFirstProgress);

    fastPage2.resolve({
      ok: true,
      results: ["fast-page-2"],
      more: false,
    });
    await flushMicrotasks();

    assert.deepEqual(retryProgress, [
      {
        status: "found",
        source: "fast",
        results: ["fast-page-2"],
        more: false,
      },
    ]);

    // Resolve the timed-out first page while the retry is still pending.
    oldPage.resolve({
      ok: true,
      results: ["stale-page-1"],
      more: staleMore,
    });
    await flushMicrotasks();

    assert.deepEqual(firstResult, expectedFirstResult);
    assert.deepEqual(firstProgress, expectedFirstProgress);
    assert.deepEqual(retryProgress, [
      {
        status: "found",
        source: "fast",
        results: ["fast-page-2"],
        more: false,
      },
    ]);

    // Resolve the retry with distinct rows and a different continuation flag.
    retryPage.resolve({
      ok: true,
      results: ["retry-page-2-a", "retry-page-2-b"],
      more: retryMore,
    });
    const retryResult = await retryCall;

    assert.equal(timers.timers[1].cleared, 1);
    assert.equal(timers.activeCount(), 0);
    assert.deepEqual(firstResult, expectedFirstResult);
    assert.deepEqual(firstProgress, expectedFirstProgress);
    assert.deepEqual(retryProgress, [
      {
        status: "found",
        source: "fast",
        results: ["fast-page-2"],
        more: false,
      },
      {
        status: "found",
        source: "paged",
        results: ["retry-page-2-a", "retry-page-2-b"],
        more: retryMore,
      },
    ]);
    assert.deepEqual(retryResult, {
      found: [
        { source: "fast", results: ["fast-page-2"], more: false },
        {
          source: "paged",
          results: ["retry-page-2-a", "retry-page-2-b"],
          more: retryMore,
        },
      ],
      skipped: [],
    });
    assert.deepEqual(calls, [
      ["fast", 1],
      ["paged", 1],
      ["fast", 2],
      ["paged", 2],
    ]);
  });
}

test("late rejection from timed-out first page during retry does not alter either call", async () => {
  const timers = createManualTimers();
  const oldPage = deferred();
  const retryPage = deferred();
  let pagedAttempts = 0;

  const sources = [
    {
      source: "fast",
      search(input) {
        return Promise.resolve({
          ok: true,
          results: [`fast-page-${input.page}`],
          more: input.page === 1,
        });
      },
    },
    {
      source: "paged",
      search() {
        pagedAttempts += 1;
        return pagedAttempts === 1 ? oldPage.promise : retryPage.promise;
      },
    },
  ];

  const firstProgress = [];
  const firstCall = searchAllSources(
    sources,
    { text: "query", page: 1 },
    {
      timeLimitMs: 50,
      startTimer: timers.startTimer,
      onSource: (outcome) => firstProgress.push(outcome),
    },
  );
  await flushMicrotasks();

  timers.fire(0);

  const retryProgress = [];
  const retryCall = searchAllSources(
    sources,
    { text: "query", page: 2 },
    {
      timeLimitMs: 50,
      startTimer: timers.startTimer,
      onSource: (outcome) => retryProgress.push(outcome),
    },
  );

  const firstResult = await firstCall;
  oldPage.reject(new Error("late failure"));
  await flushMicrotasks();

  const expectedFirstResult = {
    found: [{ source: "fast", results: ["fast-page-1"], more: true }],
    skipped: [TIMEOUT_SKIP],
  };
  assert.deepEqual(firstResult, expectedFirstResult);
  assert.deepEqual(firstProgress, [
    { status: "found", source: "fast", results: ["fast-page-1"], more: true },
    { status: "skipped", ...TIMEOUT_SKIP },
  ]);

  retryPage.resolve({
    ok: true,
    results: ["retry-page-2"],
    more: false,
  });
  const retryResult = await retryCall;

  assert.equal(timers.activeCount(), 0);
  assert.deepEqual(firstResult, expectedFirstResult);
  assert.deepEqual(retryProgress, [
    { status: "found", source: "fast", results: ["fast-page-2"], more: false },
    {
      status: "found",
      source: "paged",
      results: ["retry-page-2"],
      more: false,
    },
  ]);
  assert.deepEqual(retryResult, {
    found: [
      { source: "fast", results: ["fast-page-2"], more: false },
      { source: "paged", results: ["retry-page-2"], more: false },
    ],
    skipped: [],
  });
});
