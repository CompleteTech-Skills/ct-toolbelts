import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const ENDPOINT = "https://catalog.example.test/api/v1/skills/search";
const MATCHING_TEXT = "pdf toolkit";
const FIXED_NOW = Date.UTC(2026, 11, 15, 10, 0, 0);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildSearchUrl(input) {
  const checked = checkSearchInput(input);
  const url = new URL(ENDPOINT);
  url.searchParams.set("q", checked.text);
  if (checked.owner !== undefined) {
    url.searchParams.set("owner", checked.owner);
  }
  url.searchParams.set("limit", String(checked.limit));
  url.searchParams.set("page", String(checked.page));
  return { checked, url: url.href };
}

function makeExchange(input, response, purpose) {
  const { url } = buildSearchUrl(input);
  return {
    purpose,
    request: {
      method: "GET",
      url,
      auth: "none",
    },
    response,
  };
}

function baseListing(overrides = {}) {
  return {
    source: "synthetic.catalog",
    name: "Shared PDF Checker",
    listingUrl: "https://catalog.example.test/skills/shared-pdf-checker",
    scores: [{ label: "quality", value: 4, max: 5 }],
    ...overrides,
  };
}

function createControlledReplay(saved) {
  const replay = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  const receipts = [];
  const gates = [];
  const headersReady = [];

  const fetch = async (url, init) => {
    const response = await replay(url, init);
    const index = receipts.length;
    const gate = deferred();
    const receipt = {
      startOrder: index + 1,
      url,
      method: init.method,
      status: response.status,
      receiptId: response.headers.get("x-receipt-id"),
      retryAfter: response.headers.get("retry-after"),
      contentType: response.headers.get("content-type"),
      bodySettled: false,
      bodyFailed: false,
    };
    receipts.push(receipt);
    gates.push(gate);

    const ready = headersReady[index];
    if (ready) ready.resolve(receipt);

    return {
      status: response.status,
      headers: response.headers,
      text: async () => {
        try {
          const text = await gate.promise;
          receipt.bodySettled = true;
          return text;
        } catch (error) {
          receipt.bodySettled = true;
          receipt.bodyFailed = true;
          throw error;
        }
      },
    };
  };

  function expectHeaders(count) {
    while (headersReady.length < count) headersReady.push(deferred());
    return Promise.all(
      headersReady.slice(0, count).map((entry) => entry.promise),
    );
  }

  return { fetch, replay, receipts, gates, expectHeaders };
}

function parseConnectorPayload(body) {
  if (
    typeof body !== "object" ||
    body === null ||
    !Array.isArray(body.items) ||
    typeof body.more !== "boolean"
  ) {
    return {
      ok: false,
      kind: "bad-response",
      message: "The source returned an invalid response.",
    };
  }
  const results = [];
  let dropped = 0;
  for (const item of body.items) {
    const checked = checkListing(item);
    if (checked === null) dropped += 1;
    else results.push(checked);
  }
  const total =
    typeof body.total === "object" &&
    body.total !== null &&
    typeof body.total.count === "number" &&
    typeof body.total.exact === "boolean"
      ? { count: body.total.count, exact: body.total.exact }
      : undefined;
  return {
    ok: true,
    results,
    more: body.more,
    ...(total === undefined ? {} : { total }),
    dropped,
  };
}

async function runSearch(fetch, input, options = {}) {
  const { checked, url } = buildSearchUrl(input);
  const outcome = await requestJson(fetch, url, {
    now: () => FIXED_NOW,
    ...options,
  });
  if (!outcome.ok) {
    return { input: checked, url, result: outcome };
  }
  return { input: checked, url, result: parseConnectorPayload(outcome.body) };
}

