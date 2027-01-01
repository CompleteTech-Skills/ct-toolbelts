import assert from "node:assert/strict";
import test from "node:test";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";
import {
  analyzeSourcePageCycleHistory,
  createSourcePageCycleHistory,
} from "../packages/core/src/source-page-cycle-history.ts";

const query = { text: "retry-page-cycle", page: 1 };
const item = (id) => ({ id });
const byId = (entry) => entry.id;

const TIMEOUT_SKIP = {
  source: "flaky",
  reason: "timeout",
  message: "Source search timed out.",
};

function findSource(report, name) {
  const entry = report.sources.find((candidate) => candidate.source === name);
  assert.ok(entry, `expected source "${name}" in cycle history report`);
  return entry;
}

function toSnapshot(state, round) {
  const skippedNames = new Set(state.skipped.map((entry) => entry.source));
  return {
    found: state.found.map((entry) => ({
      source: entry.source,
      results: [...entry.results],
      more: entry.more,
    })),
    skipped: state.skipped.map((entry) => ({ ...entry })),
    progress: state.progress.map((entry) => ({
      source: entry.source,
      page: entry.page,
      results: [...entry.results],
      more: entry.more,
    })),
    hasMore: state.progress.some(
      (entry) => entry.more && !skippedNames.has(entry.source),
    ),
    round,
  };
}

