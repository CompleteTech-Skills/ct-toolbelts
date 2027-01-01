import assert from "node:assert/strict";
import test from "node:test";
import { compareLostSourcePages } from "../packages/core/src/parallel-deadline-lost-pages.ts";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { compareSearchRetryEmptyRecoveries } from "../packages/core/src/parallel-retry-empty-recoveries.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createManualTimerHarness() {
  const scheduled = [];
  return {
    scheduled,
    startTimer(callback, ms) {
      const entry = { callback, ms, fired: false, cleared: false };
      scheduled.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
    fire(index) {
      const entry = scheduled[index];
      assert.ok(entry, `expected manual timer at index ${index}`);
      assert.equal(entry.cleared, false, `timer ${index} was already cleared`);
      assert.equal(entry.fired, false, `timer ${index} already fired`);
      entry.fired = true;
      entry.callback();
    },
  };
}

async function flushMicrotasks() {
  for (let turn = 0; turn < 10; turn += 1) {
    await Promise.resolve();
  }
}

function assertOneTerminalOutcomePerSource(result, events, requestedSources) {
  const expected = [...requestedSources].sort();
  const resultNames = [
    ...result.found.map((entry) => entry.source),
    ...result.skipped.map((entry) => entry.source),
  ].sort();
  assert.deepEqual(resultNames, expected);

  if (events !== undefined) {
    const eventNames = events.map((entry) => entry.source).sort();
    assert.deepEqual(eventNames, expected);
    for (const found of result.found) {
      const matching = events.filter((event) => event.source === found.source);
      assert.equal(matching.length, 1);
      assert.deepEqual(matching[0], {
        status: "found",
        source: found.source,
        results: found.results,
        more: found.more,
      });
    }
    for (const skipped of result.skipped) {
      const matching = events.filter(
        (event) => event.source === skipped.source,
      );
      assert.equal(matching.length, 1);
      assert.deepEqual(matching[0], {
        status: "skipped",
        source: skipped.source,
        reason: skipped.reason,
        message: skipped.message,
        ...(skipped.retryAt === undefined ? {} : { retryAt: skipped.retryAt }),
      });
    }
  }
}

function mergeRetryIntoContinuation(previousContinuation, retryResult) {
  const foundBySource = new Map(
    retryResult.found.map((entry) => [entry.source, entry]),
  );
  const skippedBySource = new Map(
    retryResult.skipped.map((entry) => [entry.source, entry]),
  );
  const lastSuccessfulMoreBySource = {
    ...previousContinuation.lastSuccessfulMoreBySource,
  };

  const progress = previousContinuation.progress.map((entry) => {
    const retried = foundBySource.get(entry.source);
    if (retried) {
      delete lastSuccessfulMoreBySource[entry.source];
      return {
        source: entry.source,
        page: entry.page + 1,
        results: [...entry.results, ...retried.results],
        more: retried.more,
      };
    }
    const skipped = skippedBySource.get(entry.source);
    if (skipped) {
      lastSuccessfulMoreBySource[entry.source] =
        lastSuccessfulMoreBySource[entry.source] ?? entry.more;
      return {
        ...entry,
        results: [...entry.results],
        more: false,
      };
    }
    return { ...entry, results: [...entry.results] };
  });

  const skipped = [];
  for (const prior of previousContinuation.skipped) {
    if (foundBySource.has(prior.source)) continue;
    skipped.push(skippedBySource.get(prior.source) ?? { ...prior });
  }
  for (const fresh of retryResult.skipped) {
    if (!skipped.some((entry) => entry.source === fresh.source)) {
      skipped.push({ ...fresh });
    }
  }

  return {
    found: progress.map(({ source, results, more }) => ({
      source,
      results: [...results],
      more,
    })),
    skipped,
    progress,
    ...(Object.keys(lastSuccessfulMoreBySource).length === 0
      ? {}
      : { lastSuccessfulMoreBySource }),
  };
}

