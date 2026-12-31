import test from "node:test";
import assert from "node:assert/strict";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { compareSearchPageSnapshots } from "../packages/core/src/source-page-stall-report.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function byId(item) {
  return item.id;
}

function findSource(report, name) {
  const entry = report.sources.find((item) => item.source === name);
  assert.ok(entry, `expected source ${name} in report`);
  return entry;
}

test("flags repeated page while advertising more without stopping other sources", async () => {
  let alphaCalls = 0;
  let betaCalls = 0;

  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "alpha",
        async search(input) {
          alphaCalls += 1;
          if (input.page === 1) {
            return {
              ok: true,
              results: [{ id: "a1" }, { id: "a2" }],
              more: true,
            };
          }
          if (input.page === 2) {
            // Exact repeat of page 1 while still advertising more.
            return {
              ok: true,
              results: [{ id: "a1" }, { id: "a2" }],
              more: true,
            };
          }
          return {
            ok: true,
            results: [{ id: "a3" }],
            more: false,
          };
        },
      },
      {
        source: "beta",
        async search(input) {
          betaCalls += 1;
          if (input.page === 1) {
            return { ok: true, results: [{ id: "b1" }], more: true };
          }
          if (input.page === 2) {
            return { ok: true, results: [{ id: "b2" }], more: true };
          }
          return { ok: true, results: [{ id: "b3" }], more: false };
        },
      },
    ],
    { text: "tools" },
    { timeLimitMs: 100 },
  );

  const snap1 = lifecycle.snapshot();
  const snap2 = await lifecycle.next();
  const report12 = compareSearchPageSnapshots(snap1, snap2, byId);

  assert.equal(report12.previousRound, 1);
  assert.equal(report12.currentRound, 2);
  assert.equal(report12.hasMore, true);
  assert.equal(report12.repeatedPageCount, 1);
  assert.deepEqual(report12.repeatedSources, ["alpha"]);
  assert.equal(report12.advancedCount, 2);
  assert.equal(report12.emptyPageCount, 0);
  assert.equal(report12.firstFailureCount, 0);
  assert.equal(report12.skippedCount, 0);

  const alpha12 = findSource(report12, "alpha");
  assert.equal(alpha12.status, "repeated-page");
  assert.equal(alpha12.repeatedPage, true);
  assert.equal(alpha12.emptyPage, false);
  assert.equal(alpha12.more, true);
  assert.equal(alpha12.exhausted, false);
  assert.equal(alpha12.pageResultCount, 2);
  assert.deepEqual(alpha12.newIdentities, []);
  assert.deepEqual(alpha12.repeatedIdentities, ["a1", "a2"]);
  assert.deepEqual(alpha12.repeatedFromPreviousIdentities, ["a1", "a2"]);
  assert.deepEqual(alpha12.repeatedWithinPageIdentities, []);
  assert.equal(alpha12.newIdentityCount, 0);
  assert.equal(alpha12.repeatedIdentityCount, 2);

  const beta12 = findSource(report12, "beta");
  assert.equal(beta12.status, "progressed");
  assert.equal(beta12.repeatedPage, false);
  assert.equal(beta12.more, true);
  assert.equal(beta12.exhausted, false);
  assert.deepEqual(beta12.newIdentities, ["b2"]);
  assert.deepEqual(beta12.repeatedIdentities, []);

  // Observation only: lifecycle still advances both sources under existing rules.
  const snap3 = await lifecycle.next();
  assert.equal(alphaCalls, 3);
  assert.equal(betaCalls, 3);

  const report23 = compareSearchPageSnapshots(snap2, snap3, byId);
  assert.equal(report23.hasMore, false);
  assert.equal(report23.repeatedPageCount, 0);
  assert.deepEqual(report23.repeatedSources, []);
  assert.equal(findSource(report23, "alpha").status, "progressed");
  assert.equal(findSource(report23, "alpha").exhausted, true);
  assert.deepEqual(findSource(report23, "alpha").newIdentities, ["a3"]);
  assert.equal(findSource(report23, "beta").status, "progressed");
  assert.equal(findSource(report23, "beta").exhausted, true);
});

