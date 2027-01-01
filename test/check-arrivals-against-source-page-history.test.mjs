import assert from "node:assert/strict";
import test from "node:test";
import { summarizeParallelFirstResultDelay } from "../packages/core/src/parallel-first-result-delay.ts";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";

function makeSnapshot(round, progress, skipped = [], hasMore = false) {
  return {
    round,
    progress,
    skipped,
    hasMore,
  };
}

test("rejects page two arriving before page one regardless of caller arrival order", () => {
  const receipts = buildSearchSourcePageReceipts([
    makeSnapshot(
      1,
      [
        { source: "alpha", page: 1, results: [], more: true },
        { source: "beta", page: 1, results: ["b1"], more: false },
      ],
      [],
      true,
    ),
    makeSnapshot(2, [
      { source: "alpha", page: 2, results: ["a2"], more: false },
      { source: "beta", page: 1, results: ["b1"], more: false },
    ]),
  ]);

  const reversedArrivals = [
    {
      source: "alpha",
      arrivals: [
        { page: 1, at: 12 },
        { page: 2, at: 5 },
      ],
      terminalAt: 15,
      terminalStatus: "completed",
    },
    {
      source: "beta",
      arrivals: [{ page: 1, at: 10 }],
      terminalAt: 10,
      terminalStatus: "completed",
    },
  ];

  assert.throws(
    () => summarizeParallelFirstResultDelay(receipts, reversedArrivals),
    RangeError,
  );

  // Supplying page 2 before page 1 in the input array must also be rejected.
  const outOfOrderRows = [
    {
      ...reversedArrivals[0],
      arrivals: [...reversedArrivals[0].arrivals].reverse(),
    },
    reversedArrivals[1],
  ];

  assert.throws(
    () => summarizeParallelFirstResultDelay(receipts, outOfOrderRows),
    RangeError,
  );
});

test("rejects reversed progress even when receipt steps are supplied out of page order", () => {
  const unsortedStepReceipts = {
    sources: [
      {
        source: "alpha",
        firstSuccessfulPage: 1,
        lastSuccessfulPage: 3,
        steps: [
          { page: 3, newResultCount: 1 },
          { page: 1, newResultCount: 0 },
          { page: 2, newResultCount: 0 },
        ],
      },
    ],
  };

  assert.throws(
    () =>
      summarizeParallelFirstResultDelay(unsortedStepReceipts, [
        {
          source: "alpha",
          arrivals: [
            { page: 3, at: 8 },
            { page: 2, at: 9 },
            { page: 1, at: 4 },
          ],
          terminalAt: 12,
          terminalStatus: "completed",
        },
      ]),
    RangeError,
  );
});

test("accepts empty first page, later hit, equal times, peer timeout, and out-of-order rows", () => {
  const receipts = buildSearchSourcePageReceipts([
    makeSnapshot(
      1,
      [
        { source: "alpha", page: 1, results: [], more: true },
        { source: "beta", page: 1, results: ["b1"], more: false },
        { source: "gamma", page: 1, results: [], more: true },
      ],
      [],
      true,
    ),
    makeSnapshot(
      2,
      [
        { source: "alpha", page: 2, results: ["a2"], more: true },
        { source: "beta", page: 1, results: ["b1"], more: false },
      ],
      [
        {
          source: "gamma",
          reason: "timeout",
          message: "gamma timed out on page 2",
        },
      ],
      true,
    ),
    makeSnapshot(
      3,
      [
        { source: "alpha", page: 3, results: ["a2", "a3"], more: false },
        { source: "beta", page: 1, results: ["b1"], more: false },
      ],
      [
        {
          source: "gamma",
          reason: "timeout",
          message: "gamma timed out on page 2",
        },
      ],
    ),
  ]);

  const summary = summarizeParallelFirstResultDelay(receipts, [
    {
      source: "alpha",
      // Out-of-order arrival rows with equal timestamps on pages 1 and 2.
      arrivals: [
        { page: 3, at: 18 },
        { page: 1, at: 10 },
        { page: 2, at: 10 },
      ],
      terminalAt: 20,
      terminalStatus: "completed",
    },
    {
      source: "beta",
      // Ties with alpha page 2 at t = 10; "alpha" wins by UTF-16 code-unit order.
      arrivals: [{ page: 1, at: 10 }],
      terminalAt: 12,
      terminalStatus: "completed",
    },
    {
      source: "gamma",
      // Different source may finish its earlier page before alpha's later pages.
      arrivals: [{ page: 1, at: 3 }],
      terminalAt: 40,
      terminalStatus: "timed-out",
    },
  ]);

  assert.deepEqual(summary.firstNonemptySuccess, {
    source: "alpha",
    page: 2,
    at: 10,
  });
  assert.deepEqual(summary.sourcesOutstandingAtFirstSuccess, [
    "alpha",
    "beta",
    "gamma",
  ]);
  assert.equal(summary.finalCompletionAt, 40);
  assert.equal(summary.waitingAfterFirstResultMs, 30);
  assert.equal(summary.interveningUsablePageCount, 1);
  assert.deepEqual(summary.missingTimingSources, []);
  assert.equal(summary.noHits, false);
  assert.deepEqual(summary.sourceTerminals, [
    { source: "alpha", status: "completed", at: 20 },
    { source: "beta", status: "completed", at: 12 },
    { source: "gamma", status: "timed-out", at: 40 },
  ]);
  assert.equal(
    receipts.sources.find((entry) => entry.source === "gamma")?.skipReason,
    "timeout",
  );
});

