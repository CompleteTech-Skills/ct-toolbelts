import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const call = (fetch, url) =>
  fetch(url, { method: "GET", headers: {}, redirect: "error" });

const exchange = (url, response) => ({
  request: { method: "GET", url, auth: "none" },
  response,
});

const tracked = (exchanges) =>
  createReplayFetch(
    { exchanges },
    { mode: "sequential", trackCompletion: true },
  );

test("successive pages preserve distinct content types, pagination hints, and mixed-case lookup", async () => {
  const page1Url = "https://example.invalid/catalog?page=1";
  const page2Url = "https://example.invalid/catalog?page=2";
  const page3Url = "https://example.invalid/catalog?page=3";
  const replay = tracked([
    exchange(page1Url, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Link: '<https://example.invalid/catalog?page=2>; rel="next"',
        "X-Next-Page": "2",
        "X-Total-Count": "3",
      },
      body: { items: ["alpha"] },
    }),
    exchange(page2Url, {
      status: 200,
      headers: {
        "content-type": "application/vnd.example.page+json",
        LINK: '<https://example.invalid/catalog?page=3>; rel="next"',
        "x-next-page": "3",
      },
      body: { items: ["beta"] },
    }),
    exchange(page3Url, {
      status: 200,
      headers: {
        "CONTENT-TYPE": "application/json",
        "x-retry-hint": "none",
      },
      body: { items: ["gamma"] },
    }),
  ]);

  assert.equal(replay.remainingCount, 3);
  assert.deepEqual(replay.remainingPositions, [1, 2, 3]);

  const first = await call(replay, page1Url);
  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [2, 3]);

  const second = await call(replay, page2Url);
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [3]);

  const third = await call(replay, page3Url);
  assert.equal(replay.remainingCount, 0);
  assert.deepEqual(replay.remainingPositions, []);
  assert.doesNotThrow(() => replay.assertComplete());

  // Reading later responses must not mutate or obscure earlier response metadata.
  assert.equal(first.status, 200);
  assert.equal(
    first.headers.get("content-type"),
    "application/json; charset=utf-8",
  );
  assert.equal(
    first.headers.get("CONTENT-TYPE"),
    "application/json; charset=utf-8",
  );
  assert.equal(
    first.headers.get("lInK"),
    '<https://example.invalid/catalog?page=2>; rel="next"',
  );
  assert.equal(first.headers.get("x-next-page"), "2");
  assert.equal(first.headers.get("X-Total-Count"), "3");
  assert.equal(first.headers.get("Retry-After"), null);
  assert.equal(first.headers.get("x-retry-hint"), null);

  assert.equal(second.status, 200);
  assert.equal(
    second.headers.get("CoNtEnT-tYpE"),
    "application/vnd.example.page+json",
  );
  assert.equal(
    second.headers.get("link"),
    '<https://example.invalid/catalog?page=3>; rel="next"',
  );
  assert.equal(second.headers.get("X-NEXT-PAGE"), "3");
  assert.equal(second.headers.get("x-total-count"), null);
  assert.equal(second.headers.get("retry-after"), null);

  assert.equal(third.status, 200);
  assert.equal(third.headers.get("Content-Type"), "application/json");
  assert.equal(third.headers.get("link"), null);
  assert.equal(third.headers.get("x-next-page"), null);
  assert.equal(third.headers.get("X-Retry-Hint"), "none");

  assert.deepEqual(JSON.parse(await third.text()), { items: ["gamma"] });
  assert.deepEqual(JSON.parse(await second.text()), { items: ["beta"] });
  assert.deepEqual(JSON.parse(await first.text()), { items: ["alpha"] });

  // Re-check earlier headers after all bodies have been consumed.
  assert.equal(first.headers.get("x-next-page"), "2");
  assert.equal(
    second.headers.get("content-type"),
    "application/vnd.example.page+json",
  );
});

test("empty bodies preserve response metadata while missing values stay absent", async () => {
  const omittedUrl = "https://example.invalid/empty/omitted";
  const rawEmptyUrl = "https://example.invalid/empty/raw";
  const noHeadersUrl = "https://example.invalid/empty/no-headers";
  const replay = tracked([
    exchange(omittedUrl, {
      status: 204,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Next-Page": "4",
        "Retry-After": "0",
      },
    }),
    exchange(rawEmptyUrl, {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        Link: '<https://example.invalid/empty/next>; rel="next"',
        "X-Non-String": 42,
        "X-Null-Value": null,
      },
      rawText: "",
    }),
    exchange(noHeadersUrl, {
      status: 204,
    }),
  ]);

  const omitted = await call(replay, omittedUrl);
  const rawEmpty = await call(replay, rawEmptyUrl);
  const noHeaders = await call(replay, noHeadersUrl);

  assert.equal(omitted.status, 204);
  assert.equal(
    omitted.headers.get("content-type"),
    "text/plain; charset=utf-8",
  );
  assert.equal(omitted.headers.get("X-NEXT-PAGE"), "4");
  assert.equal(omitted.headers.get("rEtRy-AfTeR"), "0");
  assert.equal(omitted.headers.get("x-missing"), null);
  assert.equal(await omitted.text(), "");
  assert.equal(omitted.headers.get("x-next-page"), "4");

  assert.equal(rawEmpty.status, 200);
  assert.equal(rawEmpty.headers.get("CONTENT-TYPE"), "application/json");
  assert.equal(
    rawEmpty.headers.get("Link"),
    '<https://example.invalid/empty/next>; rel="next"',
  );
  // Non-string header values are not coerced and stay absent.
  assert.equal(rawEmpty.headers.get("x-non-string"), null);
  assert.equal(rawEmpty.headers.get("x-null-value"), null);
  assert.equal(rawEmpty.headers.get("retry-after"), null);
  assert.equal(await rawEmpty.text(), "");

  assert.equal(noHeaders.status, 204);
  assert.equal(noHeaders.headers.get("Content-Type"), null);
  assert.equal(noHeaders.headers.get("link"), null);
  assert.equal(noHeaders.headers.get("retry-after"), null);
  assert.equal(await noHeaders.text(), "");

  assert.doesNotThrow(() => replay.assertComplete());
});