test("tracks independent paging speeds across exhausted, continuing, and stalled sources", async () => {
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "fast",
        async search() {
          return { ok: true, results: [{ id: "f1" }], more: false };
        },
      },
      {
        source: "medium",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "m1" }], more: true };
          }
          return { ok: true, results: [{ id: "m2" }], more: false };
        },
      },
      {
        source: "slow",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "s1" }], more: true };
          }
          if (input.page === 2) {
            return { ok: true, results: [{ id: "s2" }], more: true };
          }
          // Final page repeats an earlier item with more: false.
          return { ok: true, results: [{ id: "s1" }], more: false };
        },
      },
    ],
    { text: "speeds" },
    { timeLimitMs: 100 },
  );

  const snap1 = lifecycle.snapshot();
  const snap2 = await lifecycle.next();
  const report12 = compareSearchPageSnapshots(snap1, snap2, byId);
  const report12Copy = structuredClone(report12);

  assert.equal(report12.hasMore, true);
  assert.equal(report12.advancedCount, 2);
  assert.deepEqual(
    report12.sources.map((item) => [item.source, item.status, item.advanced]),
    [
      ["fast", "unchanged", false],
      ["medium", "progressed", true],
      ["slow", "progressed", true],
    ],
  );
  assert.equal(findSource(report12, "fast").exhausted, true);
  assert.equal(findSource(report12, "medium").exhausted, true);
  assert.equal(findSource(report12, "slow").exhausted, false);

  const snap3 = await lifecycle.next();
  const report23 = compareSearchPageSnapshots(snap2, snap3, byId);

  assert.equal(report23.hasMore, false);
  assert.equal(report23.advancedCount, 1);
  assert.equal(report23.repeatedPageCount, 1);
  assert.deepEqual(report23.repeatedSources, ["slow"]);

  const slow23 = findSource(report23, "slow");
  assert.equal(slow23.status, "repeated-page");
  assert.equal(slow23.repeatedPage, true);
  assert.equal(slow23.more, false);
  assert.equal(slow23.exhausted, true);
  assert.deepEqual(slow23.repeatedFromPreviousIdentities, ["s1"]);

  // Earlier report remains stable after further rounds.
  assert.deepEqual(report12, report12Copy);
});

test("distinguishes repeated listings within a page from repeats of prior pages", async () => {
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "within-new",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "a1" }], more: true };
          }
          // New id repeated within page 2 is still progress, not a stall.
          return {
            ok: true,
            results: [{ id: "n1" }, { id: "n1" }],
            more: true,
          };
        },
      },
      {
        source: "within-old",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "old1" }], more: true };
          }
          // Previously seen id repeated within page 2 IS a repeated page.
          return {
            ok: true,
            results: [{ id: "old1" }, { id: "old1" }],
            more: true,
          };
        },
      },
      {
        source: "mixed",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "x1" }], more: true };
          }
          return {
            ok: true,
            results: [{ id: "x1" }, { id: "x2" }, { id: "x2" }, { id: "x1" }],
            more: false,
          };
        },
      },
    ],
    { text: "dupes" },
    { timeLimitMs: 100 },
  );

  const snap1 = lifecycle.snapshot();
  const snap2 = await lifecycle.next();
  const report = compareSearchPageSnapshots(snap1, snap2, byId);

  assert.equal(report.repeatedPageCount, 1);
  assert.deepEqual(report.repeatedSources, ["within-old"]);

  const withinNew = findSource(report, "within-new");
  assert.equal(withinNew.status, "progressed");
  assert.equal(withinNew.repeatedPage, false);
  assert.deepEqual(withinNew.newIdentities, ["n1"]);
  assert.deepEqual(withinNew.repeatedFromPreviousIdentities, []);
  assert.deepEqual(withinNew.repeatedWithinPageIdentities, ["n1"]);
  assert.deepEqual(withinNew.repeatedIdentities, ["n1"]);
  assert.equal(withinNew.newIdentityCount, 1);
  assert.equal(withinNew.repeatedFromPreviousCount, 0);
  assert.equal(withinNew.repeatedWithinPageCount, 1);
  assert.equal(withinNew.repeatedIdentityCount, 1);

  const withinOld = findSource(report, "within-old");
  assert.equal(withinOld.status, "repeated-page");
  assert.equal(withinOld.repeatedPage, true);
  assert.deepEqual(withinOld.newIdentities, []);
  assert.deepEqual(withinOld.repeatedFromPreviousIdentities, ["old1"]);
  assert.deepEqual(withinOld.repeatedWithinPageIdentities, ["old1"]);
  assert.deepEqual(withinOld.repeatedIdentities, ["old1"]);

  const mixed = findSource(report, "mixed");
  assert.equal(mixed.status, "progressed");
  assert.equal(mixed.repeatedPage, false);
  assert.equal(mixed.exhausted, true);
  assert.deepEqual(mixed.newIdentities, ["x2"]);
  assert.deepEqual(mixed.repeatedFromPreviousIdentities, ["x1"]);
  assert.deepEqual(mixed.repeatedWithinPageIdentities, ["x2", "x1"]);
  assert.deepEqual(mixed.repeatedIdentities, ["x1", "x2"]);
  assert.equal(mixed.pageResultCount, 4);
});

