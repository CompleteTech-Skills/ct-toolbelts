import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function flushMicrotasks(turns = 8) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function controlledTimers() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: 0 };
      timers.push(timer);
      return () => {
        timer.cleared += 1;
      };
    },
    fire(timer) {
      assert.ok(timers.includes(timer), "timer belongs to this queue");
      timer.callback();
    },
  };
}

for (const launchOrder of ["short-first", "long-first"]) {
  test(`shared connectors keep overlapping ${launchOrder} searches in separate deadline cohorts`, async () => {
    const timer = controlledTimers();
    const calls = new Map();
    const lateShort = deferred();
    const longHeld = deferred();
    const callKey = (source, query) => `${source}/${query}`;
    const sources = ["quick", "held", "fallible"].map((source) => ({
      source,
      search(query, signal) {
        const call = { query, signal };
        calls.set(callKey(source, query), call);
        if (source === "quick") {
          return Promise.resolve({
            ok: true,
            results: [`${query}:quick-row`],
            more: query === "long",
          });
        }
        if (source === "held") {
          if (query === "short") return lateShort.promise;
          if (query === "long") return longHeld.promise;
          return Promise.resolve({ ok: true, results: [`${query}:held-row`] });
        }
        if (query === "short") {
          return Promise.resolve({
            ok: false,
            kind: "offline",
            message: "connector's original offline detail",
          });
        }
        return Promise.resolve({
          ok: true,
          results: [`${query}:fallible-row`],
        });
      },
    }));
    const events = new Map([
      ["short", []],
      ["long", []],
    ]);
    const run = (query, timeLimitMs) =>
      searchAllSources(sources, query, {
        timeLimitMs,
        startTimer: timer.startTimer,
        onSource(outcome) {
          events.get(query).push(structuredClone(outcome));
        },
      });

    let shortPromise;
    let longPromise;
    if (launchOrder === "short-first") {
      shortPromise = run("short", 40);
      longPromise = run("long", 100);
    } else {
      longPromise = run("long", 100);
      shortPromise = run("short", 40);
    }
    await flushMicrotasks();

    assert.equal(timer.timers.length, 2);
    const shortTimer = timer.timers.find(({ ms }) => ms === 40);
    const longTimer = timer.timers.find(({ ms }) => ms === 100);
    assert.ok(shortTimer);
    assert.ok(longTimer);
    assert.equal(calls.get("held/short").signal.aborted, false);
    assert.equal(calls.get("held/long").signal.aborted, false);

    let longSettled = false;
    longPromise.then(() => {
      longSettled = true;
    });

    timer.fire(shortTimer);
    const shortResult = await shortPromise;
    const shortSnapshot = structuredClone(shortResult);
    assert.deepEqual(shortResult, {
      found: [{ source: "quick", results: ["short:quick-row"], more: false }],
      skipped: [
        {
          source: "held",
          reason: "timeout",
          message: "Source search timed out.",
        },
        {
          source: "fallible",
          reason: "offline",
          message: "Source is offline.",
        },
      ],
    });
    assert.equal(calls.get("held/short").signal.aborted, true);
    assert.equal(calls.get("held/long").signal.aborted, false);
    assert.equal(shortTimer.cleared, 1);
    assert.equal(longTimer.cleared, 0);
    assert.equal(longSettled, false);

    // The long query is still active when the short query times out.
    longHeld.resolve({ ok: true, results: ["long:held-row"], more: true });
    const longResult = await longPromise;
    const longSnapshot = structuredClone(longResult);
    assert.deepEqual(longResult, {
      found: [
        { source: "quick", results: ["long:quick-row"], more: true },
        { source: "held", results: ["long:held-row"], more: true },
        { source: "fallible", results: ["long:fallible-row"], more: false },
      ],
      skipped: [],
    });
    assert.equal(longSettled, true);
    assert.equal(calls.get("held/long").signal.aborted, false);
    assert.equal(longTimer.cleared, 1);

    const shortEventsSnapshot = structuredClone(events.get("short"));
    const longEventsSnapshot = structuredClone(events.get("long"));
    lateShort.resolve({ ok: true, results: ["late:short-row"], more: true });
    await flushMicrotasks();
    assert.deepEqual(shortResult, shortSnapshot);
    assert.deepEqual(longResult, longSnapshot);
    assert.deepEqual(events.get("short"), shortEventsSnapshot);
    assert.deepEqual(events.get("long"), longEventsSnapshot);

    const recovered = await searchAllSources(sources, "fresh", {
      timeLimitMs: 120,
      startTimer: timer.startTimer,
    });
    assert.deepEqual(recovered, {
      found: [
        { source: "quick", results: ["fresh:quick-row"], more: false },
        { source: "held", results: ["fresh:held-row"], more: false },
        { source: "fallible", results: ["fresh:fallible-row"], more: false },
      ],
      skipped: [],
    });
    assert.deepEqual(shortResult, shortSnapshot);
    assert.deepEqual(longResult, longSnapshot);
    assert.equal(timer.timers[2].cleared, 1);
  });
}
