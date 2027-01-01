import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayInterruptionFixture } from "../packages/connectors/src/connector-replay-interruption-contract.ts";

const endpoint = "https://catalog.example.test/search";
const requestUrl = (text) => {
  const url = new URL(endpoint);
  url.searchParams.set("q", text);
  url.searchParams.set("page", "1");
  return url.href;
};

const minimalListing = {
  source: "synthetic-catalog",
  name: "Amber",
  listingUrl: "https://items.example.test/amber",
  scores: [{ label: "quality", value: 0 }],
};

function createSyntheticConnector(fetchForQuery) {
  return {
    async search(text, signal) {
      const response = await requestJson(
        fetchForQuery(text),
        requestUrl(text),
        { now: () => 1_800_000_000_000, signal },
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
        more: body.hasNext,
        dropped,
        ...(body.total === undefined ? {} : { total: body.total }),
      };
    },
  };
}

function fixture(text, body, pause) {
  return createReplayInterruptionFixture({
    url: requestUrl(text),
    ...(pause === undefined ? {} : { pause }),
    status: 200,
    body,
  });
}

const completeBody = { items: [minimalListing], hasNext: false };
const emptyBody = { items: [], hasNext: false };

test("aborted response body cannot affect complete connector replay results", async () => {
  const interrupted = fixture("amber", completeBody, "during-body");
  const concurrentEmpty = fixture("empty", emptyBody);
  const initialConnector = createSyntheticConnector((text) =>
    text === "amber" ? interrupted.fetch : concurrentEmpty.fetch,
  );
  const controller = new AbortController();

  const cancelled = initialConnector.search("amber", controller.signal);
  assert.deepEqual(interrupted.requestsStarted, [requestUrl("amber")]);
  assert.deepEqual(interrupted.requestsSettled, []);

  const emptyResult = await initialConnector.search("empty");
  assert.deepEqual(emptyResult, {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
  assert.deepEqual(concurrentEmpty.requestsSettled, [
    { url: requestUrl("empty"), outcome: "completed" },
  ]);

  controller.abort(new Error("cancel only the amber request"));
  assert.deepEqual(await cancelled, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
  assert.deepEqual(interrupted.requestsSettled, [
    { url: requestUrl("amber"), outcome: "aborted" },
  ]);

  // Let the old fixture finish its gate after abort. Its late completion must
  // neither change its settlement nor be visible to the retry.
  interrupted.release();

  const retryFixture = fixture("amber", completeBody);
  const retryConnector = createSyntheticConnector((text) =>
    text === "amber" ? retryFixture.fetch : concurrentEmpty.fetch,
  );
  const retryResult = await retryConnector.search("amber");

  const freshAmber = fixture("amber", completeBody);
  const freshEmpty = fixture("empty", emptyBody);
  const freshConnector = createSyntheticConnector((text) =>
    text === "amber" ? freshAmber.fetch : freshEmpty.fetch,
  );
  const freshAmberResult = await freshConnector.search("amber");
  const freshEmptyResult = await freshConnector.search("empty");

  assert.deepEqual(retryResult, freshAmberResult);
  assert.deepEqual(emptyResult, freshEmptyResult);
  assert.deepEqual(retryResult, {
    ok: true,
    results: [
      {
        source: "synthetic-catalog",
        name: "Amber",
        listingUrl: "https://items.example.test/amber",
        scores: [{ label: "quality", value: 0 }],
      },
    ],
    more: false,
    dropped: 0,
  });
  assert.equal("description" in retryResult.results[0], false);
  assert.equal("provider" in retryResult.results[0], false);
  assert.equal("total" in retryResult, false);
  assert.deepEqual(retryFixture.requestsStarted, [requestUrl("amber")]);
  assert.deepEqual(retryFixture.requestsSettled, [
    { url: requestUrl("amber"), outcome: "completed" },
  ]);
  assert.deepEqual(freshAmber.requestsSettled, [
    { url: requestUrl("amber"), outcome: "completed" },
  ]);
  assert.deepEqual(freshEmpty.requestsSettled, [
    { url: requestUrl("empty"), outcome: "completed" },
  ]);
  assert.deepEqual(interrupted.requestsSettled, [
    { url: requestUrl("amber"), outcome: "aborted" },
  ]);
});