function createScriptedRun(retryAnswer) {
  const ledger = [];
  const latePageTwo = Promise.withResolvers();
  let flakyPageTwoCalls = 0;
  let now = 0;
  let deadline;

  const options = {
    timeLimitMs: 25,
    startTimer(callback, ms) {
      assert.equal(ms, 25);
      assert.equal(deadline, undefined);
      deadline = { at: now + ms, callback };
      return () => {
        deadline = undefined;
      };
    },
  };

  const sources = [
    {
      source: "flaky",
      search(input, signal) {
        ledger.push({ source: "flaky", input: { ...input }, signal });
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [item("s1"), item("s2")],
            more: true,
          });
        }
        if (input.page === 2) {
          flakyPageTwoCalls += 1;
          if (flakyPageTwoCalls === 1) {
            return latePageTwo.promise;
          }
          return Promise.resolve(retryAnswer);
        }
        return Promise.resolve({
          ok: true,
          results: [item(`flaky-p${input.page}`)],
          more: false,
        });
      },
    },
    {
      source: "steady",
      search(input, signal) {
        ledger.push({ source: "steady", input: { ...input }, signal });
        return Promise.resolve({
          ok: true,
          results: [item(`steady-p${input.page}`)],
          more: input.page < 3,
        });
      },
    },
    {
      source: "offline",
      search(input, signal) {
        ledger.push({ source: "offline", input: { ...input }, signal });
        return Promise.resolve({
          ok: false,
          kind: "offline",
          message: "Source is offline.",
        });
      },
    },
  ];

  function advanceTo(time) {
    assert.ok(time >= now);
    now = time;
    if (deadline && deadline.at <= now) {
      deadline.callback();
    }
  }

  function selectRetries(state) {
    const failed = new Set(state.skipped.map((entry) => entry.source));
    const found = state.found.filter((entry) => !failed.has(entry.source));
    const latestRequests = state.skipped.map(({ source }) =>
      ledger.findLast((call) => call.source === source),
    );
    return selectParallelPageRetries(
      sources,
      latestRequests,
      { found, skipped: state.skipped },
      now,
    );
  }

  async function runScenario() {
    const history = createSourcePageCycleHistory(byId);
    const snapshots = [];

    // Round 1: flaky and steady return page 1; offline fails with an attributable reason.
    const first = await searchAllSources(sources, query, options);
    const state1 = {
      ...first,
      progress: first.found.map((entry) => ({ ...entry, page: 1 })),
    };
    const snap1 = toSnapshot(state1, 1);
    snapshots.push(snap1);
    const h1 = history.record(snap1);

    assert.deepEqual(state1.skipped, [
      {
        source: "offline",
        reason: "offline",
        message: "Source is offline.",
      },
    ]);
    assert.equal(findSource(h1, "flaky").uniqueIdentityCount, 2);
    assert.equal(findSource(h1, "steady").uniqueIdentityCount, 1);
    assert.equal(findSource(h1, "offline").skipReason, "offline");

    // Round 2: steady advances to page 2 while flaky hangs and times out at the deadline.
    const round2Start = ledger.length;
    const round2Pending = continueSourcePages(sources, query, state1, options);
    await Promise.resolve();
    const round2Batch = ledger.slice(round2Start);
    assert.deepEqual(
      round2Batch.map((call) => `${call.source}-${call.input.page}`),
      ["flaky-2", "steady-2"],
    );

    advanceTo(now + options.timeLimitMs - 1);
    assert.ok(round2Batch.every(({ signal }) => !signal.aborted));
    advanceTo(now + 1);
    assert.deepEqual(
      round2Batch
        .filter(({ signal }) => signal.aborted)
        .map((call) => call.source),
      ["flaky"],
    );

    const state2 = await round2Pending;
    assert.equal(deadline, undefined);
    const snap2 = toSnapshot(state2, 2);
    snapshots.push(snap2);
    const h2 = history.record(snap2);

    assert.deepEqual(state2.skipped, [
      {
        source: "offline",
        reason: "offline",
        message: "Source is offline.",
      },
      TIMEOUT_SKIP,
    ]);
    assert.deepEqual(state2.lastSuccessfulMoreBySource, { flaky: true });
    assert.equal(findSource(h2, "flaky").status, "failed");
    assert.equal(findSource(h2, "flaky").skipReason, "timeout");
    assert.equal(findSource(h2, "flaky").skipMessage, TIMEOUT_SKIP.message);
    assert.equal(findSource(h2, "flaky").hadResultsBeforeFailure, true);
    assert.equal(findSource(h2, "steady").pageCount, 2);
    assert.equal(findSource(h2, "steady").uniqueIdentityCount, 2);

    // Select retries using the failed sources' original request positions.
    const selection = selectRetries(state2);
    assert.deepEqual(selection.unavailable, []);
    assert.deepEqual(
      selection.requests.map(({ source, input }) => ({
        source: source.source,
        input,
      })),
      [
        { source: "offline", input: { text: "retry-page-cycle", page: 1 } },
        { source: "flaky", input: { text: "retry-page-cycle", page: 2 } },
      ],
    );

    // Reopen only flaky at its original failed page (page 2); keep offline skipped
    // and steady paused for the isolated retry call so steady does not re-request page 2.
    const flakyRetryRequest = selection.requests.find(
      ({ source }) => source.source === "flaky",
    );
    assert.ok(flakyRetryRequest);
    const steadyBeforeRetry = state2.progress.find(
      (entry) => entry.source === "steady",
    );
    assert.ok(steadyBeforeRetry);

    const retryStateInput = {
      ...state2,
      progress: state2.progress.map((entry) => {
        if (entry.source === "flaky") {
          return { ...entry, more: state2.lastSuccessfulMoreBySource.flaky };
        }
        if (entry.source === "steady") {
          return { ...entry, more: false };
        }
        return entry;
      }),
      skipped: state2.skipped.filter((entry) => entry.source !== "flaky"),
    };

    const retryStart = ledger.length;
    const retryResult = await continueSourcePages(
      sources,
      query,
      retryStateInput,
      options,
    );
    assert.deepEqual(
      ledger.slice(retryStart).map(({ source, input }) => ({ source, input })),
      [{ source: "flaky", input: flakyRetryRequest.input }],
    );

    // Restore steady's continuation flag so round 3 advances steady to page 3
    // without re-fetching page 2 or altering flaky's recorded page-2 retry.
    const state3 = {
      ...retryResult,
      progress: retryResult.progress.map((entry) =>
        entry.source === "steady"
          ? { ...entry, more: steadyBeforeRetry.more }
          : entry,
      ),
      found: retryResult.found.map((entry) =>
        entry.source === "steady"
          ? { ...entry, more: steadyBeforeRetry.more }
          : entry,
      ),
    };
    const snap3 = toSnapshot(state3, 3);
    snapshots.push(snap3);
    const h3 = history.record(snap3);

    // Late resolution of the timed-out page-2 attempt must not mutate recorded state.
    const savedSnapshots = structuredClone(snapshots);
    const savedHistory = structuredClone(h3);
    latePageTwo.resolve({
      ok: true,
      results: [item("late-forged-hit")],
      more: true,
    });
    await latePageTwo.promise;
    assert.deepEqual(snapshots, savedSnapshots);
    assert.deepEqual(history.report(), savedHistory);

    // Round 4: steady advances through page 3 while flaky stays on page 2.
    const round4Start = ledger.length;
    const state4Input = {
      ...state3,
      progress: state3.progress.map((entry) =>
        entry.source === "flaky" ? { ...entry, more: false } : entry,
      ),
    };
    const state4 = await continueSourcePages(
      sources,
      query,
      state4Input,
      options,
    );
    assert.deepEqual(
      ledger
        .slice(round4Start)
        .map((call) => `${call.source}-${call.input.page}`),
      ["steady-3"],
    );
    const snap4 = toSnapshot(state4, 4);
    snapshots.push(snap4);
    const h4 = history.record(snap4);

    assert.deepEqual(analyzeSourcePageCycleHistory(snapshots, byId), h4);
    assert.deepEqual(state4.skipped, [
      {
        source: "offline",
        reason: "offline",
        message: "Source is offline.",
      },
    ]);
    assert.deepEqual(h4.skipped, [
      TIMEOUT_SKIP,
      {
        source: "offline",
        reason: "offline",
        message: "Source is offline.",
      },
    ]);

    return { h3, h4, state3, state4, ledger };
  }

  return { runScenario };
}

