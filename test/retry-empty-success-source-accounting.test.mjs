import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { compareSearchRetryEmptyRecoveries } from "../packages/core/src/parallel-retry-empty-recoveries.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { searchSkippedSourceReturn } from "../packages/picker/src/search-skipped-source-return.ts";
import { summarizeSearchSourceCoverage } from "../packages/picker/src/search-source-coverage.ts";

const QUERY = { text: "release audit" };

const SHARED_ALPHA_LISTING = {
  source: "alpha",
  name: "Shared audit",
  listingUrl: "https://alpha.example.test/shared-audit",
  repo: "github.com/example/toolkit",
  path: "skills/shared-audit",
  scores: [],
};

const EXCLUSIVE_ALPHA_LISTING = {
  source: "alpha",
  name: "Alpha only",
  listingUrl: "https://alpha.example.test/alpha-only",
  repo: "github.com/example/toolkit",
  path: "skills/alpha-only",
  scores: [],
};

const DUPLICATE_GAMMA_LISTING = {
  source: "gamma",
  name: "Shared audit",
  listingUrl: "https://gamma.example.test/shared-audit",
  repo: "github.com/example/toolkit",
  path: "skills/shared-audit",
  scores: [],
};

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
  const timers = [];
  return {
    now: () => nowMs,
    startTimer(callback, ms) {
      const entry = {
        callback,
        dueAt: nowMs + ms,
        ms,
        cleared: false,
        fired: false,
      };
      timers.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
    advance(ms) {
      nowMs += ms;
      for (const entry of timers) {
        if (!entry.cleared && !entry.fired && nowMs >= entry.dueAt) {
          entry.fired = true;
          entry.callback();
        }
      }
    },
    timers,
  };
}

async function flushMicrotasks(turns = 6) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function mergeProgress(previous, events, sourceOrder) {
  const bySource = new Map(
    [...previous.found, ...previous.skipped].map((outcome) => [
      outcome.source,
      outcome,
    ]),
  );
  for (const event of events) {
    if (event.status === "found") {
      bySource.set(event.source, {
        source: event.source,
        results: [...event.results],
        more: event.more,
      });
    } else {
      bySource.set(event.source, {
        source: event.source,
        reason: event.reason,
        message: event.message,
        ...(event.retryAt === undefined ? {} : { retryAt: event.retryAt }),
      });
    }
  }
  const found = [];
  const skipped = [];
  for (const source of sourceOrder) {
    const outcome = bySource.get(source);
    if (!outcome) continue;
    if ("results" in outcome) found.push(outcome);
    else skipped.push(outcome);
  }
  return { found, skipped };
}

function toCoverage(outcome) {
  const combined = combineSearchResults(outcome);
  const rows = combined.results.map((item) => ({
    id: item.id,
    kind: "skill",
    name: item.name,
    provider: item.origin?.repo ?? null,
    sources: item.foundOn,
    trust: "unknown",
    scores: [],
  }));
  const coverage = summarizeSearchSourceCoverage({
    state: "results",
    text: QUERY.text,
    rows,
    skipped: combined.skipped,
  });
  return { combined, coverage };
}

function findResultByPath(combined, path) {
  return combined.results.find((item) => item.origin?.path === path);
}

function buildScenario() {
  const calls = { alpha: 0, beta: 0, gamma: 0 };
  const betaReplies = [];
  const gammaReplies = [];

  const sources = [
    {
      source: "alpha",
      search() {
        calls.alpha += 1;
        return Promise.resolve({
          ok: true,
          results: [SHARED_ALPHA_LISTING, EXCLUSIVE_ALPHA_LISTING],
          more: false,
        });
      },
    },
    {
      source: "beta",
      search() {
        calls.beta += 1;
        const next = betaReplies.shift();
        if (!next) {
          throw new Error(`Unexpected beta call #${calls.beta}`);
        }
        return next.promise;
      },
    },
    {
      source: "gamma",
      search() {
        calls.gamma += 1;
        const next = gammaReplies.shift();
        if (!next) {
          throw new Error(`Unexpected gamma call #${calls.gamma}`);
        }
        return next.promise;
      },
    },
  ];

  return {
    sources,
    sourceOrder: sources.map(({ source }) => source),
    calls,
    queueBetaReply() {
      const reply = deferred();
      betaReplies.push(reply);
      return reply;
    },
    queueGammaReply() {
      const reply = deferred();
      gammaReplies.push(reply);
      return reply;
    },
  };
}

