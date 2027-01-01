import assert from "node:assert/strict";
import test from "node:test";
import { mapSkillsDirectoryRegistryResponse } from "../packages/connectors/src/skills-directory-response.ts";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createFakeClock() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: 0, fired: 0 };
      timers.push(timer);
      return () => {
        timer.cleared += 1;
      };
    },
    fireActive() {
      const active = timers.find((timer) => timer.cleared === 0);
      assert.ok(active, "expected an active timer");
      active.fired += 1;
      active.cleared += 1;
      active.callback();
    },
    activeCount() {
      return timers.filter((timer) => timer.cleared === 0).length;
    },
  };
}

async function flushMicrotasks(turns = 4) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeRegistryPage(skills, pagination) {
  return mapSkillsDirectoryRegistryResponse({
    registry: "skillsdirectory",
    skills,
    pagination,
  });
}

function createScenario() {
  const clock = createFakeClock();
  const page1 = {
    estimated: deferred(),
    finishing: deferred(),
    empty: deferred(),
  };
  const page2 = {
    estimated: deferred(),
    finishing: deferred(),
  };
  const calls = [];
  const signals = [];

  const estimatedPage1 = makeRegistryPage(
    [
      {
        name: "estimated-skill-1",
        slug: "estimated-skill-1",
        repository: "example-org/estimated-skills",
        stars: 12,
      },
      {
        name: "estimated-skill-2",
        slug: "estimated-skill-2",
        repository: "example-org/estimated-skills",
        stars: 5,
      },
    ],
    { total: 2, hasMore: true },
  );

  const estimatedPage2 = makeRegistryPage(
    [
      {
        name: "estimated-skill-3",
        slug: "estimated-skill-3",
        repository: "example-org/estimated-skills",
        stars: 8,
      },
    ],
    { total: 3, hasMore: false },
  );

  const sources = [
    {
      source: "skills-directory",
      search(input, signal) {
        calls.push({ source: "skills-directory", page: input.page });
        const entry = {
          source: "skills-directory",
          page: input.page,
          signal,
          abortEvents: 0,
        };
        signals.push(entry);
        signal?.addEventListener("abort", () => {
          entry.abortEvents += 1;
        });
        if (input.page === 1) return page1.estimated.promise;
        if (input.page === 2) return page2.estimated.promise;
        assert.fail(`unexpected page ${input.page} for skills-directory`);
      },
    },
    {
      source: "finishing",
      search(input, signal) {
        calls.push({ source: "finishing", page: input.page });
        const entry = {
          source: "finishing",
          page: input.page,
          signal,
          abortEvents: 0,
        };
        signals.push(entry);
        signal?.addEventListener("abort", () => {
          entry.abortEvents += 1;
        });
        if (input.page === 1) return page1.finishing.promise;
        if (input.page === 2) return page2.finishing.promise;
        assert.fail(`unexpected page ${input.page} for finishing`);
      },
    },
    {
      source: "empty",
      search(input, signal) {
        calls.push({ source: "empty", page: input.page });
        const entry = {
          source: "empty",
          page: input.page,
          signal,
          abortEvents: 0,
        };
        signals.push(entry);
        signal?.addEventListener("abort", () => {
          entry.abortEvents += 1;
        });
        if (input.page === 1) return page1.empty.promise;
        assert.fail("definite empty source must not be called for page 2");
      },
    },
  ];

  const signalFor = (source, page) =>
    signals.find((entry) => entry.source === source && entry.page === page);

  return {
    clock,
    page1,
    page2,
    calls,
    sources,
    estimatedPage1,
    estimatedPage2,
    signalFor,
  };
}

function rowNames(snapshot, sourceName) {
  const entry = snapshot.found.find((item) => item.source === sourceName);
  assert.ok(entry, `expected source ${sourceName}`);
  return entry.results.map((item) => item.name);
}

