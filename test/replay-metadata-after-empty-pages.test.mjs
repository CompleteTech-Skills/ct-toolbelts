import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayCombinedTrace } from "../packages/core/src/connector-replay-combined-trace.ts";
import { compareConnectorReplayMetadata } from "../packages/connectors/src/connector-replay-metadata-parity.ts";
import { requestJson } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const endpoint = "https://synthetic.catalog.test/search";
const requests = ["first", "empty", "failed", "recovered"];
const listing = (name, overrides = {}) => ({
  source: "synthetic-catalog",
  name,
  listingUrl: `https://synthetic.items.test/${name.toLowerCase()}`,
  provider: "synthetic-team",
  official: { basis: "publisher" },
  categories: ["testing"],
  scores: [{ label: "fit", value: 0.8 }],
  ...overrides,
});

function requestUrl(step) {
  const url = new URL(endpoint);
  url.searchParams.set("fixture-step", step);
  return url.href;
}

function savedReplay(finalResults) {
  const firstListing = listing("Repeated");
  return {
    exchanges: [
      {
        request: { method: "GET", url: requestUrl("first"), auth: "none" },
        response: {
          status: 200,
          body: { results: [firstListing], more: true },
        },
      },
      {
        request: { method: "GET", url: requestUrl("empty"), auth: "none" },
        response: { status: 200, body: { results: [], more: true } },
      },
      {
        request: { method: "GET", url: requestUrl("failed"), auth: "none" },
        response: { status: 429, body: { error: "synthetic limit" } },
      },
      {
        request: {
          method: "GET",
          url: requestUrl("recovered"),
          auth: "none",
        },
        response: {
          status: 200,
          body: {
            results: [listing("Other"), ...finalResults],
            more: false,
            total: { count: 2, exact: true },
          },
        },
      },
    ],
  };
}

function makeConnector(fetch) {
  return {
    async search(input) {
      const response = await requestJson(fetch, requestUrl(input.text), {
        now: () => 0,
      });
      if (!response.ok) return response;
      if (
        typeof response.body !== "object" ||
        response.body === null ||
        !Array.isArray(response.body.results) ||
        typeof response.body.more !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Synthetic fixture response was malformed.",
        };
      }
      return {
        ok: true,
        results: response.body.results,
        more: response.body.more,
        dropped: 0,
        ...(response.body.total === undefined
          ? {}
          : { total: response.body.total }),
      };
    },
  };
}

async function capture(saved) {
  const fetch = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = makeConnector(fetch);
  const results = [];
  for (const step of requests) {
    results.push(await connector.search({ text: step }));
  }
  fetch.assertComplete();
  return results;
}

function compareCapturedMetadata(first, second, occurrence) {
  const captures = [first, second];
  return compareConnectorReplayMetadata(
    (_fetch, replay) => ({
      async search() {
        return captures[replay - 1][occurrence];
      },
    }),
    {},
    {},
    { text: "captured synthetic result" },
  );
}

test("metadata after an empty page, typed failure, and recovery stays observable", async () => {
  const baseline = await capture(savedReplay([listing("Repeated")]));
  const unchanged = await capture(savedReplay([listing("Repeated")]));

  assert.deepEqual(
    baseline.map((result) => result.ok),
    [true, true, false, true],
  );
  assert.deepEqual(baseline[2], {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
  });
  assert.deepEqual(compareConnectorReplayCombinedTrace(baseline, unchanged), {
    equal: true,
  });
  assert.deepEqual(await compareCapturedMetadata(baseline, unchanged, 3), {
    equal: true,
  });

  const metadataChanges = [
    ["provider", "different-team", "results[1].provider"],
    ["official", { basis: "community" }, "results[1].official.basis"],
    ["categories", ["documentation"], "results[1].categories[0]"],
  ];
  for (const [field, value, expectedField] of metadataChanges) {
    const changed = await capture(
      savedReplay([listing("Repeated", { [field]: value })]),
    );
    assert.deepEqual(compareConnectorReplayCombinedTrace(baseline, changed), {
      equal: true,
    });
    assert.deepEqual(await compareCapturedMetadata(baseline, changed, 3), {
      equal: false,
      difference: { position: 2, field: expectedField },
    });
  }

  const missing = await capture(savedReplay([]));
  assert.deepEqual(compareConnectorReplayCombinedTrace(baseline, missing), {
    equal: false,
    difference: { request: 4, fields: ["listings"] },
  });
  assert.deepEqual(await compareCapturedMetadata(baseline, missing, 3), {
    equal: false,
    difference: { position: 2, field: "results[1]" },
  });
});
