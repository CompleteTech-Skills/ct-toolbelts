import assert from "node:assert/strict";
import test from "node:test";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createManualClock() {
  const timers = [];
  return {
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fireActive() {
      for (const timer of timers) {
        if (!timer.cleared) {
          timer.cleared = true;
          timer.callback();
          return;
        }
      }
      assert.fail("no active timer");
    },
  };
}

const byId = (item) => item.id;

function toRetractionSnapshot(lifecycleSnapshot) {
  const skippedSources = new Set(
    lifecycleSnapshot.skipped.map((entry) => entry.source),
  );
  return {
    found: lifecycleSnapshot.found.filter(
      (entry) => !skippedSources.has(entry.source),
    ),
    skipped: lifecycleSnapshot.skipped.map((entry) => ({ ...entry })),
  };
}

function findReceipt(receipts, source) {
  const entry = receipts.sources.find((item) => item.source === source);
  assert.ok(entry, `missing page receipt for source: ${source}`);
  return entry;
}

function findSummarySource(receipts, source) {
  const entry = receipts.summary.sources.find((item) => item.source === source);
  assert.ok(entry, `missing summary entry for source: ${source}`);
  return entry;
}

test("compares page receipts and retractions after empty retry, later-page timeout, and unattempted source", async () => {
  const initialClock = createManualClock();
  const initialSources = [
    {
      source: "alpha",
      async search(input) {
        if (input.page === 1) {
          return {
            ok: true,
            results: [{ id: "only-alpha", name: "Alpha Only" }],
            more: true,
          };
        }
        return {
          ok: true,
          results: [{ id: "shared", name: "Shared Result" }],
          more: false,
        };
      },
    },
    {
      source: "beta",
      async search(input) {
        if (input.page === 1) {
          return {
            ok: true,
            results: [
              { id: "only-beta", name: "Beta Only" },
              { id: "shared", name: "Shared Result" },
            ],
            more: false,
          };
        }
        return { ok: true, results: [], more: false };
      },
    },
    {
      source: "gamma",
      async search() {
        return { ok: true, results: [], more: false };
      },
    },
  ];

  const initialLifecycle = await startSearchPageLifecycle(
    initialSources,
    { text: "offline fixture" },
    { timeLimitMs: 50, startTimer: initialClock.startTimer },
  );
  const initialSnapshots = [initialLifecycle.snapshot()];
  initialSnapshots.push(await initialLifecycle.next());

  const initialReceipts = buildSearchSourcePageReceipts(initialSnapshots);
  assert.deepEqual(initialReceipts.sources, [
    {
      source: "alpha",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 1 },
      ],
    },
    {
      source: "beta",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
    },
    {
      source: "gamma",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 0 }],
    },
  ]);

  // Retry runs alpha (authoritative empty success) and beta (page 1 useful rows,
  // page 2 times out under the fake clock). gamma is intentionally unattempted.
  const retryClock = createManualClock();
  const betaPage2 = deferred();
  let betaPage2Started = false;
  const retrySources = [
    {
      source: "alpha",
      async search() {
        return { ok: true, results: [], more: false };
      },
    },
    {
      source: "beta",
      search(input) {
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [
              { id: "only-beta", name: "Beta Only" },
              { id: "shared", name: "Shared Result" },
            ],
            more: true,
          });
        }
        betaPage2Started = true;
        return betaPage2.promise;
      },
    },
  ];

  const retryLifecycle = await startSearchPageLifecycle(
    retrySources,
    { text: "offline fixture" },
    { timeLimitMs: 50, startTimer: retryClock.startTimer },
  );
  const retrySnapshots = [retryLifecycle.snapshot()];
  const pendingRetryNext = retryLifecycle.next();
  assert.equal(betaPage2Started, true);
  await Promise.resolve();
  retryClock.fireActive();
  const retryFinal = await pendingRetryNext;
  retrySnapshots.push(retryFinal);

  const retryReceipts = buildSearchSourcePageReceipts(retrySnapshots);
  assert.deepEqual(retryReceipts.sources, [
    {
      source: "alpha",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 0 }],
    },
    {
      source: "beta",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  ]);

  // Skip reason stays visible even though beta already delivered useful rows on page 1.
  const betaSummary = findSummarySource(retryReceipts, "beta");
  assert.equal(betaSummary.status, "partial-failure");
  assert.equal(betaSummary.answered, true);
  assert.equal(betaSummary.empty, false);
  assert.equal(betaSummary.resultCount, 2);
  assert.equal(betaSummary.skipReason, "timeout");
  assert.equal(retryReceipts.summary.partialFailureCount, 1);

  // Passing the raw partial-failure snapshot (beta in both found and skipped)
  // is rejected by the retraction helper because each source must be classified once.
  const previous = toRetractionSnapshot(initialSnapshots.at(-1));
  assert.throws(
    () => explainParallelRetryResultRetractions(previous, retryFinal, byId),
    RangeError,
  );

  const retractions = explainParallelRetryResultRetractions(
    previous,
    toRetractionSnapshot(retryFinal),
    byId,
  );

  assert.deepEqual(
    retractions.confirmedRemovals.map((row) => ({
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
        id: "only-alpha",
        status: "confirmed-removal",
        previousSources: ["alpha"],
        supportingSources: [],
        withdrawnSources: ["alpha"],
        unattemptedSources: [],
        unresolvedSources: [],
      },
    ],
  );

  assert.deepEqual(retractions.supported, []);

  assert.deepEqual(
    retractions.unresolved.map((row) => ({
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
        id: "only-beta",
        status: "unresolved",
        previousSources: ["beta"],
        supportingSources: [],
        withdrawnSources: [],
        unattemptedSources: [],
        unresolvedSources: [
          {
            source: "beta",
            reason: "timeout",
            message: "Source search timed out.",
          },
        ],
      },
      {
        id: "shared",
        status: "unresolved",
        previousSources: ["alpha", "beta"],
        supportingSources: [],
        withdrawnSources: ["alpha"],
        unattemptedSources: [],
        unresolvedSources: [
          {
            source: "beta",
            reason: "timeout",
            message: "Source search timed out.",
          },
        ],
      },
    ],
  );

  assert.deepEqual(retractions.skipped, [
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(retractions.unattemptedSources, ["gamma"]);

  // Verify each reported unresolved source against the pages actually completed.
  for (const row of retractions.unresolved) {
    for (const skipped of row.unresolvedSources) {
      const receipt = findReceipt(retryReceipts, skipped.source);
      assert.equal(receipt.lastSuccessfulPage, 1);
      assert.equal(receipt.skipReason, skipped.reason);
      assert.equal(receipt.skipMessage, skipped.message);
    }
  }
  const alphaReceipt = findReceipt(retryReceipts, "alpha");
  assert.equal(alphaReceipt.lastSuccessfulPage, 1);
  assert.equal(alphaReceipt.skipReason, undefined);
  assert.deepEqual(alphaReceipt.steps, [{ page: 1, newResultCount: 0 }]);
});

test("keeps shared result supported when the other site confirms it while later-page timeout stays unresolved", async () => {
  const initialClock = createManualClock();
  const initialSources = [
    {
      source: "alpha",
      async search(input) {
        return input.page === 1
          ? {
              ok: true,
              results: [{ id: "only-alpha", name: "Alpha Only" }],
              more: true,
            }
          : {
              ok: true,
              results: [{ id: "shared", name: "Shared Result" }],
              more: false,
            };
      },
    },
    {
      source: "beta",
      async search() {
        return {
          ok: true,
          results: [
            { id: "only-beta", name: "Beta Only" },
            { id: "shared", name: "Shared Result" },
          ],
          more: false,
        };
      },
    },
    {
      source: "gamma",
      async search() {
        return { ok: true, results: [], more: false };
      },
    },
  ];

  const initialLifecycle = await startSearchPageLifecycle(
    initialSources,
    { text: "offline fixture" },
    { timeLimitMs: 50, startTimer: initialClock.startTimer },
  );
  const initialSnapshots = [initialLifecycle.snapshot()];
  initialSnapshots.push(await initialLifecycle.next());

  // On retry, alpha confirms the shared result on page 2 while withdrawing only-alpha.
  // beta returns useful rows on page 1 and times out on page 2. gamma is unattempted.
  const retryClock = createManualClock();
  const betaPage2 = deferred();
  const retrySources = [
    {
      source: "alpha",
      async search(input) {
        return input.page === 1
          ? { ok: true, results: [], more: true }
          : {
              ok: true,
              results: [{ id: "shared", name: "Shared Result" }],
              more: false,
            };
      },
    },
    {
      source: "beta",
      search(input) {
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [
              { id: "only-beta", name: "Beta Only" },
              { id: "shared", name: "Shared Result" },
            ],
            more: true,
          });
        }
        return betaPage2.promise;
      },
    },
  ];

  const retryLifecycle = await startSearchPageLifecycle(
    retrySources,
    { text: "offline fixture" },
    { timeLimitMs: 50, startTimer: retryClock.startTimer },
  );
  const retrySnapshots = [retryLifecycle.snapshot()];
  const pendingRetryNext = retryLifecycle.next();
  await Promise.resolve();
  retryClock.fireActive();
  const retryFinal = await pendingRetryNext;
  retrySnapshots.push(retryFinal);

  const retryReceipts = buildSearchSourcePageReceipts(retrySnapshots);
  assert.deepEqual(retryReceipts.sources, [
    {
      source: "alpha",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 0 },
        { page: 2, newResultCount: 1 },
      ],
    },
    {
      source: "beta",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  ]);

  const betaSummary = findSummarySource(retryReceipts, "beta");
  assert.equal(betaSummary.status, "partial-failure");
  assert.equal(betaSummary.empty, false);
  assert.equal(betaSummary.resultCount, 2);
  assert.equal(betaSummary.skipReason, "timeout");

  const retractions = explainParallelRetryResultRetractions(
    toRetractionSnapshot(initialSnapshots.at(-1)),
    toRetractionSnapshot(retryFinal),
    byId,
  );

  assert.deepEqual(
    retractions.confirmedRemovals.map((row) => ({
      id: row.id,
      status: row.status,
      withdrawnSources: row.withdrawnSources,
    })),
    [
      {
        id: "only-alpha",
        status: "confirmed-removal",
        withdrawnSources: ["alpha"],
      },
    ],
  );

  assert.deepEqual(
    retractions.supported.map((row) => ({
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
        id: "shared",
        status: "supported",
        previousSources: ["alpha", "beta"],
        supportingSources: ["alpha"],
        withdrawnSources: [],
        unattemptedSources: [],
        unresolvedSources: [
          {
            source: "beta",
            reason: "timeout",
            message: "Source search timed out.",
          },
        ],
      },
    ],
  );

  assert.deepEqual(
    retractions.unresolved.map((row) => ({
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
        id: "only-beta",
        status: "unresolved",
        previousSources: ["beta"],
        supportingSources: [],
        withdrawnSources: [],
        unattemptedSources: [],
        unresolvedSources: [
          {
            source: "beta",
            reason: "timeout",
            message: "Source search timed out.",
          },
        ],
      },
    ],
  );

  assert.deepEqual(retractions.skipped, [
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(retractions.unattemptedSources, ["gamma"]);

  // Verify supporting and unresolved sources against completed page counts.
  const sharedRow = retractions.supported[0];
  for (const supporter of sharedRow.supportingSources) {
    const receipt = findReceipt(retryReceipts, supporter);
    assert.equal(receipt.lastSuccessfulPage, 2);
    assert.equal(receipt.skipReason, undefined);
  }
  for (const skipped of [
    ...sharedRow.unresolvedSources,
    ...retractions.unresolved[0].unresolvedSources,
  ]) {
    const receipt = findReceipt(retryReceipts, skipped.source);
    assert.equal(receipt.lastSuccessfulPage, 1);
    assert.equal(receipt.skipReason, "timeout");
  }
});

test("retains prior support from an unattempted source while keeping partial-page timeout visible", async () => {
  const initialClock = createManualClock();
  const initialSources = [
    {
      source: "alpha",
      async search() {
        return {
          ok: true,
          results: [{ id: "only-alpha", name: "Alpha Only" }],
          more: false,
        };
      },
    },
    {
      source: "beta",
      async search() {
        return {
          ok: true,
          results: [
            { id: "only-beta", name: "Beta Only" },
            { id: "shared", name: "Shared Result" },
          ],
          more: false,
        };
      },
    },
    {
      source: "gamma",
      async search() {
        return {
          ok: true,
          results: [{ id: "shared", name: "Shared Result" }],
          more: false,
        };
      },
    },
  ];

  const initialLifecycle = await startSearchPageLifecycle(
    initialSources,
    { text: "offline fixture" },
    { timeLimitMs: 50, startTimer: initialClock.startTimer },
  );
  const initialSnapshot = initialLifecycle.snapshot();
  const initialReceipts = buildSearchSourcePageReceipts([initialSnapshot]);
  assert.equal(findReceipt(initialReceipts, "gamma").lastSuccessfulPage, 1);

  const retryClock = createManualClock();
  const betaPage2 = deferred();
  const retryLifecycle = await startSearchPageLifecycle(
    [
      {
        source: "alpha",
        async search() {
          return { ok: true, results: [], more: false };
        },
      },
      {
        source: "beta",
        search(input) {
          return input.page === 1
            ? Promise.resolve({
                ok: true,
                results: [
                  { id: "only-beta", name: "Beta Only" },
                  { id: "shared", name: "Shared Result" },
                ],
                more: true,
              })
            : betaPage2.promise;
        },
      },
    ],
    { text: "offline fixture" },
    { timeLimitMs: 50, startTimer: retryClock.startTimer },
  );
  const retrySnapshots = [retryLifecycle.snapshot()];
  const pendingNext = retryLifecycle.next();
  await Promise.resolve();
  retryClock.fireActive();
  const retryFinal = await pendingNext;
  retrySnapshots.push(retryFinal);

  const retryReceipts = buildSearchSourcePageReceipts(retrySnapshots);
  const betaReceipt = findReceipt(retryReceipts, "beta");
  assert.equal(betaReceipt.lastSuccessfulPage, 1);
  assert.equal(betaReceipt.skipReason, "timeout");
  assert.equal(findSummarySource(retryReceipts, "beta").empty, false);

  const retractions = explainParallelRetryResultRetractions(
    toRetractionSnapshot(initialSnapshot),
    toRetractionSnapshot(retryFinal),
    byId,
  );

  assert.deepEqual(
    retractions.confirmedRemovals.map((row) => row.id),
    ["only-alpha"],
  );
  assert.deepEqual(
    retractions.unresolved.map((row) => row.id),
    ["only-beta"],
  );
  assert.deepEqual(
    retractions.supported.map((row) => ({
      id: row.id,
      status: row.status,
      supportingSources: row.supportingSources,
      unattemptedSources: row.unattemptedSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "shared",
        status: "supported",
        supportingSources: ["gamma"],
        unattemptedSources: ["gamma"],
        unresolvedSources: [
          {
            source: "beta",
            reason: "timeout",
            message: "Source search timed out.",
          },
        ],
      },
    ],
  );
  assert.deepEqual(retractions.unattemptedSources, ["gamma"]);
  assert.deepEqual(retractions.skipped, [
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
});
