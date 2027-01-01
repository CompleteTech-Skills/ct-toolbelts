import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeClock(startNow = 0) {
  let now = startNow;
  const timers = [];
  return {
    now() {
      return now;
    },
    advanceTo(nextNow) {
      now = nextNow;
    },
    startTimer(callback, ms) {
      const entry = { callback, ms, cleared: false };
      timers.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
    fireAll() {
      for (const entry of timers) {
        if (!entry.cleared) {
          entry.callback();
        }
      }
    },
  };
}

function fakeConnector(sourceName, handler) {
  return {
    source: sourceName,
    search: (input, signal) => handler(input, signal),
  };
}

const byId = (item) => item.id;

const SHARED_LISTING = Object.freeze({
  id: "listing-shared",
  title: "Node Linter Belt",
});
const ALPHA_ONLY_LISTING = Object.freeze({
  id: "listing-alpha-only",
  title: "Alpha Helper Belt",
});
const PAGE_1_QUERY = Object.freeze({ text: "node linter", page: 1 });
const PAGE_2_QUERY = Object.freeze({ text: "node linter", page: 2 });

function samePageKey(input) {
  return `${input.text}::${input.page}`;
}

function reviewComparablePage(
  previousPage,
  previousSnapshot,
  candidatePage,
  candidateSnapshot,
) {
  if (samePageKey(previousPage) !== samePageKey(candidatePage)) {
    return null;
  }
  return explainParallelRetryResultRetractions(
    previousSnapshot,
    candidateSnapshot,
    byId,
  );
}

test("unattempted second witness prevents removal when only the eligible source retries empty", async () => {
  const clock = fakeClock(100);
  const alphaConnector = fakeConnector("alpha", async () => ({
    ok: true,
    results: [SHARED_LISTING, ALPHA_ONLY_LISTING],
  }));
  const betaConnector = fakeConnector("beta", async () => ({
    ok: true,
    results: [SHARED_LISTING],
  }));

  const baseline = await searchAllSources(
    [alphaConnector, betaConnector],
    PAGE_1_QUERY,
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  // Both fail later: alpha times out (eligible now), beta is rate-limited until t=250.
  const failedAlpha = fakeConnector("alpha", () => new Promise(() => {}));
  const failedBeta = fakeConnector("beta", async () => ({
    ok: false,
    kind: "limit-reached",
    message: "rate limited",
    retryAt: 250,
  }));
  const failureRun = searchAllSources([failedAlpha, failedBeta], PAGE_1_QUERY, {
    timeLimitMs: 50,
    startTimer: clock.startTimer,
  });
  await Promise.resolve();
  clock.fireAll();
  const afterBothFail = await failureRun;

  const selection = selectParallelPageRetries(
    [
      fakeConnector("alpha", async () => ({ ok: true, results: [] })),
      fakeConnector("beta", async () => ({ ok: true, results: [] })),
    ],
    [
      { source: "alpha", input: PAGE_1_QUERY },
      { source: "beta", input: PAGE_1_QUERY },
    ],
    afterBothFail,
    clock.now(),
  );

  assert.deepEqual(
    selection.requests.map((entry) => ({
      source: entry.source.source,
      input: entry.input,
    })),
    [{ source: "alpha", input: PAGE_1_QUERY }],
  );
  assert.deepEqual(selection.unavailable, [
    { source: "beta", reason: "retry-not-due", retryAt: 250 },
  ]);

  // Execute only the selected retry request for alpha; beta is left unattempted.
  const retryResult = await searchAllSources(
    selection.requests.map((entry) => entry.source),
    selection.requests[0].input,
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  const reviewUnattempted = explainParallelRetryResultRetractions(
    baseline,
    retryResult,
    byId,
  );

  assert.deepEqual(reviewUnattempted.unattemptedSources, ["beta"]);
  assert.deepEqual(reviewUnattempted.skipped, []);
  assert.deepEqual(
    reviewUnattempted.confirmedRemovals.map((row) => ({
      id: row.id,
      withdrawnSources: row.withdrawnSources,
      unattemptedSources: row.unattemptedSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "listing-alpha-only",
        withdrawnSources: ["alpha"],
        unattemptedSources: [],
        unresolvedSources: [],
      },
    ],
  );
  assert.deepEqual(
    reviewUnattempted.supported.map((row) => ({
      id: row.id,
      status: row.status,
      previousSources: row.previousSources,
      supportingSources: row.supportingSources,
      withdrawnSources: row.withdrawnSources,
      unattemptedSources: row.unattemptedSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "listing-shared",
        status: "supported",
        previousSources: ["alpha", "beta"],
        supportingSources: ["beta"],
        withdrawnSources: ["alpha"],
        unattemptedSources: ["beta"],
        unresolvedSources: [],
      },
    ],
  );
  assert.deepEqual(reviewUnattempted.unresolved, []);

  // If beta's prior skipped status is carried into the snapshot, the shared listing
  // becomes unresolved rather than confirmed removed or still supported.
  const mergedWithSkippedBeta = {
    found: retryResult.found,
    skipped: [
      ...retryResult.skipped,
      ...afterBothFail.skipped.filter((entry) => entry.source === "beta"),
    ],
  };
  const reviewWithSkippedBeta = explainParallelRetryResultRetractions(
    baseline,
    mergedWithSkippedBeta,
    byId,
  );

  assert.deepEqual(reviewWithSkippedBeta.supported, []);
  assert.deepEqual(reviewWithSkippedBeta.unattemptedSources, []);
  assert.deepEqual(
    reviewWithSkippedBeta.unresolved.map((row) => ({
      id: row.id,
      status: row.status,
      withdrawnSources: row.withdrawnSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "listing-shared",
        status: "unresolved",
        withdrawnSources: ["alpha"],
        unresolvedSources: [
          {
            source: "beta",
            reason: "limit-reached",
            message: "Source rate limit reached.",
            retryAt: 250,
          },
        ],
      },
    ],
  );
});

test("another timeout never counts as removal while an empty replacement by both sources does", async () => {
  const clock = fakeClock(100);
  const baseline = await searchAllSources(
    [
      fakeConnector("alpha", async () => ({
        ok: true,
        results: [SHARED_LISTING],
      })),
      fakeConnector("beta", async () => ({
        ok: true,
        results: [SHARED_LISTING],
      })),
    ],
    PAGE_1_QUERY,
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  const initialFailures = {
    found: [],
    skipped: [
      {
        source: "alpha",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "beta",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 250,
      },
    ],
  };

  const firstSelection = selectParallelPageRetries(
    [
      fakeConnector("alpha", () => new Promise(() => {})),
      fakeConnector("beta", async () => ({ ok: true, results: [] })),
    ],
    [
      { source: "alpha", input: PAGE_1_QUERY },
      { source: "beta", input: PAGE_1_QUERY },
    ],
    initialFailures,
    clock.now(),
  );

  assert.deepEqual(
    firstSelection.requests.map((entry) => entry.source.source),
    ["alpha"],
  );

  // Retry of alpha times out again.
  const secondAttemptPromise = searchAllSources(
    firstSelection.requests.map((entry) => entry.source),
    firstSelection.requests[0].input,
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );
  await Promise.resolve();
  clock.fireAll();
  const secondAttempt = await secondAttemptPromise;

  // With beta carried as skipped, both witnesses are unresolved; nothing is removed.
  const afterTimeoutWithBetaSkipped = explainParallelRetryResultRetractions(
    baseline,
    {
      found: secondAttempt.found,
      skipped: [
        ...secondAttempt.skipped,
        initialFailures.skipped.find((entry) => entry.source === "beta"),
      ],
    },
    byId,
  );
  assert.deepEqual(afterTimeoutWithBetaSkipped.confirmedRemovals, []);
  assert.deepEqual(afterTimeoutWithBetaSkipped.supported, []);
  assert.deepEqual(
    afterTimeoutWithBetaSkipped.unresolved.map((row) => ({
      id: row.id,
      status: row.status,
      unresolvedSources: row.unresolvedSources.map((s) => ({
        source: s.source,
        reason: s.reason,
      })),
    })),
    [
      {
        id: "listing-shared",
        status: "unresolved",
        unresolvedSources: [
          { source: "alpha", reason: "timeout" },
          { source: "beta", reason: "limit-reached" },
        ],
      },
    ],
  );

  // Once the fake clock advances past beta's retryAt, both sources are eligible
  // and two empty successful replacements confirm removal.
  clock.advanceTo(250);
  const fullSelection = selectParallelPageRetries(
    [
      fakeConnector("alpha", async () => ({ ok: true, results: [] })),
      fakeConnector("beta", async () => ({ ok: true, results: [] })),
    ],
    [
      { source: "alpha", input: PAGE_1_QUERY },
      { source: "beta", input: PAGE_1_QUERY },
    ],
    {
      found: secondAttempt.found,
      skipped: [
        ...secondAttempt.skipped,
        initialFailures.skipped.find((entry) => entry.source === "beta"),
      ],
    },
    clock.now(),
  );
  assert.deepEqual(
    fullSelection.requests.map((entry) => entry.source.source),
    ["alpha", "beta"],
  );
  assert.deepEqual(fullSelection.unavailable, []);

  const bothEmpty = await searchAllSources(
    fullSelection.requests.map((entry) => entry.source),
    PAGE_1_QUERY,
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );
  const afterBothEmpty = explainParallelRetryResultRetractions(
    baseline,
    bothEmpty,
    byId,
  );

  assert.deepEqual(afterBothEmpty.supported, []);
  assert.deepEqual(afterBothEmpty.unresolved, []);
  assert.deepEqual(afterBothEmpty.unattemptedSources, []);
  assert.deepEqual(
    afterBothEmpty.confirmedRemovals.map((row) => ({
      id: row.id,
      status: row.status,
      previousSources: row.previousSources,
      supportingSources: row.supportingSources,
      withdrawnSources: row.withdrawnSources,
    })),
    [
      {
        id: "listing-shared",
        status: "confirmed-removal",
        previousSources: ["alpha", "beta"],
        supportingSources: [],
        withdrawnSources: ["alpha", "beta"],
      },
    ],
  );
});

test("surviving duplicate keeps the shared listing supported when the other source returns empty", async () => {
  const clock = fakeClock(300);
  const baseline = await searchAllSources(
    [
      fakeConnector("alpha", async () => ({
        ok: true,
        results: [SHARED_LISTING, ALPHA_ONLY_LISTING],
      })),
      fakeConnector("beta", async () => ({
        ok: true,
        results: [SHARED_LISTING],
      })),
    ],
    PAGE_1_QUERY,
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  const retrySnapshot = await searchAllSources(
    [
      fakeConnector("alpha", async () => ({ ok: true, results: [] })),
      fakeConnector("beta", async () => ({
        ok: true,
        results: [SHARED_LISTING],
      })),
    ],
    PAGE_1_QUERY,
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  const report = explainParallelRetryResultRetractions(
    baseline,
    retrySnapshot,
    byId,
  );

  assert.deepEqual(
    report.supported.map((row) => ({
      id: row.id,
      supportingSources: row.supportingSources,
      withdrawnSources: row.withdrawnSources,
      unattemptedSources: row.unattemptedSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "listing-shared",
        supportingSources: ["beta"],
        withdrawnSources: ["alpha"],
        unattemptedSources: [],
        unresolvedSources: [],
      },
    ],
  );
  assert.deepEqual(
    report.confirmedRemovals.map((row) => ({
      id: row.id,
      withdrawnSources: row.withdrawnSources,
    })),
    [{ id: "listing-alpha-only", withdrawnSources: ["alpha"] }],
  );
  assert.deepEqual(report.unresolved, []);
});

test("skipped reasons and support by site are identical under reversed completion order", async () => {
  async function runScenario(order) {
    const clock = fakeClock(100);
    const baseline = await searchAllSources(
      [
        fakeConnector("alpha", async () => ({
          ok: true,
          results: [SHARED_LISTING, ALPHA_ONLY_LISTING],
        })),
        fakeConnector("beta", async () => ({
          ok: true,
          results: [SHARED_LISTING],
        })),
        fakeConnector("gamma", async () => ({
          ok: true,
          results: [SHARED_LISTING],
        })),
      ],
      PAGE_1_QUERY,
      { timeLimitMs: 50, startTimer: clock.startTimer },
    );

    const gates = {
      alpha: deferred(),
      beta: deferred(),
      gamma: deferred(),
    };
    const outcomes = {
      alpha: { ok: true, results: [] },
      beta: {
        ok: false,
        kind: "limit-reached",
        message: "rate limited",
        retryAt: 250,
      },
      gamma: {
        ok: false,
        kind: "offline",
        message: "offline",
      },
    };

    const runPromise = searchAllSources(
      [
        fakeConnector("alpha", () => gates.alpha.promise),
        fakeConnector("beta", () => gates.beta.promise),
        fakeConnector("gamma", () => gates.gamma.promise),
      ],
      PAGE_1_QUERY,
      { timeLimitMs: 50, startTimer: clock.startTimer },
    );

    for (const name of order) {
      gates[name].resolve(outcomes[name]);
      await Promise.resolve();
    }

    const completed = await runPromise;
    const selection = selectParallelPageRetries(
      [
        fakeConnector("alpha", async () => ({ ok: true, results: [] })),
        fakeConnector("beta", async () => ({ ok: true, results: [] })),
        fakeConnector("gamma", async () => ({ ok: true, results: [] })),
      ],
      [
        { source: "alpha", input: PAGE_1_QUERY },
        { source: "beta", input: PAGE_1_QUERY },
        { source: "gamma", input: PAGE_1_QUERY },
      ],
      completed,
      clock.now(),
    );

    return {
      selectionRequests: selection.requests
        .map((entry) => entry.source.source)
        .sort(),
      selectionUnavailable: [...selection.unavailable].sort((a, b) =>
        a.source.localeCompare(b.source),
      ),
      report: explainParallelRetryResultRetractions(baseline, completed, byId),
    };
  }

  const forward = await runScenario(["alpha", "beta", "gamma"]);
  const reversed = await runScenario(["gamma", "beta", "alpha"]);

  assert.deepEqual(reversed, forward);
  assert.deepEqual(forward.selectionRequests, ["gamma"]);
  assert.deepEqual(forward.selectionUnavailable, [
    { source: "beta", reason: "retry-not-due", retryAt: 250 },
  ]);
  assert.deepEqual(
    forward.report.skipped.map((entry) => ({
      source: entry.source,
      reason: entry.reason,
      ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
    })),
    [
      { source: "beta", reason: "limit-reached", retryAt: 250 },
      { source: "gamma", reason: "offline" },
    ],
  );
  assert.deepEqual(
    forward.report.unresolved.map((row) => ({
      id: row.id,
      withdrawnSources: row.withdrawnSources,
      unresolvedSources: row.unresolvedSources.map((s) => ({
        source: s.source,
        reason: s.reason,
      })),
    })),
    [
      {
        id: "listing-shared",
        withdrawnSources: ["alpha"],
        unresolvedSources: [
          { source: "beta", reason: "limit-reached" },
          { source: "gamma", reason: "offline" },
        ],
      },
    ],
  );
});

test("never infers removal from an unrelated page and keeps original page requests", async () => {
  const clock = fakeClock(100);
  const page1Baseline = await searchAllSources(
    [
      fakeConnector("alpha", async () => ({
        ok: true,
        results: [SHARED_LISTING],
      })),
      fakeConnector("beta", async () => ({
        ok: true,
        results: [SHARED_LISTING],
      })),
    ],
    PAGE_1_QUERY,
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  const failedPage1 = {
    found: [],
    skipped: [
      {
        source: "alpha",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "beta",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 250,
      },
    ],
  };

  // selectParallelPageRetries returns the exact original page 1 request for alpha.
  const selection = selectParallelPageRetries(
    [
      fakeConnector("alpha", async () => ({ ok: true, results: [] })),
      fakeConnector("beta", async () => ({ ok: true, results: [] })),
    ],
    [
      { source: "alpha", input: PAGE_1_QUERY },
      { source: "beta", input: PAGE_1_QUERY },
    ],
    failedPage1,
    clock.now(),
  );
  assert.deepEqual(selection.requests[0].input, PAGE_1_QUERY);

  // An empty response on page 2 is unrelated and must not be reviewed against page 1.
  const unrelatedPage2Empty = await searchAllSources(
    [
      fakeConnector("alpha", async () => ({ ok: true, results: [] })),
      fakeConnector("beta", async () => ({ ok: true, results: [] })),
    ],
    PAGE_2_QUERY,
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  const unrelatedReview = reviewComparablePage(
    PAGE_1_QUERY,
    page1Baseline,
    PAGE_2_QUERY,
    unrelatedPage2Empty,
  );
  assert.equal(unrelatedReview, null);

  // Even comparing page 1 against an empty snapshot with no matching page attempt
  // leaves both witnesses unattempted and produces zero removals.
  const comparableEmptySnapshot = { found: [], skipped: [] };
  const keptIntact = reviewComparablePage(
    PAGE_1_QUERY,
    page1Baseline,
    PAGE_1_QUERY,
    comparableEmptySnapshot,
  );
  assert.ok(keptIntact !== null);
  assert.deepEqual(keptIntact.confirmedRemovals, []);
  assert.deepEqual(keptIntact.unresolved, []);
  assert.deepEqual(keptIntact.unattemptedSources, ["alpha", "beta"]);
  assert.deepEqual(keptIntact.supported[0].supportingSources, [
    "alpha",
    "beta",
  ]);
});