test("reversed body completion keeps receipts, optional listing fields, metadata, and third request isolated", async () => {
  const firstInput = {
    text: MATCHING_TEXT,
    owner: "alpha-team",
    limit: 10,
    page: 1,
  };
  const secondInput = {
    text: MATCHING_TEXT,
    owner: "alpha-team",
    limit: 10,
    page: 2,
  };
  const thirdInput = {
    text: MATCHING_TEXT,
    owner: "gamma-team",
    limit: 10,
    page: 1,
  };

  const firstBody = {
    items: [
      baseListing({
        description: "Alpha page one listing",
        repo: "github.com/alpha-team/pdf-kit",
        path: "skills/checker",
        official: { basis: "maintainer" },
        tags: ["docs", "pdf"],
      }),
      {
        source: "synthetic.catalog",
        name: "Dropped",
        listingUrl: "http://bad",
      },
    ],
    more: true,
    total: { count: 7, exact: true },
  };

  const secondBody = {
    items: [
      baseListing({
        description: "Alpha page two listing",
        provider: "Synthetic Mirror",
        sourceVersion: "2.1.0",
        contentHash: "a".repeat(64),
        categories: ["automation"],
      }),
    ],
    more: false,
    total: { count: 3, exact: false },
  };

  const thirdBody = {
    items: [
      baseListing({
        description: "Gamma settled follow-up listing",
        provider: "Gamma Studio",
        refAndPath: "main:skills/shared-pdf-checker",
        tags: ["verification"],
      }),
    ],
    more: false,
    total: { count: 1, exact: true },
  };

  const saved = {
    source: "synthetic.catalog",
    retrieved: "2026-12-15",
    kind: "search-results",
    query: MATCHING_TEXT,
    exchanges: [
      makeExchange(
        firstInput,
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-receipt-id": "receipt-page-1",
          },
          body: firstBody,
        },
        "first request, matching text, page 1",
      ),
      makeExchange(
        secondInput,
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-receipt-id": "receipt-page-2",
          },
          body: secondBody,
        },
        "second request, matching text, page 2",
      ),
      makeExchange(
        thirdInput,
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-receipt-id": "receipt-third",
          },
          body: thirdBody,
        },
        "third request after both settle",
      ),
    ],
  };

  const controlled = createControlledReplay(saved);
  const firstPromise = runSearch(controlled.fetch, firstInput);
  const secondPromise = runSearch(controlled.fetch, secondInput);

  await controlled.expectHeaders(2);
  assert.equal(controlled.replay.remainingCount, 1);
  assert.deepEqual(controlled.replay.remainingPositions, [3]);

  // Resolve the second request body before the first.
  controlled.gates[1].resolve(JSON.stringify(secondBody));
  const secondOutcome = await secondPromise;
  assert.equal(controlled.receipts[0].bodySettled, false);
  assert.equal(controlled.receipts[1].bodySettled, true);

  controlled.gates[0].resolve(JSON.stringify(firstBody));
  const firstOutcome = await firstPromise;

  assert.equal(controlled.receipts[0].receiptId, "receipt-page-1");
  assert.equal(controlled.receipts[0].url, firstOutcome.url);
  assert.equal(controlled.receipts[1].receiptId, "receipt-page-2");
  assert.equal(controlled.receipts[1].url, secondOutcome.url);

  assert.deepEqual(firstOutcome.result, {
    ok: true,
    results: [
      {
        source: "synthetic.catalog",
        name: "Shared PDF Checker",
        listingUrl: "https://catalog.example.test/skills/shared-pdf-checker",
        scores: [{ label: "quality", value: 4, max: 5 }],
        description: "Alpha page one listing",
        repo: "github.com/alpha-team/pdf-kit",
        path: "skills/checker",
        official: { basis: "maintainer" },
        tags: ["docs", "pdf"],
      },
    ],
    more: true,
    total: { count: 7, exact: true },
    dropped: 1,
  });
  assert.equal(
    Object.hasOwn(firstOutcome.result.results[0], "provider"),
    false,
  );
  assert.equal(
    Object.hasOwn(firstOutcome.result.results[0], "categories"),
    false,
  );

  assert.deepEqual(secondOutcome.result, {
    ok: true,
    results: [
      {
        source: "synthetic.catalog",
        name: "Shared PDF Checker",
        listingUrl: "https://catalog.example.test/skills/shared-pdf-checker",
        scores: [{ label: "quality", value: 4, max: 5 }],
        description: "Alpha page two listing",
        provider: "Synthetic Mirror",
        sourceVersion: "2.1.0",
        contentHash: "a".repeat(64),
        categories: ["automation"],
      },
    ],
    more: false,
    total: { count: 3, exact: false },
    dropped: 0,
  });
  assert.equal(
    Object.hasOwn(secondOutcome.result.results[0], "official"),
    false,
  );
  assert.equal(Object.hasOwn(secondOutcome.result.results[0], "tags"), false);

  // Third request after both earlier requests have settled.
  const thirdPromise = runSearch(controlled.fetch, thirdInput);
  await controlled.expectHeaders(3);
  controlled.gates[2].resolve(JSON.stringify(thirdBody));
  const thirdOutcome = await thirdPromise;

  assert.equal(controlled.receipts[2].receiptId, "receipt-third");
  assert.equal(controlled.receipts[2].url, thirdOutcome.url);
  assert.deepEqual(thirdOutcome.result, {
    ok: true,
    results: [
      {
        source: "synthetic.catalog",
        name: "Shared PDF Checker",
        listingUrl: "https://catalog.example.test/skills/shared-pdf-checker",
        scores: [{ label: "quality", value: 4, max: 5 }],
        description: "Gamma settled follow-up listing",
        provider: "Gamma Studio",
        refAndPath: "main:skills/shared-pdf-checker",
        tags: ["verification"],
      },
    ],
    more: false,
    total: { count: 1, exact: true },
    dropped: 0,
  });
  assert.equal(
    Object.hasOwn(thirdOutcome.result.results[0], "official"),
    false,
  );
  assert.equal(
    Object.hasOwn(thirdOutcome.result.results[0], "categories"),
    false,
  );
  controlled.replay.assertComplete();
});