async function runInitialSearch(scenario, clock) {
  const betaInitial = scenario.queueBetaReply();
  const gammaInitial = scenario.queueGammaReply();
  const pending = searchAllSources(scenario.sources, QUERY, {
    timeLimitMs: 100,
    startTimer: clock.startTimer,
  });
  betaInitial.resolve({
    ok: false,
    kind: "offline",
    message: "beta offline",
  });
  gammaInitial.resolve({
    ok: false,
    kind: "limit-reached",
    message: "gamma rate limited",
    retryAt: 1_050,
  });
  const outcome = await pending;
  assert.deepEqual(scenario.calls, { alpha: 1, beta: 1, gamma: 1 });
  assert.deepEqual(outcome.skipped, [
    { source: "beta", reason: "offline", message: "Source is offline." },
    {
      source: "gamma",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1_050,
    },
  ]);
  const { combined, coverage } = toCoverage(outcome);
  assert.equal(combined.results.length, 2);
  assert.deepEqual(coverage.sources, [
    { source: "alpha", exclusiveResults: 2, sharedResults: 0 },
  ]);
  return outcome;
}

test("empty-success recovery before duplicate recovery preserves distinct count and credits only gamma", async () => {
  const clock = createManualClock(1_000);
  const scenario = buildScenario();
  const initial = await runInitialSearch(scenario, clock);

  // Step 1: beta recovers with a successful empty page.
  const betaRetry = scenario.queueBetaReply();
  const afterBetaPending = retrySkippedSources(
    scenario.sources,
    QUERY,
    initial,
    ["beta"],
    { timeLimitMs: 100, startTimer: clock.startTimer },
  );
  betaRetry.resolve({ ok: true, results: [], more: false });
  const afterBeta = await afterBetaPending;

  const betaStep = toCoverage(afterBeta);
  assert.equal(betaStep.combined.results.length, 2);
  assert.deepEqual(betaStep.combined.skipped, [
    {
      source: "gamma",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1_050,
    },
  ]);
  assert.deepEqual(betaStep.coverage.sources, [
    { source: "alpha", exclusiveResults: 2, sharedResults: 0 },
  ]);
  assert.deepEqual(
    findResultByPath(betaStep.combined, "skills/alpha-only").foundOn,
    ["alpha"],
  );
  assert.deepEqual(
    findResultByPath(betaStep.combined, "skills/shared-audit").foundOn,
    ["alpha"],
  );
  assert.deepEqual(
    searchSkippedSourceReturn(
      {
        query: QUERY.text,
        requestedSources: scenario.sourceOrder,
        outcome: initial,
      },
      {
        query: QUERY.text,
        requestedSources: scenario.sourceOrder,
        outcome: afterBeta,
      },
    ),
    {
      queryChanged: false,
      contributingMatches: [],
      answeredWithoutMatches: ["beta"],
      continuingFailures: [
        {
          source: "gamma",
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt: 1_050,
        },
      ],
      removedSources: [],
      newlySkippedSources: [],
    },
  );

  // Step 2: gamma recovers with a listing already supplied by alpha.
  const gammaRetry = scenario.queueGammaReply();
  const finalPending = retrySkippedSources(
    scenario.sources,
    QUERY,
    afterBeta,
    ["gamma"],
    { timeLimitMs: 100, startTimer: clock.startTimer },
  );
  gammaRetry.resolve({
    ok: true,
    results: [DUPLICATE_GAMMA_LISTING],
    more: false,
  });
  const finalOutcome = await finalPending;

  const finalStep = toCoverage(finalOutcome);
  assert.equal(finalStep.combined.results.length, 2);
  assert.deepEqual(finalStep.combined.skipped, []);
  assert.deepEqual(finalStep.coverage.sources, [
    { source: "alpha", exclusiveResults: 1, sharedResults: 1 },
    { source: "gamma", exclusiveResults: 0, sharedResults: 1 },
  ]);
  assert.deepEqual(
    findResultByPath(finalStep.combined, "skills/alpha-only").foundOn,
    ["alpha"],
  );
  assert.deepEqual(
    findResultByPath(finalStep.combined, "skills/shared-audit").foundOn,
    ["alpha", "gamma"],
  );
  assert.equal(
    findResultByPath(finalStep.combined, "skills/shared-audit").listings.length,
    2,
  );
  assert.deepEqual(
    searchSkippedSourceReturn(
      {
        query: QUERY.text,
        requestedSources: scenario.sourceOrder,
        outcome: afterBeta,
      },
      {
        query: QUERY.text,
        requestedSources: scenario.sourceOrder,
        outcome: finalOutcome,
      },
    ),
    {
      queryChanged: false,
      contributingMatches: [{ source: "gamma", count: 1 }],
      answeredWithoutMatches: [],
      continuingFailures: [],
      removedSources: [],
      newlySkippedSources: [],
    },
  );

  const recoveries = compareSearchRetryEmptyRecoveries([
    initial,
    afterBeta,
    finalOutcome,
  ]);
  assert.deepEqual(
    recoveries.map((entry) => ({
      source: entry.source,
      firstSkippedAttempt: entry.firstSkippedAttempt,
      firstAnswerAttempt: entry.firstAnswer?.attempt,
      firstAnswerEmpty: entry.firstAnswer?.empty,
      firstNonemptyAttempt: entry.firstNonemptyAnswer?.attempt ?? null,
    })),
    [
      {
        source: "beta",
        firstSkippedAttempt: 0,
        firstAnswerAttempt: 1,
        firstAnswerEmpty: true,
        firstNonemptyAttempt: null,
      },
      {
        source: "gamma",
        firstSkippedAttempt: 0,
        firstAnswerAttempt: 2,
        firstAnswerEmpty: false,
        firstNonemptyAttempt: 2,
      },
    ],
  );
  assert.deepEqual(scenario.calls, { alpha: 1, beta: 2, gamma: 2 });
});

