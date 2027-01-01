import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  requestJson,
  UnexpectedRequestError,
} from "../packages/connectors/src/connector-contract.ts";
import { diagnoseConnectorReplayDrops } from "../packages/connectors/src/connector-replay-drop-diagnostics.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";

const SEARCH_URL = "https://catalog.example.test/search";
const FIXED_NOW = () => Date.UTC(2026, 11, 30);

function makeListing(name, id) {
  return {
    source: "synthetic-catalog",
    name,
    listingUrl: `https://items.example.test/${id}`,
    scores: [{ label: "fit", value: 1 }],
  };
}

function makePageUrl(page, options = {}) {
  const url = new URL(SEARCH_URL);
  url.searchParams.set("q", "realignment");
  url.searchParams.set("limit", String(options.limit ?? 10));
  if (page !== 1) url.searchParams.set("page", String(page));
  if (options.owner) url.searchParams.set("owner", options.owner);
  return url.href;
}

function makeExchange(page, candidates, options = {}) {
  return {
    request: {
      method: "GET",
      url: makePageUrl(page, options),
      auth: "none",
    },
    response: {
      status: options.status ?? 200,
      headers: { "content-type": "application/json" },
      body: options.body ?? { candidates },
    },
  };
}

function buildRealignmentFixture() {
  // Page 1 and page 2 share identical totals (2 accepted, 1 dropped)
  // but reject different row positions: row 2 on page 1, row 1 on page 2.
  const page1 = [
    makeListing("Alpha", "p1-1"),
    { ...makeListing("Bad-P1", "p1-2"), scores: undefined },
    makeListing("Gamma", "p1-3"),
  ];
  const page2 = [
    {
      ...makeListing("Bad-P2", "p2-1"),
      listingUrl: "http://items.example.test/p2-1",
    },
    makeListing("Beta", "p2-2"),
    makeListing("Delta", "p2-3"),
  ];
  const page3 = [];
  const page4 = [
    { name: "missing-required-fields" },
    { ...makeListing("Bad-P4", "p4-2"), scores: undefined },
  ];

  return {
    exchanges: [
      makeExchange(1, page1),
      makeExchange(2, page2),
      makeExchange(3, page3),
      makeExchange(4, page4),
    ],
  };
}

function collectConnectorResult(pages) {
  const results = [];
  let dropped = 0;
  for (const page of pages) {
    for (const candidate of page.candidates) {
      const checked = checkListing(candidate);
      if (checked === null) dropped += 1;
      else results.push(checked);
    }
  }
  return { ok: true, results, dropped, more: false };
}

test("matching accepted and dropped totals do not conceal a repeated wrong-page request", async () => {
  const fixture = buildRealignmentFixture();
  const page1Body = fixture.exchanges[0].response.body;
  const page2Body = fixture.exchanges[1].response.body;
  const expectedTotals = { accepted: 4, dropped: 2 };
  const connectorResult = collectConnectorResult([page1Body, page2Body]);

  // Both [page1, page1] and [page1, page2] match the same accepted/dropped totals.
  const repeatedReport = diagnoseConnectorReplayDrops(
    [page1Body, page1Body],
    connectorResult,
  );
  const expectedReport = diagnoseConnectorReplayDrops(
    [page1Body, page2Body],
    connectorResult,
  );

  assert.equal(repeatedReport.comparable, true);
  assert.deepEqual(repeatedReport.differences, []);
  assert.deepEqual(repeatedReport.replay, expectedTotals);
  assert.deepEqual(repeatedReport.connector, expectedTotals);
  assert.deepEqual(expectedReport.differences, []);
  assert.deepEqual(expectedReport.replay, expectedTotals);
  assert.deepEqual(expectedReport.connector, expectedTotals);

  // Per-page row positions still expose the substituted page.
  assert.deepEqual(repeatedReport.pages[1].acceptedRows, [1, 3]);
  assert.deepEqual(repeatedReport.pages[1].droppedRows, [2]);
  assert.deepEqual(expectedReport.pages[1].acceptedRows, [2, 3]);
  assert.deepEqual(expectedReport.pages[1].droppedRows, [1]);

  // Repeat page 1, omit page 2, then resume on expected pages 3 and 4.
  const misaligned = createConnectorReplayRequestLedger(fixture);
  const outcomes = [];

  for (const requestedPage of [1, 1, 3, 4]) {
    try {
      const response = await requestJson(
        misaligned.fetch,
        makePageUrl(requestedPage),
        { now: FIXED_NOW },
      );
      outcomes.push({ page: requestedPage, response });
    } catch (error) {
      assert.ok(error instanceof UnexpectedRequestError);
      outcomes.push({ page: requestedPage, rejected: true });
    }
  }

  assert.equal(outcomes[0].response?.ok, true);
  assert.equal(outcomes[1].rejected, true);
  assert.equal(outcomes[2].response?.ok, true);
  assert.equal(outcomes[3].response?.ok, true);

  // The ledger reports the first differing request dimension at position 2.
  assert.deepEqual(misaligned.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["page"],
    },
  });
});

