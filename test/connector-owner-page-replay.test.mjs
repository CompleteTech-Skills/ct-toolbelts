import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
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
const listing = (identity) => ({
  source: "synthetic-catalog",
  name: identity,
  listingUrl: `https://synthetic.items.test/${identity}`,
  scores: [{ label: "rank", value: 1 }],
});
const exchange = (input, status, body) => ({
  request: {
    method: "GET",
    url: requestUrl(input),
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
      return {
        ok: true,
        results: body.items.map(checkListing).filter((item) => item !== null),
        more: body.more,
        dropped: 0,
        ...(body.total === undefined ? {} : { total: body.total }),
      };
    },
  };
  return { connector, replay };
}

test("replay separates repeated search text by owner, page size, and page", async () => {
  const page = (owner, limit, number) => ({
    text: " same search ",
    ...(owner === undefined ? {} : { owner }),
    limit,
    page: number,
  });
  const fixtures = [
    exchange(page("owner-one", 2, 1), 200, {
      items: [listing("one-first-a"), listing("one-first-b")],
      more: true,
      total: { count: 5, exact: false },
    }),
    exchange(page("owner-two", 1, 1), 200, {
      items: [listing("two-first")],
      more: true,
    }),
    exchange(page(undefined, 3, 1), 200, {
      items: [listing("all-first-a"), listing("all-first-b")],
      more: true,
      total: { count: 4, exact: true },
    }),
    exchange(page("owner-one", 2, 2), 429, {
      error: { code: "SLOW_DOWN" },
    }),
    exchange(page("owner-two", 1, 2), 200, {
      items: [listing("two-next")],
      more: false,
      total: { count: 2, exact: true },
    }),
    exchange(page(undefined, 3, 2), 200, {
      items: [listing("all-next")],
      more: false,
    }),
    exchange(page("owner-one", 2, 2), 200, {
      items: [listing("one-next-a"), listing("one-next-b")],
      more: false,
    }),
  ];
  const { connector, replay } = makeConnector({ exchanges: fixtures });
  const inputs = [
    page("owner-one", 2, 1),
    page("owner-two", 1, 1),
    page(undefined, 3, 1),
    page("owner-one", 2, 2),
    page("owner-two", 1, 2),
    page(undefined, 3, 2),
    page("owner-one", 2, 2),
  ];
  const originals = structuredClone(inputs);

  const identities = (result) => {
    assert.equal(result.ok, true);
    return result.results.map(({ name }) => name);
  };
  const ownerOneFirst = await connector.search(inputs[0]);
  assert.deepEqual(identities(ownerOneFirst), ["one-first-a", "one-first-b"]);
  assert.equal(ownerOneFirst.more, true);
  assert.deepEqual(ownerOneFirst.total, { count: 5, exact: false });
  assert.deepEqual(replay.remainingPositions, [2, 3, 4, 5, 6, 7]);

  const ownerTwoFirst = await connector.search(inputs[1]);
  assert.deepEqual(identities(ownerTwoFirst), ["two-first"]);
  assert.equal(ownerTwoFirst.more, true);
  assert.equal(Object.hasOwn(ownerTwoFirst, "total"), false);
  assert.deepEqual(replay.remainingPositions, [3, 4, 5, 6, 7]);

  const unrestrictedFirst = await connector.search(inputs[2]);
  assert.deepEqual(identities(unrestrictedFirst), [
    "all-first-a",
    "all-first-b",
  ]);
  assert.equal(unrestrictedFirst.more, true);
  assert.deepEqual(unrestrictedFirst.total, { count: 4, exact: true });
  assert.deepEqual(replay.remainingPositions, [4, 5, 6, 7]);

  assert.deepEqual(await connector.search(inputs[3]), {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
  });
  assert.deepEqual(replay.remainingPositions, [5, 6, 7]);

  const ownerTwoNext = await connector.search(inputs[4]);
  assert.deepEqual(identities(ownerTwoNext), ["two-next"]);
  assert.equal(ownerTwoNext.more, false);
  assert.deepEqual(ownerTwoNext.total, { count: 2, exact: true });
  assert.deepEqual(replay.remainingPositions, [6, 7]);

  const unrestrictedNext = await connector.search(inputs[5]);
  assert.deepEqual(identities(unrestrictedNext), ["all-next"]);
  assert.equal(unrestrictedNext.more, false);
  assert.equal(Object.hasOwn(unrestrictedNext, "total"), false);
  assert.deepEqual(replay.remainingPositions, [7]);

  const ownerOneNext = await connector.search(inputs[6]);
  assert.deepEqual(identities(ownerOneNext), ["one-next-a", "one-next-b"]);
  assert.equal(ownerOneNext.more, false);
  assert.equal(Object.hasOwn(ownerOneNext, "total"), false);
  assert.deepEqual(inputs, originals);
  assert.equal(replay.remainingCount, 0);
  assert.deepEqual(replay.remainingPositions, []);
  assert.doesNotThrow(() => replay.assertComplete());
});