test("compares a continuation deadline after an approximate final page against an in-time control", async () => {
  const deadlineRun = createScenario();
  const controlRun = createScenario();

  // Verify the page-1 connector response advertises an approximate total equal
  // to its first page size while still offering another page.
  assert.equal(deadlineRun.estimatedPage1.ok, true);
  assert.equal(deadlineRun.estimatedPage1.dropped, 0);
  assert.equal(deadlineRun.estimatedPage1.results.length, 2);
  assert.deepEqual(deadlineRun.estimatedPage1.total, {
    count: 2,
    exact: false,
  });
  assert.equal(deadlineRun.estimatedPage1.more, true);

  // Run page 1 for both deadline and control runs.
  const deadlineLifecyclePromise = startSearchPageLifecycle(
    deadlineRun.sources,
    { text: "estimated final page" },
    { timeLimitMs: 100, startTimer: deadlineRun.clock.startTimer },
  );
  const controlLifecyclePromise = startSearchPageLifecycle(
    controlRun.sources,
    { text: "estimated final page" },
    { timeLimitMs: 100, startTimer: controlRun.clock.startTimer },
  );

  for (const run of [deadlineRun, controlRun]) {
    run.page1.estimated.resolve(run.estimatedPage1);
    run.page1.finishing.resolve({
      ok: true,
      results: [{ name: "finishing-1" }],
      more: true,
    });
    run.page1.empty.resolve({
      ok: true,
      results: [],
      more: false,
    });
  }

  const deadlineLifecycle = await deadlineLifecyclePromise;
  const controlLifecycle = await controlLifecyclePromise;
  const deadlineRound1 = deadlineLifecycle.snapshot();
  const controlRound1 = controlLifecycle.snapshot();

  assert.deepEqual(deadlineRound1, controlRound1);
  assert.equal(deadlineRound1.hasMore, true);
  assert.deepEqual(deadlineRound1.skipped, []);
  assert.equal(deadlineRun.clock.activeCount(), 0);
  assert.equal(controlRun.clock.activeCount(), 0);

  // Start round 2 in both runs.
  const deadlineRound2Promise = deadlineLifecycle.next({ timeLimitMs: 40 });
  const controlRound2Promise = controlLifecycle.next({ timeLimitMs: 40 });

  for (const run of [deadlineRun, controlRun]) {
    run.page2.finishing.resolve({
      ok: true,
      results: [{ name: "finishing-2" }],
      more: false,
    });
  }

  // Control run receives the extra page in time.
  controlRun.page2.estimated.resolve(controlRun.estimatedPage2);
  await flushMicrotasks();
  assert.equal(controlRun.clock.activeCount(), 0);

  // Deadline run lets the continuation miss its deadline.
  assert.equal(deadlineRun.clock.activeCount(), 1);
  deadlineRun.clock.fireActive();

  const deadlineRound2 = await deadlineRound2Promise;
  const controlRound2 = await controlRound2Promise;

  // Both runs issued the exact same source/page requests and skipped page 2 for
  // the definite empty source.
  const expectedCalls = [
    { source: "skills-directory", page: 1 },
    { source: "finishing", page: 1 },
    { source: "empty", page: 1 },
    { source: "skills-directory", page: 2 },
    { source: "finishing", page: 2 },
  ];
  assert.deepEqual(deadlineRun.calls, expectedCalls);
  assert.deepEqual(controlRun.calls, expectedCalls);

  // Abort signals and timer disposal.
  assert.equal(
    deadlineRun.signalFor("skills-directory", 2).signal.aborted,
    true,
  );
  assert.equal(deadlineRun.signalFor("skills-directory", 2).abortEvents, 1);
  assert.equal(deadlineRun.signalFor("finishing", 2).signal.aborted, false);
  assert.equal(
    controlRun.signalFor("skills-directory", 2).signal.aborted,
    false,
  );
  assert.equal(controlRun.signalFor("finishing", 2).signal.aborted, false);
  assert.equal(deadlineRun.clock.activeCount(), 0);
  assert.deepEqual(
    deadlineRun.clock.timers.map(({ ms, fired }) => ({ ms, fired })),
    [
      { ms: 100, fired: 0 },
      { ms: 40, fired: 1 },
    ],
  );
  assert.deepEqual(
    controlRun.clock.timers.map(({ ms, fired }) => ({ ms, fired })),
    [
      { ms: 100, fired: 0 },
      { ms: 40, fired: 0 },
    ],
  );

  // Compare round-2 retained rows and skipped entries.
  assert.equal(deadlineRound2.hasMore, false);
  assert.equal(controlRound2.hasMore, false);
  assert.deepEqual(rowNames(deadlineRound2, "skills-directory"), [
    "estimated-skill-1",
    "estimated-skill-2",
  ]);
  assert.deepEqual(rowNames(controlRound2, "skills-directory"), [
    "estimated-skill-1",
    "estimated-skill-2",
    "estimated-skill-3",
  ]);
  assert.deepEqual(rowNames(deadlineRound2, "finishing"), [
    "finishing-1",
    "finishing-2",
  ]);
  assert.deepEqual(rowNames(controlRound2, "finishing"), [
    "finishing-1",
    "finishing-2",
  ]);
  assert.deepEqual(rowNames(deadlineRound2, "empty"), []);
  assert.deepEqual(rowNames(controlRound2, "empty"), []);

  assert.deepEqual(deadlineRound2.skipped, [
    {
      source: "skills-directory",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(controlRound2.skipped, []);
  assert.deepEqual(deadlineLifecycle.lastSuccessfulMoreBySource(), {
    "skills-directory": true,
  });
  assert.equal(controlLifecycle.lastSuccessfulMoreBySource(), undefined);

  // Compare progress entries directly.
  assert.deepEqual(
    deadlineRound2.progress.map(({ source, page, results, more }) => ({
      source,
      page,
      count: results.length,
      more,
    })),
    [
      { source: "skills-directory", page: 1, count: 2, more: false },
      { source: "finishing", page: 2, count: 2, more: false },
      { source: "empty", page: 1, count: 0, more: false },
    ],
  );
  assert.deepEqual(
    controlRound2.progress.map(({ source, page, results, more }) => ({
      source,
      page,
      count: results.length,
      more,
    })),
    [
      { source: "skills-directory", page: 2, count: 3, more: false },
      { source: "finishing", page: 2, count: 2, more: false },
      { source: "empty", page: 1, count: 0, more: false },
    ],
  );

  // Build and compare final source receipts.
  const deadlineReceipts = buildSearchSourcePageReceipts([
    deadlineRound1,
    deadlineRound2,
  ]);
  const controlReceipts = buildSearchSourcePageReceipts([
    controlRound1,
    controlRound2,
  ]);
  const receiptsBeforeLateResolve = structuredClone(deadlineReceipts);
  const round2BeforeLateResolve = structuredClone(deadlineRound2);

  assert.deepEqual(deadlineReceipts.sources, [
    {
      source: "empty",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 0 }],
    },
    {
      source: "finishing",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 1 },
      ],
    },
    {
      source: "skills-directory",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  ]);
  assert.deepEqual(controlReceipts.sources, [
    {
      source: "empty",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 0 }],
    },
    {
      source: "finishing",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 1 },
      ],
    },
    {
      source: "skills-directory",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 2 },
        { page: 2, newResultCount: 1 },
      ],
    },
  ]);

  assert.equal(deadlineReceipts.summary.totalResults, 4);
  assert.equal(controlReceipts.summary.totalResults, 5);
  assert.equal(deadlineReceipts.summary.answeredCount, 3);
  assert.equal(controlReceipts.summary.answeredCount, 3);
  assert.equal(deadlineReceipts.summary.failedBeforeAnswerCount, 0);
  assert.equal(controlReceipts.summary.failedBeforeAnswerCount, 0);
  assert.equal(deadlineReceipts.summary.partialFailureCount, 1);
  assert.equal(controlReceipts.summary.partialFailureCount, 0);
  assert.equal(
    deadlineReceipts.summary.sources.find((s) => s.source === "empty").empty,
    true,
  );
  assert.equal(
    deadlineReceipts.summary.sources.find((s) => s.source === "empty").status,
    "complete",
  );
  assert.equal(
    controlReceipts.summary.sources.find((s) => s.source === "empty").empty,
    true,
  );
  assert.equal(
    controlReceipts.summary.sources.find((s) => s.source === "empty").status,
    "complete",
  );
  assert.equal(
    deadlineReceipts.summary.sources.find(
      (s) => s.source === "skills-directory",
    ).status,
    "partial-failure",
  );
  assert.equal(
    controlReceipts.summary.sources.find((s) => s.source === "skills-directory")
      .status,
    "complete",
  );

  // Late fulfillment after the deadline must not revise snapshots or receipts.
  deadlineRun.page2.estimated.resolve(deadlineRun.estimatedPage2);
  await flushMicrotasks();

  const afterLate = deadlineLifecycle.snapshot();
  assert.deepEqual(afterLate, round2BeforeLateResolve);
  assert.deepEqual(deadlineRound2, round2BeforeLateResolve);
  assert.deepEqual(deadlineReceipts, receiptsBeforeLateResolve);
  assert.equal(Object.isFrozen(deadlineReceipts), true);
  assert.equal(Object.isFrozen(deadlineReceipts.sources), true);
  assert.equal(
    rowNames(afterLate, "skills-directory").includes("estimated-skill-3"),
    false,
  );
  assert.deepEqual(
    buildSearchSourcePageReceipts([deadlineRound1, deadlineRound2, afterLate]),
    receiptsBeforeLateResolve,
  );

  // Calling next() once no continuing sources remain issues no new requests.
  const noOp = await deadlineLifecycle.next();
  assert.deepEqual(noOp, round2BeforeLateResolve);
  assert.deepEqual(deadlineRun.calls, expectedCalls);
});
