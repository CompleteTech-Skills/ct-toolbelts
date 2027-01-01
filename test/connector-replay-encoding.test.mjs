import assert from "node:assert/strict";
import test from "node:test";
import { assertConnectorReplayEncoding } from "../packages/connectors/src/connector-replay-encoding.ts";
import {
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";

const endpoint = "https://catalog.example.test/search";
const queryParameter = "query";
const owner = "sample-owner";
const cases = [
  ["literal+plus", "id-literal-plus"],
  ["space term", "id-space"],
  ["amp&ersand", "id-ampersand"],
  ["percent%text", "id-percent"],
  ["repeat repeat", "id-repeated"],
  ["日本語", "id-non-latin"],
];

function syntheticConnectorFactory(fetch, options = {}) {
  return {
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = new URL(endpoint);
      const term = options.changeDecodedValue
        ? `${input.text} changed`
        : input.text;
      url.searchParams.set(queryParameter, term);
      if (input.owner !== undefined) url.searchParams.set("owner", input.owner);
      url.searchParams.set("page", String(input.page));
      const response = await requestJson(fetch, url.href, { now: () => 0 });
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
          message: "Invalid synthetic response.",
        };
      }
      return {
        ok: true,
        results: body.items.map(({ id }) => ({
          source: "synthetic-catalog",
          name: id,
          listingUrl: `https://items.example.test/${id}`,
          scores: [],
        })),
        more: body.more,
        dropped: 0,
      };
    },
  };
}

test("checks intact query terms, owner filtering, and a paginated continuation", async () => {
  const report = await assertConnectorReplayEncoding(
    (fetch) => syntheticConnectorFactory(fetch),
    { endpoint, queryParameter, owner },
  );
  assert.deepEqual(report, {
    checkedTerms: 6,
    checkedPages: 7,
    owner,
  });
});

test("rejects a fixture when the connector changes the decoded query value", async () => {
  await assert.rejects(
    assertConnectorReplayEncoding(
      (fetch) => syntheticConnectorFactory(fetch, { changeDecodedValue: true }),
      { endpoint, queryParameter, owner },
    ),
    /No saved exchange matches this request/,
  );
});
