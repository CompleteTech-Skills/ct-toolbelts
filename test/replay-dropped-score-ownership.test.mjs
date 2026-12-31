import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { diagnoseConnectorReplayDrops } from "../packages/connectors/src/connector-replay-drop-diagnostics.ts";
import {
  compareReplayPagesFieldPresence,
  roundTripViaJson,
} from "../packages/connectors/src/connector-replay-field-presence.ts";
import {
  checkReplayScoreContract,
  formatReplayScoreReport,
} from "../packages/connectors/src/connector-replay-score-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const SEARCH_BASE = "https://catalog.example.test/search";
const FIXED_NOW = () => Date.UTC(2026, 11, 30);

function pageUrl(page) {
  return `${SEARCH_BASE}?q=ownership&page=${page}`;
}

function makeListing(source, name, id, scores, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example.test/${id}`,
    scores,
    ...overrides,
  };
}

function buildFixture() {
  const page1Candidates = [
    makeListing("origin-a", "Shared", "shared-1", []),
    {
      source: "origin-b",
      name: "Shared",
      listingUrl: "https://origin-b.example.test/shared-dropped",
      // Missing scores array forces checkListing to drop this row.
      scores: undefined,
      leakedBonusScore: { label: "dropped-bonus", value: 9, max: 10 },
    },
    makeListing("origin-b", "Shared", "shared-2", [
      { label: "quality", value: 0, max: 0 },
      { label: "rank", value: 4, max: 10 },
    ]),
    makeListing("origin-c", "Tail", "tail-1", [{ label: "rating", value: 0 }]),
  ];

  const page2Candidates = [];

  const page3Candidates = [
    makeListing("origin-a", "Survivor", "survivor-1", [
      { label: "fit", value: 7, max: 10 },
    ]),
    {
      source: "origin-c",
      name: "Final",
      // Non-HTTPS URL forces checkListing to drop this final listing.
      listingUrl: "http://origin-c.example.test/final-dropped",
      scores: [{ label: "fit", value: 2, max: 10 }],
    },
  ];

  return {
    exchanges: [
      {
        request: { method: "GET", url: pageUrl(1), auth: "none" },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: { candidates: page1Candidates, more: true },
        },
      },
      {
        request: { method: "GET", url: pageUrl(2), auth: "none" },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: { candidates: page2Candidates, more: true },
        },
      },
      {
        request: { method: "GET", url: pageUrl(3), auth: "none" },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: { candidates: page3Candidates, more: false },
        },
      },
    ],
  };
}

function buildExpectedScoreCases() {
  return [
    {
      id: "page-1",
      input: { text: "ownership", page: 1 },
      expected: {
        ok: true,
        listings: [
          makeListing("origin-a", "Shared", "shared-1", []),
          makeListing("origin-b", "Shared", "shared-2", [
            { label: "quality", value: 0, max: 0 },
            { label: "rank", value: 4, max: 10 },
          ]),
          makeListing("origin-c", "Tail", "tail-1", [
            { label: "rating", value: 0 },
          ]),
        ],
      },
    },
    {
      id: "page-2-empty",
      input: { text: "ownership", page: 2 },
      expected: { ok: true, listings: [] },
    },
    {
      id: "page-3-final-omitted",
      input: { text: "ownership", page: 3 },
      expected: {
        ok: true,
        listings: [
          makeListing("origin-a", "Survivor", "survivor-1", [
            { label: "fit", value: 7, max: 10 },
          ]),
        ],
      },
    },
  ];
}

function createReplayConnector(fetch, { migrateDroppedScore = false } = {}) {
  return {
    source: "synthetic-replay",
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const response = await requestJson(fetch, pageUrl(input.page), {
        now: FIXED_NOW,
      });
      if (!response.ok) return response;
      const body = response.body;
      const candidates = Array.isArray(body?.candidates) ? body.candidates : [];
      const results = [];
      let dropped = 0;
      let pendingMigratedScore = null;

      for (const candidate of candidates) {
        const checked = checkListing(candidate);
        if (checked === null) {
          dropped += 1;
          if (
            migrateDroppedScore &&
            candidate !== null &&
            typeof candidate === "object" &&
            candidate.leakedBonusScore !== undefined
          ) {
            pendingMigratedScore = candidate.leakedBonusScore;
          }
          continue;
        }
        if (pendingMigratedScore !== null) {
          checked.scores.push(pendingMigratedScore);
          pendingMigratedScore = null;
        }
        results.push(checked);
      }

      return {
        ok: true,
        results,
        more: Boolean(body?.more),
        dropped,
      };
    },
  };
}

async function runReplaySuite(fixture, options = {}) {
  const fetch = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = createReplayConnector(fetch, options);

  const pageResults = [];
  for (const page of [1, 2, 3]) {
    const result = await connector.search({ text: "ownership", page });
    assert.equal(result.ok, true);
    pageResults.push({ page, result });
  }
  assert.doesNotThrow(() => fetch.assertComplete());

  const candidatePages = fixture.exchanges.map((exchange) => ({
    candidates: exchange.response.body.candidates,
  }));
  const combinedResult = {
    ok: true,
    results: pageResults.flatMap(({ result }) => result.results),
    more: false,
    dropped: pageResults.reduce((sum, { result }) => sum + result.dropped, 0),
  };

  const dropReport = diagnoseConnectorReplayDrops(
    candidatePages,
    combinedResult,
  );
  const presenceReport = compareReplayPagesFieldPresence(
    fixture.exchanges.map((exchange, index) => ({
      page: index + 1,
      results: roundTripViaJson(exchange.response.body.candidates),
    })),
    pageResults.map(({ page, result }) => ({
      page,
      results: result.results,
    })),
  );

  const scoreFetch = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const scoreConnector = createReplayConnector(scoreFetch, options);
  const scoreReport = await checkReplayScoreContract(
    scoreConnector,
    buildExpectedScoreCases(),
  );
  assert.doesNotThrow(() => scoreFetch.assertComplete());

  return { pageResults, dropReport, presenceReport, scoreReport };
}

test("correctly reported drops shift positional slots without failing score ownership", async () => {
  const fixture = buildFixture();
  const { dropReport, presenceReport, scoreReport } =
    await runReplaySuite(fixture);

  assert.deepEqual(dropReport, {
    comparable: true,
    pages: [
      {
        page: 1,
        outcome: "listings",
        candidateCount: 4,
        acceptedRows: [1, 3, 4],
        droppedRows: [2],
      },
      {
        page: 2,
        outcome: "empty",
        candidateCount: 0,
        acceptedRows: [],
        droppedRows: [],
      },
      {
        page: 3,
        outcome: "listings",
        candidateCount: 2,
        acceptedRows: [1],
        droppedRows: [2],
      },
    ],
    replay: { accepted: 4, dropped: 2 },
    connector: { accepted: 4, dropped: 2 },
    differences: [],
  });

  // Dropping page 1 row 2 shifts original rows 3 and 4 into observed listings 2 and 3.
  assert.equal(presenceReport.equal, false);
  assert.equal(presenceReport.pagesChecked, 3);
  assert.equal(presenceReport.listingsChecked, 4);

  const page1Listing2Diffs = presenceReport.differences.filter(
    (diff) => diff.page === 1 && diff.listing === 2,
  );
  assert.deepEqual(
    page1Listing2Diffs.map(({ field, kind, original, replayed }) => ({
      field,
      kind,
      original,
      replayed,
    })),
    [
      {
        field: "leakedBonusScore",
        kind: "lost",
        original: "object",
        replayed: "absent",
      },
      {
        field: "listingUrl",
        kind: "changed",
        original: "string",
        replayed: "string",
      },
      {
        field: "scores",
        kind: "invented",
        original: "absent",
        replayed: "list",
      },
    ],
  );

  assert.ok(
    presenceReport.differences.some(
      (diff) =>
        diff.page === 1 &&
        diff.listing === 3 &&
        diff.field === "listingUrl" &&
        diff.kind === "changed",
    ),
  );
  assert.ok(
    presenceReport.differences.some(
      (diff) =>
        diff.page === 1 &&
        diff.listing === 4 &&
        diff.field === "$listing" &&
        diff.kind === "lost",
    ),
  );
  assert.ok(
    presenceReport.differences.every((diff) => diff.page !== 2),
    "whole empty page should have no field presence differences",
  );
  assert.ok(
    presenceReport.differences.some(
      (diff) =>
        diff.page === 3 &&
        diff.listing === 2 &&
        diff.field === "$listing" &&
        diff.kind === "lost",
    ),
  );

  assert.deepEqual(scoreReport, {
    ok: true,
    source: "synthetic-replay",
    checked: 3,
    passed: 3,
    failed: 0,
    differences: [],
  });
});

test("distinguishes an additional score migrating to a survivor from a correctly reported drop", async () => {
  const fixture = buildFixture();
  const clean = await runReplaySuite(fixture, { migrateDroppedScore: false });
  const migrated = await runReplaySuite(fixture, { migrateDroppedScore: true });

  // Drop counts alone match in both runs.
  assert.deepEqual(migrated.dropReport, clean.dropReport);
  assert.deepEqual(migrated.dropReport.differences, []);

  // Score contract isolates the migrated bonus score to the survivor's identity and page.
  assert.equal(clean.scoreReport.ok, true);
  assert.equal(migrated.scoreReport.ok, false);
  assert.equal(migrated.scoreReport.passed, 2);
  assert.equal(migrated.scoreReport.failed, 1);
  assert.deepEqual(migrated.scoreReport.differences, [
    {
      caseId: "page-1",
      page: 1,
      source: "origin-b",
      listing: "https://origin-b.example.test/shared-2",
      field: "scores[2]",
      expected: undefined,
      actual: { label: "dropped-bonus", value: 9, max: 10 },
    },
  ]);

  const formatted = formatReplayScoreReport(migrated.scoreReport);
  assert.match(
    formatted,
    /page 1 case "page-1" source "origin-b" listing "https:\/\/origin-b\.example\.test\/shared-2" field "scores\[2\]"/,
  );
});

test("preserves missing scores, explicit zeros, and leaves fixture data unchanged on repeat", async () => {
  const fixture = buildFixture();
  const snapshotJson = JSON.stringify(fixture);

  const first = await runReplaySuite(fixture);
  const second = await runReplaySuite(fixture);

  assert.equal(JSON.stringify(fixture), snapshotJson);
  assert.deepEqual(second.dropReport, first.dropReport);
  assert.deepEqual(second.presenceReport, first.presenceReport);
  assert.deepEqual(second.scoreReport, first.scoreReport);

  const page1Results = first.pageResults[0].result.results;
  assert.equal(page1Results.length, 3);
  assert.deepEqual(page1Results[0].scores, []);
  assert.deepEqual(page1Results[1].scores, [
    { label: "quality", value: 0, max: 0 },
    { label: "rank", value: 4, max: 10 },
  ]);
  assert.deepEqual(page1Results[2].scores, [{ label: "rating", value: 0 }]);
  assert.equal(Object.hasOwn(page1Results[2].scores[0], "max"), false);

  // Page 2 is an empty page, page 3 drops its final listing.
  assert.deepEqual(first.pageResults[1].result.results, []);
  assert.equal(first.pageResults[1].result.dropped, 0);
  assert.equal(first.pageResults[2].result.results.length, 1);
  assert.equal(first.pageResults[2].result.dropped, 1);
});
