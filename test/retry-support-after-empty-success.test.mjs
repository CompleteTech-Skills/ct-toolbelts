import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function manualTimer() {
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
    fire(index = 0) {
      const timer = timers[index];
      assert.ok(timer, `expected timer ${index} to exist`);
      timer.fired = true;
      timer.callback();
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function summarizeReport(report) {
  const pickRow = (row) => ({
    id: row.id,
    status: row.status,
    result: row.result,
    previousSources: row.previousSources,
    supportingSources: row.supportingSources,
    withdrawnSources: row.withdrawnSources,
    unattemptedSources: row.unattemptedSources,
    unresolvedSources: row.unresolvedSources,
  });
  return {
    supported: report.supported.map(pickRow),
    confirmedRemovals: report.confirmedRemovals.map(pickRow),
    unresolved: report.unresolved.map(pickRow),
    skipped: report.skipped,
    unattemptedSources: report.unattemptedSources,
  };
}

const byId = (item) => item.id;

test("tracks empty success, timeout, omitted source, and revised support against a per-site table", async () => {
  // Independent per-site truth table for the initial snapshot and retry outcome.
  const perSiteTable = {
    alpha: {
      initial: [
        { id: "alpha-only", name: "Alpha Exclusive" },
        { id: "shared-alpha-beta", name: "Shared Alpha and Beta (alpha)" },
        { id: "shared-alpha-gamma", name: "Shared Alpha and Gamma (alpha)" },
        { id: "shared-revised", name: "Original Shared Name (alpha)" },
      ],
      retry: { outcome: "found", results: [] },
    },
    beta: {
      initial: [
        { id: "beta-only", name: "Beta Exclusive" },
        { id: "shared-alpha-beta", name: "Shared Alpha and Beta (beta)" },
      ],
      retry: { outcome: "timeout" },
    },
    gamma: {
      initial: [
        { id: "gamma-only", name: "Gamma Exclusive" },
        { id: "shared-alpha-gamma", name: "Shared Alpha and Gamma (gamma)" },
      ],
      retry: { outcome: "omitted" },
    },
    delta: {
      initial: [
        { id: "delta-only", name: "Delta Exclusive" },
        { id: "shared-revised", name: "Original Shared Name (delta)" },
      ],
      retry: {
        outcome: "found",
        results: [
          { id: "delta-only", name: "Delta Exclusive" },
          { id: "shared-revised", name: "Revised Shared Name (delta)" },
        ],
      },
    },
  };

  const initialTimer = manualTimer();
  const initialCalls = new Map(
    Object.keys(perSiteTable).map((site) => [site, deferred()]),
  );
  const initialSources = Object.keys(perSiteTable).map((site) => ({
    source: site,
    search: () => initialCalls.get(site).promise,
  }));

  const previousPromise = searchAllSources(initialSources, "query", {
    timeLimitMs: 100,
    startTimer: initialTimer.startTimer,
  });

  // Resolve initial sources out of alphabetical order to confirm deterministic output.
  for (const site of ["delta", "gamma", "beta", "alpha"]) {
    initialCalls.get(site).resolve({
      ok: true,
      results: perSiteTable[site].initial,
      more: false,
    });
  }

  const previous = await previousPromise;
  assert.equal(initialTimer.timers[0].cleared, true);
  assert.deepEqual(previous.skipped, []);

  // Retry: alpha succeeds empty, beta times out, gamma is omitted, delta succeeds with revised text.
  const retryTimer = manualTimer();
  const alphaRetry = deferred();
  const betaRetry = deferred();
  const deltaRetry = deferred();
  const retrySignals = new Map();

  const retrySources = [
    {
      source: "alpha",
      search: (_input, signal) => {
        retrySignals.set("alpha", signal);
        return alphaRetry.promise;
      },
    },
    {
      source: "beta",
      search: (_input, signal) => {
        retrySignals.set("beta", signal);
        return betaRetry.promise;
      },
    },
    {
      source: "delta",
      search: (_input, signal) => {
        retrySignals.set("delta", signal);
        return deltaRetry.promise;
      },
    },
  ];

  const currentPromise = searchAllSources(retrySources, "query", {
    timeLimitMs: 100,
    startTimer: retryTimer.startTimer,
  });

  alphaRetry.resolve({
    ok: true,
    results: perSiteTable.alpha.retry.results,
    more: false,
  });
  deltaRetry.resolve({
    ok: true,
    results: perSiteTable.delta.retry.results,
    more: false,
  });
  await flushMicrotasks();

  // Fire the deadline while beta is still pending.
  assert.equal(retrySignals.get("beta").aborted, false);
  retryTimer.fire(0);

  const current = await currentPromise;
  assert.equal(retryTimer.timers[0].fired, true);
  assert.equal(retrySignals.get("beta").aborted, true);
  assert.equal(retrySignals.get("alpha").aborted, false);
  assert.equal(retrySignals.get("delta").aborted, false);

  const explanation = explainParallelRetryResultRetractions(
    previous,
    current,
    byId,
  );

  // Derive expected buckets independently from perSiteTable.
  const timeoutEntry = {
    source: "beta",
    reason: "timeout",
    message: "Source search timed out.",
  };

  const siteNames = Object.keys(perSiteTable).sort();
  const expectedById = new Map();
  for (const site of siteNames) {
    for (const item of perSiteTable[site].initial) {
      if (!expectedById.has(item.id)) {
        expectedById.set(item.id, {
          id: item.id,
          result: item,
          previousSources: [],
          supportingSources: [],
          withdrawnSources: [],
          unattemptedSources: [],
          unresolvedSources: [],
        });
      }
      const row = expectedById.get(item.id);
      row.previousSources.push(site);

      const retryState = perSiteTable[site].retry;
      if (retryState.outcome === "found") {
        if (retryState.results.some((entry) => entry.id === item.id)) {
          row.supportingSources.push(site);
        } else {
          row.withdrawnSources.push(site);
        }
      } else if (retryState.outcome === "timeout") {
        row.unresolvedSources.push(timeoutEntry);
      } else {
        row.unattemptedSources.push(site);
        row.supportingSources.push(site);
      }
    }
  }

  const expected = {
    supported: [],
    confirmedRemovals: [],
    unresolved: [],
    skipped: [timeoutEntry],
    unattemptedSources: ["gamma"],
  };
  for (const id of [...expectedById.keys()].sort()) {
    const row = expectedById.get(id);
    row.supportingSources.sort();
    const status =
      row.supportingSources.length > 0
        ? "supported"
        : row.unresolvedSources.length > 0
          ? "unresolved"
          : "confirmed-removal";
    const fullRow = { ...row, status };
    if (status === "supported") expected.supported.push(fullRow);
    else if (status === "unresolved") expected.unresolved.push(fullRow);
    else expected.confirmedRemovals.push(fullRow);
  }

  assert.deepEqual(summarizeReport(explanation), expected);

  // Confirm the specific ID categories expected by the scenario.
  assert.deepEqual(
    explanation.confirmedRemovals.map((row) => row.id),
    ["alpha-only"],
  );
  assert.deepEqual(
    explanation.unresolved.map((row) => row.id),
    ["beta-only", "shared-alpha-beta"],
  );
  assert.deepEqual(
    explanation.supported.map((row) => row.id),
    ["delta-only", "gamma-only", "shared-alpha-gamma", "shared-revised"],
  );

  // Confirm revised display text is present in the retry snapshot while the
  // explanation keeps the deterministic prior representative item from alpha.
  const deltaCurrent = current.found.find((entry) => entry.source === "delta");
  assert.deepEqual(
    deltaCurrent.results.find((item) => item.id === "shared-revised"),
    { id: "shared-revised", name: "Revised Shared Name (delta)" },
  );
  const revisedRow = explanation.supported.find(
    (row) => row.id === "shared-revised",
  );
  assert.deepEqual(revisedRow.result, {
    id: "shared-revised",
    name: "Original Shared Name (alpha)",
  });
  assert.deepEqual(revisedRow.supportingSources, ["delta"]);
  assert.deepEqual(revisedRow.withdrawnSources, ["alpha"]);

  // Snapshot before late resolution of the timed-out promise.
  const previousCopy = structuredClone(previous);
  const currentCopy = structuredClone(current);
  const explanationCopy = structuredClone(explanation);

  betaRetry.resolve({
    ok: true,
    results: [
      { id: "beta-only", name: "Late Beta Exclusive" },
      { id: "shared-alpha-beta", name: "Late Shared Alpha and Beta" },
      { id: "alpha-only", name: "Late Resurrected Alpha Exclusive" },
    ],
    more: false,
  });
  await flushMicrotasks();

  assert.deepEqual(previous, previousCopy);
  assert.deepEqual(current, currentCopy);
  assert.deepEqual(explanation, explanationCopy);
  assert.deepEqual(
    explainParallelRetryResultRetractions(previous, current, byId),
    explanationCopy,
  );
});

test("preserves distinct skip reasons when an earlier failed source is omitted from retry", async () => {
  const initialTimer = manualTimer();
  const alphaInit = deferred();
  const betaInit = deferred();
  const gammaInit = deferred();

  const previousPromise = searchAllSources(
    [
      { source: "alpha", search: () => alphaInit.promise },
      { source: "beta", search: () => betaInit.promise },
      { source: "gamma", search: () => gammaInit.promise },
    ],
    "query",
    { timeLimitMs: 100, startTimer: initialTimer.startTimer },
  );

  alphaInit.resolve({
    ok: true,
    results: [{ id: "alpha-only", name: "Alpha Only" }],
    more: false,
  });
  betaInit.resolve({
    ok: true,
    results: [{ id: "beta-only", name: "Beta Only" }],
    more: false,
  });
  gammaInit.resolve({
    ok: false,
    kind: "limit-reached",
    message: "rate limited",
    retryAt: 1700,
  });

  const previous = await previousPromise;
  const previousCopy = structuredClone(previous);

  const retryTimer = manualTimer();
  const alphaRetry = deferred();
  const betaRetry = deferred();

  const currentPromise = searchAllSources(
    [
      { source: "alpha", search: () => alphaRetry.promise },
      { source: "beta", search: () => betaRetry.promise },
    ],
    "query",
    { timeLimitMs: 100, startTimer: retryTimer.startTimer },
  );

  alphaRetry.resolve({ ok: true, results: [], more: false });
  await flushMicrotasks();
  retryTimer.fire(0);

  const current = await currentPromise;
  const currentCopy = structuredClone(current);

  const explanation = explainParallelRetryResultRetractions(
    previous,
    current,
    byId,
  );
  const explanationCopy = structuredClone(explanation);

  assert.deepEqual(explanation.skipped, [
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "gamma",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1700,
    },
  ]);
  assert.deepEqual(explanation.unattemptedSources, ["gamma"]);
  assert.deepEqual(
    explanation.confirmedRemovals.map((row) => row.id),
    ["alpha-only"],
  );
  assert.deepEqual(
    explanation.unresolved.map((row) => ({
      id: row.id,
      reasons: row.unresolvedSources.map((entry) => entry.reason),
    })),
    [{ id: "beta-only", reasons: ["timeout"] }],
  );

  betaRetry.resolve({
    ok: true,
    results: [{ id: "beta-only", name: "Late Beta Only" }],
    more: false,
  });
  await flushMicrotasks();

  assert.deepEqual(previous, previousCopy);
  assert.deepEqual(current, currentCopy);
  assert.deepEqual(explanation, explanationCopy);
});
