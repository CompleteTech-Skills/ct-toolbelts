import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
  };
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${name}`,
    scores: [],
  };
}

function timerHarness() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
  };
}

async function nextTurn() {
  await new Promise((resolve) => setImmediate(resolve));
}

for (const longStartsFirst of [false, true]) {
  test(`shared cached search survives the short timeout (${longStartsFirst ? "long" : "short"} caller starts first)`, async () => {
    const file = memoryFile();
    const now = () => Date.UTC(2026, 11, 30, 12);
    const cache = createSearchCache({ file, now });
    const calls = [];
    let finishShared;
    const sharedConnector = {
      source: "delayed",
      search(input, signal) {
        calls.push({ input, signal });
        if (input.text !== "shared query") {
          return Promise.resolve({
            ok: true,
            results: [listing("delayed", input.text)],
            more: false,
            dropped: 0,
          });
        }
        return new Promise((resolve) => {
          finishShared = () =>
            resolve({
              ok: true,
              results: [listing("delayed", "late-answer")],
              more: false,
              dropped: 0,
            });
        });
      },
    };
    const quickCalls = [];
    const quickSource = {
      source: "quick",
      async search(input) {
        quickCalls.push(input.text);
        return {
          ok: true,
          results: [listing("quick", input.text)],
          more: false,
        };
      },
    };
    const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
    const sharedSource = createCachedSourceSearch(
      sharedConnector,
      cache,
      policy,
    );
    const input = { text: "shared query", limit: 5, page: 1 };
    const shortTimers = timerHarness();
    const longTimers = timerHarness();
    const run = (timeLimitMs, timer) =>
      searchAllSources([quickSource, sharedSource], input, {
        timeLimitMs,
        startTimer: timer.startTimer,
      });

    let shortResultPromise;
    let longResultPromise;
    if (longStartsFirst) {
      longResultPromise = run(100, longTimers);
      shortResultPromise = run(10, shortTimers);
    } else {
      shortResultPromise = run(10, shortTimers);
      longResultPromise = run(100, longTimers);
    }
    await nextTurn();

    assert.equal(calls.length, 1);
    assert.equal(quickCalls.length, 2);
    assert.equal(shortTimers.timers.length, 1);
    assert.equal(longTimers.timers.length, 1);

    // Identify the short and long timers regardless of invocation order.
    const shortTimer = shortTimers.timers[0];
    const longTimer = longTimers.timers[0];
    shortTimer.callback();
    const shortResult = await shortResultPromise;
    assert.deepEqual(
      shortResult.found.map(({ source, results }) => [
        source,
        results.map((item) => item.name),
      ]),
      [["quick", [input.text]]],
    );
    assert.deepEqual(
      shortResult.skipped.map(({ source, reason }) => [source, reason]),
      [["delayed", "timeout"]],
    );
    assert.equal(calls[0].signal.aborted, false);
    assert.equal(longTimer.cleared, false);

    finishShared();
    const longResult = await longResultPromise;
    assert.deepEqual(
      longResult.found.map(({ source, results }) => [
        source,
        results.map((item) => item.name),
      ]),
      [
        ["quick", [input.text]],
        ["delayed", ["late-answer"]],
      ],
    );
    assert.deepEqual(longResult.skipped, []);
    assert.equal(calls.length, 1);

    const reopenedCache = createSearchCache({ file, now });
    const reopenedShared = createCachedSourceSearch(
      sharedConnector,
      reopenedCache,
      policy,
    );
    const cached = await searchAllSources(
      [quickSource, reopenedShared],
      input,
      { timeLimitMs: 100 },
    );
    assert.deepEqual(
      cached.found.map(({ source, results }) => [
        source,
        results.map((item) => item.name),
      ]),
      [
        ["quick", [input.text]],
        ["delayed", ["late-answer"]],
      ],
    );
    assert.equal(calls.length, 1);

    const remaining = await searchAllSources(
      [reopenedShared],
      { text: "distinct allowance query", limit: 5, page: 1 },
      { timeLimitMs: 100 },
    );
    assert.deepEqual(
      remaining.found.map(({ source }) => source),
      ["delayed"],
    );
    assert.equal(calls.length, 2);
    const exhausted = await searchAllSources(
      [reopenedShared],
      { text: "third distinct query", limit: 5, page: 1 },
      { timeLimitMs: 100 },
    );
    assert.deepEqual(
      exhausted.skipped.map(({ source, reason }) => [source, reason]),
      [["delayed", "limit-reached"]],
    );
    assert.equal(calls.length, 2);
  });
}
