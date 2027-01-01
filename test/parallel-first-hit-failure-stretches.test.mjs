import assert from "node:assert/strict";
import test from "node:test";
import { summarizeParallelFirstResultDelay } from "../packages/core/src/parallel-first-result-delay.ts";
import { summarizeParallelRetryFailureRuns } from "../packages/core/src/parallel-retry-failure-runs.ts";

function receipts(sources) {
  return { sources };
}

function sourceReceipt(name, steps, skipReason) {
  return {
    source: name,
    firstSuccessfulPage: steps[0]?.page ?? null,
    lastSuccessfulPage: steps.at(-1)?.page ?? null,
    steps,
    ...(skipReason ? { skipReason } : {}),
  };
}

const skipped = (source, reason) => ({ source, reason, message: reason });
const found = (source, results = []) => ({ source, results, more: false });
const report = (foundEntries = [], skippedEntries = []) => ({
  found: foundEntries,
  skipped: skippedEntries,
});

test("delay summaries and failure stretches agree across empty success, timeout recovery, and an absent retry", () => {
  const attempt1Delay = summarizeParallelFirstResultDelay(
    receipts([
      sourceReceipt("alpha", [{ page: 1, newResultCount: 0 }]),
      sourceReceipt("beta", [{ page: 1, newResultCount: 0 }], "timeout"),
      sourceReceipt("gamma", [], "offline"),
    ]),
    [
      {
        source: "alpha",
        arrivals: [{ page: 1, at: 5 }],
        terminalAt: 5,
        terminalStatus: "completed",
      },
      {
        source: "beta",
        arrivals: [{ page: 1, at: 8 }],
        terminalAt: 40,
        terminalStatus: "timed-out",
      },
      {
        source: "gamma",
        arrivals: [],
        terminalAt: 10,
        terminalStatus: "skipped",
      },
    ],
  );

  const attempt2Delay = summarizeParallelFirstResultDelay(
    receipts([
      sourceReceipt("alpha", [{ page: 1, newResultCount: 1 }]),
      sourceReceipt("beta", [], "timeout"),
    ]),
    [
      {
        source: "alpha",
        arrivals: [{ page: 1, at: 12 }],
        terminalAt: 12,
        terminalStatus: "completed",
      },
      {
        source: "beta",
        arrivals: [],
        terminalAt: 35,
        terminalStatus: "timed-out",
      },
    ],
  );

  const attempt3Delay = summarizeParallelFirstResultDelay(
    receipts([
      sourceReceipt("alpha", [{ page: 1, newResultCount: 1 }]),
      sourceReceipt("beta", [{ page: 1, newResultCount: 0 }]),
      sourceReceipt("gamma", [], "offline"),
    ]),
    [
      {
        source: "alpha",
        arrivals: [{ page: 1, at: 15 }],
        terminalAt: 18,
        terminalStatus: "completed",
      },
      {
        source: "beta",
        arrivals: [{ page: 1, at: 10 }],
        terminalAt: 14,
        terminalStatus: "completed",
      },
      {
        source: "gamma",
        arrivals: [],
        terminalAt: 20,
        terminalStatus: "skipped",
      },
    ],
  );

  assert.deepEqual(attempt1Delay, {
    firstNonemptySuccess: null,
    finalCompletionAt: 40,
    waitingAfterFirstResultMs: null,
    interveningUsablePageCount: 0,
    sourcesOutstandingAtFirstSuccess: [],
    sourceTerminals: [
      { source: "alpha", status: "completed", at: 5 },
      { source: "beta", status: "timed-out", at: 40 },
      { source: "gamma", status: "skipped", at: 10 },
    ],
    missingTimingSources: [],
    noHits: true,
  });

  assert.deepEqual(attempt2Delay, {
    firstNonemptySuccess: { source: "alpha", page: 1, at: 12 },
    finalCompletionAt: 35,
    waitingAfterFirstResultMs: 23,
    interveningUsablePageCount: 0,
    sourcesOutstandingAtFirstSuccess: ["beta"],
    sourceTerminals: [
      { source: "alpha", status: "completed", at: 12 },
      { source: "beta", status: "timed-out", at: 35 },
    ],
    missingTimingSources: [],
    noHits: false,
  });

  assert.deepEqual(attempt3Delay, {
    firstNonemptySuccess: { source: "alpha", page: 1, at: 15 },
    finalCompletionAt: 20,
    waitingAfterFirstResultMs: 5,
    interveningUsablePageCount: 0,
    sourcesOutstandingAtFirstSuccess: ["alpha", "gamma"],
    sourceTerminals: [
      { source: "alpha", status: "completed", at: 18 },
      { source: "beta", status: "completed", at: 14 },
      { source: "gamma", status: "skipped", at: 20 },
    ],
    missingTimingSources: [],
    noHits: false,
  });

  const failureRuns = summarizeParallelRetryFailureRuns([
    report(
      [found("alpha")],
      [skipped("beta", "timeout"), skipped("gamma", "offline")],
    ),
    report([found("alpha", [{ id: "hit-1" }])], [skipped("beta", "timeout")]),
    report(
      [found("alpha", [{ id: "hit-2" }]), found("beta")],
      [skipped("gamma", "offline")],
    ),
  ]);

  assert.deepEqual(failureRuns, [
    {
      source: "beta",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 2,
          endedBySuccess: true,
          reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 2 }],
        },
      ],
    },
    {
      source: "gamma",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 1,
          endedBySuccess: false,
          reasonRuns: [{ reason: "offline", firstAttempt: 1, lastAttempt: 1 }],
        },
        {
          firstAttempt: 3,
          lastAttempt: 3,
          endedBySuccess: false,
          reasonRuns: [{ reason: "offline", firstAttempt: 3, lastAttempt: 3 }],
        },
      ],
    },
  ]);
});

