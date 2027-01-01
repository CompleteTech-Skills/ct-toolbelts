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

test("indexes interleaved pages once while preserving each page's sequential order", async () => {
  const pages = Array.from(
    { length: 24 },
    (_, page) => `https://example.invalid/catalog?page=${page}&q=tools`,
  );
  let fixtureUrlCalls = 0;
  const measuredUrl = (url) => ({
    toString() {
      fixtureUrlCalls += 1;
      return url;
    },
  });
  const exchanges = pages.flatMap((url, page) => [
    exchange(measuredUrl(url), { status: 200, body: { page, attempt: 1 } }),
    exchange(measuredUrl(url), { status: 201, body: { page, attempt: 2 } }),
  ]);
  const replay = createReplayFetch({ exchanges }, { mode: "sequential" });
  assert.equal(fixtureUrlCalls, exchanges.length);
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    for (let page = pages.length - 1; page >= 0; page -= 1) {
      const response = await call(replay, `${pages[page]}#ignored`);
      assert.equal(response.status, attempt === 1 ? 200 : 201);
      assert.deepEqual(JSON.parse(await response.text()), { page, attempt });
    }
  }
  assert.equal(fixtureUrlCalls, exchanges.length);
});

test("holes, invalid fixture URLs, and unmatched requests retain positions and matching behavior", async () => {
  const url = "https://example.invalid/items?b=2&a=1";
  const exchanges = [];
  exchanges[1] = exchange("not a URL", {
    status: 200,
    body: { invalid: true },
  });
  exchanges[3] = exchange(url, { status: 200, body: { ok: true } });
  exchanges.length = 6;
  const replay = createReplayFetch(
    { exchanges },
    { mode: "sequential", trackCompletion: true },
  );

  assert.deepEqual(replay.remainingPositions, [2, 4]);
  await assert.rejects(
    call(replay, "https://example.invalid/missing"),
    UnexpectedRequestError,
  );
  assert.deepEqual(replay.remainingPositions, [2, 4]);
  const response = await call(
    replay,
    "https://example.invalid/items?a=1&b=2#fragment",
  );
  assert.deepEqual(JSON.parse(await response.text()), { ok: true });
  assert.deepEqual(replay.remainingPositions, [2]);
  assert.throws(replay.assertComplete, /unused fixture positions: 2/);
});

test("a bad response consumes its exchange and the next identical request retries the next one", async () => {
  const url = "https://example.invalid/retry?page=1";
  const replay = createReplayFetch(
    {
      exchanges: [
        exchange(url, { status: 200, rawText: "not-json" }),
        exchange(url, { status: 200, body: { ok: true } }),
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );

  const fetch = (requested, init) => replay(requested, init);
  const first = await requestJson(fetch, url, { now: () => 0 });
  assert.deepEqual(first, {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });
  assert.deepEqual(replay.remainingPositions, [2]);
  assert.deepEqual(await requestJson(fetch, url, { now: () => 0 }), {
    ok: true,
    body: { ok: true },
  });
  assert.deepEqual(replay.remainingPositions, []);
  assert.doesNotThrow(() => replay.assertComplete());
});
