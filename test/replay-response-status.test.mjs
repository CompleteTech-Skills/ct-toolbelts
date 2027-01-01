import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const call = (fetch, url) =>
  fetch(url, { method: "GET", headers: {}, redirect: "error" });

const makeExchange = (url, response) => ({
  request: { method: "GET", url, auth: "none" },
  response,
});

const tracked = (fixture) =>
  createReplayFetch(fixture, { mode: "sequential", trackCompletion: true });

const invalidResponseError = (error) =>
  error instanceof UnexpectedRequestError &&
  error.message === "Saved exchange has an invalid response.";

test("malformed and out-of-range statuses are rejected without consuming the exchange", async (t) => {
  const targetUrl = "https://example.invalid/items";
  const otherUrl = "https://example.invalid/other";
  const badResponses = [
    ["missing status", { body: { ok: true } }],
    ["undefined status", { status: undefined, body: { ok: true } }],
    ["null status", { status: null, body: { ok: true } }],
    ["empty string status", { status: "", body: { ok: true } }],
    ["numeric string status", { status: "200", body: { ok: true } }],
    ["non-numeric string status", { status: "ok", body: { ok: true } }],
    ["boolean status", { status: true, body: { ok: true } }],
    [
      "unconvertible object status",
      {
        status: {
          valueOf() {
            throw new Error("should not coerce");
          },
        },
        body: { ok: true },
      },
    ],
    ["fractional status", { status: 200.5, body: { ok: true } }],
    ["NaN status", { status: Number.NaN, body: { ok: true } }],
    [
      "Infinity status",
      { status: Number.POSITIVE_INFINITY, body: { ok: true } },
    ],
    [
      "-Infinity status",
      { status: Number.NEGATIVE_INFINITY, body: { ok: true } },
    ],
    ["zero status", { status: 0, body: { ok: true } }],
    ["negative status", { status: -200, body: { ok: true } }],
    ["below range status (99)", { status: 99, body: { ok: true } }],
    ["above range status (600)", { status: 600, body: { ok: true } }],
    ["four-digit status (1000)", { status: 1000, body: { ok: true } }],
  ];

  for (const [label, badResponse] of badResponses) {
    await t.test(label, async () => {
      const replay = tracked({
        exchanges: [
          makeExchange(targetUrl, badResponse),
          makeExchange(targetUrl, { status: 200, body: { seq: 2 } }),
          makeExchange(otherUrl, { status: 200, body: { unrelated: true } }),
        ],
      });

      assert.equal(replay.remainingCount, 3);
      assert.deepEqual(replay.remainingPositions, [1, 2, 3]);

      await assert.rejects(call(replay, targetUrl), invalidResponseError);
      assert.equal(replay.remainingCount, 3);
      assert.deepEqual(replay.remainingPositions, [1, 2, 3]);
      assert.throws(
        () => replay.assertComplete(),
        /unused fixture positions: 1, 2, 3/,
      );

      // Rejected fixture remains at position 1 even under repeated attempts.
      await assert.rejects(call(replay, targetUrl), invalidResponseError);
      assert.equal(replay.remainingCount, 3);
      assert.deepEqual(replay.remainingPositions, [1, 2, 3]);

      // Concurrent calls also reject without consuming either exchange for targetUrl.
      const concurrent = await Promise.allSettled([
        call(replay, targetUrl),
        call(replay, targetUrl),
      ]);
      for (const outcome of concurrent) {
        assert.equal(outcome.status, "rejected");
        assert.ok(invalidResponseError(outcome.reason));
      }
      assert.equal(replay.remainingCount, 3);
      assert.deepEqual(replay.remainingPositions, [1, 2, 3]);

      // Unrelated request still replays and leaves positions 1 and 2 unused.
      const other = await call(replay, otherUrl);
      assert.equal(other.status, 200);
      assert.deepEqual(JSON.parse(await other.text()), { unrelated: true });
      assert.equal(replay.remainingCount, 2);
      assert.deepEqual(replay.remainingPositions, [1, 2]);
      assert.throws(
        () => replay.assertComplete(),
        /unused fixture positions: 1, 2/,
      );
    });
  }
});