test("an empty success ends a timed-out source failure stretch without producing a hit", () => {
  const attempt1Delay = summarizeParallelFirstResultDelay(
    receipts([sourceReceipt("slow", [], "timeout")]),
    [
      {
        source: "slow",
        arrivals: [],
        terminalAt: 50,
        terminalStatus: "timed-out",
      },
    ],
  );
  const attempt2Delay = summarizeParallelFirstResultDelay(
    receipts([sourceReceipt("slow", [{ page: 1, newResultCount: 0 }])]),
    [
      {
        source: "slow",
        arrivals: [{ page: 1, at: 12 }],
        terminalAt: 12,
        terminalStatus: "completed",
      },
    ],
  );

  assert.equal(attempt1Delay.firstNonemptySuccess, null);
  assert.equal(attempt1Delay.noHits, true);
  assert.equal(attempt1Delay.finalCompletionAt, 50);
  assert.deepEqual(attempt1Delay.sourcesOutstandingAtFirstSuccess, []);
  assert.deepEqual(attempt1Delay.sourceTerminals, [
    { source: "slow", status: "timed-out", at: 50 },
  ]);

  assert.equal(attempt2Delay.firstNonemptySuccess, null);
  assert.equal(attempt2Delay.noHits, true);
  assert.equal(attempt2Delay.finalCompletionAt, 12);
  assert.equal(attempt2Delay.waitingAfterFirstResultMs, null);
  assert.deepEqual(attempt2Delay.sourcesOutstandingAtFirstSuccess, []);
  assert.deepEqual(attempt2Delay.sourceTerminals, [
    { source: "slow", status: "completed", at: 12 },
  ]);

  assert.deepEqual(
    summarizeParallelRetryFailureRuns([
      report([], [skipped("slow", "timeout")]),
      report([found("slow")]),
    ]),
    [
      {
        source: "slow",
        stretches: [
          {
            firstAttempt: 1,
            lastAttempt: 1,
            endedBySuccess: true,
            reasonRuns: [
              { reason: "timeout", firstAttempt: 1, lastAttempt: 1 },
            ],
          },
        ],
      },
    ],
  );
});