test("distinct owners keep valid late body and post-header failure diagnostic paired with their own requests", async () => {
  const firstInput = {
    text: MATCHING_TEXT,
    owner: "birch-org",
    limit: 10,
    page: 1,
  };
  const secondInput = {
    text: MATCHING_TEXT,
    owner: "cedar-org",
    limit: 10,
    page: 1,
  };
  const thirdInput = {
    text: MATCHING_TEXT,
    owner: "delta-org",
    limit: 10,
    page: 1,
  };

  const firstBody = {
    items: [
      baseListing({
        description: "Birch late valid body",
        repo: "github.com/birch-org/pdf-kit",
        official: { basis: "verified-org" },
        tags: ["birch"],
      }),
    ],
    more: true,
    total: { count: 4, exact: true },
  };
  const thirdBody = {
    items: [
      baseListing({
        description: "Delta recovery after failure",
        provider: "Delta Catalog",
        categories: ["documents"],
        sourceVersion: "1.0.0",
      }),
    ],
    more: false,
    total: { count: 1, exact: true },
  };

  const saved = {
    source: "synthetic.catalog",
    retrieved: "2026-12-15",
    kind: "mixed-post-header-failure",
    query: MATCHING_TEXT,
    exchanges: [
      makeExchange(
        firstInput,
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-receipt-id": "receipt-birch",
          },
          body: firstBody,
        },
        "first owner receives valid body late",
      ),
      makeExchange(
        secondInput,
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-receipt-id": "receipt-cedar-drop",
          },
          body: {
            items: [baseListing({ description: "Should never parse" })],
            more: false,
          },
        },
        "second owner fails while reading body after 200 headers",
      ),
      makeExchange(
        thirdInput,
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-receipt-id": "receipt-delta",
          },
          body: thirdBody,
        },
        "third request after both settle",
      ),
    ],
  };

  const controlled = createControlledReplay(saved);
  const firstPromise = runSearch(controlled.fetch, firstInput);
  const secondPromise = runSearch(controlled.fetch, secondInput);

  await controlled.expectHeaders(2);

  // Fail the second body after headers arrive, while the first body is still pending.
  controlled.gates[1].reject(new Error("synthetic body stream reset"));
  const secondOutcome = await secondPromise;
  assert.equal(controlled.receipts[0].bodySettled, false);
  assert.equal(controlled.receipts[1].bodyFailed, true);
  assert.deepEqual(secondOutcome.result, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
  assert.equal(controlled.receipts[1].receiptId, "receipt-cedar-drop");
  assert.equal(controlled.receipts[1].status, 200);
  assert.equal(controlled.receipts[1].url, secondOutcome.url);

  // Now complete the first request with its valid body.
  controlled.gates[0].resolve(JSON.stringify(firstBody));
  const firstOutcome = await firstPromise;
  assert.equal(controlled.receipts[0].bodyFailed, false);
  assert.equal(controlled.receipts[0].receiptId, "receipt-birch");
  assert.equal(controlled.receipts[0].url, firstOutcome.url);
  assert.deepEqual(firstOutcome.result, {
    ok: true,
    results: [
      {
        source: "synthetic.catalog",
        name: "Shared PDF Checker",
        listingUrl: "https://catalog.example.test/skills/shared-pdf-checker",
        scores: [{ label: "quality", value: 4, max: 5 }],
        description: "Birch late valid body",
        repo: "github.com/birch-org/pdf-kit",
        official: { basis: "verified-org" },
        tags: ["birch"],
      },
    ],
    more: true,
    total: { count: 4, exact: true },
    dropped: 0,
  });

  // Third request succeeds independently after both settle.
  const thirdPromise = runSearch(controlled.fetch, thirdInput);
  await controlled.expectHeaders(3);
  controlled.gates[2].resolve(JSON.stringify(thirdBody));
  const thirdOutcome = await thirdPromise;

  assert.equal(controlled.receipts[2].receiptId, "receipt-delta");
  assert.equal(controlled.receipts[2].url, thirdOutcome.url);
  assert.deepEqual(thirdOutcome.result, {
    ok: true,
    results: [
      {
        source: "synthetic.catalog",
        name: "Shared PDF Checker",
        listingUrl: "https://catalog.example.test/skills/shared-pdf-checker",
        scores: [{ label: "quality", value: 4, max: 5 }],
        description: "Delta recovery after failure",
        provider: "Delta Catalog",
        sourceVersion: "1.0.0",
        categories: ["documents"],
      },
    ],
    more: false,
    total: { count: 1, exact: true },
    dropped: 0,
  });
  controlled.replay.assertComplete();
});

