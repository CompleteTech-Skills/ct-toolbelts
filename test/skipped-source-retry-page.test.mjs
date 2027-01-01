import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSkippedSourceRetryPage,
  parseSkippedSourceRetryAction,
  renderSkippedSourceRetryPage,
} from "../packages/picker/src/skipped-source-retry-page.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createManualClock(startMs = 1_000) {
  let nowMs = startMs;
  return {
    now: () => nowMs,
    advance(ms) {
      nowMs += ms;
    },
    set(ms) {
      nowMs = ms;
    },
  };
}

function createManualTimer() {
  const scheduled = [];
  return {
    scheduled,
    startTimer(callback, ms) {
      const entry = { callback, ms, cancelled: false };
      scheduled.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    fireLast() {
      const entry = scheduled.at(-1);
      if (entry && !entry.cancelled) {
        entry.callback();
      }
    },
    fireAll() {
      for (const entry of scheduled) {
        if (!entry.cancelled) {
          entry.callback();
        }
      }
    },
  };
}

function collectText(node) {
  if (typeof node === "string") return node;
  if (!node || !Array.isArray(node.children)) return "";
  return node.children.map(collectText).join(" ");
}

function viewText(view) {
  return view.body.map(collectText).join("\n");
}

function findForms(node, out = []) {
  if (typeof node === "string" || !node) return out;
  if (node.tag === "form") out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) findForms(child, out);
  }
  return out;
}

function formHiddenValues(form) {
  const values = {};
  for (const child of form.children) {
    if (
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.type === "hidden"
    ) {
      values[child.attrs.name] = child.attrs.value;
    }
  }
  return values;
}

function findButton(form) {
  return form.children.find(
    (child) => typeof child !== "string" && child.tag === "button",
  );
}

