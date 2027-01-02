import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
  UnexpectedRequestError,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayInterruptionFixture } from "../packages/connectors/src/connector-replay-interruption-contract.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import { checkEmptyResultContract } from "../packages/connectors/src/empty-result-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { compareConnectorReplayListingMultiplicity } from "../packages/core/src/connector-replay-listing-multiplicity.ts";

const ENDPOINT = "https://catalog.example.test/search";
const BASE_QUERY = { text: "shared", limit: 2 };

function makeSearchUrl(input) {
  const checked = checkSearchInput(input);
  const url = new URL(ENDPOINT);
  url.searchParams.set("q", checked.text);
  url.searchParams.set("limit", String(checked.limit));
  if (checked.owner !== undefined) url.searchParams.set("owner", checked.owner);
  url.searchParams.set("page", String(checked.page));
  return url.href;
}

function makeListing(overrides) {
  const listing = checkListing({
    source: "synthetic-catalog",
    name: "Shared Tool",
    listingUrl: "https://listings.example.test/tools/default",
    path: "skills/default",
    sourceVersion: "1.0.0",
    scores: [{ label: "quality", value: 8, max: 10 }],
    ...overrides,
  });
  assert.ok(listing, "synthetic listing must satisfy checkListing");
  return listing;
}

function makeExchange(page, status, body, headers) {
  const url = makeSearchUrl({ ...BASE_QUERY, page });
  return {
    request: { method: "GET", url, auth: "none" },
    response: {
      status,
      ...(body === undefined ? {} : { body }),
      ...(headers ? { headers } : {}),
    },
  };
}

function createSyntheticConnector(fetch, source = "synthetic-catalog") {
  return {
    source,
    async search(input, signal) {
      const checked = checkSearchInput(input);
      const response = await requestJson(fetch, makeSearchUrl(checked), {
        now: () => 1_800_000_000_000,
        signal,
      });
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items) ||
        typeof body.hasNext !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      const results = [];
      let dropped = 0;
      for (const raw of body.items) {
        const checkedItem = checkListing(raw);
        if (checkedItem) results.push(checkedItem);
        else dropped += 1;
      }
      return {
        ok: true,
        results,
        more: body.hasNext,
        dropped,
      };
    },
  };
}

async function runPagedSearch(connector, startPage = 1, options = {}) {
  const requestedPages = [];
  const requestedUrls = [];
  const committedResults = [];
  const pages = [];
  let dropped = 0;
  let page = startPage;

  while (true) {
    const input = { ...BASE_QUERY, page };
    const url = makeSearchUrl(input);
    requestedPages.push(page);
    requestedUrls.push(url);
    const signal = options.signalForPage?.(page);
    const result = await connector.search(input, signal);
    if (!result.ok) {
      pages.push({ page, ok: false, kind: result.kind, count: 0, more: null });
      return {
        outcome: "failed",
        continuationPage: page,
        failure: result,
        requestedPages,
        requestedUrls,
        pages,
        results: committedResults,
        dropped,
      };
    }
    pages.push({
      page,
      ok: true,
      count: result.results.length,
      more: result.more,
    });
    committedResults.push(...result.results);
    dropped += result.dropped;
    if (!result.more) {
      return {
        outcome: "complete",
        continuationPage: null,
        failure: null,
        requestedPages,
        requestedUrls,
        pages,
        results: committedResults,
        dropped,
      };
    }
    page += 1;
  }
}

function toAggregateResult(run) {
  if (run.outcome === "complete") {
    return {
      ok: true,
      results: run.results,
      more: false,
      dropped: run.dropped,
    };
  }
  return run.failure;
}

const listingBeforeEmpty = makeListing({
  name: "Shared Tool",
  listingUrl: "https://listings.example.test/tools/shared-v1",
  path: "skills/shared-v1",
  sourceVersion: "1.0.0",
});

const listingAfterEmpty = makeListing({
  name: "Shared Tool",
  listingUrl: "https://listings.example.test/tools/shared-v2",
  path: "skills/shared-v2",
  sourceVersion: "2.0.0",
});

