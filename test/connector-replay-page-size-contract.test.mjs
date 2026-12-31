import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { exerciseReplayPageSizes } from "../packages/connectors/src/replay-page-size.ts";

const endpoint = "https://catalog.example.test/search";
const query = "shared query";
const owner = "sample-owner";

function requestUrl(input) {
  const url = new URL(endpoint);
  url.searchParams.set("q", input.text);
  url.searchParams.set("owner", input.owner);
  url.searchParams.set("limit", String(input.limit));
  url.searchParams.set("page", String(input.page));
  return url.href;
}

function listing(name) {
  return {
    source: "synthetic-catalog",
    name,
    listingUrl: `https://items.example.test/${name.toLowerCase().replaceAll(" ", "-")}`,
    scores: [{ label: "match", value: 1 }],
  };
}

function exchange(input, status, body) {
  return {
    request: {
      method: "GET",
      url: requestUrl(input),
      auth: "none",
    },
    response: { status, body },
  };
}

function factory(fetch) {
  return {
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const response = await requestJson(fetch, requestUrl(input), {
        now: () => 1_800_000_000_000,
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
      return {
        ok: true,
        results: body.items.map(checkListing).filter((item) => item !== null),
        more: body.hasNext,
        dropped: 0,
      };
    },
  };
}

const shortPage = { text: query, owner, limit: 2, page: 1 };
const fullFinalPage = { text: query, owner, limit: 2, page: 2 };
const emptyPage = { text: query, owner, limit: 3, page: 1 };
const failedPage = { text: query, owner, limit: 3, page: 2 };
const saved = {
  exchanges: [
    exchange(shortPage, 200, {
      items: [listing("Short result")],
      hasNext: true,
    }),
    exchange(fullFinalPage, 200, {
      items: [listing("Final one"), listing("Final two")],
      hasNext: false,
    }),
    exchange(emptyPage, 200, { items: [], hasNext: true }),
    exchange(failedPage, 503, { error: "synthetic outage" }),
  ],
};
const cases = [
  {
    input: shortPage,
    expected: {
      ok: true,
      results: [listing("Short result")],
      more: true,
      dropped: 0,
    },
  },
  {
    input: fullFinalPage,
    expected: {
      ok: true,
      results: [listing("Final one"), listing("Final two")],
      more: false,
      dropped: 0,
    },
  },
  {
    input: emptyPage,
    expected: { ok: true, results: [], more: true, dropped: 0 },
  },
  {
    input: failedPage,
    expected: {
      ok: false,
      kind: "offline",
      message: "The source could not be reached.",
    },
  },
];

test("page-size replay consumes matching responses in either request order", async () => {
  assert.deepEqual(await exerciseReplayPageSizes(factory, saved, cases), {
    ok: true,
    checked: 8,
    mismatches: [],
  });
});

test("page-size replay reports a mismatch with requested page and limit", async () => {
  const alteredCases = cases.map((entry) => ({ ...entry }));
  alteredCases[0] = {
    ...alteredCases[0],
    expected: { ...alteredCases[0].expected, more: false },
  };
  const report = await exerciseReplayPageSizes(factory, saved, alteredCases);
  assert.equal(report.ok, false);
  assert.deepEqual(report.mismatches, [
    { page: 1, limit: 2, field: "result.more" },
    { page: 1, limit: 2, field: "result.more" },
  ]);
});