test("four synthetic sources: deadline, empty success, recovery, repeated failure, and no repeat calls to successes", async () => {
  const clock = createManualClock(10_000);
  const initialTimer = createManualTimer();
  const callCounts = {
    alpha: 0,
    beta: 0,
    gamma: 0,
    delta: 0,
  };

  let betaMode = "hang";
  let gammaMode = "offline";
  let deltaMode = "limit";

  const alpha = {
    source: "alpha",
    async search() {
      callCounts.alpha += 1;
      return { ok: true, results: [] };
    },
  };
  const beta = {
    source: "beta",
    search(_input, signal) {
      callCounts.beta += 1;
      if (betaMode === "hang") {
        const d = deferred();
        signal?.addEventListener("abort", () => d.reject(signal.reason), {
          once: true,
        });
        return d.promise;
      }
      return Promise.resolve({
        ok: true,
        results: [{ id: "beta-1", title: "Recovered Beta" }],
        more: true,
      });
    },
  };
  const gamma = {
    source: "gamma",
    async search() {
      callCounts.gamma += 1;
      if (gammaMode === "offline") {
        return { ok: false, kind: "offline", message: "offline" };
      }
      return {
        ok: false,
        kind: "bad-response",
        message: "still broken",
      };
    },
  };
  const delta = {
    source: "delta",
    async search() {
      callCounts.delta += 1;
      if (deltaMode === "limit") {
        return {
          ok: false,
          kind: "limit-reached",
          message: "slow down",
          retryAt: 15_000,
        };
      }
      return {
        ok: true,
        results: [{ id: "delta-1", title: "Delta Later" }],
        more: false,
      };
    },
  };

  const sources = [alpha, beta, gamma, delta];
  const input = { query: "lint", page: 1 };

  const initialPromise = searchAllSources(sources, input, {
    timeLimitMs: 100,
    startTimer: initialTimer.startTimer,
  });
  await Promise.resolve();
  initialTimer.fireLast();
  const initialOutcome = await initialPromise;

  assert.deepEqual(callCounts, { alpha: 1, beta: 1, gamma: 1, delta: 1 });
  assert.deepEqual(
    initialOutcome.found.map((entry) => ({
      source: entry.source,
      count: entry.results.length,
    })),
    [{ source: "alpha", count: 0 }],
  );
  assert.deepEqual(
    initialOutcome.skipped.map((entry) => ({
      source: entry.source,
      reason: entry.reason,
    })),
    [
      { source: "beta", reason: "timeout" },
      { source: "gamma", reason: "offline" },
      { source: "delta", reason: "limit-reached" },
    ],
  );

  const retryTimer = createManualTimer();
  const page = createSkippedSourceRetryPage(
    {
      query: "lint",
      page: 1,
      input,
      sources,
      outcome: initialOutcome,
      timeLimitMs: 100,
    },
    {
      now: clock.now,
      startTimer: retryTimer.startTimer,
    },
  );

  // Check initial view names, empty success, reasons, and readiness.
  const initialState = page.state();
  assert.equal(initialState.readiness.ready.length, 0);
  assert.deepEqual(
    initialState.readiness.waiting.map((e) => e.source),
    ["delta"],
  );
  assert.deepEqual(
    initialState.readiness.unspecified.map((e) => e.source),
    ["beta", "gamma"],
  );
  assert.equal(initialState.readiness.nextRetryAt, 15_000);

  const initialView = renderSkippedSourceRetryPage(initialState);
  const initialText = viewText(initialView);
  assert.match(initialText, /alpha/);
  assert.match(initialText, /0 results/);
  assert.match(initialText, /beta/);
  assert.match(initialText, /Timed out/);
  assert.match(initialText, /gamma/);
  assert.match(initialText, /Offline/);
  assert.match(initialText, /delta/);
  assert.match(initialText, /Rate limit reached/);
  assert.match(initialText, /5000 ms/);

  const initialForms = findForms(initialView.body[0]);
  const formsBySource = new Map(
    initialForms.map((form) => [formHiddenValues(form).source, form]),
  );
  assert.equal(findButton(formsBySource.get("beta")).attrs.disabled, undefined);
  assert.equal(
    findButton(formsBySource.get("gamma")).attrs.disabled,
    undefined,
  );
  assert.equal(findButton(formsBySource.get("delta")).attrs.disabled, true);

  // Refusing to retry an untouched successful source sends no call.
  const refuseAlpha = await page.retry("alpha");
  assert.equal(refuseAlpha.status, "refused");
  assert.equal(callCounts.alpha, 1);

  // Refusing to retry a waiting rate-limited source sends no call.
  const refuseDelta = await page.retry("delta");
  assert.equal(refuseDelta.status, "refused");
  assert.match(refuseDelta.reason, /5000 ms/);
  assert.equal(callCounts.delta, 1);

  // Retry beta -> recovers with 1 result, while alpha stays untouched.
  betaMode = "recover";
  const betaResult = await page.retry("beta");
  assert.equal(betaResult.status, "applied");
  assert.deepEqual(callCounts, { alpha: 1, beta: 2, gamma: 1, delta: 1 });
  assert.deepEqual(
    betaResult.state.outcome.found.map((e) => ({
      source: e.source,
      count: e.results.length,
      more: e.more,
    })),
    [
      { source: "alpha", count: 0, more: false },
      { source: "beta", count: 1, more: true },
    ],
  );
  assert.deepEqual(betaResult.state.lastReturn?.contributingMatches, [
    { source: "beta", count: 1 },
  ]);
  assert.deepEqual(betaResult.state.lastReturn?.answeredWithoutMatches, []);
  assert.deepEqual(
    betaResult.state.lastReturn?.continuingFailures.map((e) => ({
      source: e.source,
      reason: e.reason,
    })),
    [
      { source: "delta", reason: "limit-reached" },
      { source: "gamma", reason: "offline" },
    ],
  );

  const afterBetaView = renderSkippedSourceRetryPage(betaResult.state);
  const afterBetaText = viewText(afterBetaView);
  assert.match(afterBetaText, /alpha/);
  assert.match(afterBetaText, /0 results/);
  assert.match(afterBetaText, /beta/);
  assert.match(afterBetaText, /1 result/);
  assert.match(afterBetaText, /more available/);
  assert.match(afterBetaText, /Recovered with matches/);

  // Retry gamma -> repeated failure with updated reason (bad-response).
  gammaMode = "bad-response";
  const gammaResult = await page.retry("gamma");
  assert.equal(gammaResult.status, "applied");
  assert.deepEqual(callCounts, { alpha: 1, beta: 2, gamma: 2, delta: 1 });
  assert.deepEqual(
    gammaResult.state.outcome.skipped.map((e) => ({
      source: e.source,
      reason: e.reason,
    })),
    [
      { source: "gamma", reason: "bad-response" },
      { source: "delta", reason: "limit-reached" },
    ],
  );
  assert.deepEqual(
    gammaResult.state.lastReturn?.continuingFailures.map((e) => ({
      source: e.source,
      reason: e.reason,
      message: e.message,
    })),
    [
      {
        source: "delta",
        reason: "limit-reached",
        message: "Source rate limit reached.",
      },
      {
        source: "gamma",
        reason: "bad-response",
        message: "Source returned an invalid response.",
      },
    ],
  );

  const afterGammaText = viewText(
    renderSkippedSourceRetryPage(gammaResult.state),
  );
  assert.match(afterGammaText, /gamma/);
  assert.match(afterGammaText, /Invalid response/);
  assert.match(afterGammaText, /Still skipped/);

  // Advance clock to delta's retryAt; delta becomes ready and recovers.
  clock.advance(5_000);
  const readyState = page.state();
  assert.deepEqual(
    readyState.readiness.ready.map((e) => e.source),
    ["delta"],
  );
  assert.equal(readyState.readiness.nextRetryAt, null);

  deltaMode = "recover";
  const deltaResult = await page.retry("delta");
  assert.equal(deltaResult.status, "applied");
  assert.deepEqual(callCounts, { alpha: 1, beta: 2, gamma: 2, delta: 2 });
  assert.deepEqual(
    deltaResult.state.outcome.found.map((e) => ({
      source: e.source,
      count: e.results.length,
    })),
    [
      { source: "alpha", count: 0 },
      { source: "beta", count: 1 },
      { source: "delta", count: 1 },
    ],
  );
  assert.deepEqual(
    deltaResult.state.outcome.skipped.map((e) => ({
      source: e.source,
      reason: e.reason,
    })),
    [{ source: "gamma", reason: "bad-response" }],
  );
  // Alpha never received a repeat call across the entire flow.
  assert.equal(callCounts.alpha, 1);
});

