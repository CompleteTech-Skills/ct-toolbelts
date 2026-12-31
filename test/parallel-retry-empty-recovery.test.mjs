import assert from "node:assert/strict";
import test from "node:test";
import { compareSearchRetries } from "../packages/core/src/search-retry-comparison.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { summarizeSourceDeadline } from "../packages/core/src/source-deadline-summary.ts";

const SOURCES = ["recovering", "paging", "offline"];

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function manualTimer() {
  let callback;
  let cleared = false;
  return {
    startTimer(next) {
      callback = next;
      return () => {
        cleared = true;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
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

function sourceList(answers) {
  return SOURCES.map((source) => ({
    source,
    search: () => answers[source],
  }));
}

test("retry recovers from timeout through empty results and later items", async () => {
  const firstTimer = manualTimer();
  const abandoned = deferred();
  const first = searchAllSources(
    sourceList({
      recovering: abandoned.promise,
      paging: Promise.resolve({ ok: true, results: [{ id: "p-1" }] }),
      offline: Promise.resolve({
        ok: false,
        kind: "offline",
        message: "connector offline",
      }),
    }),
    "query",
    { timeLimitMs: 100, startTimer: firstTimer.startTimer },
  );
  await flushMicrotasks();
  firstTimer.fire();
  const firstResult = await first;
  const firstSummary = summarizeSourceDeadline(firstResult, SOURCES);

  const secondTimer = manualTimer();
  const secondResult = await searchAllSources(
    sourceList({
      recovering: Promise.resolve({ ok: true, results: [] }),
      paging: Promise.resolve({ ok: true, results: [], more: true }),
      offline: Promise.resolve({
        ok: false,
        kind: "offline",
        message: "connector still offline",
      }),
    }),
    "query",
    { timeLimitMs: 100, startTimer: secondTimer.startTimer },
  );
  const secondSummary = summarizeSourceDeadline(secondResult, SOURCES);
  const firstToSecond = compareSearchRetries(firstResult, secondResult);

  const thirdTimer = manualTimer();
  const thirdResult = await searchAllSources(
    sourceList({
      recovering: Promise.resolve({ ok: true, results: [{ id: "r-1" }] }),
      paging: Promise.resolve({ ok: true, results: [], more: true }),
      offline: Promise.resolve({
        ok: false,
        kind: "offline",
        message: "connector still offline",
      }),
    }),
    "query",
    { timeLimitMs: 100, startTimer: thirdTimer.startTimer },
  );
  const thirdSummary = summarizeSourceDeadline(thirdResult, SOURCES);
  const secondToThird = compareSearchRetries(secondResult, thirdResult);

  const captured = structuredClone({
    firstSummary,
    secondSummary,
    thirdSummary,
    firstToSecond,
    secondToThird,
  });

  assert.equal(firstTimer.cleared, true);
  assert.equal(secondTimer.cleared, true);
  assert.equal(thirdTimer.cleared, true);
  assert.deepEqual(
    [firstSummary.complete, secondSummary.complete, thirdSummary.complete],
    [false, false, false],
  );
  assert.deepEqual(firstSummary.counts, {
    requested: 3,
    completed: 1,
    empty: 0,
    items: 1,
    more: 0,
    skipped: 2,
    rawItemsBeforeMerge: 1,
  });
  assert.deepEqual(
    firstSummary.skipped.map(({ source, reason }) => [source, reason]),
    [
      ["recovering", "timeout"],
      ["offline", "offline"],
    ],
  );
  assert.deepEqual(secondSummary.counts, {
    requested: 3,
    completed: 2,
    empty: 1,
    items: 0,
    more: 1,
    skipped: 1,
    rawItemsBeforeMerge: 0,
  });
  assert.deepEqual(
    secondSummary.sources.map(({ outcome }) => outcome),
    ["empty", "more", "skipped"],
  );
  assert.equal(secondSummary.hasMore, true);
  assert.deepEqual(
    secondSummary.skipped.map(({ source, reason }) => [source, reason]),
    [["offline", "offline"]],
  );
  assert.deepEqual(firstToSecond, {
    newlyResponding: ["recovering"],
    continuedFailures: [
      {
        source: "offline",
        previous: {
          source: "offline",
          reason: "offline",
          message: "Source is offline.",
        },
        current: {
          source: "offline",
          reason: "offline",
          message: "Source is offline.",
        },
      },
    ],
    newlySkipped: [],
    absent: [],
  });
  assert.equal(thirdSummary.counts.items, 1);
  assert.equal(thirdSummary.counts.empty, 0);
  assert.deepEqual(
    thirdSummary.sources.map(({ outcome }) => outcome),
    ["items", "more", "skipped"],
  );
  assert.deepEqual(secondToThird, {
    newlyResponding: [],
    continuedFailures: [
      {
        source: "offline",
        previous: {
          source: "offline",
          reason: "offline",
          message: "Source is offline.",
        },
        current: {
          source: "offline",
          reason: "offline",
          message: "Source is offline.",
        },
      },
    ],
    newlySkipped: [],
    absent: [],
  });

  abandoned.resolve({ ok: true, results: [{ id: "too-late" }] });
  await flushMicrotasks();
  assert.deepEqual(
    { firstSummary, secondSummary, thirdSummary, firstToSecond, secondToThird },
    captured,
  );
});
