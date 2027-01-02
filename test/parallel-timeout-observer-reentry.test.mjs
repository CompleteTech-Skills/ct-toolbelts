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

async function flushMicrotasks(turns = 6) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function fakeTimers() {
  let nextId = 0;
  const active = new Map();
  const cleared = [];
  const delays = [];
  return {
    active,
    cleared,
    delays,
    start(callback, ms) {
      const id = ++nextId;
      active.set(id, { callback, ms });
      delays.push({ id, ms });
      return () => {
        if (active.delete(id)) cleared.push(id);
      };
    },
    fire(id) {
      const timer = active.get(id);
      assert.ok(timer, `timer ${id} should be active`);
      timer.callback();
    },
  };
}

async function trackUnhandledRejections(run) {
  const unhandled = [];
  const onUnhandled = (reason) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    await run();
    await flushMicrotasks();
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}

async function runReentryScenario({
  pendingOrder,
  secondOutcome = "complete",
  secondSyncError = false,
}) {
  await trackUnhandledRejections(async () => {
    const timers = fakeTimers();
    const firstCaller = new AbortController();
    const secondCaller = new AbortController();

    const firstPending = {
      resolveOnAbort: deferred(),
      rejectOnAbort: deferred(),
    };
    const secondPending = new Map();
    const signals = { first: new Map(), second: new Map() };
    const abortCounts = { first: new Map(), second: new Map() };
    const calls = [];
    const outcomes = { first: [], second: [] };

    const pendingDefs = {
      resolveOnAbort: {
        name: "pending-resolve",
        handleFirstAbort(signal) {
          signal.addEventListener(
            "abort",
            () => {
              abortCounts.first.set(
                "pending-resolve",
                (abortCounts.first.get("pending-resolve") ?? 0) + 1,
              );
              firstPending.resolveOnAbort.resolve({
                ok: true,
                results: ["stale-resolved"],
                more: true,
              });
            },
            { once: true },
          );
        },
      },
      rejectOnAbort: {
        name: "pending-reject",
        handleFirstAbort(signal) {
          signal.addEventListener(
            "abort",
            () => {
              abortCounts.first.set(
                "pending-reject",
                (abortCounts.first.get("pending-reject") ?? 0) + 1,
              );
              firstPending.rejectOnAbort.reject(
                new Error("stale abort rejection"),
              );
            },
            { once: true },
          );
        },
      },
    };

    const orderedPendingNames = pendingOrder.map(
      (key) => pendingDefs[key].name,
    );
    const sourceSpecs = [
      { key: "paged", name: "paged" },
      { key: "skipped", name: "skipped" },
      ...pendingOrder.map((key) => ({ key, name: pendingDefs[key].name })),
    ];

    const sources = sourceSpecs.map(({ key, name }) => ({
      source: name,
      search(query, signal) {
        calls.push(`${query}:${name}`);
        signals[query].set(name, signal);

        if (query === "first") {
          if (key === "paged") {
            return Promise.resolve({
              ok: true,
              results: ["first-paged"],
              more: true,
            });
          }
          if (key === "skipped") {
            return Promise.resolve({
              ok: false,
              kind: "offline",
              message: "raw first offline detail",
            });
          }
          pendingDefs[key].handleFirstAbort(signal);
          return firstPending[key].promise;
        }

        signal.addEventListener(
          "abort",
          () => {
            abortCounts.second.set(
              name,
              (abortCounts.second.get(name) ?? 0) + 1,
            );
          },
          { once: true },
        );
        if (secondSyncError && key === "skipped") {
          throw new Error("private second sync error");
        }
        const reply = deferred();
        secondPending.set(name, reply);
        return reply.promise;
      },
    }));

    let secondPromise;
    let reenteredCount = 0;

    const firstPromise = searchAllSources(sources, "first", {
      timeLimitMs: 100,
      startTimer: timers.start,
      signal: firstCaller.signal,
      onSource(outcome) {
        outcomes.first.push(outcome);
        if (
          outcome.status === "skipped" &&
          outcome.reason === "timeout" &&
          reenteredCount === 0
        ) {
          reenteredCount += 1;
          secondPromise = searchAllSources(sources, "second", {
            timeLimitMs: 250,
            startTimer: timers.start,
            signal: secondCaller.signal,
            onSource(secondOutcomeEntry) {
              outcomes.second.push(secondOutcomeEntry);
            },
          });
        }
      },
    });

    // Wait for non-pending sources in the first search to finish.
    await flushMicrotasks();
    assert.equal(secondPromise, undefined);
    assert.deepEqual(
      outcomes.first.map(({ status, source }) => [status, source]),
      [
        ["found", "paged"],
        ["skipped", "skipped"],
      ],
    );
    assert.equal(timers.active.size, 1);

    // Manually fire the first search deadline.
    timers.fire(1);

    assert.ok(secondPromise, "first timeout notification starts second search");
    assert.equal(reenteredCount, 1);
    assert.deepEqual(timers.delays, [
      { id: 1, ms: 100 },
      { id: 2, ms: 250 },
    ]);
    assert.deepEqual(timers.cleared, [1]);
    assert.deepEqual([...timers.active.keys()], [2]);

    const firstResult = await firstPromise;

    // One terminal outcome per source in the first completed search.
    assert.equal(outcomes.first.length, sourceSpecs.length);
    assert.deepEqual(
      outcomes.first.map(({ source }) => source).sort(),
      sourceSpecs.map(({ name }) => name).sort(),
    );
    assert.deepEqual(firstResult, {
      found: [{ source: "paged", results: ["first-paged"], more: true }],
      skipped: [
        {
          source: "skipped",
          reason: "offline",
          message: "Source is offline.",
        },
        ...orderedPendingNames.map((name) => ({
          source: name,
          reason: "timeout",
          message: "Source search timed out.",
        })),
      ],
    });

    // Every source in the second search received a fresh, independent signal.
    for (const { name } of sourceSpecs) {
      const firstSignal = signals.first.get(name);
      const secondSignal = signals.second.get(name);
      assert.ok(firstSignal);
      assert.ok(secondSignal);
      assert.notStrictEqual(secondSignal, firstSignal);
      assert.equal(secondSignal.aborted, false);
    }
    assert.equal(signals.first.get("paged").aborted, false);
    assert.equal(signals.first.get("skipped").aborted, false);
    for (const name of orderedPendingNames) {
      assert.equal(signals.first.get(name).aborted, true);
      assert.equal(abortCounts.first.get(name), 1);
    }

    // Late/old answers already settled during abort must not leak into second search.
    await flushMicrotasks();
    assert.equal(outcomes.first.length, sourceSpecs.length);
    assert.equal(
      outcomes.second.length,
      secondSyncError ? 1 : 0,
      "old answers must not trigger second search outcomes",
    );

    // Resolve the second search in a mixed order and verify isolation.
    secondPending.get(orderedPendingNames[1]).resolve({
      ok: true,
      results: [`second-${orderedPendingNames[1]}`],
      more: false,
    });
    if (!secondSyncError) {
      secondPending.get("skipped").resolve({
        ok: true,
        results: ["second-skipped-recovered"],
        more: true,
      });
    }
    secondPending.get("paged").resolve({
      ok: false,
      kind: "limit-reached",
      message: "raw second limit detail",
    });

    await flushMicrotasks();
    if (secondOutcome === "complete") {
      secondPending.get(orderedPendingNames[0]).resolve({
        ok: true,
        results: [`second-${orderedPendingNames[0]}`],
        more: true,
      });
    } else {
      timers.fire(2);
    }

    const secondResult = await secondPromise;
    assert.equal(timers.active.size, 0);
    assert.deepEqual(timers.cleared, [1, 2]);
    assert.equal(outcomes.first.length, sourceSpecs.length);
    assert.equal(outcomes.second.length, sourceSpecs.length);
    assert.deepEqual(
      outcomes.second.map(({ source }) => source).sort(),
      sourceSpecs.map(({ name }) => name).sort(),
    );

    const expectedSecondFound = [];
    if (!secondSyncError) {
      expectedSecondFound.push({
        source: "skipped",
        results: ["second-skipped-recovered"],
        more: true,
      });
    }
    for (const name of orderedPendingNames) {
      if (name === orderedPendingNames[0] && secondOutcome === "timeout") {
        continue;
      }
      expectedSecondFound.push({
        source: name,
        results: [`second-${name}`],
        more: name === orderedPendingNames[0],
      });
    }
    const expectedSecondSkipped = [
      {
        source: "paged",
        reason: "limit-reached",
        message: "Source rate limit reached.",
      },
      ...(secondSyncError
        ? [
            {
              source: "skipped",
              reason: "error",
              message: "Source search failed.",
            },
          ]
        : []),
      ...(secondOutcome === "timeout"
        ? [
            {
              source: orderedPendingNames[0],
              reason: "timeout",
              message: "Source search timed out.",
            },
          ]
        : []),
    ];
    assert.deepEqual(secondResult, {
      found: expectedSecondFound,
      skipped: expectedSecondSkipped,
    });
    assert.deepEqual(calls, [
      ...sourceSpecs.map(({ name }) => `first:${name}`),
      ...sourceSpecs.map(({ name }) => `second:${name}`),
    ]);
    assert.equal(
      abortCounts.second.get(orderedPendingNames[0]) ?? 0,
      secondOutcome === "timeout" ? 1 : 0,
    );
    assert.equal(abortCounts.second.get(orderedPendingNames[1]) ?? 0, 0);
  });
}

