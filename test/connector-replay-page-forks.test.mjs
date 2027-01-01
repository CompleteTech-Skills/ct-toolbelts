import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
  UnexpectedRequestError,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const endpoint = "https://synthetic.catalog.test/search";
const requestUrl = ({ text, owner, limit, page }) => {
  const url = new URL(endpoint);
  url.searchParams.set("q", text.trim());
  if (owner !== undefined) url.searchParams.set("owner", owner);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
};
const listing = (metadata) => ({
  source: "synthetic-catalog",
  name: "Shared Listing",
  listingUrl: "https://synthetic.items.test/shared-listing",
  provider: metadata.provider,
  sourceVersion: metadata.version,
  scores: [{ label: "fit", value: metadata.score, max: metadata.scale }],
  categories: [metadata.category],
});
const fixtureUrl = {
  originalFirst: `${endpoint}?q=same+words&limit=10&page=1`,
  filteredFirst: `${endpoint}?q=same+words&owner=alice&limit=10&page=1`,
  resizedFirst: `${endpoint}?q=same+words&limit=4&page=1`,
  originalRateLimited: `${endpoint}?q=same+words&limit=10&page=2`,
  originalTerminal: `${endpoint}?q=same+words&limit=10&page=3`,
  originalRetry: `${endpoint}?q=same+words&limit=10&page=2`,
  resizedSecond: `${endpoint}?q=same+words&limit=4&page=2`,
  filteredSecond: `${endpoint}?q=same+words&owner=alice&limit=10&page=2`,
};
const exchange = (url, status, body) => ({
  request: {
    method: "GET",
    url,
    auth: "none",
  },
  response: { status, body },
});

function makeConnector(fixture) {
  const replay = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = {
    source: "synthetic-catalog",
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const response = await requestJson(replay, requestUrl(input), {
        now: () => 1_800_000_000_000,
        limitCodes: ["SLOW_DOWN"],
      });
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items) ||
        typeof body.more !== "boolean" ||
        !Number.isInteger(body.dropped)
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      return {
        ok: true,
        results: body.items.map(checkListing).filter((item) => item !== null),
        more: body.more,
        dropped: body.dropped,
        ...(body.total === undefined ? {} : { total: body.total }),
      };
    },
  };
  return { connector, replay };
}

