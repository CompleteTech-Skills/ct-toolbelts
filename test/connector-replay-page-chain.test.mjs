import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const endpoint = "https://catalog.example.test/search";
const requestUrl = (text, page) => {
  const url = new URL(endpoint);
  url.searchParams.set("q", text);
  url.searchParams.set("page", String(page));
  return url.href;
};
const listing = (name, optional = {}) => ({
  source: "fictional-catalog",
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
  scores: [{ label: "match", value: 1 }],
  ...optional,
});
const exchange = (text, page, status, body) => ({
  request: {
    method: "GET",
    url: requestUrl(text, page),
    auth: "none",
  },
  response: { status, body },
});

test("fictional connector follows a paginated chain, retry, and second query", async () => {
  const saved = {
    exchanges: [
      exchange("amber", 1, 200, {
        items: [
          listing("Amber One", { provider: "  Studio A  ", tags: ["  art  "] }),
        ],
        hasNext: true,
      }),
      exchange("amber", 2, 200, {
        items: [listing("Amber Two", { repo: "not-a-repository" })],
        hasNext: true,
      }),
      exchange("amber", 3, 429, { error: { code: "SLOW_DOWN" } }),
      exchange("amber", 3, 200, {
        items: [listing("Amber Three", { provider: "   ", tags: [] })],
        hasNext: false,
      }),
      exchange("violet", 1, 200, {
        items: [listing("Violet One")],
        hasNext: true,
      }),
      exchange("violet", 2, 200, {
        items: [listing("Violet Two")],
        hasNext: false,
      }),
    ],
  };
  const replay = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  let requests = 0;
  const connector = {
    source: "fictional-catalog",
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = requestUrl(input.text, input.page);
      const response = await requestJson(
        async (...args) => {
          requests += 1;
          return replay(...args);
        },
        url,
        { now: () => 1_800_000_000_000, limitCodes: ["SLOW_DOWN"] },
      );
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
      return {
        ok: true,
        results: body.items.map(checkListing).filter((item) => item !== null),
        more: body.hasNext,
        dropped: 0,
      };
    },
  };

  const amberPageOne = await connector.search({ text: " amber ", page: 1 });
  assert.deepEqual(amberPageOne, {
    ok: true,
    results: [
      {
        source: "fictional-catalog",
        name: "Amber One",
        listingUrl: "https://items.example.test/amber%20one",
        scores: [{ label: "match", value: 1 }],
        provider: "Studio A",
        tags: ["art"],
      },
    ],
    more: true,
    dropped: 0,
  });
  assert.deepEqual(replay.remainingPositions, [2, 3, 4, 5, 6]);

  const amberPageTwo = await connector.search({ text: "amber", page: 2 });
  assert.equal(amberPageTwo.ok, true);
  assert.equal(amberPageTwo.more, true);
  assert.deepEqual(amberPageTwo.results, [
    {
      source: "fictional-catalog",
      name: "Amber Two",
      listingUrl: "https://items.example.test/amber%20two",
      scores: [{ label: "match", value: 1 }],
    },
  ]);
  assert.deepEqual(replay.remainingPositions, [3, 4, 5, 6]);

  const failedPageThree = await connector.search({ text: "amber", page: 3 });
  assert.deepEqual(failedPageThree, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
  });
  assert.deepEqual(replay.remainingPositions, [4, 5, 6]);

  const retriedPageThree = await connector.search({ text: "amber", page: 3 });
  assert.deepEqual(retriedPageThree, {
    ok: true,
    results: [
      {
        source: "fictional-catalog",
        name: "Amber Three",
        listingUrl: "https://items.example.test/amber%20three",
        scores: [{ label: "match", value: 1 }],
        provider: "",
      },
    ],
    more: false,
    dropped: 0,
  });
  assert.deepEqual(replay.remainingPositions, [5, 6]);

  const violetPageOne = await connector.search({ text: "violet", page: 1 });
  assert.deepEqual(
    violetPageOne.results.map(({ name }) => name),
    ["Violet One"],
  );
  assert.equal(violetPageOne.more, true);
  assert.deepEqual(replay.remainingPositions, [6]);
  const violetPageTwo = await connector.search({ text: "violet", page: 2 });
  assert.deepEqual(
    violetPageTwo.results.map(({ name }) => name),
    ["Violet Two"],
  );
  assert.equal(violetPageTwo.more, false);
  assert.equal(requests, saved.exchanges.length);
  assert.equal(replay.remainingCount, 0);
  assert.doesNotThrow(() => replay.assertComplete());
});