test("retried timed-out page returning previously seen listings is detected as a cycle and adds no new listings", async () => {
  const repeated = await createScriptedRun({
    ok: true,
    results: [item("s1"), item("s2")],
    more: true,
  }).runScenario();

  const flaky = findSource(repeated.h4, "flaky");
  assert.equal(flaky.status, "cycle-detected");
  assert.equal(flaky.cycleDetected, true);
  assert.equal(flaky.cycleKind, "repeated-sequence");
  assert.equal(flaky.cycleWhileMore, true);
  assert.equal(flaky.failed, true);
  assert.equal(flaky.skipReason, "timeout");
  assert.equal(flaky.skipMessage, TIMEOUT_SKIP.message);
  assert.equal(flaky.hadResultsBeforeFailure, true);
  assert.equal(flaky.pageCount, 2);
  assert.equal(flaky.totalResultCount, 4);
  assert.equal(flaky.uniqueIdentityCount, 2);
  assert.deepEqual(flaky.newIdentities, ["s1", "s2"]);
  assert.equal(flaky.lastPageHasNewIdentities, false);
  assert.deepEqual(flaky.pages[1].newIdentities, []);
  assert.deepEqual(flaky.pages[1].repeatedIdentities, ["s1", "s2"]);
  assert.equal(flaky.pages[1].hasNewIdentities, false);
  assert.deepEqual(flaky.firstRepeatedSpan.firstSpan.pages, [1]);
  assert.deepEqual(flaky.firstRepeatedSpan.repeatedSpan.pages, [2]);
  assert.equal(flaky.firstRepeatedSpan.hasNewIdentitiesInRepeatedSpan, false);
  assert.deepEqual(repeated.h4.cycleSources, ["flaky"]);
  assert.equal(repeated.h4.cycleCount, 1);

  const steady = findSource(repeated.h4, "steady");
  assert.equal(steady.status, "progressed");
  assert.equal(steady.cycleDetected, false);
  assert.equal(steady.pageCount, 3);
  assert.equal(steady.uniqueIdentityCount, 3);
  assert.deepEqual(steady.newIdentities, [
    "steady-p1",
    "steady-p2",
    "steady-p3",
  ]);
  assert.equal(steady.exhausted, true);

  assert.deepEqual(
    repeated.ledger.map((call) => `${call.source}-${call.input.page}`),
    [
      "flaky-1",
      "steady-1",
      "offline-1",
      "flaky-2",
      "steady-2",
      "flaky-2",
      "steady-3",
    ],
  );
});

test("contrasts repeated retried page with one genuine addition and a completely empty result", async () => {
  const withAddition = await createScriptedRun({
    ok: true,
    results: [item("s1"), item("s2"), item("s3")],
    more: true,
  }).runScenario();

  const addedFlaky = findSource(withAddition.h4, "flaky");
  assert.equal(addedFlaky.cycleDetected, false);
  assert.equal(addedFlaky.cycleKind, null);
  assert.equal(addedFlaky.failed, true);
  assert.equal(addedFlaky.skipReason, "timeout");
  assert.equal(addedFlaky.pageCount, 2);
  assert.equal(addedFlaky.emptyPageCount, 0);
  assert.equal(addedFlaky.totalResultCount, 5);
  assert.equal(addedFlaky.uniqueIdentityCount, 3);
  assert.deepEqual(addedFlaky.newIdentities, ["s1", "s2", "s3"]);
  assert.equal(addedFlaky.lastPageHasNewIdentities, true);
  assert.deepEqual(addedFlaky.pages[1].newIdentities, ["s3"]);
  assert.deepEqual(addedFlaky.pages[1].repeatedIdentities, ["s1", "s2"]);
  assert.equal(addedFlaky.pages[1].hasNewIdentities, true);
  assert.equal(withAddition.h4.cycleCount, 0);
  assert.deepEqual(withAddition.h4.cycleSources, []);

  const empty = await createScriptedRun({
    ok: true,
    results: [],
    more: false,
  }).runScenario();

  const emptyFlaky = findSource(empty.h4, "flaky");
  assert.equal(emptyFlaky.cycleDetected, false);
  assert.equal(emptyFlaky.cycleKind, null);
  assert.equal(emptyFlaky.failed, true);
  assert.equal(emptyFlaky.skipReason, "timeout");
  assert.equal(emptyFlaky.pageCount, 2);
  assert.equal(emptyFlaky.emptyPageCount, 1);
  assert.equal(emptyFlaky.totalResultCount, 2);
  assert.equal(emptyFlaky.uniqueIdentityCount, 2);
  assert.deepEqual(emptyFlaky.newIdentities, ["s1", "s2"]);
  assert.equal(emptyFlaky.lastPageHasNewIdentities, false);
  assert.equal(emptyFlaky.pages[1].empty, true);
  assert.deepEqual(emptyFlaky.pages[1].newIdentities, []);
  assert.deepEqual(emptyFlaky.pages[1].repeatedIdentities, []);
  assert.equal(emptyFlaky.pages[1].hasNewIdentities, false);
  assert.equal(empty.h4.cycleCount, 0);
  assert.equal(empty.h4.emptyPageSourceCount, 1);

  for (const run of [withAddition, empty]) {
    const steady = findSource(run.h4, "steady");
    assert.equal(steady.status, "progressed");
    assert.equal(steady.pageCount, 3);
    assert.equal(steady.uniqueIdentityCount, 3);
    assert.equal(steady.exhausted, true);
  }
});
