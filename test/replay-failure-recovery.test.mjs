import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const fixedNow = Date.UTC(2026, 11, 30, 12, 0, 0);
const requestOptions = { now: () => fixedNow };
const targetUrl = "https://example.invalid/api/search?q=pdf&page=1";
const independentUrl = "https://example.invalid/api/search?q=notes&page=1";

function deepFreeze(value) {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

const recoveryFixture = deepFreeze({
  source: "synthetic-recovery",
  retrieved: "2026-12-30",
  kind: "failure-recovery",
  query: "pdf",
  note: "Synthetic unauthenticated replay fixture for testing connector failure recovery.",
  exchanges: [
    {
      purpose: "independent query succeeds before target rate limit",
      request: {
        method: "GET",
        url: independentUrl,
        auth: "none",
      },
      response: {
        status: 200,
        headers: {
          "content-type": "application/json",
        },
        body: {
          query: "notes",
          items: [{ name: "quick-notes", version: "1.0.0" }],
        },
      },
      trimmed: [],
    },
    {
      purpose: "target query hits rate limit with retry-after seconds",
      request: {
        method: "GET",
        url: targetUrl,
        auth: "none",
      },
      response: {
        status: 429,
        headers: {
          "content-type": "application/json",
          "retry-after": "15",
        },
        body: {
          error: "rate_limited",
          message: "Too many synthetic requests.",
        },
      },
      trimmed: [],
    },
    {
      purpose: "independent query succeeds while target query is recovering",
      request: {
        method: "GET",
        url: independentUrl,
        auth: "none",
      },
      response: {
        status: 200,
        headers: {
          "content-type": "application/json",
        },
        body: {
          query: "notes",
          items: [{ name: "meeting-notes", version: "1.1.0" }],
        },
      },
      trimmed: [],
    },
    {
      purpose: "target query receives an empty response body",
      request: {
        method: "GET",
        url: targetUrl,
        auth: "none",
      },
      response: {
        status: 200,
        headers: {
          "content-type": "application/json",
        },
      },
      trimmed: [],
    },
    {
      purpose: "target query finally returns valid JSON",
      request: {
        method: "GET",
        url: targetUrl,
        auth: "none",
      },
      response: {
        status: 200,
        headers: {
          "content-type": "application/json",
        },
        body: {
          query: "pdf",
          items: [{ name: "pdf-reader", version: "2.0.0" }],
        },
      },
      trimmed: [],
    },
  ],
});

function createRecoveringFetch(fixture) {
  const replay = createReplayFetch(fixture, { mode: "sequential" });
  let simulatedRejectionPending = true;
  return async (url, init) => {
    if (url === targetUrl && simulatedRejectionPending) {
      simulatedRejectionPending = false;
      throw new TypeError("simulated offline detail");
    }
    return replay(url, init);
  };
}

async function runRecoverySequence(fetchImpl) {
  const offline = await requestJson(fetchImpl, targetUrl, requestOptions);
  assert.deepEqual(offline, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
  assert.equal(Object.hasOwn(offline, "retryAt"), false);

  const independentFirst = await requestJson(
    fetchImpl,
    independentUrl,
    requestOptions,
  );
  assert.deepEqual(independentFirst, {
    ok: true,
    body: {
      query: "notes",
      items: [{ name: "quick-notes", version: "1.0.0" }],
    },
  });

  const rateLimited = await requestJson(fetchImpl, targetUrl, requestOptions);
  assert.deepEqual(rateLimited, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: fixedNow + 15_000,
  });

  const independentSecond = await requestJson(
    fetchImpl,
    independentUrl,
    requestOptions,
  );
  assert.deepEqual(independentSecond, {
    ok: true,
    body: {
      query: "notes",
      items: [{ name: "meeting-notes", version: "1.1.0" }],
    },
  });

  const emptyBody = await requestJson(fetchImpl, targetUrl, requestOptions);
  assert.deepEqual(emptyBody, {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });
  assert.equal(Object.hasOwn(emptyBody, "retryAt"), false);

  const recovered = await requestJson(fetchImpl, targetUrl, requestOptions);
  assert.deepEqual(recovered, {
    ok: true,
    body: {
      query: "pdf",
      items: [{ name: "pdf-reader", version: "2.0.0" }],
    },
  });

  await assert.rejects(
    requestJson(fetchImpl, targetUrl, requestOptions),
    UnexpectedRequestError,
  );
  await assert.rejects(
    requestJson(fetchImpl, independentUrl, requestOptions),
    UnexpectedRequestError,
  );
}

test("recovers on the same query across wrapper rejection, rate limit, empty body, and valid JSON", async () => {
  const fetchImpl = createRecoveringFetch(recoveryFixture);
  await runRecoverySequence(fetchImpl);
});

test("fresh replay instances stay isolated and cannot consume each other's responses", async () => {
  const firstRun = createRecoveringFetch(recoveryFixture);
  const secondRun = createRecoveringFetch(recoveryFixture);

  await runRecoverySequence(firstRun);
  await runRecoverySequence(secondRun);
});

test("supports HTTP-date retry-after metadata and omits retryAt when absent", async () => {
  const retryDate = "Wed, 30 Dec 2026 12:01:00 GMT";
  const fixture = deepFreeze({
    source: "synthetic-recovery",
    retrieved: "2026-12-30",
    kind: "limit-reached",
    query: "pdf",
    note: "Synthetic unauthenticated fixture for retry-after metadata.",
    exchanges: [
      {
        purpose: "rate limit with HTTP-date retry-after",
        request: { method: "GET", url: targetUrl, auth: "none" },
        response: {
          status: 429,
          headers: {
            "content-type": "application/json",
            "retry-after": retryDate,
          },
          body: { error: "rate_limited" },
        },
        trimmed: [],
      },
      {
        purpose: "rate limit without retry-after header",
        request: { method: "GET", url: targetUrl, auth: "none" },
        response: {
          status: 429,
          headers: { "content-type": "application/json" },
          body: { error: "rate_limited" },
        },
        trimmed: [],
      },
    ],
  });

  const replay = createReplayFetch(fixture, { mode: "sequential" });
  const withDate = await requestJson(replay, targetUrl, requestOptions);
  assert.deepEqual(withDate, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: Date.parse(retryDate),
  });

  const withoutHeader = await requestJson(replay, targetUrl, requestOptions);
  assert.deepEqual(withoutHeader, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
  });
  assert.equal(Object.hasOwn(withoutHeader, "retryAt"), false);
});