test("valid success, rate-limit, unavailable, and boundary statuses preserve classification and body behavior", async () => {
  const url = "https://example.invalid/search";
  const now = () => 1_700_000_000_000;
  const replay = tracked({
    exchanges: [
      makeExchange(url, { status: 200, body: { items: ["a"] } }),
      makeExchange(url, {
        status: 429,
        headers: { "retry-after": "15" },
        body: { error: "rate_limited" },
      }),
      makeExchange(url, { status: 503, body: { error: "down" } }),
      makeExchange(url, { status: 401, body: { error: "auth" } }),
      makeExchange(url, { status: 202, rawText: "plain raw text" }),
      makeExchange(url, { status: 204 }),
      makeExchange(url, { status: 100 }),
      makeExchange(url, { status: 599 }),
    ],
  });

  assert.deepEqual(await requestJson(replay, url, { now }), {
    ok: true,
    body: { items: ["a"] },
  });
  assert.deepEqual(await requestJson(replay, url, { now }), {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: now() + 15_000,
  });
  assert.deepEqual(await requestJson(replay, url, { now }), {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
  assert.deepEqual(await requestJson(replay, url, { now }), {
    ok: false,
    kind: "sign-in-needed",
    message: "The source requires sign-in.",
  });

  const raw = await call(replay, url);
  assert.equal(raw.status, 202);
  assert.equal(await raw.text(), "plain raw text");

  const empty = await call(replay, url);
  assert.equal(empty.status, 204);
  assert.equal(await empty.text(), "");

  const low = await call(replay, url);
  assert.equal(low.status, 100);
  assert.equal(await low.text(), "");

  const high = await call(replay, url);
  assert.equal(high.status, 599);
  assert.equal(await high.text(), "");

  assert.equal(replay.remainingCount, 0);
  assert.deepEqual(replay.remainingPositions, []);
  assert.doesNotThrow(() => replay.assertComplete());
});

test("reusable mode rejects malformed statuses and replays valid statuses repeatedly", async () => {
  const badUrl = "https://example.invalid/bad";
  const goodUrl = "https://example.invalid/good";
  const fixture = {
    exchanges: [
      makeExchange(badUrl, { status: "503", body: { error: "bad" } }),
      makeExchange(goodUrl, { status: 429, headers: { "retry-after": "5" } }),
    ],
  };

  for (const replay of [
    createReplayFetch(fixture),
    createReplayFetch(fixture, { mode: "reuse" }),
  ]) {
    assert.equal(replay.remainingCount, undefined);
    assert.equal(replay.remainingPositions, undefined);
    assert.equal(replay.assertComplete, undefined);

    await assert.rejects(call(replay, badUrl), invalidResponseError);
    await assert.rejects(call(replay, badUrl), invalidResponseError);

    for (let i = 0; i < 2; i += 1) {
      const response = await call(replay, goodUrl);
      assert.equal(response.status, 429);
      assert.equal(response.headers.get("retry-after"), "5");
      assert.equal(await response.text(), "");
    }
  }
});

test("status getter that changes on second access is read only once", async () => {
  const validFirstUrl = "https://example.invalid/valid-first";
  const invalidFirstUrl = "https://example.invalid/invalid-first";
  let validFirstReads = 0;
  let invalidFirstReads = 0;

  const validFirstResponse = { body: { ok: true } };
  Object.defineProperty(validFirstResponse, "status", {
    enumerable: true,
    get() {
      validFirstReads += 1;
      return validFirstReads === 1 ? 201 : "broken";
    },
  });

  const invalidFirstResponse = { body: { ok: false } };
  Object.defineProperty(invalidFirstResponse, "status", {
    enumerable: true,
    get() {
      invalidFirstReads += 1;
      return invalidFirstReads === 1 ? 600 : 200;
    },
  });

  const replay = tracked({
    exchanges: [
      makeExchange(validFirstUrl, validFirstResponse),
      makeExchange(invalidFirstUrl, invalidFirstResponse),
    ],
  });

  assert.equal(validFirstReads, 1);
  assert.equal(invalidFirstReads, 1);

  const ok = await call(replay, validFirstUrl);
  assert.equal(ok.status, 201);
  assert.deepEqual(JSON.parse(await ok.text()), { ok: true });
  assert.equal(validFirstReads, 1);
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [2]);

  await assert.rejects(call(replay, invalidFirstUrl), invalidResponseError);
  assert.equal(invalidFirstReads, 1);
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [2]);
  assert.throws(() => replay.assertComplete(), /unused fixture positions: 2/);
});
