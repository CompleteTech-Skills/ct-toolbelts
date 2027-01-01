import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import {
  classifyFieldValue,
  compareReplayPagesFieldPresence,
  roundTripViaJson,
} from "../packages/connectors/src/connector-replay-field-presence.ts";
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import { compareConnectorReplayMetadata } from "../packages/connectors/src/connector-replay-metadata-parity.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import { diagnoseConnectorReplaySourceConsistency } from "../packages/connectors/src/connector-replay-source-consistency.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const SOURCE = "synthetic-catalog";
const ENDPOINT = "https://synthetic.catalog.test/search";
const SHARED_URL = "https://listings.example.test/shared-skill";
const SPARSE_URL = "https://listings.example.test/sparse-zero";
const NOW_MS = 1_700_000_000_000;

function searchUrl(input) {
  const checked = checkSearchInput(input);
  const url = new URL(ENDPOINT);
  url.searchParams.set("q", checked.text);
  url.searchParams.set("limit", String(checked.limit));
  url.searchParams.set("page", String(checked.page));
  return url.href;
}

function makeExchange(input, status, body, headers = {}) {
  return {
    request: {
      method: "GET",
      url: searchUrl(input),
      auth: "none",
    },
    response: {
      status,
      headers,
      body,
    },
  };
}

function buildMultiPageFixture() {
  const page1Input = { text: "alpha", limit: 5, page: 1 };
  const page2Input = { text: "alpha", limit: 5, page: 2 };
  const page3Input = { text: "alpha", limit: 5, page: 3 };
  const page4Input = { text: "alpha", limit: 5, page: 4 };

  return {
    requests: [page1Input, page2Input, page3Input, page4Input, page4Input],
    saved: {
      exchanges: [
        makeExchange(page1Input, 200, {
          items: [
            {
              source: SOURCE,
              name: "Shared Skill",
              listingUrl: SHARED_URL,
              provider: "team-a",
              official: { basis: "publisher" },
              scores: [{ label: "quality", value: 4, max: 10 }],
              tags: ["alpha", "beta"],
              categories: ["testing"],
            },
          ],
          more: true,
        }),
        makeExchange(page2Input, 200, {
          items: [],
          more: true,
        }),
        makeExchange(page3Input, 200, {
          items: [
            {
              source: SOURCE,
              name: "Sparse Zero",
              listingUrl: SPARSE_URL,
              scores: [],
              tags: [],
              categories: [],
            },
            {
              source: SOURCE,
              name: "Shared Skill",
              listingUrl: SHARED_URL,
              provider: "team-a",
              scores: [{ label: "quality", value: 0, max: 10 }],
              tags: [],
              categories: [],
            },
          ],
          more: true,
        }),
        makeExchange(
          page4Input,
          429,
          { error: "rate-limit" },
          { "retry-after": "15" },
        ),
        makeExchange(page4Input, 200, {
          items: [
            {
              source: SOURCE,
              name: "Shared Skill",
              listingUrl: SHARED_URL,
              provider: "team-a",
              scores: [],
              tags: ["retried"],
              categories: ["recovery"],
            },
          ],
          more: false,
          total: { count: 3, exact: true },
        }),
      ],
    },
  };
}

function makeContractConnector(fetch) {
  return {
    source: SOURCE,
    async search(input) {
      const checked = checkSearchInput(input);
      const response = await requestJson(fetch, searchUrl(checked), {
        now: () => NOW_MS,
      });
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        Array.isArray(body) ||
        !Array.isArray(body.items) ||
        typeof body.more !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Synthetic fixture response was malformed.",
        };
      }
      const results = [];
      let dropped = 0;
      for (const item of body.items) {
        const listing = checkListing(item);
        if (listing) results.push(listing);
        else dropped += 1;
      }
      return {
        ok: true,
        results,
        more: body.more,
        dropped,
        ...(body.total === undefined ? {} : { total: body.total }),
      };
    },
  };
}

async function runSequence(saved, requests) {
  const ledger = createConnectorReplayRequestLedger(saved);
  const tracker = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  const combinedFetch = async (url, init) => {
    const trackedResponse = await tracker(url, init);
    const ledgerResponse = await ledger.fetch(url, init);
    assert.equal(ledgerResponse.status, trackedResponse.status);
    return ledgerResponse;
  };
  const connector = makeContractConnector(combinedFetch);
  const results = [];
  for (const input of requests) {
    results.push(await connector.search(input));
  }
  return {
    results,
    ledgerComparison: ledger.compare(),
    remainingCount: tracker.remainingCount,
    assertComplete: () => tracker.assertComplete(),
  };
}

function toReplayPages(results) {
  return results.map((result, index) => ({
    page: index + 1,
    results: result.ok ? result.results : [],
  }));
}

function toSourceFixture(name, results) {
  return {
    name,
    source: SOURCE,
    pages: results.map((result) =>
      result.ok
        ? { ok: true, candidates: result.results }
        : { ok: false, kind: result.kind },
    ),
  };
}

