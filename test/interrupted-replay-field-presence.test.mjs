import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { compareReplayPagesFieldPresence } from "../packages/connectors/src/connector-replay-field-presence.ts";
import { createReplayInterruptionFixture } from "../packages/connectors/src/connector-replay-interruption-contract.ts";

const endpoint = "https://catalog.example.test/search";
const requestUrl = (page) => {
  const url = new URL(endpoint);
  url.searchParams.set("q", "interrupted");
  url.searchParams.set("page", String(page));
  return url.href;
};

const firstListing = {
  source: "synthetic-catalog",
  name: "First",
  listingUrl: "https://items.example.test/first",
  description: "First completed page",
  scores: [{ label: "quality", value: 0, max: 0 }],
  provider: "",
  tags: [],
  categories: [],
  available: false,
};

const secondListing = {
  source: "synthetic-catalog",
  name: "Second",
  listingUrl: "https://items.example.test/second",
  scores: [{ label: "quality", value: 0, max: 0 }],
  provider: "Synthetic Provider",
  tags: ["replay"],
  available: false,
};

function createSyntheticConnector(fetch) {
  return {
    async search(page, signal) {
      const response = await requestJson(fetch, requestUrl(page), {
        now: () => 1_800_000_000_000,
        signal,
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

      const results = [];
      let dropped = 0;
      for (const item of body.items) {
        const listing = checkListing(item);
        if (listing === null) {
          dropped += 1;
          continue;
        }
        // These source fields are intentionally represented by the synthetic
        // connector so empty lists and false markers remain comparable too.
        for (const field of ["tags", "categories", "available"]) {
          if (Object.hasOwn(item, field)) listing[field] = item[field];
        }
        results.push(listing);
      }
      return {
        ok: true,
        results,
        more: body.hasNext,
        dropped,
      };
    },
  };
}

function pageFixture(page, items, hasNext, pause) {
  return createReplayInterruptionFixture({
    url: requestUrl(page),
    ...(pause === undefined ? {} : { pause }),
    status: 200,
    body: { items, hasNext },
  });
}

async function runCompletePages(first, second) {
  const firstResult = await createSyntheticConnector(first.fetch).search(1);
  const secondResult = await createSyntheticConnector(second.fetch).search(2);
  assert.equal(firstResult.ok, true);
  assert.equal(secondResult.ok, true);
  return [
    { page: 1, results: firstResult.results },
    { page: 2, results: secondResult.results },
  ];
}

test("interrupted page replay preserves completed field presence and rows", async () => {
  const referencePages = await runCompletePages(
    pageFixture(1, [firstListing], true),
    pageFixture(2, [secondListing], false),
  );

  const firstPage = pageFixture(1, [firstListing], true);
  const interruptedPage = pageFixture(2, [secondListing], false, "during-body");
  const connector = createSyntheticConnector(async (...args) => {
    const page = new URL(args[0]).searchParams.get("page");
    return (page === "1" ? firstPage : interruptedPage).fetch(...args);
  });
  const completed = [];
  const firstResult = await connector.search(1);
  assert.equal(firstResult.ok, true);
  completed.push({ page: 1, results: firstResult.results });

  const controller = new AbortController();
  const interrupted = connector.search(2, controller.signal);
  assert.deepEqual(interruptedPage.requestsStarted, [requestUrl(2)]);
  assert.deepEqual(interruptedPage.requestsSettled, []);
  controller.abort(new Error("stop during page two body"));
  const failure = await interrupted;

  assert.deepEqual(failure, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
  assert.deepEqual(completed, [{ page: 1, results: firstResult.results }]);
  assert.deepEqual(interruptedPage.requestsSettled, [
    { url: requestUrl(2), outcome: "aborted" },
  ]);

  // The failed request cannot append any rows. A new run uses a fresh fixture.
  const retryPage = pageFixture(2, [secondListing], false);
  const retryResult = await createSyntheticConnector(retryPage.fetch).search(2);
  assert.equal(retryResult.ok, true);
  completed.push({ page: 2, results: retryResult.results });
  assert.deepEqual(retryPage.requestsStarted, [requestUrl(2)]);
  assert.deepEqual(retryPage.requestsSettled, [
    { url: requestUrl(2), outcome: "completed" },
  ]);

  assert.deepEqual(compareReplayPagesFieldPresence(referencePages, completed), {
    equal: true,
    pagesChecked: 2,
    listingsChecked: 2,
    differences: [],
  });
  assert.equal(Object.hasOwn(completed[0].results[0], "description"), true);
  assert.equal(Object.hasOwn(completed[0].results[0], "sourceVersion"), false);
  assert.equal(completed[0].results[0].provider, "");
  assert.deepEqual(completed[0].results[0].tags, []);
  assert.deepEqual(completed[0].results[0].categories, []);
  assert.equal(completed[0].results[0].available, false);
  assert.deepEqual(completed[0].results[0].scores, [
    { label: "quality", value: 0, max: 0 },
  ]);
  assert.equal(Object.hasOwn(completed[1].results[0], "categories"), false);
  assert.equal(completed[1].results.length, 1);
  assert.deepEqual(firstPage.requestsSettled, [
    { url: requestUrl(1), outcome: "completed" },
  ]);
});