async function runScenario(callbackOrder) {
  const timer = createManualTimerHarness();
  const oldAlphaPage2 = deferred();
  const retryAlphaPage2 = deferred();
  const retryBetaPage2 = deferred();
  const calls = [];
  const signals = {
    alphaPage2Old: undefined,
    alphaPage2Retry: undefined,
    betaPage2Retry: undefined,
  };
  let alphaPage2Calls = 0;
  let betaPage2Calls = 0;

  const sources = ["alpha", "beta", "gamma", "delta"].map((source) => ({
    source,
    search(input, signal) {
      calls.push({ source, page: input.page, query: input.query });

      if (input.page === 1) {
        return Promise.resolve({
          ok: true,
          results: [{ id: `${source}-1` }],
          more: source !== "delta",
        });
      }

      if (source === "alpha" && input.page === 2) {
        alphaPage2Calls += 1;
        if (alphaPage2Calls === 1) {
          signals.alphaPage2Old = signal;
          return oldAlphaPage2.promise;
        }
        signals.alphaPage2Retry = signal;
        return retryAlphaPage2.promise;
      }

      if (source === "beta" && input.page === 2) {
        betaPage2Calls += 1;
        if (betaPage2Calls === 1) {
          return Promise.resolve({
            ok: false,
            kind: "offline",
            message: "beta offline on page 2",
          });
        }
        signals.betaPage2Retry = signal;
        return retryBetaPage2.promise;
      }

      if (source === "gamma" && input.page === 2) {
        return Promise.resolve({
          ok: true,
          results: [{ id: "gamma-2" }],
          more: true,
        });
      }

      assert.fail(`unexpected call for ${source} page ${input.page}`);
    },
  }));

  const baseInput = { query: "synthetic", page: 1 };
  const page1Events = [];
  const page1 = await searchAllSources(sources, baseInput, {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
    onSource: (event) => page1Events.push(event),
  });
  assert.equal(timer.scheduled[0].cleared, true);
  assertOneTerminalOutcomePerSource(
    page1,
    page1Events,
    sources.map(({ source }) => source),
  );
  assert.deepEqual(page1.skipped, []);
  assert.deepEqual(
    page1.found.map(({ source, more }) => [source, more]),
    [
      ["alpha", true],
      ["beta", true],
      ["gamma", true],
      ["delta", false],
    ],
  );

  const page1State = {
    progress: page1.found.map((entry) => ({
      source: entry.source,
      page: 1,
      results: [...entry.results],
      more: entry.more,
    })),
    skipped: [...page1.skipped],
  };

  // Attempt 2: continue sources that advertised more (alpha, beta, gamma).
  // Alpha loses its continuation to the deadline, beta fails offline, gamma succeeds.
  const page2Pending = continueSourcePages(sources, baseInput, page1State, {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
  });
  await flushMicrotasks();
  assert.equal(signals.alphaPage2Old?.aborted, false);
  timer.fire(1);
  const page2 = await page2Pending;
  assert.equal(timer.scheduled[1].cleared, true);
  assert.equal(signals.alphaPage2Old?.aborted, true);

  assertOneTerminalOutcomePerSource(
    {
      found: [{ source: "gamma", results: [{ id: "gamma-2" }], more: true }],
      skipped: page2.skipped,
    },
    undefined,
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(page2.progress, [
    { source: "alpha", page: 1, results: [{ id: "alpha-1" }], more: false },
    { source: "beta", page: 1, results: [{ id: "beta-1" }], more: false },
    {
      source: "gamma",
      page: 2,
      results: [{ id: "gamma-1" }, { id: "gamma-2" }],
      more: true,
    },
    { source: "delta", page: 1, results: [{ id: "delta-1" }], more: false },
  ]);
  assert.deepEqual(page2.lastSuccessfulMoreBySource, {
    alpha: true,
    beta: true,
  });

  const page2LostReport = compareLostSourcePages(page1State, page2);
  assert.deepEqual(page2LostReport, {
    skipped: [
      {
        source: "alpha",
        reason: "timeout",
        lastSuccessfulPage: 1,
        availableRows: 1,
        moreAdvertised: true,
        answered: true,
      },
      {
        source: "beta",
        reason: "offline",
        lastSuccessfulPage: 1,
        availableRows: 1,
        moreAdvertised: true,
        answered: true,
      },
    ],
    successfulPeers: [
      { source: "gamma", page: 2, availableRows: 2, more: true },
    ],
    completedSources: [{ source: "delta", page: 1, availableRows: 1 }],
  });

  const page2RawOutcome = {
    found: [{ source: "gamma", results: [{ id: "gamma-2" }], more: true }],
    skipped: page2.skipped,
  };
  const page2Requests = [
    { source: "alpha", input: { query: "synthetic", page: 2 } },
    { source: "beta", input: { query: "synthetic", page: 2 } },
    { source: "gamma", input: { query: "synthetic", page: 2 } },
  ];
  const retrySelectionBefore = selectParallelPageRetries(
    sources,
    page2Requests,
    page2RawOutcome,
    100,
  );
  assert.deepEqual(
    retrySelectionBefore.requests.map(({ source, input }) => [
      source.source,
      input.page,
    ]),
    [
      ["alpha", 2],
      ["beta", 2],
    ],
  );
  assert.deepEqual(retrySelectionBefore.unavailable, []);

  // Attempt 3: retry [alpha, beta] on page 2 with a manual timer.
  // Both callback orders occur at the same logical instant.
  const retryEvents = [];
  const retryPending = searchAllSources(
    retrySelectionBefore.requests.map(({ source }) => source),
    { query: "synthetic", page: 2 },
    {
      timeLimitMs: 50,
      startTimer: timer.startTimer,
      onSource: (event) => retryEvents.push(event),
    },
  );
  await flushMicrotasks();
  assert.equal(signals.alphaPage2Retry?.aborted, false);
  assert.equal(signals.betaPage2Retry?.aborted, false);

  if (callbackOrder === "empty-first-then-timeout") {
    retryAlphaPage2.resolve({ ok: true, results: [], more: false });
    await flushMicrotasks();
    timer.fire(2);
  } else {
    timer.fire(2);
    retryAlphaPage2.resolve({ ok: true, results: [], more: false });
    await flushMicrotasks();
  }

  const retryResult = await retryPending;
  assert.equal(timer.scheduled[2].cleared, true);
  assert.equal(signals.betaPage2Retry?.aborted, true);
  assertOneTerminalOutcomePerSource(retryResult, retryEvents, [
    "alpha",
    "beta",
  ]);

  const afterRetry = mergeRetryIntoContinuation(page2, retryResult);
  const afterRetryLostReport = compareLostSourcePages(page2, afterRetry);
  const afterRetryRawOutcome = {
    found: [
      ...retryResult.found,
      { source: "gamma", results: [{ id: "gamma-2" }], more: true },
    ],
    skipped: afterRetry.skipped,
  };
  const retrySelectionAfter = selectParallelPageRetries(
    sources,
    page2Requests,
    afterRetryRawOutcome,
    100,
  );
  const emptyRecoveries = compareSearchRetryEmptyRecoveries([
    page2RawOutcome,
    afterRetryRawOutcome,
  ]);

  // Freeze snapshots before settling the old page-2 request last.
  const frozenRetryResult = structuredClone(retryResult);
  const frozenRetryEvents = structuredClone(retryEvents);
  const frozenAfterRetry = structuredClone(afterRetry);
  const frozenAfterRetryLostReport = structuredClone(afterRetryLostReport);
  const frozenRetrySelectionAfter = structuredClone(
    retrySelectionAfter.requests.map(({ source, input }) => [
      source.source,
      input.page,
    ]),
  );
  const frozenEmptyRecoveries = structuredClone(emptyRecoveries);

  oldAlphaPage2.resolve({
    ok: true,
    results: [{ id: "alpha-stale-2" }],
    more: true,
  });
  retryBetaPage2.resolve({
    ok: true,
    results: [{ id: "beta-late-2" }],
    more: true,
  });
  await flushMicrotasks();

  assert.deepEqual(retryResult, frozenRetryResult);
  assert.deepEqual(retryEvents, frozenRetryEvents);
  assert.deepEqual(afterRetry, frozenAfterRetry);
  assert.deepEqual(afterRetryLostReport, frozenAfterRetryLostReport);
  assert.deepEqual(
    retrySelectionAfter.requests.map(({ source, input }) => [
      source.source,
      input.page,
    ]),
    frozenRetrySelectionAfter,
  );
  assert.deepEqual(emptyRecoveries, frozenEmptyRecoveries);

  for (const entry of afterRetry.progress) {
    assert.equal(
      entry.results.some((row) => row.id === "alpha-stale-2"),
      false,
    );
    assert.equal(
      entry.results.some((row) => row.id === "beta-late-2"),
      false,
    );
  }

  return {
    calls,
    signals,
    retryEvents,
    retryResult,
    afterRetry,
    afterRetryLostReport,
    retrySelectionAfter,
    emptyRecoveries,
  };
}

test("retry deadline during empty page recovery handles both callback orders", async (t) => {
  await t.test("empty terminal page resolves just before timeout", async () => {
    const outcome = await runScenario("empty-first-then-timeout");

    assert.equal(outcome.signals.alphaPage2Retry?.aborted, false);
    assert.equal(outcome.signals.betaPage2Retry?.aborted, true);
    assert.deepEqual(outcome.retryResult, {
      found: [{ source: "alpha", results: [], more: false }],
      skipped: [
        {
          source: "beta",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    });
    assert.deepEqual(outcome.retryEvents, [
      { status: "found", source: "alpha", results: [], more: false },
      {
        status: "skipped",
        source: "beta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ]);
    assert.deepEqual(outcome.afterRetry.progress, [
      { source: "alpha", page: 2, results: [{ id: "alpha-1" }], more: false },
      { source: "beta", page: 1, results: [{ id: "beta-1" }], more: false },
      {
        source: "gamma",
        page: 2,
        results: [{ id: "gamma-1" }, { id: "gamma-2" }],
        more: true,
      },
      { source: "delta", page: 1, results: [{ id: "delta-1" }], more: false },
    ]);
    assert.deepEqual(outcome.afterRetry.lastSuccessfulMoreBySource, {
      beta: true,
    });
    assert.deepEqual(outcome.afterRetryLostReport, {
      skipped: [
        {
          source: "beta",
          reason: "timeout",
          lastSuccessfulPage: 1,
          availableRows: 1,
          moreAdvertised: true,
          answered: true,
        },
      ],
      successfulPeers: [
        { source: "gamma", page: 2, availableRows: 2, more: true },
      ],
      completedSources: [
        { source: "alpha", page: 2, availableRows: 1 },
        { source: "delta", page: 1, availableRows: 1 },
      ],
    });
    assert.deepEqual(
      outcome.retrySelectionAfter.requests.map(({ source, input }) => [
        source.source,
        input.page,
      ]),
      [["beta", 2]],
    );
    assert.deepEqual(outcome.retrySelectionAfter.unavailable, []);
    assert.deepEqual(outcome.emptyRecoveries, [
      {
        source: "alpha",
        firstSkippedAttempt: 0,
        firstAnswer: {
          attempt: 1,
          status: "answered",
          empty: true,
          results: [],
          more: false,
        },
        history: [
          { attempt: 0, status: "skipped", reason: "timeout" },
          {
            attempt: 1,
            status: "answered",
            empty: true,
            results: [],
            more: false,
          },
        ],
      },
      {
        source: "beta",
        firstSkippedAttempt: 0,
        history: [
          { attempt: 0, status: "skipped", reason: "offline" },
          { attempt: 1, status: "skipped", reason: "timeout" },
        ],
      },
    ]);
    assert.deepEqual(
      outcome.calls.map(({ source, page }) => `${source}:${page}`),
      [
        "alpha:1",
        "beta:1",
        "gamma:1",
        "delta:1",
        "alpha:2",
        "beta:2",
        "gamma:2",
        "alpha:2",
        "beta:2",
      ],
    );
  });

  await t.test(
    "timeout fires just before empty terminal page resolves",
    async () => {
      const outcome = await runScenario("timeout-first-then-empty");

      assert.equal(outcome.signals.alphaPage2Retry?.aborted, true);
      assert.equal(outcome.signals.betaPage2Retry?.aborted, true);
      assert.deepEqual(outcome.retryResult, {
        found: [],
        skipped: [
          {
            source: "alpha",
            reason: "timeout",
            message: "Source search timed out.",
          },
          {
            source: "beta",
            reason: "timeout",
            message: "Source search timed out.",
          },
        ],
      });
      assert.deepEqual(outcome.retryEvents, [
        {
          status: "skipped",
          source: "alpha",
          reason: "timeout",
          message: "Source search timed out.",
        },
        {
          status: "skipped",
          source: "beta",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ]);
      assert.deepEqual(outcome.afterRetry.progress, [
        { source: "alpha", page: 1, results: [{ id: "alpha-1" }], more: false },
        { source: "beta", page: 1, results: [{ id: "beta-1" }], more: false },
        {
          source: "gamma",
          page: 2,
          results: [{ id: "gamma-1" }, { id: "gamma-2" }],
          more: true,
        },
        { source: "delta", page: 1, results: [{ id: "delta-1" }], more: false },
      ]);
      assert.deepEqual(outcome.afterRetry.lastSuccessfulMoreBySource, {
        alpha: true,
        beta: true,
      });
      assert.deepEqual(outcome.afterRetryLostReport, {
        skipped: [
          {
            source: "alpha",
            reason: "timeout",
            lastSuccessfulPage: 1,
            availableRows: 1,
            moreAdvertised: true,
            answered: true,
          },
          {
            source: "beta",
            reason: "timeout",
            lastSuccessfulPage: 1,
            availableRows: 1,
            moreAdvertised: true,
            answered: true,
          },
        ],
        successfulPeers: [
          { source: "gamma", page: 2, availableRows: 2, more: true },
        ],
        completedSources: [{ source: "delta", page: 1, availableRows: 1 }],
      });
      assert.deepEqual(
        outcome.retrySelectionAfter.requests.map(({ source, input }) => [
          source.source,
          input.page,
        ]),
        [
          ["alpha", 2],
          ["beta", 2],
        ],
      );
      assert.deepEqual(outcome.retrySelectionAfter.unavailable, []);
      assert.deepEqual(outcome.emptyRecoveries, [
        {
          source: "alpha",
          firstSkippedAttempt: 0,
          history: [
            { attempt: 0, status: "skipped", reason: "timeout" },
            { attempt: 1, status: "skipped", reason: "timeout" },
          ],
        },
        {
          source: "beta",
          firstSkippedAttempt: 0,
          history: [
            { attempt: 0, status: "skipped", reason: "offline" },
            { attempt: 1, status: "skipped", reason: "timeout" },
          ],
        },
      ]);
      assert.deepEqual(
        outcome.calls.map(({ source, page }) => `${source}:${page}`),
        [
          "alpha:1",
          "beta:1",
          "gamma:1",
          "delta:1",
          "alpha:2",
          "beta:2",
          "gamma:2",
          "alpha:2",
          "beta:2",
        ],
      );
    },
  );
});
