import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const SOURCE = "fixture-source";
const BASE_URL = "https://catalog.example/search";
const ACCEPT_JSON = { accept: "application/json" };

function memoryCacheFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function searchUrl(input) {
  const url = new URL(BASE_URL);
  url.searchParams.set("q", input.text);
  url.searchParams.set("limit", String(input.limit));
  url.searchParams.set("page", String(input.page));
  if (input.owner !== undefined) url.searchParams.set("owner", input.owner);
  return url.href;
}

function createSyntheticConnector(fetch, now, options = {}) {
  const requests = [];
  const headers = options.headers ?? ACCEPT_JSON;
  return {
    source: SOURCE,
    requests,
    async search(rawInput, signal) {
      const input = checkSearchInput(rawInput);
      const url = searchUrl(input);
      const trackedFetch = (requestedUrl, init) => {
        requests.push({
          method: init.method,
          url: requestedUrl,
          headers: { ...init.headers },
        });
        return fetch(requestedUrl, init);
      };
      const response = await requestJson(trackedFetch, url, {
        headers,
        signal,
        now,
      });
      if (!response.ok) return response;

      const body = response.body;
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
        const listing = checkListing(item);
        if (listing === null) dropped += 1;
        else results.push(listing);
      }

      return {
        ok: true,
        results,
        more: body.more,
        dropped,
      };
    },
  };
}

function listingFixture(overrides = {}) {
  return {
    source: SOURCE,
    name: "sample-item",
    listingUrl: "https://catalog.example/items/sample-item",
    description: "Synthetic listing for replay contract checks.",
    scores: [{ label: "quality", value: 8, max: 10 }],
    categories: ["general"],
    tags: ["synthetic"],
    ...overrides,
  };
}

function exchange(query, response, headers = ACCEPT_JSON) {
  return {
    request: {
      method: "GET",
      url: searchUrl(query),
      auth: "none",
      headers,
    },
    response,
  };
}

function createAdapter(replay, now, options = {}) {
  const connector = createSyntheticConnector(replay, now, options);
  const cache = createSearchCache({ file: memoryCacheFile(), now });
  const source = createCachedSourceSearch(connector, cache, {
    saveToDisk: false,
    keepMs: options.keepMs ?? 60_000,
    dailyLimit: options.dailyLimit ?? 10,
  });
  return { connector, source };
}

test("replays two distinct pages, repeats page one from memory, and rejects an unrecorded query", async () => {
  const now = () => Date.UTC(2026, 11, 30, 12, 0, 0);
  const pageOneQuery = { text: "tooling", limit: 2, page: 1 };
  const pageTwoQuery = { text: "tooling", limit: 2, page: 2 };
  const pageOneItem = listingFixture({
    name: "alpha-tool",
    listingUrl: "https://catalog.example/items/alpha-tool",
    categories: ["alpha-category"],
    scores: [{ label: "quality", value: 9, max: 10 }],
    tags: ["page-one"],
  });
  const pageTwoItem = listingFixture({
    name: "beta-tool",
    listingUrl: "https://catalog.example/items/beta-tool",
    categories: ["beta-category"],
    scores: [{ label: "quality", value: 6, max: 10 }],
    tags: ["page-two"],
  });
  const invalidRow = {
    source: SOURCE,
    name: "invalid-row",
    listingUrl: "http://insecure.example/items/bad",
    scores: [],
  };

  const replay = createReplayFetch(
    {
      exchanges: [
        exchange(pageOneQuery, {
          status: 200,
          body: { items: [pageOneItem, invalidRow], more: true },
        }),
        exchange(pageTwoQuery, {
          status: 200,
          body: { items: [pageTwoItem], more: false },
        }),
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );

  const { connector, source } = createAdapter(replay, now);

  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [1, 2]);

  const pageOne = await source.search(pageOneQuery);
  assert.equal(pageOne.ok, true);
  assert.equal(pageOne.more, true);
  assert.deepEqual(pageOne.results, [pageOneItem]);
  assert.deepEqual(pageOne.results[0].categories, ["alpha-category"]);
  assert.deepEqual(pageOne.results[0].scores, [
    { label: "quality", value: 9, max: 10 },
  ]);
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [2]);

  const pageTwo = await source.search(pageTwoQuery);
  assert.equal(pageTwo.ok, true);
  assert.equal(pageTwo.more, false);
  assert.deepEqual(pageTwo.results, [pageTwoItem]);
  assert.deepEqual(pageTwo.results[0].categories, ["beta-category"]);
  assert.deepEqual(pageTwo.results[0].scores, [
    { label: "quality", value: 6, max: 10 },
  ]);
  assert.equal(replay.remainingCount, 0);
  assert.deepEqual(replay.remainingPositions, []);
  replay.assertComplete();

  // Verify request identity for both consumed exchanges.
  assert.deepEqual(connector.requests, [
    { method: "GET", url: searchUrl(pageOneQuery), headers: ACCEPT_JSON },
    { method: "GET", url: searchUrl(pageTwoQuery), headers: ACCEPT_JSON },
  ]);

  // Repeat a successful query from memory without touching the exhausted replay.
  const cachedPageOne = await source.search(pageOneQuery);
  assert.equal(cachedPageOne.ok, true);
  assert.equal(cachedPageOne.more, true);
  assert.deepEqual(cachedPageOne.results, [pageOneItem]);
  assert.equal(connector.requests.length, 2);

  // A different query with no recorded response fails as UnexpectedRequestError.
  const unrecordedQuery = { text: "unrecorded", limit: 2, page: 1 };
  await assert.rejects(
    () => source.search(unrecordedQuery),
    (error) => {
      assert.ok(error instanceof UnexpectedRequestError);
      assert.equal(error.name, "UnexpectedRequestError");
      assert.match(error.message, /No saved exchange matches this request/);
      return true;
    },
  );
  assert.equal(connector.requests.length, 3);
  assert.deepEqual(connector.requests[2], {
    method: "GET",
    url: searchUrl(unrecordedQuery),
    headers: ACCEPT_JSON,
  });
});