test("offline replay keeps interleaved continuation branches isolated", async () => {
  const original = { text: " same words ", limit: 10, page: 1 };
  const filtered = {
    text: "same words",
    owner: "alice",
    limit: 10,
    page: 1,
  };
  const resized = { text: "same words", limit: 4, page: 1 };
  const atPage = (input, page) => ({ ...input, page });
  const expected = {
    original: {
      provider: "Original Provider",
      version: "orig-2",
      score: 7,
      scale: 10,
      category: "original-category",
      dropped: 2,
      total: { count: 31, exact: false },
    },
    filtered: {
      provider: "Alice Provider",
      version: "alice-2",
      score: 8,
      scale: 20,
      category: "owner-category",
      dropped: 1,
      total: { count: 11, exact: true },
    },
    resized: {
      provider: "Small Page Provider",
      version: "small-2",
      score: 3,
      scale: 5,
      category: "small-page-category",
      dropped: 3,
      total: { count: 17, exact: false },
    },
  };
  const pageBody = (metadata) => ({
    items: [listing(metadata)],
    more: true,
    dropped: metadata.dropped,
    total: metadata.total,
  });
  const fixture = {
    exchanges: [
      exchange(fixtureUrl.filteredFirst, 200, {
        items: [
          listing({
            provider: "Alice First",
            version: "alice-1",
            score: 12,
            scale: 20,
            category: "owner-category",
          }),
        ],
        more: true,
        dropped: 1,
        total: { count: 11, exact: true },
      }),
      exchange(fixtureUrl.resizedFirst, 200, {
        items: [
          listing({
            provider: "Small Page First",
            version: "small-1",
            score: 2,
            scale: 5,
            category: "small-page-category",
          }),
        ],
        more: true,
        dropped: 0,
        total: { count: 17, exact: false },
      }),
      exchange(fixtureUrl.originalFirst, 200, {
        items: [
          listing({
            provider: "Original First",
            version: "orig-1",
            score: 4,
            scale: 10,
            category: "original-category",
          }),
        ],
        more: true,
        dropped: 0,
        total: { count: 31, exact: false },
      }),
      exchange(fixtureUrl.originalRateLimited, 429, {
        error: { code: "SLOW_DOWN" },
      }),
      exchange(fixtureUrl.originalRetry, 200, pageBody(expected.original)),
      exchange(fixtureUrl.originalTerminal, 200, {
        items: [],
        more: false,
        dropped: 0,
        total: { count: 31, exact: false },
      }),
      exchange(fixtureUrl.resizedSecond, 200, pageBody(expected.resized)),
      exchange(fixtureUrl.filteredSecond, 200, pageBody(expected.filtered)),
    ],
  };
  const { connector, replay } = makeConnector(fixture);
  const assertBranch = (result, metadata, more = true) => {
    assert.equal(result.ok, true);
    assert.deepEqual(result.results, [
      {
        source: "synthetic-catalog",
        name: "Shared Listing",
        listingUrl: "https://synthetic.items.test/shared-listing",
        provider: metadata.provider,
        sourceVersion: metadata.version,
        scores: [{ label: "fit", value: metadata.score, max: metadata.scale }],
        categories: [metadata.category],
      },
    ]);
    assert.equal(result.more, more);
    assert.equal(result.dropped, metadata.dropped);
    assert.deepEqual(result.total, metadata.total);
  };

  const originalFirst = await connector.search(original);
  assert.equal(originalFirst.ok, true);
  assert.equal(originalFirst.results[0].provider, "Original First");
  assert.equal(originalFirst.more, true);
  assert.equal(originalFirst.dropped, 0);
  assert.deepEqual(originalFirst.total, { count: 31, exact: false });
  assert.deepEqual(replay.remainingPositions, [1, 2, 4, 5, 6, 7, 8]);

  const filteredFirst = await connector.search(filtered);
  assert.equal(filteredFirst.ok, true);
  assert.equal(filteredFirst.results[0].provider, "Alice First");
  assert.equal(filteredFirst.more, true);
  assert.equal(filteredFirst.dropped, 1);
  assert.deepEqual(filteredFirst.total, { count: 11, exact: true });
  assert.deepEqual(replay.remainingPositions, [2, 4, 5, 6, 7, 8]);

  const resizedFirst = await connector.search(resized);
  assert.equal(resizedFirst.ok, true);
  assert.equal(resizedFirst.results[0].provider, "Small Page First");
  assert.equal(resizedFirst.more, true);
  assert.equal(resizedFirst.dropped, 0);
  assert.deepEqual(resizedFirst.total, { count: 17, exact: false });
  assert.deepEqual(replay.remainingPositions, [4, 5, 6, 7, 8]);

  await assert.rejects(
    connector.search({ text: "same words", owner: "bob", limit: 10, page: 2 }),
    UnexpectedRequestError,
  );
  assert.deepEqual(replay.remainingPositions, [4, 5, 6, 7, 8]);
  await assert.rejects(
    connector.search({ text: "same words", limit: 5, page: 2 }),
    UnexpectedRequestError,
  );
  assert.deepEqual(replay.remainingPositions, [4, 5, 6, 7, 8]);

  assert.deepEqual(await connector.search(atPage(original, 2)), {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
  });
  assert.deepEqual(replay.remainingPositions, [5, 6, 7, 8]);

  const emptyTerminal = await connector.search(atPage(original, 3));
  assert.deepEqual(emptyTerminal, {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
    total: { count: 31, exact: false },
  });
  assert.deepEqual(replay.remainingPositions, [5, 7, 8]);

  assertBranch(await connector.search(atPage(filtered, 2)), expected.filtered);
  assert.deepEqual(replay.remainingPositions, [5, 7]);
  assertBranch(await connector.search(atPage(resized, 2)), expected.resized);
  assert.deepEqual(replay.remainingPositions, [5]);
  assertBranch(await connector.search(atPage(original, 2)), expected.original);
  assert.deepEqual(replay.remainingPositions, []);
  assert.equal(replay.remainingCount, 0);
  assert.doesNotThrow(() => replay.assertComplete());

  assert.deepEqual(replay.remainingPositions, []);
});
