import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createControlledClock() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false, fired: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fireActive() {
      const active = timers.find((timer) => !timer.cleared && !timer.fired);
      assert.ok(active, "expected an active controlled timer");
      active.fired = true;
      active.cleared = true;
      active.callback();
    },
    activeCount() {
      return timers.filter((timer) => !timer.cleared && !timer.fired).length;
    },
  };
}

function flushMicrotasks() {
  return Promise.resolve()
    .then(() => Promise.resolve())
    .then(() => Promise.resolve());
}

function buildExpectedFromLedger(ledger, sourceOrder) {
  return [...sourceOrder].sort().map((source) => {
    const entries = ledger.filter((entry) => entry.source === source);
    const completed = entries
      .filter((entry) => entry.outcome === "completed")
      .sort((a, b) => a.page - b.page);
    const timedOut = entries.find((entry) => entry.outcome === "timed-out");
    return {
      source,
      firstSuccessfulPage: completed[0]?.page ?? null,
      lastSuccessfulPage: completed.at(-1)?.page ?? null,
      steps: completed.map((entry) => ({
        page: entry.page,
        newResultCount: entry.newResultCount,
      })),
      ...(timedOut === undefined
        ? {}
        : {
            skipReason: "timeout",
            skipMessage: "Source search timed out.",
          }),
    };
  });
}

function recordEntry(ledger, source, page, signal) {
  const entry = {
    source,
    page,
    outcome: "pending",
    newResultCount: null,
    aborted: false,
  };
  signal?.addEventListener("abort", () => {
    entry.aborted = true;
  });
  ledger.push(entry);
  return entry;
}

