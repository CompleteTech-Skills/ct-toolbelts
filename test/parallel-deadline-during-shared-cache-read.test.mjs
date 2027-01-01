import assert from "node:assert/strict";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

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
    fire(timer) {
      assert.ok(timers.includes(timer));
      timer.callback();
    },
  };
}

async function flushMicrotasks(turns = 12) {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
}

function terminalFromProgress(events) {
  const found = events
    .filter(({ status }) => status === "found")
    .map(({ source, results, more }) => ({ source, results, more }));
  const skipped = events
    .filter(({ status }) => status === "skipped")
    .map(({ status: _status, ...outcome }) => outcome);
  return { found, skipped };
}

test("shared cache completion after one deadline preserves both progress histories and later cache hit", async () => {
  const cache = createSearchCache({
    file: memoryFile(),
    now: () => Date.UTC(2026, 11, 30, 12),
  });
  const input = { text: "overlapping query", limit: 5, page: 1 };
  const heldAnswer = deferred();
  const connectorCalls = [];
  const sharedSource = createCachedSourceSearch(
    {
      source: "shared",
      search(request, signal) {
        connectorCalls.push({ request, signal });
        return heldAnswer.promise;
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );
  let otherCalls = 0;
  const otherSource = {
    source: "other",
    async search(request) {
      otherCalls += 1;
      if (otherCalls === 2) {
        return {
          ok: false,
          kind: "offline",
          message: "synthetic connector detail",
        };
      }
      return {
        ok: true,
        results: [listing("other", request.text)],
        more: false,
      };
    },
  };
  const shortTimers = timerHarness();
  const longTimers = timerHarness();
  const shortEvents = [];
  const longEvents = [];
  const run = (timer, events) =>
    searchAllSources([otherSource, sharedSource], input, {
      timeLimitMs: timer === shortTimers ? 10 : 100,
      startTimer: timer.startTimer,
      onSource(outcome) {
        events.push(structuredClone(outcome));
      },
    });

  const shortPromise = run(shortTimers, shortEvents);
  const longPromise = run(longTimers, longEvents);
  await flushMicrotasks();
  assert.equal(connectorCalls.length, 1);
  assert.equal(otherCalls, 2);
  assert.equal(shortTimers.timers.length, 1);
  assert.equal(longTimers.timers.length, 1);

  shortTimers.fire(shortTimers.timers[0]);
  const shortResult = await shortPromise;
  const shortSnapshot = structuredClone(shortResult);
  assert.deepEqual(shortResult, {
    found: [
      { source: "other", results: [listing("other", input.text)], more: false },
    ],
    skipped: [
      {
        source: "shared",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.deepEqual(terminalFromProgress(shortEvents), shortResult);
  assert.equal(connectorCalls[0].signal.aborted, false);
  assert.equal(shortTimers.timers[0].cleared, true);
  assert.equal(longTimers.timers[0].cleared, false);

  heldAnswer.resolve({
    ok: true,
    results: [listing("shared", "delayed-row")],
    more: false,
    dropped: 0,
  });
  const longResult = await longPromise;
  const longSnapshot = structuredClone(longResult);
  assert.deepEqual(longResult, {
    found: [
      {
        source: "shared",
        results: [listing("shared", "delayed-row")],
        more: false,
      },
    ],
    skipped: [
      { source: "other", reason: "offline", message: "Source is offline." },
    ],
  });
  assert.deepEqual(terminalFromProgress(longEvents), longResult);
  assert.equal(
    longEvents.filter(
      ({ source, status }) => source === "shared" && status === "found",
    ).length,
    1,
  );
  assert.equal(longTimers.timers[0].cleared, true);
  assert.equal(connectorCalls.length, 1);

  const shortEventsSnapshot = structuredClone(shortEvents);
  const longEventsSnapshot = structuredClone(longEvents);
  await flushMicrotasks();
  assert.deepEqual(shortResult, shortSnapshot);
  assert.deepEqual(longResult, longSnapshot);
  assert.deepEqual(shortEvents, shortEventsSnapshot);
  assert.deepEqual(longEvents, longEventsSnapshot);

  const cachedEvents = [];
  const cachedResult = await searchAllSources(
    [otherSource, sharedSource],
    input,
    {
      timeLimitMs: 100,
      startTimer: longTimers.startTimer,
      onSource(outcome) {
        cachedEvents.push(structuredClone(outcome));
      },
    },
  );
  assert.deepEqual(cachedResult, {
    found: [
      { source: "other", results: [listing("other", input.text)], more: false },
      {
        source: "shared",
        results: [listing("shared", "delayed-row")],
        more: false,
      },
    ],
    skipped: [],
  });
  assert.deepEqual(terminalFromProgress(cachedEvents), cachedResult);
  assert.equal(
    cachedEvents.filter(
      ({ source, status }) => source === "shared" && status === "found",
    ).length,
    1,
  );
  assert.equal(connectorCalls.length, 1);
  assert.deepEqual(shortResult, shortSnapshot);
  assert.deepEqual(longResult, longSnapshot);
});
