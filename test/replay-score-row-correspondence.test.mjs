import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { checkConnectorReplayRowEncoding } from "../packages/connectors/src/connector-replay-row-encoding.ts";
import { checkReplayScoreContract } from "../packages/connectors/src/connector-replay-score-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const endpoint = "https://replay.example.test/search";
const source = "synthetic-catalog";
const pageOneText = String.raw`{
  "items": [
    {
      "source": "synthetic-catalog",
      "name": "Café 日本語 Helper",
      "listingUrl": "https://listings.example.test/helper-a",
      "description": "Escaped Unicode: \u65E5\u672C語; literal Unicode: café 🚀",
      "scores": [{ "label": "rank", "value": 4, "max": 10 }]
    },
    {
      "source": "synthetic-catalog",
      "name": "Café 日本語 Helper Plus",
      "listingUrl": "https://listings.example.test/helper-b",
      "description": "Literal Unicode: naïve 工具 🧰",
      "scores": [{ "label": "quality", "value": "strong" }]
    }
  ],
  "more": false
}`;
const emptyPageText = '{"items":[],"more":false}';

const first = {
  source,
  name: "Café 日本語 Helper",
  listingUrl: "https://listings.example.test/helper-a",
  description: "Escaped Unicode: 日本語; literal Unicode: café 🚀",
  scores: [{ label: "rank", value: 4, max: 10 }],
};
const second = {
  source,
  name: "Café 日本語 Helper Plus",
  listingUrl: "https://listings.example.test/helper-b",
  description: "Literal Unicode: naïve 工具 🧰",
  scores: [{ label: "quality", value: "strong" }],
};

function requestUrl(page) {
  const url = new URL(endpoint);
  url.searchParams.set("query", "toolbelt");
  url.searchParams.set("page", String(page));
  return url.href;
}

function fixture() {
  return {
    exchanges: [
      {
        request: { method: "GET", url: requestUrl(1), auth: "none" },
        response: { status: 200, rawText: pageOneText },
      },
      {
        request: { method: "GET", url: requestUrl(2), auth: "none" },
        response: { status: 200, rawText: emptyPageText },
      },
    ],
  };
}

function connectorFactory(fetch) {
  return {
    source,
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const response = await requestJson(fetch, requestUrl(input.page), {
        now: () => 0,
      });
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items)
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Invalid replay page.",
        };
      }
      const results = [];
      let dropped = 0;
      for (const item of body.items) {
        const listing = checkListing(item);
        if (listing === null) dropped += 1;
        else results.push(listing);
      }
      return { ok: true, results, more: body.more, dropped };
    },
  };
}

test("replayed text keeps each source score attached to its listing across Unicode decoding", async () => {
  assert.match(pageOneText, /\\u65E5\\u672C/);
  assert.match(pageOneText, /café 🚀/);
  const replay = createReplayFetch(fixture(), {
    mode: "sequential",
    trackCompletion: true,
  });
  const scoreReport = await checkReplayScoreContract(connectorFactory(replay), [
    {
      id: "unicode-two-listings",
      input: { text: "toolbelt", page: 1 },
      expected: { ok: true, listings: [first, second] },
    },
    {
      id: "empty-page",
      input: { text: "toolbelt", page: 2 },
      expected: { ok: true, listings: [] },
    },
  ]);
  assert.equal(scoreReport.ok, true);
  assert.equal(scoreReport.passed, 2);
  replay.assertComplete();

  const rowReport = await checkConnectorReplayRowEncoding(
    (fetch) => connectorFactory(fetch),
    {
      endpoint,
      page: 1,
      rawText: pageOneText,
      expected: { results: [first, second], dropped: 0, more: false },
    },
  );
  assert.equal(rowReport.ok, true);
  assert.equal(rowReport.checkedRows, 2);

  const emptyRowReport = await checkConnectorReplayRowEncoding(
    (fetch) => connectorFactory(fetch),
    {
      endpoint,
      page: 2,
      rawText: emptyPageText,
      expected: { results: [], dropped: 0, more: false },
    },
  );
  assert.equal(emptyRowReport.ok, true);
  assert.equal(emptyRowReport.checkedRows, 0);
});

test("swapped scores identify the affected listing and score field while retaining the page", async () => {
  const replay = createReplayFetch(fixture(), {
    mode: "sequential",
    trackCompletion: true,
  });
  const scoreReport = await checkReplayScoreContract(connectorFactory(replay), [
    {
      id: "deliberately-swapped",
      input: { text: "toolbelt", page: 1 },
      expected: {
        ok: true,
        listings: [
          { ...first, scores: second.scores },
          { ...second, scores: first.scores },
        ],
      },
    },
    {
      id: "empty-page",
      input: { text: "toolbelt", page: 2 },
      expected: { ok: true, listings: [] },
    },
  ]);
  assert.equal(scoreReport.ok, false);
  assert.deepEqual(
    scoreReport.differences.map(({ page, listing, field }) => ({
      page,
      listing,
      field,
    })),
    [
      { page: 1, listing: first.listingUrl, field: "scores[0].label" },
      { page: 1, listing: first.listingUrl, field: "scores[0].value" },
      { page: 1, listing: first.listingUrl, field: "scores[0].max" },
      { page: 1, listing: second.listingUrl, field: "scores[0].label" },
      { page: 1, listing: second.listingUrl, field: "scores[0].value" },
      { page: 1, listing: second.listingUrl, field: "scores[0].max" },
    ],
  );
  assert.ok(
    scoreReport.differences.every(({ field }) => field.startsWith("scores[")),
  );
  replay.assertComplete();

  const rowReport = await checkConnectorReplayRowEncoding(
    (fetch) => connectorFactory(fetch),
    {
      endpoint,
      page: 1,
      rawText: pageOneText,
      expected: {
        results: [
          { ...first, scores: second.scores },
          { ...second, scores: first.scores },
        ],
        dropped: 0,
        more: false,
      },
    },
  );
  assert.equal(rowReport.ok, false);
  assert.equal(rowReport.outcome, "mismatch");
  assert.deepEqual(
    rowReport.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [
      { row: 1, field: "scores[0].label", kind: "value-mismatch" },
      { row: 1, field: "scores[0].max", kind: "value-mismatch" },
      { row: 1, field: "scores[0].value", kind: "value-mismatch" },
      { row: 2, field: "scores[0].label", kind: "value-mismatch" },
      { row: 2, field: "scores[0].max", kind: "value-mismatch" },
      { row: 2, field: "scores[0].value", kind: "value-mismatch" },
    ],
  );
});