test("simultaneous empty continuations distinguish zero new rows from a page timeout", async () => {
  const clock = createControlledClock();
  const ledger = [];
  const pages = {
    "site-a": { 1: deferred(), 2: deferred(), 3: deferred() },
    "site-b": { 1: deferred(), 2: deferred(), 3: deferred() },
    "site-c": { 1: deferred(), 2: deferred() },
  };
  const sourceOrder = ["site-a", "site-b", "site-c"];

  const sources = sourceOrder.map((source) => ({
    source,
    search(input, signal) {
      const page = input.page;
      const entry = recordEntry(ledger, source, page, signal);
      const pending = pages[source]?.[page];
      assert.ok(pending, `unexpected request for ${source} page ${page}`);
      return pending.promise.then((answer) => {
        if (entry.outcome === "pending") {
          entry.outcome = "completed";
          entry.newResultCount = answer.results.length;
        }
        return answer;
      });
    },
  }));

  const lifecyclePromise = startSearchPageLifecycle(
    sources,
    { text: "empty-page timeout ledger" },
    { timeLimitMs: 40, startTimer: clock.startTimer },
  );

  // Round 1: all three sites return empty continuation pages simultaneously.
  pages["site-a"][1].resolve({ ok: true, results: [], more: true });
  pages["site-b"][1].resolve({ ok: true, results: [], more: true });
  pages["site-c"][1].resolve({ ok: true, results: [], more: true });

  const lifecycle = await lifecyclePromise;
  const round1 = lifecycle.snapshot();
  assert.equal(round1.round, 1);
  assert.equal(round1.hasMore, true);
  assert.equal(clock.activeCount(), 0);

  // Round 2: site-a and site-b continue with empty pages while site-c finishes empty.
  const round2Promise = lifecycle.next();
  pages["site-a"][2].resolve({ ok: true, results: [], more: true });
  pages["site-b"][2].resolve({ ok: true, results: [], more: true });
  pages["site-c"][2].resolve({ ok: true, results: [], more: false });

  const round2 = await round2Promise;
  assert.equal(round2.round, 2);
  assert.equal(round2.hasMore, true);
  assert.equal(clock.activeCount(), 0);

  // Round 3: site-b produces its first rows while site-a stalls until the deadline.
  const round3Promise = lifecycle.next();
  pages["site-b"][3].resolve({
    ok: true,
    results: [{ id: "b-row-1" }, { id: "b-row-2" }],
    more: false,
  });
  await flushMicrotasks();
  assert.equal(clock.activeCount(), 1);
  const timedOutEntry = ledger.find(
    (entry) => entry.source === "site-a" && entry.page === 3,
  );
  assert.ok(timedOutEntry);
  assert.equal(timedOutEntry.outcome, "pending");

  clock.fireActive();
  timedOutEntry.outcome = "timed-out";

  const round3 = await round3Promise;
  assert.equal(round3.round, 3);
  assert.equal(round3.hasMore, false);
  assert.equal(clock.activeCount(), 0);
  assert.equal(timedOutEntry.aborted, true);

  // Verify exhausted site-c was never requested for page 3.
  assert.deepEqual(
    ledger.map(({ source, page, outcome, newResultCount }) => ({
      source,
      page,
      outcome,
      newResultCount,
    })),
    [
      { source: "site-a", page: 1, outcome: "completed", newResultCount: 0 },
      { source: "site-b", page: 1, outcome: "completed", newResultCount: 0 },
      { source: "site-c", page: 1, outcome: "completed", newResultCount: 0 },
      { source: "site-a", page: 2, outcome: "completed", newResultCount: 0 },
      { source: "site-b", page: 2, outcome: "completed", newResultCount: 0 },
      { source: "site-c", page: 2, outcome: "completed", newResultCount: 0 },
      { source: "site-a", page: 3, outcome: "timed-out", newResultCount: null },
      { source: "site-b", page: 3, outcome: "completed", newResultCount: 2 },
    ],
  );

  const receipts = buildSearchSourcePageReceipts([round1, round2, round3]);
  const snapshotBeforeLate = structuredClone(receipts);

  assert.deepEqual(
    receipts.sources,
    buildExpectedFromLedger(ledger, sourceOrder),
  );
  assert.equal(receipts.summary.totalResults, 2);
  assert.equal(receipts.summary.sourceCount, 3);
  assert.equal(receipts.summary.answeredCount, 3);
  assert.equal(receipts.summary.failedBeforeAnswerCount, 0);
  assert.equal(receipts.summary.partialFailureCount, 1);

  const summaryBySource = new Map(
    receipts.summary.sources.map((entry) => [entry.source, entry]),
  );
  assert.deepEqual(summaryBySource.get("site-a"), {
    source: "site-a",
    status: "partial-failure",
    answered: true,
    empty: true,
    lastSuccessfulPage: 2,
    resultCount: 0,
    more: false,
    skipReason: "timeout",
    skipMessage: "Source search timed out.",
  });
  assert.deepEqual(summaryBySource.get("site-b"), {
    source: "site-b",
    status: "complete",
    answered: true,
    empty: false,
    lastSuccessfulPage: 3,
    resultCount: 2,
    more: false,
  });
  assert.deepEqual(summaryBySource.get("site-c"), {
    source: "site-c",
    status: "complete",
    answered: true,
    empty: true,
    lastSuccessfulPage: 2,
    resultCount: 0,
    more: false,
  });

  // Late result arrives after the deadline and must not alter state or receipts.
  pages["site-a"][3].resolve({
    ok: true,
    results: [{ id: "late-a-row-1" }],
    more: true,
  });
  await flushMicrotasks();

  const afterLate = lifecycle.snapshot();
  assert.deepEqual(afterLate, round3);
  assert.deepEqual(receipts, snapshotBeforeLate);
  assert.equal(Object.isFrozen(receipts), true);
  assert.equal(Object.isFrozen(receipts.sources), true);

  // Replay repeated cumulative snapshots (including duplicates and post-late snapshot).
  const replayed = buildSearchSourcePageReceipts([
    round1,
    round1,
    round2,
    round2,
    round3,
    afterLate,
    round2,
    round3,
  ]);
  assert.deepEqual(replayed, snapshotBeforeLate);
});

