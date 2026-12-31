import test from "node:test";
import assert from "node:assert/strict";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import {
  analyzeSourcePageCycleHistory,
  createSourcePageCycleHistory,
} from "../packages/core/src/source-page-cycle-history.ts";

function byId(item) {
  return item.id;
}

function findSource(report, name) {
  const entry = report.sources.find((item) => item.source === name);
  assert.ok(entry, `expected source ${name} in report`);
  return entry;
}

test("detects a two-page loop beside a progressing source without exhausting or changing pagination", async () => {
  const calls = [];
  const loopPages = [
    [{ id: "a1" }, { id: "a2" }],
    [{ id: "b1" }, { id: "b2" }],
    [{ id: "a1" }, { id: "a2" }],
    [{ id: "b1" }, { id: "b2" }],
    [{ id: "a1" }, { id: "a2" }],
  ];
  const healthyPages = [
    [{ id: "h1" }],
    [{ id: "h2" }],
    [{ id: "h3" }],
    [{ id: "h4" }],
  ];

  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "looping",
        async search(input) {
          calls.push(["looping", input.page]);
          return {
            ok: true,
            results: loopPages[input.page - 1],
            more: true,
          };
        },
      },
      {
        source: "healthy",
        async search(input) {
          calls.push(["healthy", input.page]);
          return {
            ok: true,
            results: healthyPages[input.page - 1],
            more: input.page < healthyPages.length,
          };
        },
      },
    ],
    { text: "cycle" },
    { timeLimitMs: 100 },
  );

  const history = createSourcePageCycleHistory(byId);
  const snap1 = lifecycle.snapshot();
  const r1 = history.record(snap1);
  assert.equal(r1.cycleCount, 0);
  assert.equal(r1.revisitedCount, 0);

  const snap2 = await lifecycle.next();
  const r2 = history.record(snap2);
  assert.equal(r2.cycleCount, 0);
  assert.equal(r2.revisitedCount, 0);

  // Page 3 repeats page 1 non-contiguously: reported as revisited-page.
  const snap3 = await lifecycle.next();
  const r3 = history.record(snap3);
  assert.equal(r3.cycleCount, 0);
  assert.equal(r3.revisitedCount, 1);
  assert.deepEqual(r3.revisitedSources, ["looping"]);
  const loop3 = findSource(r3, "looping");
  assert.equal(loop3.status, "revisited-page");
  assert.equal(loop3.cycleDetected, false);
  assert.equal(loop3.cycleKind, "revisited-page");
  assert.equal(loop3.firstRepeatedSpan.firstSpan.startPage, 1);
  assert.equal(loop3.firstRepeatedSpan.repeatedSpan.startPage, 3);
  assert.equal(loop3.more, true);
  assert.equal(loop3.exhausted, false);

  // Page 4 completes the contiguous two-page loop [1,2] == [3,4].
  const snap4 = await lifecycle.next();
  const r4 = history.record(snap4);
  assert.equal(r4.hasMore, true);
  assert.equal(r4.cycleCount, 1);
  assert.equal(r4.revisitedCount, 0);
  assert.deepEqual(r4.cycleSources, ["looping"]);
  assert.deepEqual(r4.revisitedSources, []);

  const loop4 = findSource(r4, "looping");
  assert.equal(loop4.status, "cycle-detected");
  assert.equal(loop4.cycleDetected, true);
  assert.equal(loop4.cycleKind, "repeated-sequence");
  assert.equal(loop4.cycleWhileMore, true);
  assert.equal(loop4.more, true);
  assert.equal(loop4.exhausted, false);
  assert.equal(loop4.pageCount, 4);
  assert.equal(loop4.totalResultCount, 8);
  assert.equal(loop4.uniqueIdentityCount, 4);
  assert.deepEqual(loop4.newIdentities, ["a1", "a2", "b1", "b2"]);
  assert.equal(loop4.hasNewIdentities, true);
  assert.equal(loop4.lastPageHasNewIdentities, false);
  assert.deepEqual(loop4.firstRepeatedSpan.firstSpan.pages, [1, 2]);
  assert.deepEqual(loop4.firstRepeatedSpan.repeatedSpan.pages, [3, 4]);
  assert.equal(loop4.firstRepeatedSpan.length, 2);
  assert.equal(loop4.firstRepeatedSpan.allRepeatedMore, true);
  assert.equal(loop4.firstRepeatedSpan.hasNewIdentitiesInRepeatedSpan, false);
  assert.deepEqual(loop4.firstRepeatedSpan.newIdentitiesInRepeatedSpan, []);

  const healthy4 = findSource(r4, "healthy");
  assert.equal(healthy4.status, "progressed");
  assert.equal(healthy4.cycleDetected, false);
  assert.equal(healthy4.more, false);
  assert.equal(healthy4.exhausted, true);
  assert.deepEqual(healthy4.newIdentities, ["h1", "h2", "h3", "h4"]);
  assert.equal(healthy4.totalResultCount, 4);

  // Pagination behavior is completely unchanged: lifecycle keeps advancing looping only.
  assert.equal(lifecycle.hasMore, true);
  const snap5 = await lifecycle.next();
  const r5 = history.record(snap5);
  assert.deepEqual(calls, [
    ["looping", 1],
    ["healthy", 1],
    ["looping", 2],
    ["healthy", 2],
    ["looping", 3],
    ["healthy", 3],
    ["looping", 4],
    ["healthy", 4],
    ["looping", 5],
  ]);

  // First repeated span stays pinned to [1,2] -> [3,4] and preserves page 5 data.
  const loop5 = findSource(r5, "looping");
  assert.equal(loop5.pageCount, 5);
  assert.equal(loop5.totalResultCount, 10);
  assert.deepEqual(loop5.firstRepeatedSpan.firstSpan.pages, [1, 2]);
  assert.deepEqual(loop5.firstRepeatedSpan.repeatedSpan.pages, [3, 4]);
  assert.equal(loop5.more, true);
  assert.equal(loop5.exhausted, false);

  // Pure function matches recorded history.
  assert.deepEqual(
    analyzeSourcePageCycleHistory([snap1, snap2, snap3, snap4, snap5], byId),
    r5,
  );
});