test("delayed retry from an older query or page cannot replace a newer result set", async () => {
  const clock = createManualClock(5_000);
  const timer = createManualTimer();
  const slowRetry = deferred();
  const calls = [];

  const oldSources = [
    {
      source: "alpha",
      async search() {
        calls.push("old-alpha");
        return { ok: true, results: [{ id: "old-a" }] };
      },
    },
    {
      source: "beta",
      search(_input, signal) {
        calls.push("old-beta");
        signal?.addEventListener(
          "abort",
          () => slowRetry.reject(new Error("aborted")),
          { once: true },
        );
        return slowRetry.promise;
      },
    },
  ];

  const page = createSkippedSourceRetryPage(
    {
      query: "first",
      page: 1,
      input: { query: "first", page: 1 },
      sources: oldSources,
      outcome: {
        found: [{ source: "alpha", results: [{ id: "old-a" }], more: false }],
        skipped: [
          { source: "beta", reason: "timeout", message: "old timeout" },
        ],
      },
      timeLimitMs: 500,
    },
    {
      now: clock.now,
      startTimer: timer.startTimer,
    },
  );

  // Start slow retry for query="first", page=1.
  const pendingRetry = page.retry("beta");
  assert.equal(page.state().pendingSources.includes("beta"), true);

  // Switch to a newer query and page before the retry finishes.
  const newerSources = [
    {
      source: "alpha",
      async search() {
        return { ok: true, results: [{ id: "new-a" }] };
      },
    },
    {
      source: "beta",
      async search() {
        return { ok: true, results: [{ id: "new-b" }] };
      },
    },
  ];
  page.setSnapshot({
    query: "second",
    page: 2,
    input: { query: "second", page: 2 },
    sources: newerSources,
    outcome: {
      found: [{ source: "alpha", results: [{ id: "new-a" }], more: false }],
      skipped: [{ source: "beta", reason: "offline", message: "new offline" }],
    },
    timeLimitMs: 500,
  });

  // Even if the delayed promise resolves now, it must be discarded.
  slowRetry.resolve({
    ok: true,
    results: [{ id: "stale-beta" }],
    more: true,
  });
  const outcome = await pendingRetry;
  assert.equal(outcome.status, "stale");

  const current = page.state();
  assert.equal(current.query, "second");
  assert.equal(current.page, 2);
  assert.deepEqual(current.pendingSources, []);
  assert.deepEqual(current.outcome.found, [
    { source: "alpha", results: [{ id: "new-a" }], more: false },
  ]);
  assert.deepEqual(current.outcome.skipped, [
    { source: "beta", reason: "offline", message: "new offline" },
  ]);
  assert.equal(current.lastReturn, null);
  assert.deepEqual(calls, ["old-beta"]);
});