test("reports timeout after useful results, first failures, and previously skipped reasons", async () => {
  const retryAt = 1790000999;
  const stalled = deferred();
  let triggerTimeout;

  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "offline-start",
        async search() {
          return { ok: false, kind: "offline", message: "down" };
        },
      },
      {
        source: "timeout-later",
        search(input) {
          if (input.page === 1) {
            return Promise.resolve({
              ok: true,
              results: [{ id: "t1" }],
              more: true,
            });
          }
          return stalled.promise;
        },
      },
      {
        source: "limit-later",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "l1" }], more: true };
          }
          return {
            ok: false,
            kind: "limit-reached",
            message: "rate limited",
            retryAt,
          };
        },
      },
      {
        source: "healthy",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "h1" }], more: true };
          }
          return { ok: true, results: [{ id: "h2" }], more: false };
        },
      },
    ],
    { text: "partial" },
    {
      timeLimitMs: 50,
      startTimer(callback) {
        triggerTimeout = callback;
        return () => {};
      },
    },
  );

  const snap1 = lifecycle.snapshot();
  const nextPromise = lifecycle.next();
  await Promise.resolve();
  await Promise.resolve();
  triggerTimeout();
  const snap2 = await nextPromise;

  const report = compareSearchPageSnapshots(snap1, snap2, byId);
  const beforeLate = structuredClone(report);

  // Late reply after timeout must not affect report or snapshot.
  stalled.resolve({ ok: true, results: [{ id: "late" }], more: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    compareSearchPageSnapshots(snap1, lifecycle.snapshot(), byId),
    beforeLate,
  );

  assert.equal(report.hasMore, false);
  assert.equal(report.firstFailureCount, 2);
  assert.equal(report.skippedCount, 3);
  assert.deepEqual(
    report.firstFailures.map((item) => [item.source, item.reason]),
    [
      ["limit-later", "limit-reached"],
      ["timeout-later", "timeout"],
    ],
  );
  assert.deepEqual(
    report.skipped.map((item) => [item.source, item.reason]),
    [
      ["limit-later", "limit-reached"],
      ["offline-start", "offline"],
      ["timeout-later", "timeout"],
    ],
  );

  const offlineStart = findSource(report, "offline-start");
  assert.equal(offlineStart.status, "skipped");
  assert.equal(offlineStart.firstFailure, false);
  assert.equal(offlineStart.answered, false);
  assert.equal(offlineStart.hadResultsBeforeFailure, false);
  assert.equal(offlineStart.skipReason, "offline");
  assert.equal(offlineStart.skipMessage, "Source is offline.");

  const timeoutLater = findSource(report, "timeout-later");
  assert.equal(timeoutLater.status, "first-failure");
  assert.equal(timeoutLater.firstFailure, true);
  assert.equal(timeoutLater.answered, true);
  assert.equal(timeoutLater.hadResultsBeforeFailure, true);
  assert.equal(timeoutLater.previousPage, 1);
  assert.equal(timeoutLater.currentPage, 1);
  assert.equal(timeoutLater.currentResultCount, 1);
  assert.equal(timeoutLater.more, false);
  assert.equal(timeoutLater.exhausted, false);
  assert.equal(timeoutLater.skipReason, "timeout");
  assert.equal(timeoutLater.skipMessage, "Source search timed out.");

  const limitLater = findSource(report, "limit-later");
  assert.equal(limitLater.status, "first-failure");
  assert.equal(limitLater.firstFailure, true);
  assert.equal(limitLater.hadResultsBeforeFailure, true);
  assert.equal(limitLater.skipReason, "limit-reached");
  assert.equal(limitLater.retryAt, retryAt);

  const healthy = findSource(report, "healthy");
  assert.equal(healthy.status, "progressed");
  assert.equal(healthy.exhausted, true);
  assert.deepEqual(healthy.newIdentities, ["h2"]);
});