test("treats an overlapping page with one new result as progress rather than a cycle", async () => {
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "overlapping",
        async search(input) {
          if (input.page === 1) {
            return {
              ok: true,
              results: [{ id: "a1" }, { id: "a2" }],
              more: true,
            };
          }
          if (input.page === 2) {
            // Repeats a1 and a2, but brings one genuinely new result a3.
            return {
              ok: true,
              results: [{ id: "a1" }, { id: "a2" }, { id: "a3" }],
              more: true,
            };
          }
          return {
            ok: true,
            results: [{ id: "a1" }, { id: "a2" }, { id: "a3" }],
            more: true,
          };
        },
      },
    ],
    { text: "overlap" },
    { timeLimitMs: 100 },
  );

  const snap1 = lifecycle.snapshot();
  const snap2 = await lifecycle.next();
  const r2 = analyzeSourcePageCycleHistory([snap1, snap2], byId);

  const s2 = findSource(r2, "overlapping");
  assert.equal(s2.status, "progressed");
  assert.equal(s2.cycleDetected, false);
  assert.equal(s2.firstRepeatedSpan, null);
  assert.equal(s2.uniqueIdentityCount, 3);
  assert.equal(s2.totalResultCount, 5);
  assert.deepEqual(s2.newIdentities, ["a1", "a2", "a3"]);
  assert.equal(s2.hasNewIdentities, true);
  assert.equal(s2.lastPageHasNewIdentities, true);
  assert.deepEqual(s2.pages[1].newIdentities, ["a3"]);
  assert.deepEqual(s2.pages[1].repeatedIdentities, ["a1", "a2"]);
  assert.equal(s2.more, true);
  assert.equal(s2.exhausted, false);

  // If page 3 repeats page 2 exactly, the cycle is [2] -> [3] and a3 is preserved.
  const snap3 = await lifecycle.next();
  const r3 = analyzeSourcePageCycleHistory([snap1, snap2, snap3], byId);
  const s3 = findSource(r3, "overlapping");
  assert.equal(s3.status, "cycle-detected");
  assert.equal(s3.cycleDetected, true);
  assert.deepEqual(s3.firstRepeatedSpan.firstSpan.pages, [2]);
  assert.deepEqual(s3.firstRepeatedSpan.repeatedSpan.pages, [3]);
  assert.equal(s3.firstRepeatedSpan.hasNewIdentitiesInRepeatedSpan, false);
  assert.equal(s3.hasNewIdentities, true);
  assert.deepEqual(s3.newIdentities, ["a1", "a2", "a3"]);
  assert.equal(s3.more, true);
  assert.equal(s3.exhausted, false);
});