test("duplicate recovery before empty-success recovery reaches identical final accounting", async () => {
  const clock = createManualClock(1_000);
  const scenario = buildScenario();
  const initial = await runInitialSearch(scenario, clock);

  // Step 1: gamma recovers first with the duplicate listing.
  const gammaRetry = scenario.queueGammaReply();
  const afterGammaPending = retrySkippedSources(
    scenario.sources,
    QUERY,
    initial,
    ["gamma"],
    { timeLimitMs: 100, startTimer: clock.startTimer },
  );
  gammaRetry.resolve({
    ok: true,
    results: [DUPLICATE_GAMMA_LISTING],
    more: false,
  });
  const afterGamma = await afterGammaPending;

  const gammaStep = toCoverage(afterGamma);
  assert.equal(gammaStep.combined.results.length, 2);
  assert.deepEqual(gammaStep.combined.skipped, [
    { source: "beta", reason: "offline", message: "Source is offline." },
  ]);
  assert.deepEqual(gammaStep.coverage.sources, [
    { source: "alpha", exclusiveResults: 1, sharedResults: 1 },
    { source: "gamma", exclusiveResults: 0, sharedResults: 1 },
  ]);
  assert.deepEqual(
    findResultByPath(gammaStep.combined, "skills/alpha-only").foundOn,
    ["alpha"],
  );
  assert.deepEqual(
    findResultByPath(gammaStep.combined, "skills/shared-audit").foundOn,
    ["alpha", "gamma"],
  );
  assert.deepEqual(
    searchSkippedSourceReturn(
      {
        query: QUERY.text,
        requestedSources: scenario.sourceOrder,
        outcome: initial,
      },
      {
        query: QUERY.text,
        requestedSources: scenario.sourceOrder,
        outcome: afterGamma,
      },
    ),
    {
      queryChanged: false,
      contributingMatches: [{ source: "gamma", count: 1 }],
      answeredWithoutMatches: [],
      continuingFailures: [
        { source: "beta", reason: "offline", message: "Source is offline." },
      ],
      removedSources: [],
      newlySkippedSources: [],
    },
  );

  // Step 2: beta recovers second with a successful empty page.
  const betaRetry = scenario.queueBetaReply();
  const finalPending = retrySkippedSources(
    scenario.sources,
    QUERY,
    afterGamma,
    ["beta"],
    { timeLimitMs: 100, startTimer: clock.startTimer },
  );
  betaRetry.resolve({ ok: true, results: [], more: false });
  const finalOutcome = await finalPending;

  const finalStep = toCoverage(finalOutcome);
  assert.equal(finalStep.combined.results.length, 2);
  assert.deepEqual(finalStep.combined.skipped, []);
  assert.deepEqual(finalStep.coverage.sources, [
    { source: "alpha", exclusiveResults: 1, sharedResults: 1 },
    { source: "gamma", exclusiveResults: 0, sharedResults: 1 },
  ]);
  assert.deepEqual(
    findResultByPath(finalStep.combined, "skills/alpha-only").foundOn,
    ["alpha"],
  );
  assert.deepEqual(
    findResultByPath(finalStep.combined, "skills/shared-audit").foundOn,
    ["alpha", "gamma"],
  );
  assert.deepEqual(
    searchSkippedSourceReturn(
      {
        query: QUERY.text,
        requestedSources: scenario.sourceOrder,
        outcome: afterGamma,
      },
      {
        query: QUERY.text,
        requestedSources: scenario.sourceOrder,
        outcome: finalOutcome,
      },
    ),
    {
      queryChanged: false,
      contributingMatches: [],
      answeredWithoutMatches: ["beta"],
      continuingFailures: [],
      removedSources: [],
      newlySkippedSources: [],
    },
  );

  const recoveries = compareSearchRetryEmptyRecoveries([
    initial,
    afterGamma,
    finalOutcome,
  ]);
  assert.deepEqual(
    recoveries.map((entry) => ({
      source: entry.source,
      firstAnswerAttempt: entry.firstAnswer?.attempt,
      firstAnswerEmpty: entry.firstAnswer?.empty,
      firstNonemptyAttempt: entry.firstNonemptyAnswer?.attempt ?? null,
    })),
    [
      {
        source: "beta",
        firstAnswerAttempt: 2,
        firstAnswerEmpty: true,
        firstNonemptyAttempt: null,
      },
      {
        source: "gamma",
        firstAnswerAttempt: 1,
        firstAnswerEmpty: false,
        firstNonemptyAttempt: 1,
      },
    ],
  );
  assert.deepEqual(scenario.calls, { alpha: 1, beta: 2, gamma: 2 });
});

