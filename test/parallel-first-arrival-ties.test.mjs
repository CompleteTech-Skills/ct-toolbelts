import assert from "node:assert/strict";
import test from "node:test";
import { summarizeParallelFirstResultDelay } from "../packages/core/src/parallel-first-result-delay.ts";

function makeReceipts(sources) {
  return { sources };
}

function makeSource(name, steps, skipReason) {
  return {
    source: name,
    firstSuccessfulPage: steps[0]?.page ?? null,
    lastSuccessfulPage: steps.at(-1)?.page ?? null,
    steps,
    ...(skipReason ? { skipReason } : {}),
  };
}

test("tied arrivals resolve by exact UTF-16 code-unit source order regardless of input order", () => {
  const receiptList = [
    makeSource("alpha", [
      { page: 1, newResultCount: 0 },
      { page: 2, newResultCount: 1 },
    ]),
    makeSource("Bravo", [
      { page: 2, newResultCount: 2 },
      { page: 1, newResultCount: 1 },
      { page: 3, newResultCount: 1 },
    ]),
    makeSource("a-extra", [{ page: 1, newResultCount: 3 }]),
    makeSource("slow", [{ page: 1, newResultCount: 0 }], "timeout"),
  ];
  const timingList = [
    {
      source: "alpha",
      arrivals: [
        { page: 1, at: 2 },
        { page: 2, at: 10 },
      ],
      terminalAt: 15,
      terminalStatus: "completed",
    },
    {
      source: "Bravo",
      arrivals: [
        { page: 2, at: 10 },
        { page: 1, at: 10 },
        { page: 3, at: 25 },
      ],
      terminalAt: 30,
      terminalStatus: "completed",
    },
    {
      source: "a-extra",
      arrivals: [{ page: 1, at: 18 }],
      terminalAt: 20,
      terminalStatus: "completed",
    },
    {
      source: "slow",
      arrivals: [{ page: 1, at: 5 }],
      terminalAt: 50,
      terminalStatus: "timed-out",
    },
  ];

  const forward = summarizeParallelFirstResultDelay(
    makeReceipts(receiptList),
    timingList,
  );
  const reversed = summarizeParallelFirstResultDelay(
    makeReceipts([...receiptList].reverse()),
    [...timingList].reverse(),
  );

  // Code-unit order places "Bravo" (0x42) before "alpha" (0x61), then page 1 before page 2.
  assert.deepEqual(forward.firstNonemptySuccess, {
    source: "Bravo",
    page: 1,
    at: 10,
  });
  assert.deepEqual(reversed.firstNonemptySuccess, forward.firstNonemptySuccess);
  assert.equal(forward.finalCompletionAt, 50);
  assert.equal(reversed.finalCompletionAt, 50);
  assert.equal(forward.waitingAfterFirstResultMs, 40);
  assert.equal(reversed.waitingAfterFirstResultMs, 40);
  // Later usable pages: "a-extra" page 1 (at 18) and "Bravo" page 3 (at 25).
  assert.equal(forward.interveningUsablePageCount, 2);
  assert.equal(reversed.interveningUsablePageCount, 2);
  assert.deepEqual(forward.sourcesOutstandingAtFirstSuccess, [
    "Bravo",
    "a-extra",
    "alpha",
    "slow",
  ]);
  assert.deepEqual(
    reversed.sourcesOutstandingAtFirstSuccess,
    forward.sourcesOutstandingAtFirstSuccess,
  );
  assert.deepEqual(forward.missingTimingSources, []);
  assert.deepEqual(reversed.missingTimingSources, []);
  assert.equal(forward.noHits, false);
  assert.equal(reversed.noHits, false);
  assert.equal(
    receiptList.find((entry) => entry.source === "slow")?.skipReason,
    "timeout",
  );
  assert.deepEqual(
    forward.sourceTerminals.find((entry) => entry.source === "slow"),
    { source: "slow", status: "timed-out", at: 50 },
  );
  assert.deepEqual(
    reversed.sourceTerminals.find((entry) => entry.source === "slow"),
    { source: "slow", status: "timed-out", at: 50 },
  );
});