test("preserves prior pages and cycle evidence when a continuation fails", async () => {
  const retryAt = 1790001234;
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "fails-midway",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "m1" }], more: true };
          }
          if (input.page === 2) {
            return { ok: true, results: [{ id: "m2" }], more: true };
          }
          return {
            ok: false,
            kind: "limit-reached",
            message: "rate limit",
            retryAt,
          };
        },
      },
      {
        source: "cycles-then-fails",
        async search(input) {
          if (input.page === 1 || input.page === 3) {
            return { ok: true, results: [{ id: "c1" }], more: true };
          }
          if (input.page === 2 || input.page === 4) {
            return { ok: true, results: [{ id: "c2" }], more: true };
          }
          return {
            ok: false,
            kind: "offline",
            message: "went offline",
          };
        },
      },
      {
        source: "fails-immediately",
        async search() {
          return { ok: false, kind: "sign-in-needed", message: "sign in" };
        },
      },
    ],
    { text: "failure" },
    { timeLimitMs: 100 },
  );

  const snaps = [lifecycle.snapshot()];
  while (lifecycle.hasMore) {
    snaps.push(await lifecycle.next());
  }

  const report = analyzeSourcePageCycleHistory(snaps, byId);
  assert.equal(report.hasMore, false);
  assert.equal(report.failedCount, 3);
  assert.equal(report.cycleCount, 1);
  assert.deepEqual(report.cycleSources, ["cycles-then-fails"]);

  const midway = findSource(report, "fails-midway");
  assert.equal(midway.status, "failed");
  assert.equal(midway.failed, true);
  assert.equal(midway.hadResultsBeforeFailure, true);
  assert.equal(midway.more, false);
  assert.equal(midway.exhausted, false);
  assert.equal(midway.skipReason, "limit-reached");
  assert.equal(midway.retryAt, retryAt);
  assert.deepEqual(midway.newIdentities, ["m1", "m2"]);
  assert.equal(midway.pageCount, 2);

  const cyclesThenFails = findSource(report, "cycles-then-fails");
  assert.equal(cyclesThenFails.status, "cycle-detected");
  assert.equal(cyclesThenFails.cycleDetected, true);
  assert.equal(cyclesThenFails.failed, true);
  assert.equal(cyclesThenFails.hadResultsBeforeFailure, true);
  assert.equal(cyclesThenFails.more, false);
  assert.equal(cyclesThenFails.exhausted, false);
  assert.equal(cyclesThenFails.skipReason, "offline");
  assert.deepEqual(cyclesThenFails.firstRepeatedSpan.firstSpan.pages, [1, 2]);
  assert.deepEqual(
    cyclesThenFails.firstRepeatedSpan.repeatedSpan.pages,
    [3, 4],
  );
  assert.deepEqual(cyclesThenFails.newIdentities, ["c1", "c2"]);

  const immediate = findSource(report, "fails-immediately");
  assert.equal(immediate.status, "failed");
  assert.equal(immediate.failed, true);
  assert.equal(immediate.hadResultsBeforeFailure, false);
  assert.equal(immediate.pageCount, 0);
  assert.equal(immediate.exhausted, false);
  assert.equal(immediate.skipReason, "sign-in-needed");
});

test("does not report repeated empty pages as a cycle", async () => {
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "empty-more",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "e1" }], more: true };
          }
          return { ok: true, results: [], more: true };
        },
      },
      {
        source: "empty-final",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [{ id: "f1" }], more: true };
          }
          return { ok: true, results: [], more: false };
        },
      },
    ],
    { text: "empty" },
    { timeLimitMs: 100 },
  );

  const snap1 = lifecycle.snapshot();
  const snap2 = await lifecycle.next();
  const snap3 = await lifecycle.next();

  const report = analyzeSourcePageCycleHistory([snap1, snap2, snap3], byId);
  assert.equal(report.cycleCount, 0);
  assert.equal(report.revisitedCount, 0);
  assert.equal(report.emptyPageSourceCount, 2);

  const emptyMore = findSource(report, "empty-more");
  assert.equal(emptyMore.status, "empty-page");
  assert.equal(emptyMore.cycleDetected, false);
  assert.equal(emptyMore.emptyPageCount, 2);
  assert.deepEqual(emptyMore.newIdentities, ["e1"]);
  assert.equal(emptyMore.more, true);
  assert.equal(emptyMore.exhausted, false);

  const emptyFinal = findSource(report, "empty-final");
  assert.equal(emptyFinal.status, "empty-page");
  assert.equal(emptyFinal.cycleDetected, false);
  assert.equal(emptyFinal.emptyPageCount, 1);
  assert.deepEqual(emptyFinal.newIdentities, ["f1"]);
  assert.equal(emptyFinal.more, false);
  assert.equal(emptyFinal.exhausted, true);
});