test("distinguishes genuinely empty final page from empty page still advertising more", async () => {
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "empty-final",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "e1" }], more: true };
          }
          return { ok: true, results: [], more: false };
        },
      },
      {
        source: "empty-more",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "m1" }], more: true };
          }
          return { ok: true, results: [], more: true };
        },
      },
    ],
    { text: "empty" },
    { timeLimitMs: 100 },
  );

  const snap1 = lifecycle.snapshot();
  const snap2 = await lifecycle.next();
  const report = compareSearchPageSnapshots(snap1, snap2, byId);

  assert.equal(report.hasMore, true);
  assert.equal(report.emptyPageCount, 2);
  assert.equal(report.repeatedPageCount, 0);
  assert.deepEqual(report.repeatedSources, []);

  const emptyFinal = findSource(report, "empty-final");
  assert.equal(emptyFinal.status, "empty-page");
  assert.equal(emptyFinal.emptyPage, true);
  assert.equal(emptyFinal.repeatedPage, false);
  assert.equal(emptyFinal.pageResultCount, 0);
  assert.equal(emptyFinal.more, false);
  assert.equal(emptyFinal.exhausted, true);

  const emptyMore = findSource(report, "empty-more");
  assert.equal(emptyMore.status, "empty-page");
  assert.equal(emptyMore.emptyPage, true);
  assert.equal(emptyMore.repeatedPage, false);
  assert.equal(emptyMore.pageResultCount, 0);
  assert.equal(emptyMore.more, true);
  assert.equal(emptyMore.exhausted, false);
});

test("returns deeply frozen report independent of snapshot mutations and handles new source", () => {
  const previous = {
    round: 1,
    hasMore: true,
    found: [],
    progress: [],
    skipped: [],
  };
  const current = {
    round: 2,
    hasMore: true,
    found: [{ source: "late-join", results: [{ id: "j1" }], more: true }],
    progress: [
      { source: "late-join", page: 1, results: [{ id: "j1" }], more: true },
    ],
    skipped: [],
  };

  const report = compareSearchPageSnapshots(previous, current, byId);

  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.sources), true);
  assert.equal(Object.isFrozen(report.repeatedSources), true);
  assert.equal(Object.isFrozen(report.firstFailures), true);
  assert.equal(Object.isFrozen(report.skipped), true);
  assert.equal(Object.isFrozen(report.sources[0]), true);
  assert.equal(Object.isFrozen(report.sources[0].newIdentities), true);

  current.progress[0].results.push({ id: "mutated" });
  assert.deepEqual(report.sources[0].newIdentities, ["j1"]);
  assert.equal(report.sources[0].previousPage, null);
  assert.equal(report.sources[0].currentPage, 1);
  assert.equal(report.sources[0].status, "progressed");
});

test("rejects invalid snapshots, backwards rounds or pages, shrinking results, and bad identities", () => {
  const base = {
    round: 1,
    hasMore: true,
    found: [],
    progress: [{ source: "a", page: 1, results: [{ id: "1" }], more: true }],
    skipped: [],
  };

  assert.throws(() => compareSearchPageSnapshots(null, base, byId), TypeError);
  assert.throws(() => compareSearchPageSnapshots(base, null, byId), TypeError);
  assert.throws(() => compareSearchPageSnapshots(base, base, null), TypeError);

  assert.throws(
    () => compareSearchPageSnapshots({ ...base, round: 2 }, base, byId),
    RangeError,
  );
  assert.throws(
    () =>
      compareSearchPageSnapshots(
        { ...base, round: 1, progress: [{ ...base.progress[0], page: 2 }] },
        { ...base, round: 2, progress: [{ ...base.progress[0], page: 1 }] },
        byId,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      compareSearchPageSnapshots(
        base,
        {
          round: 2,
          hasMore: false,
          found: [],
          progress: [{ source: "a", page: 2, results: [], more: false }],
          skipped: [],
        },
        byId,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      compareSearchPageSnapshots(
        base,
        {
          round: 2,
          hasMore: false,
          found: [],
          progress: [
            {
              source: "a",
              page: 2,
              results: [{ id: "1" }, { id: "" }],
              more: false,
            },
          ],
          skipped: [],
        },
        byId,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      compareSearchPageSnapshots(
        base,
        {
          round: 2,
          hasMore: false,
          found: [],
          progress: [],
          skipped: [{ source: "a", reason: "unknown", message: "bad" }],
        },
        byId,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      compareSearchPageSnapshots(
        base,
        {
          round: 2,
          hasMore: false,
          found: [],
          progress: [
            { source: "dup", page: 1, results: [], more: false },
            { source: "dup", page: 1, results: [], more: false },
          ],
          skipped: [],
        },
        byId,
      ),
    RangeError,
  );
});