test("first differing request dimension is reported independently of candidate counts", async () => {
  const sparseFixture = {
    exchanges: [
      makeExchange(1, [makeListing("Only", "s1")]),
      makeExchange(2, []),
      makeExchange(3, [makeListing("Tail", "s3")]),
    ],
  };

  // Wrong page at position 2 with a completely different candidate count on page 2.
  // The URL-indexed replay fetch still serves page 3; the ledger detects the skipped page.
  const pageLedger = createConnectorReplayRequestLedger(sparseFixture);
  const first = await requestJson(pageLedger.fetch, makePageUrl(1), {
    now: FIXED_NOW,
  });
  assert.equal(first.ok, true);
  const skippedToPage3 = await requestJson(pageLedger.fetch, makePageUrl(3), {
    now: FIXED_NOW,
  });
  assert.equal(skippedToPage3.ok, true);
  assert.equal(skippedToPage3.body.candidates[0].name, "Tail");
  assert.deepEqual(pageLedger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["page"],
    },
  });

  // Multiple request dimensions changed at the first mismatched position.
  const multiLedger = createConnectorReplayRequestLedger(sparseFixture);
  await requestJson(multiLedger.fetch, makePageUrl(1), { now: FIXED_NOW });
  await assert.rejects(
    requestJson(multiLedger.fetch, makePageUrl(3, { limit: 20 }), {
      now: FIXED_NOW,
    }),
    UnexpectedRequestError,
  );
  assert.deepEqual(multiLedger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["limit", "page"],
    },
  });
});

test("corrected replay sequence matches exact accepted and dropped positions per page", async () => {
  const fixture = buildRealignmentFixture();
  const ledger = createConnectorReplayRequestLedger(fixture);
  const observedPages = [];

  for (const page of [1, 2, 3, 4]) {
    const response = await requestJson(ledger.fetch, makePageUrl(page), {
      now: FIXED_NOW,
    });
    assert.equal(response.ok, true);
    observedPages.push(response.body);
  }

  assert.deepEqual(ledger.compare(), { equal: true });

  const connectorResult = collectConnectorResult(observedPages);
  const report = diagnoseConnectorReplayDrops(observedPages, connectorResult);

  assert.deepEqual(report, {
    comparable: true,
    pages: [
      {
        page: 1,
        outcome: "listings",
        candidateCount: 3,
        acceptedRows: [1, 3],
        droppedRows: [2],
      },
      {
        page: 2,
        outcome: "listings",
        candidateCount: 3,
        acceptedRows: [2, 3],
        droppedRows: [1],
      },
      {
        page: 3,
        outcome: "empty",
        candidateCount: 0,
        acceptedRows: [],
        droppedRows: [],
      },
      {
        page: 4,
        outcome: "all-dropped",
        candidateCount: 2,
        acceptedRows: [],
        droppedRows: [1, 2],
      },
    ],
    replay: { accepted: 4, dropped: 4 },
    connector: { accepted: 4, dropped: 4 },
    differences: [],
  });
  assert.equal(JSON.stringify(report).includes("items.example.test"), false);
});

test("empty and all-dropped pages remain distinct from a transport failure", async () => {
  const fixture = {
    exchanges: [
      makeExchange(1, []),
      makeExchange(2, [{ name: "dropped-only" }, null]),
      makeExchange(3, [], {
        status: 503,
        body: { error: "synthetic-unavailable" },
      }),
    ],
  };
  const ledger = createConnectorReplayRequestLedger(fixture);

  const emptyPage = await requestJson(ledger.fetch, makePageUrl(1), {
    now: FIXED_NOW,
  });
  const allDroppedPage = await requestJson(ledger.fetch, makePageUrl(2), {
    now: FIXED_NOW,
  });
  const failedPage = await requestJson(ledger.fetch, makePageUrl(3), {
    now: FIXED_NOW,
  });

  assert.equal(emptyPage.ok, true);
  assert.equal(allDroppedPage.ok, true);
  assert.equal(failedPage.ok, false);
  assert.equal(failedPage.kind, "offline");
  assert.deepEqual(ledger.compare(), { equal: true });

  const healthyPages = [emptyPage.body, allDroppedPage.body];
  const healthyReport = diagnoseConnectorReplayDrops(
    healthyPages,
    collectConnectorResult(healthyPages),
  );
  assert.deepEqual(
    healthyReport.pages.map(
      ({ page, outcome, candidateCount, acceptedRows, droppedRows }) => ({
        page,
        outcome,
        candidateCount,
        acceptedRows,
        droppedRows,
      }),
    ),
    [
      {
        page: 1,
        outcome: "empty",
        candidateCount: 0,
        acceptedRows: [],
        droppedRows: [],
      },
      {
        page: 2,
        outcome: "all-dropped",
        candidateCount: 2,
        acceptedRows: [],
        droppedRows: [1, 2],
      },
    ],
  );

  const failureReport = diagnoseConnectorReplayDrops(healthyPages, failedPage);
  assert.equal(failureReport.comparable, false);
  assert.equal(failureReport.connector, null);
  assert.deepEqual(failureReport.differences, []);
  assert.deepEqual(
    failureReport.pages.map(({ page, outcome }) => ({ page, outcome })),
    [
      { page: 1, outcome: "failure" },
      { page: 2, outcome: "failure" },
    ],
  );
  assert.equal(
    JSON.stringify(failureReport).includes("synthetic-unavailable"),
    false,
  );
});