test("keeps independent new queries completely isolated", async () => {
  const firstHistory = createSourcePageCycleHistory(byId);
  const firstLifecycle = await startSearchPageLifecycle(
    [
      {
        source: "shared-source",
        async search(input) {
          return {
            ok: true,
            results: [{ id: input.page % 2 === 1 ? "x1" : "x2" }],
            more: true,
          };
        },
      },
    ],
    { text: "query-one" },
    { timeLimitMs: 100 },
  );

  const q1Snaps = [firstLifecycle.snapshot()];
  for (let i = 0; i < 3; i += 1) {
    q1Snaps.push(await firstLifecycle.next());
  }
  for (const snap of q1Snaps) {
    firstHistory.record(snap);
  }
  assert.equal(firstHistory.report().cycleCount, 1);

  // Independent new query with the same source name and same result ids.
  const secondHistory = createSourcePageCycleHistory(byId);
  const secondLifecycle = await startSearchPageLifecycle(
    [
      {
        source: "shared-source",
        async search(input) {
          return {
            ok: true,
            results: [{ id: input.page === 1 ? "x1" : "x2" }],
            more: input.page < 2,
          };
        },
      },
    ],
    { text: "query-two" },
    { timeLimitMs: 100 },
  );

  const q2Snaps = [secondLifecycle.snapshot(), await secondLifecycle.next()];
  for (const snap of q2Snaps) {
    secondHistory.record(snap);
  }

  const q2Report = secondHistory.report();
  assert.equal(q2Report.snapshotCount, 2);
  assert.equal(q2Report.cycleCount, 0);
  assert.equal(q2Report.revisitedCount, 0);
  const shared = findSource(q2Report, "shared-source");
  assert.equal(shared.status, "progressed");
  assert.equal(shared.pageCount, 2);
  assert.equal(shared.exhausted, true);
  assert.deepEqual(shared.newIdentities, ["x1", "x2"]);

  // Pure function also isolates independent query histories.
  assert.equal(analyzeSourcePageCycleHistory(q2Snaps, byId).cycleCount, 0);
  assert.equal(analyzeSourcePageCycleHistory(q1Snaps, byId).cycleCount, 1);
});

test("reports exact first repeated span after a prefix and for length-3 loops", () => {
  const makeSnapshot = (round, pageItems, more = true) => ({
    round,
    hasMore: more,
    found: [{ source: "s", results: pageItems.flat(), more }],
    progress: [{ source: "s", page: round, results: pageItems.flat(), more }],
    skipped: [],
  });

  // Prefix p0, then two-page loop [a1, b1] repeated twice.
  const seq = [
    [{ id: "p0" }],
    [{ id: "a1" }],
    [{ id: "b1" }],
    [{ id: "a1" }],
    [{ id: "b1" }],
  ];
  const prefixSnaps = seq.map((_, idx) =>
    makeSnapshot(idx + 1, seq.slice(0, idx + 1), true),
  );
  const prefixReport = analyzeSourcePageCycleHistory(prefixSnaps, byId);
  const prefixSource = findSource(prefixReport, "s");
  assert.equal(prefixSource.cycleDetected, true);
  assert.deepEqual(prefixSource.firstRepeatedSpan.firstSpan.pages, [2, 3]);
  assert.deepEqual(prefixSource.firstRepeatedSpan.repeatedSpan.pages, [4, 5]);
  assert.equal(prefixSource.firstRepeatedSpan.length, 2);
  assert.equal(
    prefixSource.firstRepeatedSpan.hasNewIdentitiesInRepeatedSpan,
    false,
  );

  // Three-page loop [x, y, z, x, y, z].
  const threeSeq = [
    [{ id: "x" }],
    [{ id: "y" }],
    [{ id: "z" }],
    [{ id: "x" }],
    [{ id: "y" }],
    [{ id: "z" }],
  ];
  const threeSnaps = threeSeq.map((_, idx) =>
    makeSnapshot(idx + 1, threeSeq.slice(0, idx + 1), true),
  );
  const threeReport = analyzeSourcePageCycleHistory(threeSnaps, byId);
  const threeSource = findSource(threeReport, "s");
  assert.equal(threeSource.cycleDetected, true);
  assert.deepEqual(threeSource.firstRepeatedSpan.firstSpan.pages, [1, 2, 3]);
  assert.deepEqual(threeSource.firstRepeatedSpan.repeatedSpan.pages, [4, 5, 6]);
  assert.equal(threeSource.firstRepeatedSpan.length, 3);
});

