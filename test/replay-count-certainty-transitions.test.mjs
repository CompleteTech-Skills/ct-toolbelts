import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const endpoint = "https://synthetic.catalog.test/search";
const source = "synthetic-catalog";

function makeListing(name) {
  return {
    source,
    name,
    listingUrl: `https://synthetic.items.test/${name.toLowerCase()}`,
    scores: [{ label: "rank", value: 1 }],
  };
}

function requestUrl(input) {
  const url = new URL(endpoint);
  url.searchParams.set("q", input.text);
  if (input.owner !== undefined) url.searchParams.set("owner", input.owner);
  url.searchParams.set("limit", String(input.limit));
  url.searchParams.set("page", String(input.page));
  return url.href;
}

function exchange(input, body) {
  return {
    request: { method: "GET", url: requestUrl(input), auth: "none" },
    response: { status: 200, body },
  };
}

function makePage(input, accepted, dropped, more, total) {
  return {
    input,
    body: {
      items: [
        ...accepted.map(makeListing),
        ...Array.from({ length: dropped }, () => ({ invalid: true })),
      ],
      more,
      ...(total === undefined ? {} : { total }),
    },
  };
}

function createConnector(fixture) {
  const replay = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = {
    source,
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
        ...(body.total === undefined ? {} : { total: body.total }),
        dropped,
      };
    },
  };
  return { connector, replay };
}

function expectedPage(page) {
  const results = [];
  let dropped = 0;
  for (const item of page.body.items) {
    const listing = checkListing(item);
    if (listing === null) dropped += 1;
    else results.push(listing);
  }
  return {
    ok: true,
    results,
    more: page.body.more,
    ...(page.body.total === undefined ? {} : { total: page.body.total }),
    dropped,
  };
}

async function assertReplayMatchesFixture(pages) {
  const fixture = {
    exchanges: pages.map((page) => exchange(page.input, page.body)),
  };
  const { connector, replay } = createConnector(fixture);
  for (const page of pages) {
    const actual = await connector.search(page.input);
    assert.deepEqual(
      actual,
      expectedPage(page),
      `page ${page.input.page} matches its own fixture`,
    );
    assert.equal(actual.ok, true);
    assert.deepEqual(
      actual.results.map(({ name }) => name),
      page.body.items
        .filter((item) => checkListing(item) !== null)
        .map(({ name }) => name),
    );
    assert.equal(
      actual.dropped,
      page.body.items.length - actual.results.length,
    );
    assert.equal(actual.more, page.body.more);
    assert.equal(
      Object.hasOwn(actual, "total"),
      Object.hasOwn(page.body, "total"),
    );
    if (page.body.total !== undefined)
      assert.deepEqual(actual.total, page.body.total);
  }
  assert.equal(replay.remainingCount, 0);
  assert.doesNotThrow(() => replay.assertComplete());
}

test("offline replay preserves page-local total certainty through approximate, exact, and omitted counts", async () => {
  const makeRun = (owner) => {
    const input = (page) => ({
      text: "certainty",
      ...(owner === undefined ? {} : { owner }),
      limit: 4,
      page,
    });
    return [
      makePage(input(1), ["Alpha", "Beta"], 1, true, {
        count: 4,
        exact: false,
      }),
      makePage(input(2), ["Gamma"], 2, true, { count: 4, exact: true }),
      makePage(input(3), [], 0, false, undefined),
    ];
  };

  const unfiltered = makeRun(undefined);
  const ownerFiltered = makeRun("synthetic-owner");
  for (const pages of [unfiltered, ownerFiltered]) {
    assert.deepEqual(
      pages.slice(0, 2).map(({ body }) => body.total.count),
      [4, 4],
      "approximate and exact observations use the same numeric count",
    );
    assert.deepEqual(
      pages.map(
        ({ body }) =>
          body.items.filter((item) => checkListing(item) === null).length,
      ),
      [1, 2, 0],
      "each fixture page has its own dropped-row count",
    );
    await assertReplayMatchesFixture(pages);
  }

  const { connector } = createConnector({ exchanges: [] });
  await assert.rejects(
    connector.search({
      text: "certainty",
      owner: "unexpected-owner",
      limit: 4,
      page: 1,
    }),
    UnexpectedRequestError,
    "an unrecorded filtered request fails locally",
  );
});