test("replays optional scores, tags, and categories through an empty page and failure retry", async () => {
  const { requests, saved } = buildMultiPageFixture();
  const firstRun = await runSequence(saved, requests);
  const secondRun = await runSequence(roundTripViaJson(saved), requests);

  // Request ledger and sequential fixture completion.
  assert.deepEqual(firstRun.ledgerComparison, { equal: true });
  assert.deepEqual(secondRun.ledgerComparison, { equal: true });
  assert.equal(firstRun.remainingCount, 0);
  assert.equal(secondRun.remainingCount, 0);
  firstRun.assertComplete();
  secondRun.assertComplete();

  // Continuation and failure/retry statuses.
  const [page1, page2, page3, page4Failure, page4Retry] = firstRun.results;
  assert.equal(page1.ok, true);
  assert.equal(page1.more, true);
  assert.equal(page1.dropped, 0);
  assert.equal(page2.ok, true);
  assert.deepEqual(page2.results, []);
  assert.equal(page2.more, true);
  assert.equal(page2.dropped, 0);
  assert.equal(page3.ok, true);
  assert.equal(page3.more, true);
  assert.equal(page3.dropped, 0);
  assert.deepEqual(page4Failure, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: NOW_MS + 15_000,
  });
  assert.equal(page4Retry.ok, true);
  assert.equal(page4Retry.more, false);
  assert.equal(page4Retry.dropped, 0);
  assert.deepEqual(page4Retry.total, { count: 3, exact: true });

  // Verify actual field presence on every returned row.
  const row1 = page1.results[0];
  assert.equal(
    classifyFieldValue(Object.hasOwn(row1, "scores"), row1.scores),
    "list",
  );
  assert.equal(
    classifyFieldValue(
      Object.hasOwn(row1.scores[0], "value"),
      row1.scores[0].value,
    ),
    "number",
  );
  assert.equal(
    classifyFieldValue(Object.hasOwn(row1, "tags"), row1.tags),
    "list",
  );
  assert.equal(
    classifyFieldValue(Object.hasOwn(row1, "categories"), row1.categories),
    "list",
  );
  assert.equal(Object.hasOwn(row1, "official"), true);

  // Page 3 row 1: explicit empty collections; contract keeps scores: [] and normalizes tags/categories to absent.
  const sparseRow = page3.results[0];
  assert.equal(
    classifyFieldValue(Object.hasOwn(sparseRow, "scores"), sparseRow.scores),
    "empty-list",
  );
  assert.equal(
    classifyFieldValue(Object.hasOwn(sparseRow, "tags"), sparseRow.tags),
    "absent",
  );
  assert.equal(
    classifyFieldValue(
      Object.hasOwn(sparseRow, "categories"),
      sparseRow.categories,
    ),
    "absent",
  );
  assert.equal(Object.hasOwn(sparseRow, "provider"), false);

  // Page 3 row 2: reappearing identity with zero score and explicit empty tags/categories normalized to absent.
  const reappearedRow = page3.results[1];
  assert.equal(reappearedRow.listingUrl, SHARED_URL);
  assert.equal(
    classifyFieldValue(
      Object.hasOwn(reappearedRow, "scores"),
      reappearedRow.scores,
    ),
    "list",
  );
  assert.equal(
    classifyFieldValue(
      Object.hasOwn(reappearedRow.scores[0], "value"),
      reappearedRow.scores[0].value,
    ),
    "zero",
  );
  assert.equal(Object.hasOwn(reappearedRow, "tags"), false);
  assert.equal(Object.hasOwn(reappearedRow, "categories"), false);
  assert.equal(Object.hasOwn(reappearedRow, "official"), false);

  // Page 4 retry row: reappearing identity with explicit empty scores: [] and restored tags/categories.
  const retriedRow = page4Retry.results[0];
  assert.equal(retriedRow.listingUrl, SHARED_URL);
  assert.equal(
    classifyFieldValue(Object.hasOwn(retriedRow, "scores"), retriedRow.scores),
    "empty-list",
  );
  assert.deepEqual(retriedRow.tags, ["retried"]);
  assert.deepEqual(retriedRow.categories, ["recovery"]);

  // Source attribution across all pages including empty and failed pages.
  const sourceReport = diagnoseConnectorReplaySourceConsistency([
    toSourceFixture("multi-page-first", firstRun.results),
    toSourceFixture("multi-page-second", secondRun.results),
  ]);
  assert.equal(sourceReport.ok, true);
  assert.deepEqual(sourceReport.misattributions, []);
  assert.deepEqual(
    sourceReport.fixtures[0].pages.map((page) => page.outcome),
    ["listings", "empty", "listings", "failure", "listings"],
  );
  assert.deepEqual(
    sourceReport.fixtures[1].pages.map((page) => page.outcome),
    ["listings", "empty", "listings", "failure", "listings"],
  );

  // Relocation across empty intermediate page (page 1 -> page 3).
  const acrossEmpty = compareConnectorReplayListingRelocation(page1, page3);
  assert.equal(acrossEmpty.comparable, true);
  assert.deepEqual(acrossEmpty.matched, [
    {
      source: SOURCE,
      listingUrl: SHARED_URL,
      previousPosition: 1,
      nextPosition: 2,
      moved: true,
      changedFields: ["categories", "official", "scores", "tags"],
      lostFields: ["categories", "official", "tags"],
      addedFields: [],
    },
  ]);
  assert.deepEqual(acrossEmpty.arrivals, [
    { source: SOURCE, listingUrl: SPARSE_URL, nextPosition: 1 },
  ]);
  assert.deepEqual(acrossEmpty.departures, []);

  // Relocation across recorded failure and retry (page 3 -> page 4 retry).
  const unavailableAcrossFailure = compareConnectorReplayListingRelocation(
    page3,
    page4Failure,
  );
  assert.deepEqual(unavailableAcrossFailure, {
    comparable: false,
    reason: "failed-result",
    previousOk: true,
    nextOk: false,
  });
  const acrossRetry = compareConnectorReplayListingRelocation(
    page3,
    page4Retry,
  );
  assert.equal(acrossRetry.comparable, true);
  assert.deepEqual(acrossRetry.matched, [
    {
      source: SOURCE,
      listingUrl: SHARED_URL,
      previousPosition: 2,
      nextPosition: 1,
      moved: true,
      changedFields: ["categories", "scores", "tags"],
      lostFields: [],
      addedFields: ["categories", "tags"],
    },
  ]);
  assert.deepEqual(acrossRetry.departures, [
    { source: SOURCE, listingUrl: SPARSE_URL, previousPosition: 1 },
  ]);
  assert.deepEqual(acrossRetry.pageMetadataChanged, ["more", "total"]);

  // Full replay from scratch agrees on every row's field presence and metadata.
  assert.deepEqual(secondRun.results, firstRun.results);
  const firstPages = toReplayPages(firstRun.results);
  const secondPages = toReplayPages(secondRun.results);
  assert.deepEqual(compareReplayPagesFieldPresence(firstPages, secondPages), {
    equal: true,
    pagesChecked: 5,
    listingsChecked: 4,
    differences: [],
  });
  assert.deepEqual(
    compareConnectorReplayListingRelocation(
      secondRun.results[0],
      secondRun.results[2],
    ),
    acrossEmpty,
  );
  assert.deepEqual(
    compareConnectorReplayListingRelocation(
      secondRun.results[2],
      secondRun.results[4],
    ),
    acrossRetry,
  );

  for (let index = 0; index < firstRun.results.length; index += 1) {
    const captures = [firstRun.results[index], secondRun.results[index]];
    const parity = await compareConnectorReplayMetadata(
      (_fetch, replay) => ({
        async search() {
          return captures[replay - 1];
        },
      }),
      {},
      {},
      requests[index],
    );
    assert.deepEqual(parity, { equal: true });
  }
});