test("rejects a missing middle page instead of treating cumulative results as one page", () => {
  const snapshot = (round, page, ids) => ({
    round,
    hasMore: true,
    found: [{ source: "s", results: ids.map((id) => ({ id })), more: true }],
    progress: [
      { source: "s", page, results: ids.map((id) => ({ id })), more: true },
    ],
    skipped: [],
  });

  assert.throws(
    () =>
      analyzeSourcePageCycleHistory(
        [snapshot(1, 1, ["a", "b"]), snapshot(3, 3, ["a", "b", "a", "b"])],
        byId,
      ),
    /advanced from page 1 to page 3; pages must be consecutive/,
  );
});

test("returns frozen reports isolated from caller mutations and rejects invalid input", () => {
  const empty = analyzeSourcePageCycleHistory([], byId);
  assert.equal(empty.snapshotCount, 0);
  assert.equal(empty.firstRound, null);
  assert.equal(empty.lastRound, null);
  assert.equal(Object.isFrozen(empty), true);

  const history = createSourcePageCycleHistory(byId);
  const snap1 = {
    round: 1,
    hasMore: true,
    found: [{ source: "a", results: [{ id: "1" }], more: true }],
    progress: [{ source: "a", page: 1, results: [{ id: "1" }], more: true }],
    skipped: [],
  };
  const report = history.record(snap1);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.sources), true);
  assert.equal(Object.isFrozen(report.sources[0]), true);
  assert.equal(Object.isFrozen(report.sources[0].pages), true);

  snap1.progress[0].results.push({ id: "mutated" });
  assert.deepEqual(history.report().sources[0].newIdentities, ["1"]);

  assert.throws(() => analyzeSourcePageCycleHistory(null, byId), TypeError);
  assert.throws(() => analyzeSourcePageCycleHistory([], null), TypeError);
  assert.throws(() => createSourcePageCycleHistory(null), TypeError);
  assert.throws(() => analyzeSourcePageCycleHistory([null], byId), TypeError);
  assert.throws(
    () =>
      analyzeSourcePageCycleHistory(
        [
          { ...snap1, round: 2 },
          { ...snap1, round: 1 },
        ],
        byId,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeSourcePageCycleHistory(
        [
          {
            round: 1,
            hasMore: true,
            found: [],
            progress: [
              { source: "a", page: 2, results: [{ id: "1" }], more: true },
            ],
            skipped: [],
          },
          {
            round: 2,
            hasMore: true,
            found: [],
            progress: [
              { source: "a", page: 1, results: [{ id: "1" }], more: true },
            ],
            skipped: [],
          },
        ],
        byId,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeSourcePageCycleHistory(
        [
          {
            round: 1,
            hasMore: true,
            found: [],
            progress: [
              { source: "a", page: 1, results: [{ id: "1" }], more: true },
            ],
            skipped: [],
          },
          {
            round: 2,
            hasMore: true,
            found: [],
            progress: [{ source: "a", page: 2, results: [], more: true }],
            skipped: [],
          },
        ],
        byId,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeSourcePageCycleHistory(
        [
          {
            round: 1,
            hasMore: true,
            found: [],
            progress: [
              { source: "a", page: 1, results: [{ id: "" }], more: true },
            ],
            skipped: [],
          },
        ],
        byId,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeSourcePageCycleHistory(
        [
          {
            round: 1,
            hasMore: false,
            found: [],
            progress: [],
            skipped: [{ source: "a", reason: "invalid", message: "bad" }],
          },
        ],
        byId,
      ),
    RangeError,
  );
});