test("rate-limit and bad-response diagnostics stay bound to their own responses when bodies settle out of order", async () => {
  const firstInput = {
    text: MATCHING_TEXT,
    owner: "oak-team",
    limit: 10,
    page: 1,
  };
  const secondInput = {
    text: MATCHING_TEXT,
    owner: "pine-team",
    limit: 10,
    page: 1,
  };
  const thirdInput = {
    text: MATCHING_TEXT,
    owner: "rowan-team",
    limit: 10,
    page: 1,
  };

  const validBody = {
    items: [
      baseListing({
        description: "Oak valid listing",
        categories: ["quality"],
      }),
    ],
    more: false,
    total: { count: 1, exact: true },
  };
  const thirdBody = {
    items: [
      baseListing({
        description: "Rowan follow-up listing",
        official: { basis: "listed-owner" },
      }),
    ],
    more: true,
    total: { count: 2, exact: false },
  };

  const saved = {
    source: "synthetic.catalog",
    retrieved: "2026-12-15",
    kind: "failure-diagnostic-pairing",
    query: MATCHING_TEXT,
    exchanges: [
      makeExchange(
        firstInput,
        {
          status: 429,
          headers: {
            "content-type": "application/json",
            "retry-after": "15",
            "x-receipt-id": "receipt-limit",
          },
          body: { error: { code: "RATE_LIMIT" } },
        },
        "first request hits rate limit with retry-after header",
      ),
      makeExchange(
        secondInput,
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-receipt-id": "receipt-bad-json",
          },
          rawText: "{invalid-json",
        },
        "second request returns malformed JSON after 200 headers",
      ),
      makeExchange(
        thirdInput,
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-receipt-id": "receipt-rowan",
          },
          body: thirdBody,
        },
        "third request after both failures settle",
      ),
    ],
  };

  const controlled = createControlledReplay(saved);
  const firstPromise = runSearch(controlled.fetch, firstInput);
  const secondPromise = runSearch(controlled.fetch, secondInput);

  await controlled.expectHeaders(2);

  // Settle malformed JSON second request first, rate-limited first request second.
  controlled.gates[1].resolve("{invalid-json");
  const secondOutcome = await secondPromise;
  assert.deepEqual(secondOutcome.result, {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });
  assert.equal(controlled.receipts[1].receiptId, "receipt-bad-json");
  assert.equal(controlled.receipts[1].retryAfter, null);

  // Unmatched extra request must not consume the remaining third fixture exchange.
  await assert.rejects(
    runSearch(controlled.fetch, {
      text: MATCHING_TEXT,
      owner: "unexpected-team",
      limit: 10,
      page: 9,
    }),
    UnexpectedRequestError,
  );
  assert.equal(controlled.replay.remainingCount, 1);
  assert.deepEqual(controlled.replay.remainingPositions, [3]);

  // Now fail the first request's body read after 429 headers; limit diagnostic still comes from 429 + retry-after.
  controlled.gates[0].reject(new Error("synthetic read aborted"));
  const firstOutcome = await firstPromise;
  assert.deepEqual(firstOutcome.result, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: FIXED_NOW + 15_000,
  });
  assert.equal(controlled.receipts[0].receiptId, "receipt-limit");
  assert.equal(controlled.receipts[0].retryAfter, "15");
  assert.equal(controlled.receipts[0].bodyFailed, true);

  // Third request still receives its own valid body and metadata.
  const thirdPromise = runSearch(controlled.fetch, thirdInput);
  await controlled.expectHeaders(3);
  controlled.gates[2].resolve(JSON.stringify(thirdBody));
  const thirdOutcome = await thirdPromise;

  assert.equal(controlled.receipts[2].receiptId, "receipt-rowan");
  assert.equal(controlled.receipts[2].url, thirdOutcome.url);
  assert.deepEqual(thirdOutcome.result, {
    ok: true,
    results: [
      {
        source: "synthetic.catalog",
        name: "Shared PDF Checker",
        listingUrl: "https://catalog.example.test/skills/shared-pdf-checker",
        scores: [{ label: "quality", value: 4, max: 5 }],
        description: "Rowan follow-up listing",
        official: { basis: "listed-owner" },
      },
    ],
    more: true,
    total: { count: 2, exact: false },
    dropped: 0,
  });
  controlled.replay.assertComplete();

  // Also ensure the valid payload helper stays clean for an unrelated check.
  assert.equal(parseConnectorPayload(validBody).ok, true);
});