const standardExchanges = [
  makeExchange(1, 200, { items: [listingBeforeEmpty], hasNext: true }),
  makeExchange(2, 200, { items: [], hasNext: true }),
  makeExchange(3, 200, { items: [listingAfterEmpty], hasNext: true }),
  makeExchange(4, 200, { items: [], hasNext: false }),
];

async function runInterruptedThenResumed(pause) {
  const fullFixture = { exchanges: standardExchanges };

  // Uninterrupted control using the request ledger and completion-tracked replay.
  const controlLedger = createConnectorReplayRequestLedger(fullFixture);
  const controlTracked = createReplayFetch(fullFixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const control = await runPagedSearch(
    createSyntheticConnector(controlLedger.fetch),
  );
  const controlTrackedRun = await runPagedSearch(
    createSyntheticConnector(controlTracked),
  );

  // Interrupted run: pages 1-2 come from the prefix fixture, page 3 hits the gate.
  const prefixLedger = createConnectorReplayRequestLedger(fullFixture);
  const prefixTracked = createReplayFetch(fullFixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const page3Url = makeSearchUrl({ ...BASE_QUERY, page: 3 });
  const gate = createReplayInterruptionFixture({
    url: page3Url,
    pause,
    status: 200,
    body: { items: [listingAfterEmpty], hasNext: true },
  });
  const abort = new AbortController();
  const attemptedUrls = [];

  const interruptedFetch = async (url, init) => {
    attemptedUrls.push(url);
    if (url === page3Url) return gate.fetch(url, init);
    const ledgerResponse = await prefixLedger.fetch(url, init);
    await prefixTracked(url, init);
    return ledgerResponse;
  };

  const phaseOnePromise = runPagedSearch(
    createSyntheticConnector(interruptedFetch),
    1,
    { signalForPage: (page) => (page === 3 ? abort.signal : undefined) },
  );

  // Wait until page 3 has started at the interruption gate before aborting.
  while (gate.requestsStarted.length === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(gate.requestsStarted, [page3Url]);
  assert.deepEqual(gate.requestsSettled, []);
  abort.abort(new Error(`interrupt page 3 (${pause})`));

  const phaseOne = await phaseOnePromise;

  // Retry strictly from the recorded continuation (page 3).
  const remainingFixture = { exchanges: standardExchanges.slice(2) };
  const retryLedger = createConnectorReplayRequestLedger(remainingFixture);
  const retryTracked = createReplayFetch(remainingFixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const retryFetch = async (url, init) => {
    const ledgerResponse = await retryLedger.fetch(url, init);
    await retryTracked(url, init);
    return ledgerResponse;
  };
  const phaseTwo = await runPagedSearch(
    createSyntheticConnector(retryFetch),
    phaseOne.continuationPage,
  );

  const combined = {
    outcome: phaseTwo.outcome,
    continuationPage: phaseTwo.continuationPage,
    failure: phaseTwo.failure,
    requestedPages: [
      ...phaseOne.requestedPages.slice(0, -1),
      ...phaseTwo.requestedPages,
    ],
    requestedUrls: [
      ...phaseOne.requestedUrls.slice(0, -1),
      ...phaseTwo.requestedUrls,
    ],
    pages: [...phaseOne.pages.slice(0, -1), ...phaseTwo.pages],
    results: [...phaseOne.results, ...phaseTwo.results],
    dropped: phaseOne.dropped + phaseTwo.dropped,
  };

  return {
    control,
    controlLedger,
    controlTracked,
    controlTrackedRun,
    phaseOne,
    prefixLedger,
    prefixTracked,
    gate,
    attemptedUrls,
    phaseTwo,
    retryLedger,
    retryTracked,
    combined,
  };
}

test("resuming after a body interruption following an empty continuation page matches the uninterrupted control", async () => {
  const run = await runInterruptedThenResumed("during-body");

  assert.equal(run.control.outcome, "complete");
  assert.deepEqual(run.controlLedger.compare(), { equal: true });
  assert.equal(run.controlTracked.remainingCount, 0);
  assert.deepEqual(run.controlTracked.remainingPositions, []);
  assert.doesNotThrow(() => run.controlTracked.assertComplete());
  assert.deepEqual(run.controlTrackedRun.requestedPages, [1, 2, 3, 4]);

  assert.equal(run.phaseOne.outcome, "failed");
  assert.equal(run.phaseOne.failure.kind, "offline");
  assert.equal(run.phaseOne.continuationPage, 3);
  assert.deepEqual(run.phaseOne.pages.slice(0, 2), [
    { page: 1, ok: true, count: 1, more: true },
    { page: 2, ok: true, count: 0, more: true },
  ]);
  assert.deepEqual(run.gate.requestsSettled, [
    { url: makeSearchUrl({ ...BASE_QUERY, page: 3 }), outcome: "aborted" },
  ]);
  assert.deepEqual(run.prefixLedger.compare(), {
    equal: false,
    difference: { position: 3, kind: "unused-response", dimensions: [] },
  });
  assert.equal(run.prefixTracked.remainingCount, 2);
  assert.deepEqual(run.prefixTracked.remainingPositions, [3, 4]);

  assert.equal(run.phaseTwo.outcome, "complete");
  assert.deepEqual(run.phaseTwo.requestedPages, [3, 4]);
  assert.deepEqual(run.phaseTwo.pages, [
    { page: 3, ok: true, count: 1, more: true },
    { page: 4, ok: true, count: 0, more: false },
  ]);
  assert.deepEqual(run.retryLedger.compare(), { equal: true });
  assert.equal(run.retryTracked.remainingCount, 0);
  assert.deepEqual(run.retryTracked.remainingPositions, []);
  assert.doesNotThrow(() => run.retryTracked.assertComplete());

  assert.deepEqual(run.combined.requestedPages, run.control.requestedPages);
  assert.deepEqual(run.combined.requestedUrls, run.control.requestedUrls);
  assert.deepEqual(run.combined.pages, run.control.pages);
  assert.deepEqual(run.attemptedUrls, [
    makeSearchUrl({ ...BASE_QUERY, page: 1 }),
    makeSearchUrl({ ...BASE_QUERY, page: 2 }),
    makeSearchUrl({ ...BASE_QUERY, page: 3 }),
  ]);

  const multiplicity = compareConnectorReplayListingMultiplicity(
    toAggregateResult(run.control),
    toAggregateResult(run.combined),
  );
  assert.equal(multiplicity.comparable, true);
  assert.equal(multiplicity.matches, true);
  assert.equal(multiplicity.multisetMatches, true);
  assert.equal(multiplicity.orderMatches, true);
  assert.equal(multiplicity.orderChanged, false);
  assert.equal(multiplicity.droppedMatches, true);
  assert.deepEqual(multiplicity.missing, []);
  assert.deepEqual(multiplicity.extra, []);
  assert.deepEqual(
    run.combined.results.map((item) => ({
      name: item.name,
      sourceVersion: item.sourceVersion,
      listingUrl: item.listingUrl,
    })),
    [
      {
        name: "Shared Tool",
        sourceVersion: "1.0.0",
        listingUrl: listingBeforeEmpty.listingUrl,
      },
      {
        name: "Shared Tool",
        sourceVersion: "2.0.0",
        listingUrl: listingAfterEmpty.listingUrl,
      },
    ],
  );
});

test("resuming after a pre-response interruption following an empty continuation page matches the control", async () => {
  const run = await runInterruptedThenResumed("before-response");

  assert.equal(run.phaseOne.outcome, "failed");
  assert.equal(run.phaseOne.failure.kind, "offline");
  assert.equal(run.phaseOne.continuationPage, 3);
  assert.deepEqual(run.gate.requestsSettled, [
    { url: makeSearchUrl({ ...BASE_QUERY, page: 3 }), outcome: "aborted" },
  ]);
  assert.deepEqual(run.prefixTracked.remainingPositions, [3, 4]);
  assert.deepEqual(run.retryLedger.compare(), { equal: true });
  assert.equal(run.retryTracked.remainingCount, 0);
  assert.deepEqual(run.combined.requestedUrls, run.control.requestedUrls);

  const multiplicity = compareConnectorReplayListingMultiplicity(
    toAggregateResult(run.control),
    toAggregateResult(run.combined),
  );
  assert.equal(multiplicity.matches, true);
  assert.equal(multiplicity.multisetMatches, true);
  assert.equal(multiplicity.orderMatches, true);
});

test("explicit terminal empty response is distinct from failed retries after an empty continuation", async () => {
  const terminalEmptyResult = {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  };

  const failureCases = [
    {
      name: "offline-503",
      exchange: makeExchange(3, 503, { error: "unavailable" }),
      expectedKind: "offline",
    },
    {
      name: "limit-reached-429",
      exchange: makeExchange(
        3,
        429,
        { error: "rate-limited" },
        {
          "retry-after": "30",
        },
      ),
      expectedKind: "limit-reached",
    },
    {
      name: "missing-continuation-flag",
      exchange: makeExchange(3, 200, { items: [] }),
      expectedKind: "bad-response",
    },
  ];

  const emptyContractFixtures = [
    {
      name: "explicit-terminal-empty",
      expected: "empty",
      run: async () => {
        const ledger = createConnectorReplayRequestLedger({
          exchanges: [makeExchange(4, 200, { items: [], hasNext: false })],
        });
        const result = await createSyntheticConnector(ledger.fetch).search({
          ...BASE_QUERY,
          page: 4,
        });
        assert.deepEqual(ledger.compare(), { equal: true });
        return result;
      },
    },
  ];

  for (const failureCase of failureCases) {
    const retryFixture = {
      exchanges: [
        failureCase.exchange,
        makeExchange(4, 200, { items: [], hasNext: false }),
      ],
    };
    const ledger = createConnectorReplayRequestLedger(retryFixture);
    const retryRun = await runPagedSearch(
      createSyntheticConnector(ledger.fetch),
      3,
    );

    assert.equal(retryRun.outcome, "failed");
    assert.equal(retryRun.continuationPage, 3);
    assert.equal(retryRun.failure.kind, failureCase.expectedKind);
    assert.deepEqual(retryRun.requestedPages, [3]);
    assert.deepEqual(ledger.compare(), {
      equal: false,
      difference: { position: 2, kind: "unused-response", dimensions: [] },
    });

    const multiplicity = compareConnectorReplayListingMultiplicity(
      terminalEmptyResult,
      toAggregateResult(retryRun),
    );
    assert.equal(multiplicity.comparable, false);
    assert.equal(multiplicity.matches, false);

    emptyContractFixtures.push({
      name: failureCase.name,
      expected: { failure: failureCase.expectedKind },
      run: async () => retryRun.failure,
    });
  }

  const report = await checkEmptyResultContract(emptyContractFixtures);
  assert.deepEqual(report, { ok: true, failures: [] });
});

test("retrying from the wrong page after an empty continuation surfaces as a harness error", async () => {
  const remainingFixture = { exchanges: standardExchanges.slice(2) };
  const ledger = createConnectorReplayRequestLedger(remainingFixture);
  const connector = createSyntheticConnector(ledger.fetch);

  await assert.rejects(
    connector.search({ ...BASE_QUERY, page: 1 }),
    UnexpectedRequestError,
  );
  assert.deepEqual(ledger.compare(), {
    equal: false,
    difference: {
      position: 1,
      kind: "request-mismatch",
      dimensions: ["page"],
    },
  });

  const skipLedger = createConnectorReplayRequestLedger(remainingFixture);
  const skipConnector = createSyntheticConnector(skipLedger.fetch);
  // createReplayFetch matches the unconsumed page 4 exchange, while the
  // request ledger still detects the out-of-order continuation at position 1.
  const skipped = await skipConnector.search({ ...BASE_QUERY, page: 4 });
  assert.deepEqual(skipped, {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
  assert.deepEqual(skipLedger.compare(), {
    equal: false,
    difference: {
      position: 1,
      kind: "request-mismatch",
      dimensions: ["page"],
    },
  });
});