test("detects optional field drift, misattributed source, and unconsumed retry in the ledger", async () => {
  const { requests, saved } = buildMultiPageFixture();
  const baseline = await runSequence(saved, requests);
  const baselinePages = toReplayPages(baseline.results);

  // Changing zero score to empty list or inventing an empty tags key is reported.
  const driftedPages = roundTripViaJson(baselinePages);
  driftedPages[2].results[1].scores = [];
  driftedPages[2].results[1].tags = [];
  const driftReport = compareReplayPagesFieldPresence(
    baselinePages,
    driftedPages,
  );
  assert.equal(driftReport.equal, false);
  assert.deepEqual(driftReport.differences, [
    {
      page: 3,
      listing: 2,
      field: "scores[0]",
      kind: "lost",
      original: "object",
      replayed: "absent",
    },
    {
      page: 3,
      listing: 2,
      field: "tags",
      kind: "invented",
      original: "absent",
      replayed: "empty-list",
    },
  ]);

  // Stopping after the recorded failure leaves the retry exchange unused.
  const stoppedEarly = await runSequence(saved, requests.slice(0, 4));
  assert.deepEqual(stoppedEarly.ledgerComparison, {
    equal: false,
    difference: {
      position: 5,
      kind: "unused-response",
      dimensions: [],
    },
  });
  assert.equal(stoppedEarly.remainingCount, 1);

  // Misattributed source on a reappearing row after an empty page is caught.
  const tamperedSourceFixture = toSourceFixture(
    "tampered-source",
    roundTripViaJson(baseline.results),
  );
  tamperedSourceFixture.pages[2].candidates[1].source = "other-catalog";
  const sourceReport = diagnoseConnectorReplaySourceConsistency([
    tamperedSourceFixture,
  ]);
  assert.equal(sourceReport.ok, false);
  assert.deepEqual(sourceReport.misattributions, [
    {
      fixture: "tampered-source",
      page: 3,
      row: 2,
      expectedSource: SOURCE,
      actualSource: "other-catalog",
    },
  ]);
});
