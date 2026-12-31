import assert from "node:assert/strict";
import test from "node:test";
import { summarizeParallelFirstResultDelay } from "../packages/core/src/parallel-first-result-delay.ts";

function receipts(sources) {
  return { sources };
}

function source(name, steps, skipReason) {
  return {
    source: name,
    firstSuccessfulPage: steps[0]?.page ?? null,
    lastSuccessfulPage: steps.at(-1)?.page ?? null,
    steps,
    ...(skipReason ? { skipReason } : {}),
  };
}

test("ties resolve deterministically and count later usable pages while peers finish", () => {
  const result = summarizeParallelFirstResultDelay(
    receipts([
      source("beta", [{ page: 1, newResultCount: 2 }]),
      source("alpha", [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 1 },
      ]),
    ]),
    [
      {
        source: "beta",
        arrivals: [{ page: 1, at: 10 }],
        terminalAt: 35,
        terminalStatus: "completed",
      },
      {
        source: "alpha",
        arrivals: [
          { page: 1, at: 10 },
          { page: 2, at: 22 },
        ],
        terminalAt: 30,
        terminalStatus: "completed",
      },
    ],
  );
  assert.deepEqual(result, {
    firstNonemptySuccess: { source: "alpha", page: 1, at: 10 },
    finalCompletionAt: 35,
    waitingAfterFirstResultMs: 25,
    interveningUsablePageCount: 1,
    sourcesOutstandingAtFirstSuccess: ["alpha", "beta"],
    sourceTerminals: [
      { source: "beta", status: "completed", at: 35 },
      { source: "alpha", status: "completed", at: 30 },
    ],
    missingTimingSources: [],
    noHits: false,
  });
});

test("an empty successful page is not a result; a later page is", () => {
  const result = summarizeParallelFirstResultDelay(
    receipts([
      source("empty-first", [
        { page: 1, newResultCount: 0 },
        { page: 2, newResultCount: 1 },
      ]),
    ]),
    [
      {
        source: "empty-first",
        arrivals: [
          { page: 1, at: 2 },
          { page: 2, at: 8 },
        ],
        terminalAt: 8,
        terminalStatus: "completed",
      },
    ],
  );
  assert.equal(result.firstNonemptySuccess?.page, 2);
  assert.equal(result.waitingAfterFirstResultMs, 0);
  assert.equal(result.noHits, false);
});

test("timeout remains outstanding at first success and completion includes its terminal time", () => {
  const result = summarizeParallelFirstResultDelay(
    receipts([
      source("fast", [{ page: 1, newResultCount: 1 }]),
      source("slow", [{ page: 1, newResultCount: 0 }], "timeout"),
    ]),
    [
      {
        source: "fast",
        arrivals: [{ page: 1, at: 4 }],
        terminalAt: 9,
        terminalStatus: "completed",
      },
      {
        source: "slow",
        arrivals: [{ page: 1, at: 7 }],
        terminalAt: 40,
        terminalStatus: "timed-out",
      },
    ],
  );
  assert.deepEqual(result.sourcesOutstandingAtFirstSuccess, ["fast", "slow"]);
  assert.equal(result.finalCompletionAt, 40);
  assert.equal(result.waitingAfterFirstResultMs, 36);
  assert.equal(result.interveningUsablePageCount, 0);
});

test("run without hits and missing timing evidence are explicit", () => {
  const result = summarizeParallelFirstResultDelay(
    receipts([
      source("empty", [{ page: 1, newResultCount: 0 }]),
      source("skipped", [], "offline"),
    ]),
    [
      {
        source: "empty",
        arrivals: [{ page: 1, at: 3 }],
        terminalAt: 5,
        terminalStatus: "completed",
      },
    ],
  );
  assert.equal(result.firstNonemptySuccess, null);
  assert.equal(result.finalCompletionAt, null);
  assert.equal(result.waitingAfterFirstResultMs, null);
  assert.equal(result.noHits, true);
  assert.deepEqual(result.missingTimingSources, ["skipped"]);
});

test("a run with no sources has no completion time and no hits", () => {
  const result = summarizeParallelFirstResultDelay(receipts([]), []);

  assert.equal(result.firstNonemptySuccess, null);
  assert.equal(result.finalCompletionAt, null);
  assert.equal(result.waitingAfterFirstResultMs, null);
  assert.equal(result.noHits, true);
  assert.deepEqual(result.sourceTerminals, []);
  assert.deepEqual(result.missingTimingSources, []);
});

test("untimed hits prevent a first result claim but still count as hits", () => {
  const untimedOnly = summarizeParallelFirstResultDelay(
    receipts([
      source("a", [{ page: 1, newResultCount: 2 }]),
      source("b", [{ page: 1, newResultCount: 0 }]),
    ]),
    [
      {
        source: "b",
        arrivals: [{ page: 1, at: 3 }],
        terminalAt: 5,
        terminalStatus: "completed",
      },
    ],
  );
  assert.equal(untimedOnly.firstNonemptySuccess, null);
  assert.equal(untimedOnly.waitingAfterFirstResultMs, null);
  assert.equal(untimedOnly.interveningUsablePageCount, 0);
  assert.equal(untimedOnly.noHits, false);
  assert.deepEqual(untimedOnly.missingTimingSources, ["a"]);

  const earlierCouldBeUntimed = summarizeParallelFirstResultDelay(
    receipts([
      source("a", [{ page: 1, newResultCount: 2 }]),
      source("b", [{ page: 1, newResultCount: 1 }]),
    ]),
    [
      {
        source: "b",
        arrivals: [{ page: 1, at: 20 }],
        terminalAt: 25,
        terminalStatus: "completed",
      },
    ],
  );
  assert.equal(earlierCouldBeUntimed.firstNonemptySuccess, null);
  assert.equal(earlierCouldBeUntimed.waitingAfterFirstResultMs, null);
  assert.equal(earlierCouldBeUntimed.interveningUsablePageCount, 0);
  assert.equal(earlierCouldBeUntimed.noHits, false);
});

test("non-skipped source without terminal timing is listed as missing", () => {
  const result = summarizeParallelFirstResultDelay(
    receipts([source("a", [{ page: 1, newResultCount: 1 }])]),
    [{ source: "a", arrivals: [{ page: 1, at: 5 }] }],
  );
  assert.equal(result.finalCompletionAt, null);
  assert.equal(result.waitingAfterFirstResultMs, null);
  assert.deepEqual(result.sourceTerminals, [
    { source: "a", status: "unknown", at: null },
  ]);
  assert.deepEqual(result.missingTimingSources, ["a"]);
});
