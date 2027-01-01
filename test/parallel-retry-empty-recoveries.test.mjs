import assert from "node:assert/strict";
import test from "node:test";
import { compareSearchRetryEmptyRecoveries } from "../packages/core/src/parallel-retry-empty-recoveries.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const names = ["alpha", "beta", "gamma", "delta"];

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function controlledTimer() {
  let callback;
  return {
    startTimer(next) {
      callback = next;
      return () => {};
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
  };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

async function snapshot(answers) {
  const timer = controlledTimer();
  const pendingAnswers = Object.fromEntries(
    Object.entries(answers).map(([source, answer]) => [
      source,
      answer?.pending ? new Promise(() => {}) : answer,
    ]),
  );
  const pending = searchAllSources(
    names
      .filter((source) => Object.hasOwn(pendingAnswers, source))
      .map((source) => ({
        source,
        search: () => pendingAnswers[source],
      })),
    "query",
    { timeLimitMs: 50, startTimer: timer.startTimer },
  );
  await flush();
  if (Object.values(answers).some((answer) => answer?.pending)) timer.fire();
  return pending;
}

test("tracks first empty and nonempty answers, repeated failures, and gaps", async () => {
  const lateAlpha = deferred();
  const outOfOrderBeta = deferred();
  const firstTimer = controlledTimer();
  const firstPending = searchAllSources(
    [
      { source: "alpha", search: () => lateAlpha.promise },
      { source: "beta", search: () => outOfOrderBeta.promise },
      {
        source: "gamma",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "offline",
        }),
      },
      {
        source: "delta",
        search: async () => ({
          ok: false,
          kind: "limit-reached",
          message: "limited",
        }),
      },
    ],
    "query",
    { timeLimitMs: 50, startTimer: firstTimer.startTimer },
  );
  outOfOrderBeta.resolve({ ok: true, results: [{ id: "beta-early" }] });
  await flush();
  firstTimer.fire();
  const first = await firstPending;
  const firstReport = compareSearchRetryEmptyRecoveries([first]);
  const capturedReport = structuredClone(firstReport);

  const second = await snapshot({
    alpha: Promise.resolve({ ok: true, results: [] }),
    beta: Promise.resolve({
      ok: false,
      kind: "offline",
      message: "offline again",
    }),
    delta: { pending: true },
  });
  const third = await snapshot({
    alpha: Promise.resolve({ ok: false, kind: "bad-response", message: "bad" }),
    gamma: Promise.resolve({ ok: true, results: [{ id: "gamma-later" }] }),
    delta: Promise.resolve({ ok: false, kind: "offline", message: "offline" }),
  });
  const fourth = await snapshot({
    alpha: Promise.resolve({ ok: true, results: [{ id: "alpha-useful" }] }),
    beta: Promise.resolve({ ok: true, results: [{ id: "beta-useful" }] }),
    delta: Promise.resolve({ ok: true, results: [{ id: "delta-useful" }] }),
  });

  const report = compareSearchRetryEmptyRecoveries([
    first,
    second,
    third,
    fourth,
  ]);
  assert.deepEqual(
    report.map(
      ({
        source,
        firstSkippedAttempt,
        firstAnswer,
        firstNonemptyAnswer,
        history,
      }) => ({
        source,
        firstSkippedAttempt,
        firstAnswer: firstAnswer && [firstAnswer.attempt, firstAnswer.empty],
        firstNonemptyAnswer: firstNonemptyAnswer && [
          firstNonemptyAnswer.attempt,
          firstNonemptyAnswer.results,
        ],
        history: history.map(({ attempt, status, reason }) => [
          attempt,
          status,
          reason,
        ]),
      }),
    ),
    [
      {
        source: "alpha",
        firstSkippedAttempt: 0,
        firstAnswer: [1, true],
        firstNonemptyAnswer: [3, [{ id: "alpha-useful" }]],
        history: [
          [0, "skipped", "timeout"],
          [1, "answered", undefined],
          [2, "skipped", "bad-response"],
          [3, "answered", undefined],
        ],
      },
      {
        source: "gamma",
        firstSkippedAttempt: 0,
        firstAnswer: [2, false],
        firstNonemptyAnswer: [2, [{ id: "gamma-later" }]],
        history: [
          [0, "skipped", "offline"],
          [1, "omitted", undefined],
          [2, "answered", undefined],
          [3, "omitted", undefined],
        ],
      },
      {
        source: "delta",
        firstSkippedAttempt: 0,
        firstAnswer: [3, false],
        firstNonemptyAnswer: [3, [{ id: "delta-useful" }]],
        history: [
          [0, "skipped", "limit-reached"],
          [1, "skipped", "timeout"],
          [2, "skipped", "offline"],
          [3, "answered", undefined],
        ],
      },
      {
        source: "beta",
        firstSkippedAttempt: 1,
        firstAnswer: [3, false],
        firstNonemptyAnswer: [3, [{ id: "beta-useful" }]],
        history: [
          [1, "skipped", "offline"],
          [2, "omitted", undefined],
          [3, "answered", undefined],
        ],
      },
    ],
  );

  lateAlpha.resolve({ ok: true, results: [{ id: "too-late" }] });
  await flush();
  assert.deepEqual(firstReport, capturedReport);
  assert.equal(
    first.found.some(({ source }) => source === "alpha"),
    false,
  );
  assert.equal(report[0].firstAnswer.results.length, 0);
});

test("does not call a missing source an answer", () => {
  const result = compareSearchRetryEmptyRecoveries([
    {
      found: [],
      skipped: [{ source: "missing", reason: "timeout", message: "timed out" }],
    },
    { found: [], skipped: [] },
  ]);
  assert.deepEqual(result, [
    {
      source: "missing",
      firstSkippedAttempt: 0,
      history: [
        { attempt: 0, status: "skipped", reason: "timeout" },
        { attempt: 1, status: "omitted" },
      ],
    },
  ]);
});