test("single-pass earliest selection avoids calling localeCompare or sorting usable successes", () => {
  const originalLocaleCompare = String.prototype.localeCompare;
  const originalSort = Array.prototype.sort;
  let sortCallCount = 0;
  let maxSortedLength = 0;

  String.prototype.localeCompare = function () {
    throw new Error("localeCompare must not be used for source tie ordering");
  };
  Array.prototype.sort = function (...args) {
    sortCallCount += 1;
    maxSortedLength = Math.max(maxSortedLength, this.length);
    return originalSort.apply(this, args);
  };

  try {
    const result = summarizeParallelFirstResultDelay(
      makeReceipts([
        makeSource("zeta", [{ page: 1, newResultCount: 1 }]),
        makeSource("alpha", [{ page: 1, newResultCount: 1 }]),
        makeSource("Beta", [{ page: 1, newResultCount: 1 }]),
        makeSource("gamma", [
          { page: 1, newResultCount: 1 },
          { page: 2, newResultCount: 1 },
          { page: 3, newResultCount: 1 },
        ]),
      ]),
      [
        {
          source: "zeta",
          arrivals: [{ page: 1, at: 12 }],
          terminalAt: 12,
          terminalStatus: "completed",
        },
        {
          source: "alpha",
          arrivals: [{ page: 1, at: 12 }],
          terminalAt: 12,
          terminalStatus: "completed",
        },
        {
          source: "Beta",
          arrivals: [{ page: 1, at: 12 }],
          terminalAt: 12,
          terminalStatus: "completed",
        },
        {
          source: "gamma",
          arrivals: [
            { page: 1, at: 20 },
            { page: 2, at: 21 },
            { page: 3, at: 22 },
          ],
          terminalAt: 25,
          terminalStatus: "completed",
        },
      ],
    );

    assert.deepEqual(result.firstNonemptySuccess, {
      source: "Beta",
      page: 1,
      at: 12,
    });
    assert.equal(result.interveningUsablePageCount, 3);
    // Only the outstanding (1 item: gamma) and missing (0 items) lists are sorted.
    assert.equal(sortCallCount, 2);
    assert.equal(maxSortedLength, 1);
  } finally {
    String.prototype.localeCompare = originalLocaleCompare;
    Array.prototype.sort = originalSort;
  }
});

test("untimed success suppresses first result while preserving missing evidence and skip reasons", () => {
  const receiptList = [
    makeSource("alpha", [{ page: 1, newResultCount: 0 }]),
    makeSource("Untimed", [{ page: 1, newResultCount: 2 }]),
    makeSource("beta", [{ page: 1, newResultCount: 1 }]),
    makeSource("offline", [], "offline"),
    makeSource("slow", [{ page: 1, newResultCount: 0 }], "timeout"),
  ];
  const timingList = [
    {
      source: "alpha",
      arrivals: [{ page: 1, at: 1 }],
      terminalAt: 4,
      terminalStatus: "completed",
    },
    {
      source: "beta",
      arrivals: [{ page: 1, at: 6 }],
      terminalAt: 10,
      terminalStatus: "completed",
    },
    {
      source: "slow",
      arrivals: [{ page: 1, at: 3 }],
      terminalAt: 30,
      terminalStatus: "timed-out",
    },
  ];

  const forward = summarizeParallelFirstResultDelay(
    makeReceipts(receiptList),
    timingList,
  );
  const reversed = summarizeParallelFirstResultDelay(
    makeReceipts([...receiptList].reverse()),
    [...timingList].reverse(),
  );

  assert.equal(forward.firstNonemptySuccess, null);
  assert.equal(forward.finalCompletionAt, null);
  assert.equal(forward.waitingAfterFirstResultMs, null);
  assert.equal(forward.interveningUsablePageCount, 0);
  assert.deepEqual(forward.sourcesOutstandingAtFirstSuccess, []);
  assert.deepEqual(forward.missingTimingSources, ["Untimed", "offline"]);
  assert.equal(forward.noHits, false);
  assert.equal(reversed.firstNonemptySuccess, null);
  assert.deepEqual(reversed.missingTimingSources, forward.missingTimingSources);
  assert.equal(reversed.noHits, false);
  assert.equal(
    receiptList.find((entry) => entry.source === "offline")?.skipReason,
    "offline",
  );
  assert.equal(
    receiptList.find((entry) => entry.source === "slow")?.skipReason,
    "timeout",
  );
  assert.deepEqual(
    forward.sourceTerminals.find((entry) => entry.source === "Untimed"),
    { source: "Untimed", status: "unknown", at: null },
  );
  assert.deepEqual(
    forward.sourceTerminals.find((entry) => entry.source === "offline"),
    { source: "offline", status: "unknown", at: null },
  );
  assert.deepEqual(
    forward.sourceTerminals.find((entry) => entry.source === "slow"),
    { source: "slow", status: "timed-out", at: 30 },
  );
});