test("failed page followed by successful retry delivers distinct headers and tracks consumption", async () => {
  const url = "https://example.invalid/catalog?page=2";
  const replay = tracked([
    exchange(url, {
      status: 429,
      headers: {
        "Content-Type": "application/problem+json",
        "Retry-After": "15",
        "X-Attempt": "1",
      },
      body: { error: "rate_limited" },
    }),
    exchange(url, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Link: '<https://example.invalid/catalog?page=3>; rel="next"',
        "X-Attempt": "2",
      },
      body: { items: ["delta"] },
    }),
  ]);

  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [1, 2]);

  // An unexpected request must not consume either exchange.
  await assert.rejects(
    call(replay, "https://example.invalid/catalog?page=99"),
    UnexpectedRequestError,
  );
  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [1, 2]);

  const failed = await call(replay, url);
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [2]);
  assert.throws(replay.assertComplete, /unused fixture positions: 2/);

  const retried = await call(replay, url);
  assert.equal(replay.remainingCount, 0);
  assert.deepEqual(replay.remainingPositions, []);
  assert.doesNotThrow(() => replay.assertComplete());

  // Failed response keeps its original headers even after the retry response is read.
  assert.equal(failed.status, 429);
  assert.equal(failed.headers.get("content-type"), "application/problem+json");
  assert.equal(failed.headers.get("retry-after"), "15");
  assert.equal(failed.headers.get("x-attempt"), "1");
  assert.equal(failed.headers.get("link"), null);
  assert.deepEqual(JSON.parse(await failed.text()), { error: "rate_limited" });

  assert.equal(retried.status, 200);
  assert.equal(
    retried.headers.get("Content-Type"),
    "application/json; charset=utf-8",
  );
  assert.equal(retried.headers.get("RETRY-AFTER"), null);
  assert.equal(retried.headers.get("X-Attempt"), "2");
  assert.equal(
    retried.headers.get("link"),
    '<https://example.invalid/catalog?page=3>; rel="next"',
  );
  assert.deepEqual(JSON.parse(await retried.text()), { items: ["delta"] });

  // Exhausted sequence rejects any further request without side effects.
  await assert.rejects(call(replay, url), UnexpectedRequestError);
  assert.equal(replay.remainingCount, 0);
});

test("requestJson consumes mixed-case retry-after on failure and clears it on retry", async () => {
  const url = "https://example.invalid/search?q=widget&page=1";
  const replay = tracked([
    exchange(url, {
      status: 429,
      headers: {
        "Content-Type": "application/problem+json",
        "Retry-After": "12",
      },
      body: { error: "too_many_requests" },
    }),
    exchange(url, {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "X-Next-Page": "2",
      },
      body: { results: [{ id: "w-1" }] },
    }),
  ]);
  const options = { now: () => 1_000 };

  const failed = await requestJson(replay, url, options);
  assert.deepEqual(failed, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: 13_000,
  });
  assert.equal(replay.remainingCount, 1);

  const succeeded = await requestJson(replay, url, options);
  assert.deepEqual(succeeded, {
    ok: true,
    body: { results: [{ id: "w-1" }] },
  });
  assert.equal(replay.remainingCount, 0);
  assert.doesNotThrow(() => replay.assertComplete());
});

test("mutating source fixture headers after creation does not alter replayed metadata", async () => {
  const url = "https://example.invalid/snapshot";
  const headers = {
    "Content-Type": "application/json",
    "X-Next-Page": "2",
  };
  const fixture = {
    exchanges: [
      exchange(url, {
        status: 200,
        headers,
        body: { ok: true },
      }),
    ],
  };
  const replay = createReplayFetch(fixture, { mode: "reuse" });

  headers["Content-Type"] = "text/html";
  headers["X-Next-Page"] = "999";
  headers["Retry-After"] = "60";

  const first = await call(replay, url);
  const second = await call(replay, url);
  assert.equal(first.headers.get("content-type"), "application/json");
  assert.equal(first.headers.get("x-next-page"), "2");
  assert.equal(first.headers.get("retry-after"), null);
  assert.equal(second.headers.get("content-type"), "application/json");
  assert.equal(second.headers.get("x-next-page"), "2");
  assert.equal(second.headers.get("retry-after"), null);
  assert.equal(replay.remainingCount, undefined);
  assert.equal(replay.assertComplete, undefined);
});