test("empty page-1 exit and earlier non-empty rows stay tied to their own sites after timeout", async () => {
  const clock = createControlledClock();
  const ledger = [];
  const pages = {
    "site-early": { 1: deferred(), 2: deferred(), 3: deferred() },
    "site-late": { 1: deferred(), 2: deferred(), 3: deferred() },
    "site-empty": { 1: deferred() },
  };
  const sourceOrder = ["site-empty", "site-late", "site-early"];

  const sources = sourceOrder.map((source) => ({
    source,
    search(input, signal) {
      const page = input.page;
      const entry = recordEntry(ledger, source, page, signal);
      const pending = pages[source]?.[page];
      assert.ok(pending, `unexpected request for ${source} page ${page}`);
      return pending.promise.then((answer) => {
        if (entry.outcome === "pending") {
          entry.outcome = "completed";
          entry.newResultCount = answer.results.length;
        }
        return answer;
      });
    },
  }));

  const lifecyclePromise = startSearchPageLifecycle(
    sources,
    { text: "per-site ownership after empty timeout" },
    { timeLimitMs: 30, startTimer: clock.startTimer },
  );

  // site-early has an earlier non-empty success; site-late starts empty; site-empty ends empty.
  pages["site-empty"][1].resolve({ ok: true, results: [], more: false });
  pages["site-late"][1].resolve({ ok: true, results: [], more: true });
  pages["site-early"][1].resolve({
    ok: true,
    results: [{ id: "early-1" }],
    more: true,
  });

  const lifecycle = await lifecyclePromise;
  const round1 = lifecycle.snapshot();
  assert.equal(round1.hasMore, true);

  // Both continuing sites return simultaneous empty continuation pages on page 2.
  const round2Promise = lifecycle.next();
  pages["site-late"][2].resolve({ ok: true, results: [], more: true });
  pages["site-early"][2].resolve({ ok: true, results: [], more: true });
  const round2 = await round2Promise;
  assert.equal(round2.round, 2);
  assert.equal(round2.hasMore, true);

  // On page 3 site-early times out while site-late produces its first rows.
  const round3Promise = lifecycle.next();
  pages["site-late"][3].resolve({
    ok: true,
    results: [{ id: "late-3" }],
    more: false,
  });
  await flushMicrotasks();
  assert.equal(clock.activeCount(), 1);
  const earlyTimeout = ledger.find(
    (entry) => entry.source === "site-early" && entry.page === 3,
  );
  clock.fireActive();
  earlyTimeout.outcome = "timed-out";

  const round3 = await round3Promise;
  assert.equal(round3.round, 3);
  assert.equal(round3.hasMore, false);
  assert.equal(earlyTimeout.aborted, true);

  // Late result for site-early arrives after deadline.
  pages["site-early"][3].resolve({
    ok: true,
    results: [{ id: "early-late-3" }],
    more: false,
  });
  await flushMicrotasks();

  const afterLate = lifecycle.snapshot();
  assert.deepEqual(afterLate, round3);

  const receipts = buildSearchSourcePageReceipts([
    round1,
    round2,
    round3,
    round1,
    afterLate,
  ]);

  assert.deepEqual(
    receipts.sources,
    buildExpectedFromLedger(ledger, sourceOrder),
  );
  assert.deepEqual(receipts.summary.skipped, [
    {
      source: "site-early",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(
    round3.found.map((entry) => ({
      source: entry.source,
      ids: entry.results.map((row) => row.id),
    })),
    [
      { source: "site-empty", ids: [] },
      { source: "site-late", ids: ["late-3"] },
      { source: "site-early", ids: ["early-1"] },
    ],
  );

  const summaryBySource = new Map(
    receipts.summary.sources.map((entry) => [entry.source, entry]),
  );
  assert.equal(summaryBySource.get("site-early").empty, false);
  assert.equal(summaryBySource.get("site-early").resultCount, 1);
  assert.equal(summaryBySource.get("site-early").skipReason, "timeout");
  assert.equal(summaryBySource.get("site-late").empty, false);
  assert.equal(summaryBySource.get("site-late").skipReason, undefined);
  assert.equal(summaryBySource.get("site-empty").empty, true);
  assert.equal(summaryBySource.get("site-empty").skipReason, undefined);
});