test("empty page before a nonempty page sets first hit time while peer failure reason changes inside one stretch", () => {
  const attempt1Delay = summarizeParallelFirstResultDelay(
    receipts([
      sourceReceipt("primary", [
        { page: 1, newResultCount: 0 },
        { page: 2, newResultCount: 1 },
      ]),
      sourceReceipt("flaky", [], "timeout"),
    ]),
    [
      {
        source: "primary",
        arrivals: [
          { page: 1, at: 4 },
          { page: 2, at: 11 },
        ],
        terminalAt: 11,
        terminalStatus: "completed",
      },
      {
        source: "flaky",
        arrivals: [],
        terminalAt: 30,
        terminalStatus: "timed-out",
      },
    ],
  );

  const attempt2Delay = summarizeParallelFirstResultDelay(
    receipts([
      sourceReceipt("primary", [{ page: 1, newResultCount: 1 }]),
      sourceReceipt("flaky", [], "offline"),
    ]),
    [
      {
        source: "primary",
        arrivals: [{ page: 1, at: 6 }],
        terminalAt: 9,
        terminalStatus: "completed",
      },
      {
        source: "flaky",
        arrivals: [],
        terminalAt: 25,
        terminalStatus: "skipped",
      },
    ],
  );

  assert.deepEqual(attempt1Delay.firstNonemptySuccess, {
    source: "primary",
    page: 2,
    at: 11,
  });
  assert.equal(attempt1Delay.finalCompletionAt, 30);
  assert.equal(attempt1Delay.waitingAfterFirstResultMs, 19);
  assert.deepEqual(attempt1Delay.sourcesOutstandingAtFirstSuccess, ["flaky"]);

  assert.deepEqual(attempt2Delay.firstNonemptySuccess, {
    source: "primary",
    page: 1,
    at: 6,
  });
  assert.equal(attempt2Delay.finalCompletionAt, 25);
  assert.equal(attempt2Delay.waitingAfterFirstResultMs, 19);
  assert.deepEqual(attempt2Delay.sourcesOutstandingAtFirstSuccess, [
    "flaky",
    "primary",
  ]);

  assert.deepEqual(
    summarizeParallelRetryFailureRuns([
      report(
        [found("primary", [{ id: "p-2" }])],
        [skipped("flaky", "timeout")],
      ),
      report(
        [found("primary", [{ id: "p-1" }])],
        [skipped("flaky", "offline")],
      ),
      report([found("flaky")]),
    ]),
    [
      {
        source: "flaky",
        stretches: [
          {
            firstAttempt: 1,
            lastAttempt: 2,
            endedBySuccess: true,
            reasonRuns: [
              { reason: "timeout", firstAttempt: 1, lastAttempt: 1 },
              { reason: "offline", firstAttempt: 2, lastAttempt: 2 },
            ],
          },
        ],
      },
    ],
  );
});

test("an absent retry excludes the omitted source from timing lists and splits its failure stretches", () => {
  const attempt2Delay = summarizeParallelFirstResultDelay(
    receipts([sourceReceipt("peer", [{ page: 1, newResultCount: 1 }])]),
    [
      {
        source: "peer",
        arrivals: [{ page: 1, at: 6 }],
        terminalAt: 6,
        terminalStatus: "completed",
      },
    ],
  );

  assert.deepEqual(attempt2Delay, {
    firstNonemptySuccess: { source: "peer", page: 1, at: 6 },
    finalCompletionAt: 6,
    waitingAfterFirstResultMs: 0,
    interveningUsablePageCount: 0,
    sourcesOutstandingAtFirstSuccess: [],
    sourceTerminals: [{ source: "peer", status: "completed", at: 6 }],
    missingTimingSources: [],
    noHits: false,
  });

  assert.deepEqual(
    summarizeParallelRetryFailureRuns([
      report([found("peer")], [skipped("absent", "timeout")]),
      report([found("peer", [{ id: "hit" }])]),
      report([found("peer")], [skipped("absent", "offline")]),
      report([found("peer")], [skipped("absent", "offline")]),
    ]),
    [
      {
        source: "absent",
        stretches: [
          {
            firstAttempt: 1,
            lastAttempt: 1,
            endedBySuccess: false,
            reasonRuns: [
              { reason: "timeout", firstAttempt: 1, lastAttempt: 1 },
            ],
          },
          {
            firstAttempt: 3,
            lastAttempt: 4,
            endedBySuccess: false,
            reasonRuns: [
              { reason: "offline", firstAttempt: 3, lastAttempt: 4 },
            ],
          },
        ],
      },
    ],
  );
});
