import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushMicrotasks() {
  await new Promise((resolve) => setImmediate(resolve));
}

function makeListing(source, name, listingUrl) {
  return {
    source,
    name,
    listingUrl,
    scores: [{ label: "stars", value: 1 }],
  };
}

function createManualClock() {
  const timers = [];
  let now = 0;

  return {
    get now() {
      return now;
    },
    get activeCount() {
      return timers.filter((timer) => !timer.cleared && !timer.fired).length;
    },
    get clearedCount() {
      return timers.filter((timer) => timer.cleared).length;
    },
    get scheduledDurations() {
      return timers.map((timer) => timer.ms);
    },
    startTimer(callback, ms) {
      const entry = {
        callback,
        ms,
        fireAt: now + ms,
        cleared: false,
        fired: false,
      };
      timers.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
    advanceBy(ms) {
      now += ms;
      for (const entry of timers) {
        if (!entry.cleared && !entry.fired && entry.fireAt <= now) {
          entry.fired = true;
          entry.callback();
        }
      }
    },
  };
}

function assertUniqueSkippedSources(skipped, expectedOrder) {
  const names = skipped.map((entry) => entry.source);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(names, expectedOrder);
}

test("retains rows and skip history across page 1 failure, page 2 limit, and page 3 timeout", async () => {
  const calls = [];
  const aborted = [];
  const clock = createManualClock();
  const limitRetryAt = 1_700_000_000_000;
  const timeoutPageThree = deferred();

  const listingC1 = makeListing(
    "completes-early",
    "early-one",
    "https://example.test/early/1",
  );
  const listingC2 = makeListing(
    "completes-early",
    "early-two",
    "https://example.test/early/2",
  );
  const listingL1 = makeListing(
    "limit-page-two",
    "limited-one",
    "https://example.test/limited/1",
  );
  const listingT1 = makeListing(
    "timeout-page-three",
    "timeout-one",
    "https://example.test/timeout/1",
  );
  const listingT2 = makeListing(
    "timeout-page-three",
    "timeout-two",
    "https://example.test/timeout/2",
  );

  const sources = [
    {
      source: "immediate-fail",
      search(input) {
        calls.push(["immediate-fail", input.page]);
        return Promise.resolve({
          ok: false,
          kind: "offline",
          message: "private offline detail",
        });
      },
    },
    {
      source: "completes-early",
      search(input) {
        calls.push(["completes-early", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [listingC1],
            more: true,
          });
        }
        return Promise.resolve({
          ok: true,
          results: [listingC2],
          more: false,
        });
      },
    },
    {
      source: "limit-page-two",
      search(input) {
        calls.push(["limit-page-two", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [listingL1],
            more: true,
          });
        }
        return Promise.resolve({
          ok: false,
          kind: "limit-reached",
          message: "private rate-limit detail",
          retryAt: limitRetryAt,
        });
      },
    },
    {
      source: "timeout-page-three",
      search(input, signal) {
        calls.push(["timeout-page-three", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [listingT1],
            more: true,
          });
        }
        if (input.page === 2) {
          return Promise.resolve({
            ok: true,
            results: [listingT2],
            more: true,
          });
        }
        signal?.addEventListener(
          "abort",
          () => aborted.push(["timeout-page-three", input.page]),
          { once: true },
        );
        return timeoutPageThree.promise;
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "synthetic offline query" },
    {
      timeLimitMs: 100,
      startTimer: clock.startTimer,
    },
  );

  // Round 1: immediate-fail is recorded; the other three keep page-1 rows.
  const snap1 = lifecycle.snapshot();
  assert.equal(snap1.round, 1);
  assert.equal(snap1.hasMore, true);
  assert.equal(lifecycle.hasMore, true);
  assert.deepEqual(snap1.found, [
    { source: "completes-early", results: [listingC1], more: true },
    { source: "limit-page-two", results: [listingL1], more: true },
    { source: "timeout-page-three", results: [listingT1], more: true },
  ]);
  assert.deepEqual(snap1.skipped, [
    {
      source: "immediate-fail",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assertUniqueSkippedSources(snap1.skipped, ["immediate-fail"]);
  assert.deepEqual(
    snap1.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["completes-early", 1, true],
      ["limit-page-two", 1, true],
      ["timeout-page-three", 1, true],
    ],
  );
  assert.equal(clock.activeCount, 0);
  assert.equal(clock.clearedCount, 1);

  // Round 2: completes-early finishes; limit-page-two fails with retryAt.
  const snap2 = await lifecycle.next();
  assert.equal(snap2.round, 2);
  assert.equal(snap2.hasMore, true);
  assert.equal(lifecycle.hasMore, true);
  assert.deepEqual(snap2.found, [
    {
      source: "completes-early",
      results: [listingC1, listingC2],
      more: false,
    },
    { source: "limit-page-two", results: [listingL1], more: false },
    {
      source: "timeout-page-three",
      results: [listingT1, listingT2],
      more: true,
    },
  ]);
  assert.deepEqual(snap2.skipped, [
    {
      source: "immediate-fail",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "limit-page-two",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: limitRetryAt,
    },
  ]);
  assertUniqueSkippedSources(snap2.skipped, [
    "immediate-fail",
    "limit-page-two",
  ]);
  assert.deepEqual(
    snap2.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["completes-early", 2, false],
      ["limit-page-two", 1, false],
      ["timeout-page-three", 2, true],
    ],
  );
  assert.equal(clock.activeCount, 0);
  assert.equal(clock.clearedCount, 2);

  // Round 3: only timeout-page-three is called; advance the manual clock to time it out.
  const pageThreePromise = lifecycle.next();
  assert.deepEqual(calls, [
    ["immediate-fail", 1],
    ["completes-early", 1],
    ["limit-page-two", 1],
    ["timeout-page-three", 1],
    ["completes-early", 2],
    ["limit-page-two", 2],
    ["timeout-page-three", 2],
    ["timeout-page-three", 3],
  ]);

  // Advancing short of the limit keeps round 2 intact.
  clock.advanceBy(99);
  await flushMicrotasks();
  assert.equal(clock.activeCount, 1);
  assert.deepEqual(aborted, []);
  assert.equal(lifecycle.snapshot().round, 2);

  // Advancing to the limit fires the timeout and aborts only timeout-page-three.
  clock.advanceBy(1);
  const snap3 = await pageThreePromise;
  assert.deepEqual(aborted, [["timeout-page-three", 3]]);
  assert.equal(snap3.round, 3);
  assert.equal(snap3.hasMore, false);
  assert.equal(lifecycle.hasMore, false);
  assert.deepEqual(snap3.found, [
    {
      source: "completes-early",
      results: [listingC1, listingC2],
      more: false,
    },
    { source: "limit-page-two", results: [listingL1], more: false },
    {
      source: "timeout-page-three",
      results: [listingT1, listingT2],
      more: false,
    },
  ]);
  assert.deepEqual(snap3.skipped, [
    {
      source: "immediate-fail",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "limit-page-two",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: limitRetryAt,
    },
    {
      source: "timeout-page-three",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assertUniqueSkippedSources(snap3.skipped, [
    "immediate-fail",
    "limit-page-two",
    "timeout-page-three",
  ]);
  assert.equal(snap3.skipped[1].retryAt, limitRetryAt);
  assert.deepEqual(
    snap3.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["completes-early", 2, false],
      ["limit-page-two", 1, false],
      ["timeout-page-three", 2, false],
    ],
  );
  assert.deepEqual(clock.scheduledDurations, [100, 100, 100]);
  assert.equal(clock.activeCount, 0);

  // Compare final snapshot directly with combineSearchResults(finalSnapshot).
  const combined = combineSearchResults(snap3);
  const expectedListings = snap3.found.flatMap((entry) => entry.results);
  assert.equal(combined.results.length, expectedListings.length);
  assert.deepEqual(
    combined.results.flatMap((merged) =>
      merged.listings.map((item) => [item.source, item.name, item.listingUrl]),
    ),
    expectedListings.map((item) => [item.source, item.name, item.listingUrl]),
  );
  assert.deepEqual(combined.moreSources, []);
  assert.deepEqual(combined.skipped, snap3.skipped);
  assert.equal(combined.skipped[1].retryAt, limitRetryAt);

  // Late response and repeated next() must not change state or make extra calls.
  timeoutPageThree.resolve({
    ok: true,
    results: [
      makeListing(
        "timeout-page-three",
        "late-row",
        "https://example.test/timeout/late",
      ),
    ],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(lifecycle.snapshot(), snap3);

  const exhausted = await lifecycle.next();
  assert.deepEqual(exhausted, snap3);
  assert.equal(calls.length, 8);
  assert.deepEqual(
    calls.filter(([source]) => source === "completes-early"),
    [
      ["completes-early", 1],
      ["completes-early", 2],
    ],
  );
});

test("preserves retryAt after a synchronous page-1 throw and unrelated page-3 timeout", async () => {
  const calls = [];
  const clock = createManualClock();
  const limitRetryAt = 1_700_000_005_000;
  const hanging = deferred();

  const listingDone = makeListing(
    "done-page-one",
    "done-one",
    "https://example.test/done/1",
  );
  const listingLim = makeListing(
    "z-limit-second",
    "limit-one",
    "https://example.test/limit/1",
  );
  const listingSlow1 = makeListing(
    "a-timeout-third",
    "slow-one",
    "https://example.test/slow/1",
  );
  const listingSlow2 = makeListing(
    "a-timeout-third",
    "slow-two",
    "https://example.test/slow/2",
  );

  const sources = [
    {
      source: "m-throws-first",
      search(input) {
        calls.push(["m-throws-first", input.page]);
        throw new Error("synthetic immediate failure");
      },
    },
    {
      source: "done-page-one",
      search(input) {
        calls.push(["done-page-one", input.page]);
        return Promise.resolve({
          ok: true,
          results: [listingDone],
          more: false,
        });
      },
    },
    {
      source: "z-limit-second",
      search(input) {
        calls.push(["z-limit-second", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [listingLim],
            more: true,
          });
        }
        return Promise.resolve({
          ok: false,
          kind: "limit-reached",
          message: "secret connector message",
          retryAt: limitRetryAt,
        });
      },
    },
    {
      source: "a-timeout-third",
      search(input) {
        calls.push(["a-timeout-third", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [listingSlow1],
            more: true,
          });
        }
        if (input.page === 2) {
          return Promise.resolve({
            ok: true,
            results: [listingSlow2],
            more: true,
          });
        }
        return hanging.promise;
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "synthetic retry query" },
    {
      timeLimitMs: 40,
      startTimer: clock.startTimer,
    },
  );

  const snap1 = lifecycle.snapshot();
  assert.deepEqual(snap1.skipped, [
    {
      source: "m-throws-first",
      reason: "error",
      message: "Source search failed.",
    },
  ]);

  // Mutating the snapshot must not leak into subsequent rounds.
  snap1.skipped.push({
    source: "mutated",
    reason: "error",
    message: "should not persist",
  });
  snap1.found[0].results.push(
    makeListing("done-page-one", "mutated", "https://example.test/mutated"),
  );

  const snap2 = await lifecycle.next();
  assertUniqueSkippedSources(snap2.skipped, [
    "m-throws-first",
    "z-limit-second",
  ]);
  assert.deepEqual(snap2.found[0], {
    source: "done-page-one",
    results: [listingDone],
    more: false,
  });

  const round3 = lifecycle.next({ timeLimitMs: 25 });
  clock.advanceBy(24);
  await flushMicrotasks();
  assert.equal(clock.activeCount, 1);
  clock.advanceBy(1);
  const snap3 = await round3;

  // Snapshot preserves arrival order of skip events without duplicates.
  assertUniqueSkippedSources(snap3.skipped, [
    "m-throws-first",
    "z-limit-second",
    "a-timeout-third",
  ]);
  assert.equal(
    snap3.skipped.find((entry) => entry.source === "z-limit-second")?.retryAt,
    limitRetryAt,
  );

  // combineSearchResults returns the same skip entries sorted by source name.
  const combined = combineSearchResults(snap3);
  assert.deepEqual(
    combined.skipped.map((entry) => entry.source),
    ["a-timeout-third", "m-throws-first", "z-limit-second"],
  );
  assert.deepEqual(
    [...snap3.skipped].sort((a, b) => (a.source < b.source ? -1 : 1)),
    combined.skipped,
  );
  assert.equal(
    combined.skipped.find((entry) => entry.source === "z-limit-second")
      ?.retryAt,
    limitRetryAt,
  );
  assert.deepEqual(calls, [
    ["m-throws-first", 1],
    ["done-page-one", 1],
    ["z-limit-second", 1],
    ["a-timeout-third", 1],
    ["z-limit-second", 2],
    ["a-timeout-third", 2],
    ["a-timeout-third", 3],
  ]);
  hanging.resolve({ ok: true, results: [], more: false });
  await flushMicrotasks();
});