test("distinguishes recorded source failures from unexpected replay requests at the adapter boundary", async () => {
  let clock = Date.UTC(2026, 11, 30, 12, 0, 0);
  const now = () => clock;
  const badJsonQuery = { text: "bad-json", limit: 1, page: 1 };
  const offlineQuery = { text: "server-down", limit: 1, page: 1 };
  const limitedQuery = { text: "rate-limited", limit: 1, page: 1 };
  const unexpectedQuery = { text: "not-in-fixture", limit: 1, page: 1 };

  const replay = createReplayFetch(
    {
      exchanges: [
        exchange(badJsonQuery, {
          status: 200,
          rawText: "{not valid json",
        }),
        exchange(offlineQuery, {
          status: 503,
          body: { error: "unavailable" },
        }),
        exchange(limitedQuery, {
          status: 429,
          headers: { "retry-after": "120" },
          body: { error: "rate_limited" },
        }),
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );

  const { connector, source } = createAdapter(replay, now);

  const badResponse = await source.search(badJsonQuery);
  assert.deepEqual(badResponse, {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });

  const offline = await source.search(offlineQuery);
  assert.deepEqual(offline, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });

  const limited = await source.search(limitedQuery);
  assert.deepEqual(limited, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: clock + 120_000,
  });

  replay.assertComplete();
  assert.equal(replay.remainingCount, 0);

  // Advance past retryAt so the next query reaches the replay instead of the cache block.
  clock += 120_001;
  await assert.rejects(
    () => source.search(unexpectedQuery),
    (error) => {
      assert.ok(error instanceof UnexpectedRequestError);
      assert.match(error.message, /No saved exchange matches this request/);
      return true;
    },
  );
  assert.equal(connector.requests.length, 4);
  assert.equal(connector.requests[3].url, searchUrl(unexpectedQuery));
});

test("catches header identity mismatch without consuming fixture exchanges", async () => {
  const now = () => Date.UTC(2026, 11, 30, 12, 0, 0);
  const query = { text: "headers", limit: 2, page: 1 };
  const replay = createReplayFetch(
    {
      exchanges: [
        exchange(
          query,
          {
            status: 200,
            body: { items: [listingFixture()], more: false },
          },
          ACCEPT_JSON,
        ),
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );

  const { source } = createAdapter(replay, now, {
    headers: { accept: "text/plain" },
  });

  await assert.rejects(
    () => source.search(query),
    (error) => error instanceof UnexpectedRequestError,
  );
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [1]);
  assert.throws(
    () => replay.assertComplete(),
    /Replay has unused fixture positions: 1\./,
  );
});
