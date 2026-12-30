import assert from "node:assert/strict";
import test from "node:test";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

const SOURCE_NAMES = ["alpha", "beta", "gamma", "delta"];
const START_PAGES = [1, 2, 4, 7];
const BASE_OUTCOMES = [
  "sync-throw",
  "async-reject",
  "immediate-success",
  "deadline-pending",
];
const TIME_LIMIT_MS = 100;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function controlledTimer(expectedMs) {
  let callback;
  let calls = 0;
  let cleared = 0;
  let fired = false;
  return {
    get calls() {
      return calls;
    },
    get cleared() {
      return cleared;
    },
    get fired() {
      return fired;
    },
    startTimer(cb, ms) {
      assert.equal(ms, expectedMs);
      calls += 1;
      callback = cb;
      return () => {
        cleared += 1;
      };
    },
    fire() {
      assert.equal(calls, 1);
      assert.equal(fired, false);
      fired = true;
      callback();
    },
  };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function rotate(items, shift) {
  return items.map((_, index) => items[(index + shift) % items.length]);
}

function earlierResultsFor(name, startPage) {
  return [`${name}-p1`, `${name}-p${startPage}`];
}

function nextResultFor(name, nextPage) {
  return `${name}-p${nextPage}`;
}

function buildInitialState() {
  return {
    progress: SOURCE_NAMES.map((name, index) => ({
      source: name,
      page: START_PAGES[index],
      results: earlierResultsFor(name, START_PAGES[index]),
      more: true,
    })),
    skipped: [],
  };
}

function expectedReason(outcome) {
  return outcome === "deadline-pending"
    ? { reason: "timeout", message: "Source search timed out." }
    : { reason: "error", message: "Source search failed." };
}

test("rotates synchronous failure with async rejection, immediate success, and deadline timeout across continuation pages", async () => {
  for (let shift = 0; shift < SOURCE_NAMES.length; shift += 1) {
    const outcomes = rotate(BASE_OUTCOMES, shift);
    const timer = controlledTimer(TIME_LIMIT_MS);
    const callerController = new AbortController();
    const starts = [];
    const handles = new Map();

    const sources = SOURCE_NAMES.map((name, index) => {
      const outcome = outcomes[index];
      const gate = deferred();
      const record = {
        name,
        outcome,
        gate,
        called: 0,
        receivedInput: undefined,
        signal: undefined,
      };
      handles.set(name, record);

      return {
        source: name,
        search(input, signal) {
          record.called += 1;
          record.receivedInput = { ...input };
          record.signal = signal;
          starts.push(name);

          if (outcome === "sync-throw") {
            throw new Error(`private sync failure from ${name}`);
          }
          if (outcome === "immediate-success") {
            return Promise.resolve({
              ok: true,
              results: [nextResultFor(name, input.page)],
              more: true,
            });
          }
          return gate.promise;
        },
      };
    });

    const initialState = buildInitialState();
    const snapshot = structuredClone(initialState);
    let settled = false;

    const pending = continueSourcePages(
      sources,
      { text: "synthetic-query", limit: 5, page: 99 },
      initialState,
      {
        timeLimitMs: TIME_LIMIT_MS,
        startTimer: timer.startTimer,
        signal: callerController.signal,
      },
    ).then((value) => {
      settled = true;
      return value;
    });

    assert.deepEqual(starts, SOURCE_NAMES);
    for (let i = 0; i < SOURCE_NAMES.length; i += 1) {
      const name = SOURCE_NAMES[i];
      const record = handles.get(name);
      assert.equal(record.called, 1);
      assert.deepEqual(record.receivedInput, {
        text: "synthetic-query",
        limit: 5,
        page: START_PAGES[i] + 1,
      });
    }

    await flushMicrotasks();
    assert.equal(settled, false);
    assert.equal(timer.calls, 1);
    assert.equal(timer.cleared, 0);

    const asyncRejectName = SOURCE_NAMES[outcomes.indexOf("async-reject")];
    const deadlineName = SOURCE_NAMES[outcomes.indexOf("deadline-pending")];
    const syncThrowName = SOURCE_NAMES[outcomes.indexOf("sync-throw")];
    const successName = SOURCE_NAMES[outcomes.indexOf("immediate-success")];

    handles
      .get(asyncRejectName)
      .gate.reject(
        new Error(`private async rejection from ${asyncRejectName}`),
      );
    await flushMicrotasks();

    assert.equal(settled, false);
    assert.equal(timer.cleared, 0);
    assert.equal(handles.get(deadlineName).signal.aborted, false);
    assert.equal(handles.get(syncThrowName).signal.aborted, false);
    assert.equal(handles.get(asyncRejectName).signal.aborted, false);
    assert.equal(handles.get(successName).signal.aborted, false);

    timer.fire();
    assert.equal(handles.get(deadlineName).signal.aborted, true);
    assert.equal(handles.get(syncThrowName).signal.aborted, false);
    assert.equal(handles.get(asyncRejectName).signal.aborted, false);
    assert.equal(handles.get(successName).signal.aborted, false);

    const result = await pending;
    assert.equal(settled, true);
    assert.equal(timer.cleared, 1);
    assert.equal(callerController.signal.aborted, false);

    // Late resolution after timeout must not alter the settled result.
    handles.get(deadlineName).gate.resolve({
      ok: true,
      results: ["late-result"],
      more: true,
    });
    await flushMicrotasks();

    const expectedFound = SOURCE_NAMES.map((name, index) => {
      const startPage = START_PAGES[index];
      const earlier = earlierResultsFor(name, startPage);
      if (outcomes[index] === "immediate-success") {
        return {
          source: name,
          results: [...earlier, nextResultFor(name, startPage + 1)],
          more: true,
        };
      }
      return {
        source: name,
        results: earlier,
        more: false,
      };
    });
    assert.deepEqual(result.found, expectedFound);

    const expectedProgress = SOURCE_NAMES.map((name, index) => {
      const startPage = START_PAGES[index];
      const earlier = earlierResultsFor(name, startPage);
      if (outcomes[index] === "immediate-success") {
        return {
          source: name,
          page: startPage + 1,
          results: [...earlier, nextResultFor(name, startPage + 1)],
          more: true,
        };
      }
      return {
        source: name,
        page: startPage,
        results: earlier,
        more: false,
      };
    });
    assert.deepEqual(result.progress, expectedProgress);

    const failedNames = SOURCE_NAMES.filter(
      (_, index) => outcomes[index] !== "immediate-success",
    );
    assert.equal(result.skipped.length, failedNames.length);
    assert.equal(
      new Set(result.skipped.map((entry) => entry.source)).size,
      failedNames.length,
    );
    for (const name of failedNames) {
      const outcome = outcomes[SOURCE_NAMES.indexOf(name)];
      const matching = result.skipped.filter((entry) => entry.source === name);
      assert.deepEqual(matching, [
        {
          source: name,
          ...expectedReason(outcome),
        },
      ]);
    }
    assert.equal(
      result.skipped.some((entry) => entry.source === successName),
      false,
    );
    assert.equal(JSON.stringify(result).includes("private"), false);
    assert.deepEqual(initialState, snapshot);
  }

  // Repeat with all four sources completing normally to catch leftover timers or cancellation.
  const healthyTimer = controlledTimer(TIME_LIMIT_MS);
  const healthyCaller = new AbortController();
  const healthyStarts = [];
  const healthyHandles = new Map();
  const healthySources = SOURCE_NAMES.map((name, index) => {
    const gate = deferred();
    const record = {
      name,
      gate,
      called: 0,
      receivedInput: undefined,
      signal: undefined,
    };
    healthyHandles.set(name, record);
    return {
      source: name,
      search(input, signal) {
        record.called += 1;
        record.receivedInput = { ...input };
        record.signal = signal;
        healthyStarts.push(name);
        if (index === 0) {
          return Promise.resolve({
            ok: true,
            results: [nextResultFor(name, input.page)],
            more: false,
          });
        }
        return gate.promise;
      },
    };
  });

  const healthyInitial = buildInitialState();
  let healthySettled = false;
  const healthyPending = continueSourcePages(
    healthySources,
    { text: "synthetic-query", limit: 5, page: 99 },
    healthyInitial,
    {
      timeLimitMs: TIME_LIMIT_MS,
      startTimer: healthyTimer.startTimer,
      signal: healthyCaller.signal,
    },
  ).then((value) => {
    healthySettled = true;
    return value;
  });

  assert.deepEqual(healthyStarts, SOURCE_NAMES);
  assert.equal(healthyTimer.calls, 1);
  assert.equal(healthyTimer.cleared, 0);

  for (let i = SOURCE_NAMES.length - 1; i >= 1; i -= 1) {
    const name = SOURCE_NAMES[i];
    const nextPage = START_PAGES[i] + 1;
    healthyHandles.get(name).gate.resolve({
      ok: true,
      results: [nextResultFor(name, nextPage)],
      more: false,
    });
    await flushMicrotasks();
    if (i > 1) {
      assert.equal(healthySettled, false);
      assert.equal(healthyTimer.cleared, 0);
    }
  }

  const healthyResult = await healthyPending;
  assert.equal(healthySettled, true);
  assert.equal(healthyTimer.calls, 1);
  assert.equal(healthyTimer.fired, false);
  assert.equal(healthyTimer.cleared, 1);
  assert.equal(healthyCaller.signal.aborted, false);

  for (let i = 0; i < SOURCE_NAMES.length; i += 1) {
    const name = SOURCE_NAMES[i];
    const record = healthyHandles.get(name);
    assert.equal(record.called, 1);
    assert.equal(record.signal.aborted, false);
    assert.deepEqual(record.receivedInput, {
      text: "synthetic-query",
      limit: 5,
      page: START_PAGES[i] + 1,
    });
  }

  assert.deepEqual(
    healthyResult.found,
    SOURCE_NAMES.map((name, index) => ({
      source: name,
      results: [
        ...earlierResultsFor(name, START_PAGES[index]),
        nextResultFor(name, START_PAGES[index] + 1),
      ],
      more: false,
    })),
  );
  assert.deepEqual(
    healthyResult.progress,
    SOURCE_NAMES.map((name, index) => ({
      source: name,
      page: START_PAGES[index] + 1,
      results: [
        ...earlierResultsFor(name, START_PAGES[index]),
        nextResultFor(name, START_PAGES[index] + 1),
      ],
      more: false,
    })),
  );
  assert.deepEqual(healthyResult.skipped, []);
});

test("isolates a connector whose search property throws before invocation", async () => {
  const timer = controlledTimer(TIME_LIMIT_MS);
  const deadlineGate = deferred();
  const rejectGate = deferred();
  const starts = [];
  const signals = new Map();

  const sources = [
    {
      source: "alpha",
      get search() {
        starts.push("alpha");
        throw new Error("private getter failure");
      },
    },
    {
      source: "beta",
      search(input, signal) {
        starts.push("beta");
        signals.set("beta", signal);
        assert.equal(input.page, START_PAGES[1] + 1);
        return rejectGate.promise;
      },
    },
    {
      source: "gamma",
      search(input, signal) {
        starts.push("gamma");
        signals.set("gamma", signal);
        assert.equal(input.page, START_PAGES[2] + 1);
        return Promise.resolve({
          ok: true,
          results: [nextResultFor("gamma", input.page)],
          more: true,
        });
      },
    },
    {
      source: "delta",
      search(input, signal) {
        starts.push("delta");
        signals.set("delta", signal);
        assert.equal(input.page, START_PAGES[3] + 1);
        return deadlineGate.promise;
      },
    },
  ];

  const pending = continueSourcePages(
    sources,
    { text: "getter-test", page: 42 },
    buildInitialState(),
    { timeLimitMs: TIME_LIMIT_MS, startTimer: timer.startTimer },
  );

  // continueSourcePages reads source.search once while wrapping, then searchAllSources reads the wrapper.
  assert.equal(starts.includes("alpha"), true);
  assert.equal(starts.includes("beta"), true);
  assert.equal(starts.includes("gamma"), true);
  assert.equal(starts.includes("delta"), true);

  rejectGate.reject(new Error("private async error"));
  await flushMicrotasks();
  assert.equal(timer.cleared, 0);

  timer.fire();
  const result = await pending;
  assert.equal(timer.cleared, 1);
  assert.equal(signals.get("delta").aborted, true);
  assert.equal(signals.get("beta").aborted, false);
  assert.equal(signals.get("gamma").aborted, false);

  assert.deepEqual(result.found[2], {
    source: "gamma",
    results: [
      ...earlierResultsFor("gamma", START_PAGES[2]),
      nextResultFor("gamma", START_PAGES[2] + 1),
    ],
    more: true,
  });
  for (const name of ["alpha", "beta", "delta"]) {
    const entry = result.found.find((item) => item.source === name);
    assert.deepEqual(
      entry.results,
      earlierResultsFor(name, START_PAGES[SOURCE_NAMES.indexOf(name)]),
    );
    assert.equal(entry.more, false);
  }
  assert.deepEqual(
    result.skipped.map(({ source, reason }) => [source, reason]),
    [
      ["alpha", "error"],
      ["beta", "error"],
      ["delta", "timeout"],
    ],
  );
  assert.equal(JSON.stringify(result).includes("private"), false);
});
