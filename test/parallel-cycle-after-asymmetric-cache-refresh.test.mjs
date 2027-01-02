import assert from "node:assert/strict";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import {
  analyzeSourcePageCycleHistory,
  createSourcePageCycleHistory,
} from "../packages/core/src/source-page-cycle-history.ts";

const TIMEOUT_MS = 50;
const BASE_NOW = Date.UTC(2026, 11, 30, 12, 0, 0);

function memoryFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    scores: [],
  };
}

const byListingUrl = (item) => item.listingUrl;

function makeTimerHarness(expectedMs = TIMEOUT_MS) {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      assert.equal(ms, expectedMs);
      const entry = {
        callback,
        cleared: false,
        fire() {
          assert.equal(typeof callback, "function");
          callback();
        },
      };
      timers.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
  };
}

function sourceReport(report, source) {
  const entry = report.sources.find((item) => item.source === source);
  assert.ok(entry, `missing cycle history entry for ${source}`);
  return entry;
}

async function flushTurns() {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setImmediate(resolve));
}

test("alternating cached and fresh pages repeat two groups for one source while another progresses, empty finishes, and hanging times out", async () => {
  const now = BASE_NOW;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const input = { text: "asymmetric cache cycle query", limit: 10 };
  const lateHanging = deferred();
  const calls = {
    cycling: {},
    progressing: {},
    empty: 0,
    hanging: 0,
  };
  let hangingSignal;

  const cyclingPages = {
    1: { names: ["group-a1", "group-a2"], more: true },
    2: { names: ["group-b1", "group-b2"], more: true },
    3: { names: ["group-a2", "group-a1"], more: true },
    4: { names: ["group-b2", "group-b1"], more: true },
    5: { names: ["group-new-retry"], more: false },
  };
  const progressingPages = {
    1: { names: ["prog-1"], more: true },
    2: { names: ["prog-2"], more: true },
    3: { names: ["prog-3"], more: true },
    4: { names: ["prog-4"], more: true },
    5: { names: ["prog-5"], more: false },
  };

  const cycling = createCachedSourceSearch(
    {
      source: "cycling",
      async search({ page = 1 }) {
        calls.cycling[page] = (calls.cycling[page] ?? 0) + 1;
        const spec = cyclingPages[page];
        assert.ok(spec, `unexpected cycling page ${page}`);
        return {
          ok: true,
          results: spec.names.map((name) => listing("cycling", name)),
          more: spec.more,
          dropped: 0,
        };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );

  const progressing = createCachedSourceSearch(
    {
      source: "progressing",
      async search({ page = 1 }) {
        calls.progressing[page] = (calls.progressing[page] ?? 0) + 1;
        const spec = progressingPages[page];
        assert.ok(spec, `unexpected progressing page ${page}`);
        return {
          ok: true,
          results: spec.names.map((name) => listing("progressing", name)),
          more: spec.more,
          dropped: 0,
        };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );

  const empty = createCachedSourceSearch(
    {
      source: "empty",
      async search({ page = 1 }) {
        calls.empty += 1;
        assert.equal(page, 1);
        return {
          ok: true,
          results: [],
          more: false,
          dropped: 0,
        };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );

  const hanging = createCachedSourceSearch(
    {
      source: "hanging",
      search({ page = 1 }, signal) {
        calls.hanging += 1;
        assert.equal(page, 1);
        hangingSignal = signal;
        return lateHanging.promise;
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );

  // Pre-warm only odd pages (1 and 3) of cycling so rounds 1-4 alternate
  // cached (1, 3) and fresh (2, 4) responses repeating the same two groups.
  assert.equal((await cycling.search({ ...input, page: 1 })).ok, true);
  assert.equal((await cycling.search({ ...input, page: 3 })).ok, true);
  assert.deepEqual(calls.cycling, { 1: 1, 3: 1 });

  const timerHarness = makeTimerHarness();
  const lifecyclePromise = startSearchPageLifecycle(
    [cycling, progressing, empty, hanging],
    input,
    {
      timeLimitMs: TIMEOUT_MS,
      startTimer: timerHarness.startTimer,
    },
  );

  await flushTurns();
  assert.equal(calls.hanging, 1);
  assert.equal(timerHarness.timers.length, 1);
  // Trigger the controlled deadline for the hanging source.
  timerHarness.timers[0].fire();
  const lifecycle = await lifecyclePromise;

  assert.equal(timerHarness.timers[0].cleared, true);
  assert.equal(hangingSignal.aborted, true);

  const history = createSourcePageCycleHistory(byListingUrl);
  const snapshots = [lifecycle.snapshot()];
  const reports = [history.record(snapshots[0])];

  assert.deepEqual(snapshots[0].skipped, [
    {
      source: "hanging",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  // Rounds 2, 3, and 4 complete without waiting on the timed-out source.
  for (let round = 2; round <= 4; round += 1) {
    snapshots.push(await lifecycle.next());
    reports.push(history.record(snapshots.at(-1)));
  }

  // Pages 1 and 3 of cycling came from cache; pages 2 and 4 were fetched fresh.
  assert.deepEqual(calls.cycling, { 1: 1, 2: 1, 3: 1, 4: 1 });
  assert.deepEqual(calls.progressing, { 1: 1, 2: 1, 3: 1, 4: 1 });
  assert.equal(calls.empty, 1);
  assert.equal(calls.hanging, 1);

  const round4Report = reports[3];
  assert.deepEqual(
    analyzeSourcePageCycleHistory(snapshots, byListingUrl),
    round4Report,
  );
  assert.equal(round4Report.cycleCount, 1);
  assert.deepEqual(round4Report.cycleSources, ["cycling"]);
  assert.equal(round4Report.failedCount, 1);
  assert.equal(round4Report.emptyPageSourceCount, 1);

  const cyclingR4 = sourceReport(round4Report, "cycling");
  assert.equal(cyclingR4.status, "cycle-detected");
  assert.equal(cyclingR4.cycleDetected, true);
  assert.equal(cyclingR4.cycleKind, "repeated-sequence");
  assert.equal(cyclingR4.cycleWhileMore, true);
  assert.deepEqual(cyclingR4.firstRepeatedSpan.firstSpan.pages, [1, 2]);
  assert.deepEqual(cyclingR4.firstRepeatedSpan.repeatedSpan.pages, [3, 4]);
  assert.equal(
    cyclingR4.firstRepeatedSpan.hasNewIdentitiesInRepeatedSpan,
    false,
  );
  assert.deepEqual(cyclingR4.newIdentities, [
    "https://cycling.example/group-a1",
    "https://cycling.example/group-a2",
    "https://cycling.example/group-b1",
    "https://cycling.example/group-b2",
  ]);
  assert.deepEqual(
    cyclingR4.pages.map((entry) => entry.newIdentities),
    [
      ["https://cycling.example/group-a1", "https://cycling.example/group-a2"],
      ["https://cycling.example/group-b1", "https://cycling.example/group-b2"],
      [],
      [],
    ],
  );
  assert.deepEqual(
    cyclingR4.pages.map((entry) => entry.repeatedIdentities),
    [
      [],
      [],
      ["https://cycling.example/group-a2", "https://cycling.example/group-a1"],
      ["https://cycling.example/group-b2", "https://cycling.example/group-b1"],
    ],
  );

  const progressingR4 = sourceReport(round4Report, "progressing");
  assert.equal(progressingR4.status, "progressed");
  assert.equal(progressingR4.cycleDetected, false);
  assert.equal(progressingR4.uniqueIdentityCount, 4);
  assert.ok(
    progressingR4.pages.every((entry) => entry.repeatedIdentities.length === 0),
  );

  // Round 5: cycling finally returns a new identity while progressing finishes.
  snapshots.push(await lifecycle.next());
  reports.push(history.record(snapshots.at(-1)));

  assert.equal(lifecycle.hasMore, false);
  assert.deepEqual(calls.cycling, { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 });
  assert.deepEqual(calls.progressing, { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 });
  assert.equal(calls.empty, 1);
  assert.equal(calls.hanging, 1);

  const round5Report = reports[4];
  assert.deepEqual(
    analyzeSourcePageCycleHistory(snapshots, byListingUrl),
    round5Report,
  );
  assert.deepEqual(round5Report.cycleSources, ["cycling"]);

  const cyclingR5 = sourceReport(round5Report, "cycling");
  assert.equal(cyclingR5.pageCount, 5);
  assert.equal(cyclingR5.uniqueIdentityCount, 5);
  assert.equal(cyclingR5.lastPageHasNewIdentities, true);
  assert.equal(cyclingR5.exhausted, true);
  assert.deepEqual(cyclingR5.newIdentities, [
    "https://cycling.example/group-a1",
    "https://cycling.example/group-a2",
    "https://cycling.example/group-b1",
    "https://cycling.example/group-b2",
    "https://cycling.example/group-new-retry",
  ]);

  const progressingR5 = sourceReport(round5Report, "progressing");
  assert.equal(progressingR5.status, "progressed");
  assert.equal(progressingR5.pageCount, 5);
  assert.equal(progressingR5.uniqueIdentityCount, 5);
  assert.equal(progressingR5.exhausted, true);
  assert.deepEqual(progressingR5.newIdentities, [
    "https://progressing.example/prog-1",
    "https://progressing.example/prog-2",
    "https://progressing.example/prog-3",
    "https://progressing.example/prog-4",
    "https://progressing.example/prog-5",
  ]);

  const emptyR5 = sourceReport(round5Report, "empty");
  assert.equal(emptyR5.status, "empty-page");
  assert.equal(emptyR5.pageCount, 1);
  assert.equal(emptyR5.emptyPageCount, 1);
  assert.equal(emptyR5.totalResultCount, 0);
  assert.equal(emptyR5.uniqueIdentityCount, 0);
  assert.equal(emptyR5.exhausted, true);

  const hangingR5 = sourceReport(round5Report, "hanging");
  assert.equal(hangingR5.status, "failed");
  assert.equal(hangingR5.pageCount, 0);
  assert.equal(hangingR5.skipReason, "timeout");
  assert.equal(hangingR5.skipMessage, "Source search timed out.");
  assert.equal(hangingR5.hadResultsBeforeFailure, false);

  assert.deepEqual(round5Report.skipped, [
    {
      source: "hanging",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  // Late completion from the timed-out source does not alter recorded state.
  const finalSnapshot = structuredClone(snapshots[4]);
  lateHanging.resolve({
    ok: true,
    results: [listing("hanging", "too-late")],
    more: false,
    dropped: 0,
  });
  await flushTurns();
  assert.deepEqual(lifecycle.snapshot(), finalSnapshot);
  assert.deepEqual(history.report(), round5Report);
});

test("asymmetric cache refresh followed by a transient failure and retry yields a new identity", async () => {
  let now = BASE_NOW;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const input = { text: "refresh retry query", limit: 10 };
  const pendingHanging = [];
  const calls = {
    cyclingPage1: 0,
    cyclingPage2: 0,
    progressing: 0,
    empty: 0,
    hanging: 0,
  };
  let failNextCyclingPage2 = true;
  let cyclingPage2Attempt = 0;

  const cycling = createCachedSourceSearch(
    {
      source: "cycling",
      async search({ page = 1 }) {
        if (page === 1) {
          calls.cyclingPage1 += 1;
          return {
            ok: true,
            results: [listing("cycling", "repeat-a")],
            more: true,
            dropped: 0,
          };
        }
        calls.cyclingPage2 += 1;
        cyclingPage2Attempt += 1;
        if (cyclingPage2Attempt === 1) {
          return {
            ok: true,
            results: [listing("cycling", "repeat-b")],
            more: false,
            dropped: 0,
          };
        }
        if (failNextCyclingPage2) {
          failNextCyclingPage2 = false;
          return {
            ok: false,
            kind: "offline",
            message: "temporary refresh failure",
          };
        }
        return {
          ok: true,
          results: [listing("cycling", "after-retry-new")],
          more: false,
          dropped: 0,
        };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );

  const progressing = createCachedSourceSearch(
    {
      source: "progressing",
      async search({ page = 1 }) {
        calls.progressing += 1;
        return {
          ok: true,
          results: [listing("progressing", `warm-page-${page}`)],
          more: page < 2,
          dropped: 0,
        };
      },
    },
    cache,
    // Longer TTL stays warm while cycling expires and refreshes.
    { saveToDisk: false, keepMs: 180_000 },
  );

  const empty = createCachedSourceSearch(
    {
      source: "empty",
      async search() {
        calls.empty += 1;
        return { ok: true, results: [], more: false, dropped: 0 };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );

  const hanging = createCachedSourceSearch(
    {
      source: "hanging",
      search() {
        calls.hanging += 1;
        const gate = deferred();
        pendingHanging.push(gate);
        return gate.promise;
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );

  async function runLifecycle() {
    const timers = makeTimerHarness();
    const lcPromise = startSearchPageLifecycle(
      [cycling, progressing, empty, hanging],
      input,
      { timeLimitMs: TIMEOUT_MS, startTimer: timers.startTimer },
    );
    await flushTurns();
    timers.timers[0].fire();
    const lc = await lcPromise;
    const snapshots = [lc.snapshot()];
    if (lc.hasMore) {
      snapshots.push(await lc.next());
    }
    return snapshots;
  }

  // Initial run warms both cycling (60s TTL) and progressing (180s TTL).
  const initialSnapshots = await runLifecycle();
  assert.deepEqual(
    sourceReport(
      analyzeSourcePageCycleHistory(initialSnapshots, byListingUrl),
      "cycling",
    ).newIdentities,
    ["https://cycling.example/repeat-a", "https://cycling.example/repeat-b"],
  );
  assert.equal(calls.cyclingPage1, 1);
  assert.equal(calls.cyclingPage2, 1);
  assert.equal(calls.progressing, 2);

  // Advance controlled time past cycling's TTL, keeping progressing warm.
  now += 60_000;

  // First post-expiry run refreshes cycling page 1, fails transiently on page 2,
  // while progressing is served entirely from its warm cache.
  const failedRetrySnapshots = await runLifecycle();
  const failedRetryReport = analyzeSourcePageCycleHistory(
    failedRetrySnapshots,
    byListingUrl,
  );
  assert.equal(calls.cyclingPage1, 2);
  assert.equal(calls.cyclingPage2, 2);
  assert.equal(calls.progressing, 2);
  assert.equal(
    sourceReport(failedRetryReport, "cycling").skipReason,
    "offline",
  );
  assert.equal(
    sourceReport(failedRetryReport, "cycling").hadResultsBeforeFailure,
    true,
  );
  assert.equal(
    sourceReport(failedRetryReport, "hanging").skipReason,
    "timeout",
  );
  assert.equal(
    sourceReport(failedRetryReport, "progressing").uniqueIdentityCount,
    2,
  );

  // Second retry succeeds with a new identity on page 2 while page 1 is now
  // cached from the refresh and progressing still uses its warm cache.
  const succeededRetrySnapshots = await runLifecycle();
  const succeededRetryReport = analyzeSourcePageCycleHistory(
    succeededRetrySnapshots,
    byListingUrl,
  );
  assert.equal(calls.cyclingPage1, 2);
  assert.equal(calls.cyclingPage2, 3);
  assert.equal(calls.progressing, 2);

  const cyclingRetry = sourceReport(succeededRetryReport, "cycling");
  assert.equal(cyclingRetry.status, "progressed");
  assert.equal(cyclingRetry.pageCount, 2);
  assert.equal(cyclingRetry.lastPageHasNewIdentities, true);
  assert.deepEqual(cyclingRetry.newIdentities, [
    "https://cycling.example/repeat-a",
    "https://cycling.example/after-retry-new",
  ]);
  assert.deepEqual(
    sourceReport(succeededRetryReport, "progressing").newIdentities,
    [
      "https://progressing.example/warm-page-1",
      "https://progressing.example/warm-page-2",
    ],
  );
  assert.equal(
    sourceReport(succeededRetryReport, "empty").status,
    "empty-page",
  );
  assert.equal(
    sourceReport(succeededRetryReport, "hanging").skipReason,
    "timeout",
  );
});