test("deadline between empty-success recovery and late duplicate reply isolates post-deadline completion", async () => {
  const clock = createManualClock(1_000);
  const scenario = buildScenario();
  const initial = await runInitialSearch(scenario, clock);

  const betaRetry = scenario.queueBetaReply();
  const gammaLate = scenario.queueGammaReply();
  const retryEvents = [];
  const retryPending = searchAllSources(
    scenario.sources.filter(({ source }) => source !== "alpha"),
    QUERY,
    {
      timeLimitMs: 50,
      startTimer: clock.startTimer,
      onSource: (event) => retryEvents.push(event),
    },
  );

  // Beta answers with an empty page before the 50ms deadline.
  clock.advance(20);
  betaRetry.resolve({ ok: true, results: [], more: false });
  await flushMicrotasks();
  assert.deepEqual(retryEvents, [
    { status: "found", source: "beta", results: [], more: false },
  ]);

  // Deadline fires at +50ms while gamma is still pending.
  clock.advance(30);
  await retryPending;
  const afterDeadline = mergeProgress(
    initial,
    retryEvents,
    scenario.sourceOrder,
  );
  const deadlineStep = toCoverage(afterDeadline);
  assert.equal(deadlineStep.combined.results.length, 2);
  assert.deepEqual(deadlineStep.combined.skipped, [
    {
      source: "gamma",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(deadlineStep.coverage.sources, [
    { source: "alpha", exclusiveResults: 2, sharedResults: 0 },
  ]);
  assert.deepEqual(
    findResultByPath(deadlineStep.combined, "skills/shared-audit").foundOn,
    ["alpha"],
  );

  // Gamma completes after the deadline; the snapshot and events must stay frozen.
  const frozenSnapshot = structuredClone(afterDeadline);
  const frozenEvents = structuredClone(retryEvents);
  clock.advance(40);
  gammaLate.resolve({
    ok: true,
    results: [DUPLICATE_GAMMA_LISTING],
    more: false,
  });
  await flushMicrotasks();
  assert.deepEqual(afterDeadline, frozenSnapshot);
  assert.deepEqual(retryEvents, frozenEvents);

  // A follow-up retry lets gamma recover cleanly and gain shared credit.
  const gammaFollowUp = scenario.queueGammaReply();
  const finalPending = retrySkippedSources(
    scenario.sources,
    QUERY,
    afterDeadline,
    ["gamma"],
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );
  gammaFollowUp.resolve({
    ok: true,
    results: [DUPLICATE_GAMMA_LISTING],
    more: false,
  });
  const finalOutcome = await finalPending;

  const finalStep = toCoverage(finalOutcome);
  assert.equal(finalStep.combined.results.length, 2);
  assert.deepEqual(finalStep.combined.skipped, []);
  assert.deepEqual(finalStep.coverage.sources, [
    { source: "alpha", exclusiveResults: 1, sharedResults: 1 },
    { source: "gamma", exclusiveResults: 0, sharedResults: 1 },
  ]);
  assert.deepEqual(
    compareSearchRetryEmptyRecoveries([initial, afterDeadline, finalOutcome]),
    [
      {
        source: "beta",
        firstSkippedAttempt: 0,
        firstAnswer: {
          attempt: 1,
          status: "answered",
          empty: true,
          results: [],
          more: false,
        },
        history: [
          { attempt: 0, status: "skipped", reason: "offline" },
          {
            attempt: 1,
            status: "answered",
            empty: true,
            results: [],
            more: false,
          },
          {
            attempt: 2,
            status: "answered",
            empty: true,
            results: [],
            more: false,
          },
        ],
      },
      {
        source: "gamma",
        firstSkippedAttempt: 0,
        firstAnswer: {
          attempt: 2,
          status: "answered",
          empty: false,
          results: [DUPLICATE_GAMMA_LISTING],
          more: false,
        },
        firstNonemptyAnswer: {
          attempt: 2,
          status: "answered",
          empty: false,
          results: [DUPLICATE_GAMMA_LISTING],
          more: false,
        },
        history: [
          { attempt: 0, status: "skipped", reason: "limit-reached" },
          { attempt: 1, status: "skipped", reason: "timeout" },
          {
            attempt: 2,
            status: "answered",
            empty: false,
            results: [DUPLICATE_GAMMA_LISTING],
            more: false,
          },
        ],
      },
    ],
  );
  assert.deepEqual(scenario.calls, { alpha: 1, beta: 2, gamma: 3 });
});

test("deadline between duplicate recovery and late empty-success reply isolates post-deadline completion", async () => {
  const clock = createManualClock(1_000);
  const scenario = buildScenario();
  const initial = await runInitialSearch(scenario, clock);

  const betaLate = scenario.queueBetaReply();
  const gammaRetry = scenario.queueGammaReply();
  const retryEvents = [];
  const retryPending = searchAllSources(
    scenario.sources.filter(({ source }) => source !== "alpha"),
    QUERY,
    {
      timeLimitMs: 50,
      startTimer: clock.startTimer,
      onSource: (event) => retryEvents.push(event),
    },
  );

  // Gamma answers with the duplicate listing before the 50ms deadline.
  clock.advance(15);
  gammaRetry.resolve({
    ok: true,
    results: [DUPLICATE_GAMMA_LISTING],
    more: false,
  });
  await flushMicrotasks();
  assert.deepEqual(retryEvents, [
    {
      status: "found",
      source: "gamma",
      results: [DUPLICATE_GAMMA_LISTING],
      more: false,
    },
  ]);

  // Deadline fires at +50ms while beta is still pending.
  clock.advance(35);
  await retryPending;
  const afterDeadline = mergeProgress(
    initial,
    retryEvents,
    scenario.sourceOrder,
  );
  const deadlineStep = toCoverage(afterDeadline);
  assert.equal(deadlineStep.combined.results.length, 2);
  assert.deepEqual(deadlineStep.combined.skipped, [
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(deadlineStep.coverage.sources, [
    { source: "alpha", exclusiveResults: 1, sharedResults: 1 },
    { source: "gamma", exclusiveResults: 0, sharedResults: 1 },
  ]);
  assert.deepEqual(
    findResultByPath(deadlineStep.combined, "skills/alpha-only").foundOn,
    ["alpha"],
  );
  assert.deepEqual(
    findResultByPath(deadlineStep.combined, "skills/shared-audit").foundOn,
    ["alpha", "gamma"],
  );

  // Beta completes with an empty page after the deadline; timeout must remain.
  const frozenSnapshot = structuredClone(afterDeadline);
  const frozenEvents = structuredClone(retryEvents);
  clock.advance(30);
  betaLate.resolve({ ok: true, results: [], more: false });
  await flushMicrotasks();
  assert.deepEqual(afterDeadline, frozenSnapshot);
  assert.deepEqual(retryEvents, frozenEvents);

  // Follow-up retry clears beta's timeout without changing distinct count or credit.
  const betaFollowUp = scenario.queueBetaReply();
  const finalPending = retrySkippedSources(
    scenario.sources,
    QUERY,
    afterDeadline,
    ["beta"],
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );
  betaFollowUp.resolve({ ok: true, results: [], more: false });
  const finalOutcome = await finalPending;

  const finalStep = toCoverage(finalOutcome);
  assert.equal(finalStep.combined.results.length, 2);
  assert.deepEqual(finalStep.combined.skipped, []);
  assert.deepEqual(finalStep.coverage.sources, [
    { source: "alpha", exclusiveResults: 1, sharedResults: 1 },
    { source: "gamma", exclusiveResults: 0, sharedResults: 1 },
  ]);
  assert.deepEqual(
    compareSearchRetryEmptyRecoveries([initial, afterDeadline, finalOutcome]),
    [
      {
        source: "beta",
        firstSkippedAttempt: 0,
        firstAnswer: {
          attempt: 2,
          status: "answered",
          empty: true,
          results: [],
          more: false,
        },
        history: [
          { attempt: 0, status: "skipped", reason: "offline" },
          { attempt: 1, status: "skipped", reason: "timeout" },
          {
            attempt: 2,
            status: "answered",
            empty: true,
            results: [],
            more: false,
          },
        ],
      },
      {
        source: "gamma",
        firstSkippedAttempt: 0,
        firstAnswer: {
          attempt: 1,
          status: "answered",
          empty: false,
          results: [DUPLICATE_GAMMA_LISTING],
          more: false,
        },
        firstNonemptyAnswer: {
          attempt: 1,
          status: "answered",
          empty: false,
          results: [DUPLICATE_GAMMA_LISTING],
          more: false,
        },
        history: [
          { attempt: 0, status: "skipped", reason: "limit-reached" },
          {
            attempt: 1,
            status: "answered",
            empty: false,
            results: [DUPLICATE_GAMMA_LISTING],
            more: false,
          },
          {
            attempt: 2,
            status: "answered",
            empty: false,
            results: [DUPLICATE_GAMMA_LISTING],
            more: false,
          },
        ],
      },
    ],
  );
  assert.deepEqual(scenario.calls, { alpha: 1, beta: 3, gamma: 2 });
});