test("delayed retry that ignores abort still cannot overwrite a newer page snapshot", async () => {
  const clock = createManualClock(5_000);
  const timer = createManualTimer();
  const ignoresAbort = deferred();

  const page = createSkippedSourceRetryPage(
    {
      query: "same-query",
      page: 1,
      input: { query: "same-query", page: 1 },
      sources: [
        {
          source: "alpha",
          async search() {
            return { ok: true, results: [] };
          },
        },
        {
          source: "beta",
          search() {
            // Deliberately ignores abort signal.
            return ignoresAbort.promise;
          },
        },
      ],
      outcome: {
        found: [{ source: "alpha", results: [], more: false }],
        skipped: [{ source: "beta", reason: "timeout", message: "timed out" }],
      },
      timeLimitMs: 500,
    },
    { now: clock.now, startTimer: timer.startTimer },
  );

  const pendingRetry = page.retry("beta");
  page.setSnapshot({
    query: "same-query",
    page: 2,
    input: { query: "same-query", page: 2 },
    sources: [
      {
        source: "alpha",
        async search() {
          return { ok: true, results: [{ id: "p2-a" }] };
        },
      },
      {
        source: "beta",
        async search() {
          return { ok: true, results: [] };
        },
      },
    ],
    outcome: {
      found: [{ source: "alpha", results: [{ id: "p2-a" }], more: false }],
      skipped: [
        { source: "beta", reason: "offline", message: "page 2 offline" },
      ],
    },
    timeLimitMs: 500,
  });

  ignoresAbort.resolve({
    ok: true,
    results: [{ id: "stale-p1-b" }],
    more: false,
  });
  const settled = await pendingRetry;
  assert.equal(settled.status, "stale");
  assert.equal(page.state().page, 2);
  assert.deepEqual(page.state().outcome.skipped, [
    { source: "beta", reason: "offline", message: "page 2 offline" },
  ]);
  assert.deepEqual(page.state().outcome.found, [
    { source: "alpha", results: [{ id: "p2-a" }], more: false },
  ]);
});

test("parseSkippedSourceRetryAction and handleAction refuse stale or malformed form values with no side effects", async () => {
  const clock = createManualClock(2_000);
  const timer = createManualTimer();
  let betaCalls = 0;

  const page = createSkippedSourceRetryPage(
    {
      query: "tools",
      page: 2,
      input: { query: "tools", page: 2 },
      sources: [
        {
          source: "alpha",
          async search() {
            return { ok: true, results: [] };
          },
        },
        {
          source: "beta",
          async search() {
            betaCalls += 1;
            return { ok: true, results: [] };
          },
        },
      ],
      outcome: {
        found: [{ source: "alpha", results: [], more: false }],
        skipped: [{ source: "beta", reason: "offline", message: "offline" }],
      },
      timeLimitMs: 100,
    },
    { now: clock.now, startTimer: timer.startTimer },
  );

  assert.equal(parseSkippedSourceRetryAction({}), null);
  assert.equal(
    parseSkippedSourceRetryAction({
      action: ["retry-source"],
      query: ["tools"],
      page: ["0"],
      generation: ["1"],
      source: ["beta"],
    }),
    null,
  );
  assert.deepEqual(
    parseSkippedSourceRetryAction({
      action: ["retry-source"],
      query: ["tools"],
      page: ["2"],
      generation: ["1"],
      source: ["beta"],
    }),
    {
      type: "retry-source",
      query: "tools",
      page: 2,
      generation: 1,
      source: "beta",
    },
  );

  // Stale page in form action is refused.
  const stalePageResult = await page.handleAction({
    action: ["retry-source"],
    query: ["tools"],
    page: ["1"],
    generation: ["1"],
    source: ["beta"],
  });
  assert.equal(stalePageResult.status, "stale");
  assert.equal(betaCalls, 0);

  // Stale query in form action is refused.
  const staleQueryResult = await page.handleAction({
    action: ["retry-source"],
    query: ["other"],
    page: ["2"],
    generation: ["1"],
    source: ["beta"],
  });
  assert.equal(staleQueryResult.status, "stale");
  assert.equal(betaCalls, 0);

  // Unknown source is refused.
  const unknownResult = await page.retry("missing");
  assert.equal(unknownResult.status, "refused");
  assert.equal(betaCalls, 0);

  // Valid form action succeeds and records empty success via searchSkippedSourceReturn.
  const applied = await page.handleAction({
    action: ["retry-source"],
    query: ["tools"],
    page: ["2"],
    generation: ["1"],
    source: ["beta"],
  });
  assert.equal(applied.status, "applied");
  assert.equal(betaCalls, 1);
  assert.deepEqual(applied.state.lastReturn?.answeredWithoutMatches, ["beta"]);
  assert.deepEqual(applied.state.outcome.skipped, []);
});