test("first timeout notification re-enters searchAllSources with coherent first and second results", async (t) => {
  await t.test(
    "resolve-on-abort then reject-on-abort with second search completing",
    async () => {
      await runReentryScenario({
        pendingOrder: ["resolveOnAbort", "rejectOnAbort"],
        secondOutcome: "complete",
      });
    },
  );

  await t.test(
    "reject-on-abort then resolve-on-abort with second search completing",
    async () => {
      await runReentryScenario({
        pendingOrder: ["rejectOnAbort", "resolveOnAbort"],
        secondOutcome: "complete",
      });
    },
  );

  await t.test(
    "reject-on-abort then resolve-on-abort with second search timing out independently",
    async () => {
      await runReentryScenario({
        pendingOrder: ["rejectOnAbort", "resolveOnAbort"],
        secondOutcome: "timeout",
      });
    },
  );

  await t.test(
    "sync error in second search stays isolated from timed-out first search",
    async () => {
      await runReentryScenario({
        pendingOrder: ["resolveOnAbort", "rejectOnAbort"],
        secondOutcome: "complete",
        secondSyncError: true,
      });
    },
  );
});

test("old answers arriving mid-second-search do not alter either search result or notifications", async () => {
  await trackUnhandledRejections(async () => {
    const timers = fakeTimers();
    const firstPending = {
      slowResolve: deferred(),
      slowReject: deferred(),
    };
    const secondPending = new Map();
    const firstSignals = new Map();
    const secondSignals = new Map();
    const firstNotifications = [];
    const secondNotifications = [];
    const sources = [
      {
        source: "paged",
        search(query, signal) {
          (query === "first" ? firstSignals : secondSignals).set(
            "paged",
            signal,
          );
          if (query === "first") {
            return Promise.resolve({
              ok: true,
              results: ["p1"],
              more: true,
            });
          }
          const d = deferred();
          secondPending.set("paged", d);
          return d.promise;
        },
      },
      {
        source: "skipped",
        search(query, signal) {
          (query === "first" ? firstSignals : secondSignals).set(
            "skipped",
            signal,
          );
          if (query === "first") {
            return Promise.resolve({
              ok: false,
              kind: "sign-in-needed",
              message: "raw sign-in detail",
            });
          }
          const d = deferred();
          secondPending.set("skipped", d);
          return d.promise;
        },
      },
      {
        source: "late-resolve",
        search(query, signal) {
          (query === "first" ? firstSignals : secondSignals).set(
            "late-resolve",
            signal,
          );
          if (query === "first") return firstPending.slowResolve.promise;
          const d = deferred();
          secondPending.set("late-resolve", d);
          return d.promise;
        },
      },
      {
        source: "late-reject",
        search(query, signal) {
          (query === "first" ? firstSignals : secondSignals).set(
            "late-reject",
            signal,
          );
          if (query === "first") return firstPending.slowReject.promise;
          const d = deferred();
          secondPending.set("late-reject", d);
          return d.promise;
        },
      },
    ];

    let secondPromise;
    const firstPromise = searchAllSources(sources, "first", {
      timeLimitMs: 50,
      startTimer: timers.start,
      onSource(outcome) {
        firstNotifications.push(outcome);
        if (
          outcome.status === "skipped" &&
          outcome.reason === "timeout" &&
          !secondPromise
        ) {
          secondPromise = searchAllSources(sources, "second", {
            timeLimitMs: 200,
            startTimer: timers.start,
            onSource(entry) {
              secondNotifications.push(entry);
            },
          });
        }
      },
    });

    await flushMicrotasks();
    timers.fire(1);

    const firstResult = await firstPromise;
    const firstSnapshot = structuredClone(firstResult);

    // Now let the old answers arrive while the second search is still pending.
    firstPending.slowResolve.resolve({
      ok: true,
      results: ["old-late-value"],
      more: true,
    });
    firstPending.slowReject.reject(new Error("old-late-rejection"));
    await flushMicrotasks();

    assert.deepEqual(firstResult, firstSnapshot);
    assert.equal(firstNotifications.length, 4);
    assert.equal(secondNotifications.length, 0);
    assert.deepEqual([...timers.active.keys()], [2]);

    for (const name of ["paged", "skipped", "late-resolve", "late-reject"]) {
      assert.notStrictEqual(secondSignals.get(name), firstSignals.get(name));
      assert.equal(secondSignals.get(name).aborted, false);
    }

    secondPending.get("late-reject").resolve({
      ok: true,
      results: ["new-reject-source"],
      more: false,
    });
    secondPending.get("paged").resolve({
      ok: true,
      results: ["new-paged"],
      more: false,
    });
    secondPending.get("skipped").resolve({
      ok: true,
      results: ["new-skipped"],
      more: false,
    });
    secondPending.get("late-resolve").resolve({
      ok: true,
      results: ["new-resolve-source"],
      more: false,
    });

    const secondResult = await secondPromise;
    assert.deepEqual(secondResult, {
      found: [
        { source: "paged", results: ["new-paged"], more: false },
        { source: "skipped", results: ["new-skipped"], more: false },
        {
          source: "late-resolve",
          results: ["new-resolve-source"],
          more: false,
        },
        {
          source: "late-reject",
          results: ["new-reject-source"],
          more: false,
        },
      ],
      skipped: [],
    });
    assert.equal(firstNotifications.length, 4);
    assert.equal(secondNotifications.length, 4);
    assert.equal(timers.active.size, 0);
    assert.deepEqual(timers.cleared, [1, 2]);
  });
});