test("distinguishes missing intermediate empty timestamp from missing hit and still rejects reversed outer pages", () => {
  const emptyMiddleReceipts = buildSearchSourcePageReceipts([
    makeSnapshot(
      1,
      [{ source: "alpha", page: 1, results: [], more: true }],
      [],
      true,
    ),
    makeSnapshot(
      2,
      [{ source: "alpha", page: 2, results: [], more: true }],
      [],
      true,
    ),
    makeSnapshot(3, [
      { source: "alpha", page: 3, results: ["a3"], more: false },
    ]),
  ]);

  // Missing timestamp on known empty page 2 records missing timing without suppressing page 3's hit.
  const validWithMissingEmpty = summarizeParallelFirstResultDelay(
    emptyMiddleReceipts,
    [
      {
        source: "alpha",
        arrivals: [
          { page: 1, at: 4 },
          { page: 3, at: 15 },
        ],
        terminalAt: 20,
        terminalStatus: "completed",
      },
    ],
  );
  assert.deepEqual(validWithMissingEmpty.firstNonemptySuccess, {
    source: "alpha",
    page: 3,
    at: 15,
  });
  assert.deepEqual(validWithMissingEmpty.missingTimingSources, ["alpha"]);
  assert.equal(validWithMissingEmpty.waitingAfterFirstResultMs, 5);
  assert.equal(validWithMissingEmpty.noHits, false);

  // Even with page 2 missing, page 3 arriving before page 1 must be rejected.
  assert.throws(
    () =>
      summarizeParallelFirstResultDelay(emptyMiddleReceipts, [
        {
          source: "alpha",
          arrivals: [
            { page: 3, at: 2 },
            { page: 1, at: 8 },
          ],
          terminalAt: 10,
          terminalStatus: "completed",
        },
      ]),
    RangeError,
  );

  // Missing timestamp on a nonempty intermediate page suppresses firstNonemptySuccess.
  const hitMiddleReceipts = buildSearchSourcePageReceipts([
    makeSnapshot(
      1,
      [{ source: "alpha", page: 1, results: [], more: true }],
      [],
      true,
    ),
    makeSnapshot(
      2,
      [{ source: "alpha", page: 2, results: ["a2"], more: true }],
      [],
      true,
    ),
    makeSnapshot(3, [
      { source: "alpha", page: 3, results: ["a2", "a3"], more: false },
    ]),
  ]);

  const missingHit = summarizeParallelFirstResultDelay(hitMiddleReceipts, [
    {
      source: "alpha",
      arrivals: [
        { page: 1, at: 4 },
        { page: 3, at: 15 },
      ],
      terminalAt: 20,
      terminalStatus: "completed",
    },
  ]);
  assert.equal(missingHit.firstNonemptySuccess, null);
  assert.equal(missingHit.waitingAfterFirstResultMs, null);
  assert.deepEqual(missingHit.missingTimingSources, ["alpha"]);
  assert.equal(missingHit.noHits, false);
});

test("preserves incomplete terminal timing and skip information across peers", () => {
  const receipts = buildSearchSourcePageReceipts([
    makeSnapshot(
      1,
      [
        { source: "alpha", page: 1, results: [], more: true },
        { source: "offline-peer", page: 1, results: [], more: false },
      ],
      [
        {
          source: "skipped-peer",
          reason: "offline",
          message: "source unavailable",
        },
      ],
      true,
    ),
    makeSnapshot(
      2,
      [
        { source: "alpha", page: 2, results: ["a2"], more: false },
        { source: "offline-peer", page: 1, results: [], more: false },
      ],
      [
        {
          source: "skipped-peer",
          reason: "offline",
          message: "source unavailable",
        },
      ],
    ),
  ]);

  const summary = summarizeParallelFirstResultDelay(receipts, [
    {
      source: "alpha",
      arrivals: [
        { page: 2, at: 14 },
        { page: 1, at: 6 },
      ],
    },
    {
      source: "offline-peer",
      arrivals: [{ page: 1, at: 5 }],
      terminalAt: 7,
      terminalStatus: "completed",
    },
  ]);

  assert.deepEqual(summary.firstNonemptySuccess, {
    source: "alpha",
    page: 2,
    at: 14,
  });
  assert.equal(summary.finalCompletionAt, null);
  assert.equal(summary.waitingAfterFirstResultMs, null);
  assert.deepEqual(summary.sourcesOutstandingAtFirstSuccess, [
    "alpha",
    "skipped-peer",
  ]);
  assert.deepEqual(summary.missingTimingSources, ["alpha", "skipped-peer"]);
  assert.deepEqual(summary.sourceTerminals, [
    { source: "alpha", status: "unknown", at: null },
    { source: "offline-peer", status: "completed", at: 7 },
    { source: "skipped-peer", status: "unknown", at: null },
  ]);
  assert.equal(
    receipts.sources.find((entry) => entry.source === "skipped-peer")
      ?.skipReason,
    "offline",
  );
});