test("retry forms include generation and stale forms cannot retry a replacement snapshot", async () => {
  let betaCalls = 0;
  const alpha = {
    source: "alpha",
    async search() {
      return { ok: true, results: [] };
    },
  };
  const beta = {
    source: "beta",
    async search() {
      betaCalls += 1;
      return { ok: true, results: [{ id: "new-beta" }] };
    },
  };
  const initial = {
    query: "lint",
    page: 1,
    input: { query: "lint", page: 1 },
    sources: [alpha, beta],
    outcome: {
      found: [{ source: "alpha", results: [], more: false }],
      skipped: [{ source: "beta", reason: "offline", message: "offline" }],
    },
    timeLimitMs: 100,
  };
  const page = createSkippedSourceRetryPage(initial, {
    now: () => 2_000,
    startTimer: createManualTimer().startTimer,
  });

  const oldForm = findForms(page.view().body[0]).find(
    (form) => formHiddenValues(form).source === "beta",
  );
  assert.ok(oldForm);
  const oldValues = formHiddenValues(oldForm);
  assert.equal(oldValues.generation, "1");

  page.setSnapshot({
    ...initial,
    input: { query: "lint", page: 1, refreshed: true },
    outcome: {
      found: [{ source: "alpha", results: [], more: false }],
      skipped: [
        { source: "beta", reason: "offline", message: "still offline" },
      ],
    },
  });
  assert.equal(page.state().generation, 2);

  const result = await page.handleAction({
    action: ["retry-source"],
    query: [oldValues.query],
    page: [oldValues.page],
    generation: [oldValues.generation],
    source: [oldValues.source],
  });
  assert.equal(result.status, "stale");
  assert.equal(betaCalls, 0);
});

test("duplicate pending retry for the same source is refused without issuing a second call", async () => {
  const clock = createManualClock(2_000);
  const timer = createManualTimer();
  const pending = deferred();
  let betaCalls = 0;

  const page = createSkippedSourceRetryPage(
    {
      query: "q",
      page: 1,
      input: { query: "q", page: 1 },
      sources: [
        {
          source: "beta",
          search() {
            betaCalls += 1;
            return pending.promise;
          },
        },
      ],
      outcome: {
        found: [],
        skipped: [{ source: "beta", reason: "timeout", message: "timeout" }],
      },
      timeLimitMs: 100,
    },
    { now: clock.now, startTimer: timer.startTimer },
  );

  const first = page.retry("beta");
  const second = await page.retry("beta");
  assert.equal(second.status, "refused");
  assert.match(second.reason, /already in progress/i);
  assert.equal(betaCalls, 1);

  pending.resolve({ ok: true, results: [{ id: "b1" }], more: false });
  const completed = await first;
  assert.equal(completed.status, "applied");
  assert.equal(betaCalls, 1);
});

test("validates initial snapshot sources and page number", () => {
  const alpha = {
    source: "alpha",
    async search() {
      return { ok: true, results: [] };
    },
  };
  assert.throws(
    () =>
      createSkippedSourceRetryPage({
        query: "q",
        page: 0,
        input: { query: "q", page: 0 },
        sources: [alpha],
        outcome: {
          found: [{ source: "alpha", results: [], more: false }],
          skipped: [],
        },
        timeLimitMs: 100,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      createSkippedSourceRetryPage({
        query: "q",
        page: 1,
        input: { query: "q", page: 1 },
        sources: [alpha],
        outcome: { found: [], skipped: [] },
        timeLimitMs: 100,
      }),
    RangeError,
  );
});
