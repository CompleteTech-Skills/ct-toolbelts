import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "../packages/connectors/src/connector-contract.ts";
import { checkConnectorReplayRetryClock } from "../packages/connectors/src/connector-replay-retry-clock.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { diagnoseReplayRequestResynchronization } from "../packages/connectors/src/replay-request-resynchronization.ts";

const SOURCE = "catalog";
const QUERY = "widgets";
const ROUTE = "https://catalog.example.test/api/skills";
const BASE_CLOCK = 1_700_000_000_000;
const SHIFTED_CLOCK = BASE_CLOCK + 5_000;
const RETRY_AFTER_SECONDS = 30;
const EXPECTED_RETRY_AT = BASE_CLOCK + RETRY_AFTER_SECONDS * 1000;

function searchUrl({ owner, page, limit = 10, query = QUERY }) {
  const url = new URL(ROUTE);
  url.searchParams.set("q", query);
  url.searchParams.set("owner", owner);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
}

function okExchange(params) {
  return {
    request: {
      method: "GET",
      url: searchUrl(params),
      auth: "none",
    },
    response: {
      status: 200,
      headers: { "content-type": "application/json" },
      body: { items: [{ name: `${params.owner}-p${params.page}` }] },
    },
  };
}

function limitExchange(params, retryAfterSeconds = RETRY_AFTER_SECONDS) {
  return {
    request: {
      method: "GET",
      url: searchUrl(params),
      auth: "none",
    },
    response: {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": String(retryAfterSeconds),
      },
      body: { error: "rate_limited" },
    },
  };
}

const okResult = {
  ok: true,
  results: [],
  more: false,
  dropped: 0,
};

const limitResult = (retryAt) => ({
  ok: false,
  kind: "limit-reached",
  message: "The source rate limit was reached.",
  retryAt,
});

function createRecordedReplayFactory(fixture, recorded) {
  const replays = [];
  const factory = (source, now) => {
    const replay = createReplayFetch(fixture, {
      mode: "sequential",
      trackCompletion: true,
    });
    replays.push(replay);
    const wrappedFetch = async (url, init) => {
      recorded.push({ url });
      return replay(url, init);
    };
    return {
      async search(input) {
        const url = searchUrl({
          owner: input.owner,
          page: input.page ?? 1,
          limit: input.limit ?? 10,
          query: input.text,
        });
        const response = await requestJson(wrappedFetch, url, { now });
        if (!response.ok) return response;
        return okResult;
      },
    };
  };
  return { factory, replays };
}

function makeExpectations(steps, retryAt) {
  return steps.map((step) => ({
    source: SOURCE,
    input: {
      text: QUERY,
      owner: step.owner,
      page: step.page,
      limit: step.limit ?? 10,
    },
    expected: step.limited ? limitResult(retryAt) : okResult,
  }));
}

test("resynchronizes an inserted request before a rate-limited page and matches trailing requests", async () => {
  const baselineSteps = [
    { owner: "alpha", page: 1 },
    { owner: "alpha", page: 2, limited: true },
    { owner: "alpha", page: 3 },
    { owner: "beta", page: 2 },
  ];
  const shiftedSteps = [
    { owner: "alpha", page: 1 },
    { owner: "beta", page: 1 },
    { owner: "alpha", page: 2, limited: true },
    { owner: "alpha", page: 3 },
    { owner: "beta", page: 2 },
  ];

  const toFixture = (steps) => ({
    exchanges: steps.map((step) =>
      step.limited ? limitExchange(step) : okExchange(step),
    ),
  });

  const baselineRequests = [];
  const shiftedRequests = [];
  const baselineHarness = createRecordedReplayFactory(
    toFixture(baselineSteps),
    baselineRequests,
  );
  const shiftedHarness = createRecordedReplayFactory(
    toFixture(shiftedSteps),
    shiftedRequests,
  );

  const [baselineClock, shiftedClock] = [
    await checkConnectorReplayRetryClock(
      baselineHarness.factory,
      BASE_CLOCK,
      makeExpectations(baselineSteps, EXPECTED_RETRY_AT),
    ),
    await checkConnectorReplayRetryClock(
      shiftedHarness.factory,
      BASE_CLOCK,
      makeExpectations(shiftedSteps, EXPECTED_RETRY_AT),
    ),
  ];

  assert.deepEqual(baselineClock, {
    ok: true,
    checked: 4,
    passed: 4,
    failed: 0,
    differences: [],
  });
  assert.deepEqual(shiftedClock, {
    ok: true,
    checked: 5,
    passed: 5,
    failed: 0,
    differences: [],
  });
  assert.equal(baselineHarness.replays[0].remainingCount, 0);
  assert.equal(shiftedHarness.replays[0].remainingCount, 0);
  baselineHarness.replays[0].assertComplete();
  shiftedHarness.replays[0].assertComplete();

  const resync = diagnoseReplayRequestResynchronization(
    { source: SOURCE, query: QUERY, requests: baselineRequests },
    { source: SOURCE, query: QUERY, requests: shiftedRequests },
  );

  assert.deepEqual(resync, {
    comparable: true,
    source: SOURCE,
    query: QUERY,
    difference: {
      kind: "inserted-request",
      leftPosition: 2,
      rightPosition: 2,
      fields: [],
    },
    resynchronizedAt: {
      leftPosition: 2,
      rightPosition: 3,
    },
    ambiguous: false,
  });

  assert.deepEqual(
    shiftedRequests.slice(resync.resynchronizedAt.rightPosition - 1),
    baselineRequests.slice(resync.resynchronizedAt.leftPosition - 1),
  );
});

test("changing only one clock reading pinpoints the rate-limited response without blaming the next success", async () => {
  const baselineSteps = [
    { owner: "alpha", page: 1 },
    { owner: "alpha", page: 2, limited: true },
    { owner: "alpha", page: 3 },
    { owner: "beta", page: 2 },
  ];
  const shiftedSteps = [
    { owner: "alpha", page: 1 },
    { owner: "beta", page: 1 },
    { owner: "alpha", page: 2, limited: true },
    { owner: "alpha", page: 3 },
    { owner: "beta", page: 2 },
  ];

  const toFixture = (steps) => ({
    exchanges: steps.map((step) =>
      step.limited ? limitExchange(step) : okExchange(step),
    ),
  });

  const baselineRequests = [];
  const shiftedRequests = [];
  const baselineHarness = createRecordedReplayFactory(
    toFixture(baselineSteps),
    baselineRequests,
  );
  const shiftedHarness = createRecordedReplayFactory(
    toFixture(shiftedSteps),
    shiftedRequests,
  );

  // Second pass: change only the supplied clock reading while keeping expectations fixed.
  const baselineReport = await checkConnectorReplayRetryClock(
    baselineHarness.factory,
    SHIFTED_CLOCK,
    makeExpectations(baselineSteps, EXPECTED_RETRY_AT),
  );
  const shiftedReport = await checkConnectorReplayRetryClock(
    shiftedHarness.factory,
    SHIFTED_CLOCK,
    makeExpectations(shiftedSteps, EXPECTED_RETRY_AT),
  );

  baselineHarness.replays[0].assertComplete();
  shiftedHarness.replays[0].assertComplete();

  const resync = diagnoseReplayRequestResynchronization(
    { source: SOURCE, query: QUERY, requests: baselineRequests },
    { source: SOURCE, query: QUERY, requests: shiftedRequests },
  );

  assert.equal(resync.comparable, true);
  assert.deepEqual(resync.resynchronizedAt, {
    leftPosition: 2,
    rightPosition: 3,
  });

  assert.deepEqual(baselineReport, {
    ok: false,
    checked: 4,
    passed: 3,
    failed: 1,
    differences: [{ source: SOURCE, position: 2, field: "retryAt" }],
  });
  assert.deepEqual(shiftedReport, {
    ok: false,
    checked: 5,
    passed: 4,
    failed: 1,
    differences: [{ source: SOURCE, position: 3, field: "retryAt" }],
  });

  // Confirm the discrepancy lands at the aligned rate-limited position and not the following page.
  assert.equal(
    baselineReport.differences[0].position,
    resync.resynchronizedAt.leftPosition,
  );
  assert.equal(
    shiftedReport.differences[0].position,
    resync.resynchronizedAt.rightPosition,
  );
  assert.equal(
    shiftedReport.differences.some(
      (diff) => diff.position === resync.resynchronizedAt.rightPosition + 1,
    ),
    false,
  );
});

test("keeps repeated routes distinguished by page and owner unambiguous during clock-drift check", async () => {
  const baselineSteps = [
    { owner: "gamma", page: 1 },
    { owner: "gamma", page: 2 },
    { owner: "gamma", page: 3, limited: true },
    { owner: "gamma", page: 4 },
  ];
  const shiftedSteps = [
    { owner: "gamma", page: 1 },
    { owner: "delta", page: 2 },
    { owner: "gamma", page: 2 },
    { owner: "gamma", page: 3, limited: true },
    { owner: "gamma", page: 4 },
  ];

  const toFixture = (steps) => ({
    exchanges: steps.map((step) =>
      step.limited ? limitExchange(step, 45) : okExchange(step),
    ),
  });

  const baselineRequests = [];
  const shiftedRequests = [];
  const baselineHarness = createRecordedReplayFactory(
    toFixture(baselineSteps),
    baselineRequests,
  );
  const shiftedHarness = createRecordedReplayFactory(
    toFixture(shiftedSteps),
    shiftedRequests,
  );

  const expectedRetryAt = BASE_CLOCK + 45_000;
  const firstPass = await checkConnectorReplayRetryClock(
    shiftedHarness.factory,
    BASE_CLOCK,
    makeExpectations(shiftedSteps, expectedRetryAt),
  );
  assert.deepEqual(firstPass, {
    ok: true,
    checked: 5,
    passed: 5,
    failed: 0,
    differences: [],
  });

  // Record baseline trace against the same fixed clock.
  const baselinePass = await checkConnectorReplayRetryClock(
    baselineHarness.factory,
    BASE_CLOCK,
    makeExpectations(baselineSteps, expectedRetryAt),
  );
  assert.equal(baselinePass.ok, true);

  const resync = diagnoseReplayRequestResynchronization(
    { source: SOURCE, query: QUERY, requests: baselineRequests },
    { source: SOURCE, query: QUERY, requests: shiftedRequests },
  );
  assert.deepEqual(resync, {
    comparable: true,
    source: SOURCE,
    query: QUERY,
    difference: {
      kind: "inserted-request",
      leftPosition: 2,
      rightPosition: 2,
      fields: [],
    },
    resynchronizedAt: {
      leftPosition: 2,
      rightPosition: 3,
    },
    ambiguous: false,
  });

  // Second pass with a single changed clock reading on the shifted run only.
  const shiftedSecondPassRequests = [];
  const shiftedSecondPass = createRecordedReplayFactory(
    toFixture(shiftedSteps),
    shiftedSecondPassRequests,
  );
  const secondPass = await checkConnectorReplayRetryClock(
    shiftedSecondPass.factory,
    BASE_CLOCK - 2_000,
    makeExpectations(shiftedSteps, expectedRetryAt),
  );

  assert.deepEqual(secondPass, {
    ok: false,
    checked: 5,
    passed: 4,
    failed: 1,
    differences: [{ source: SOURCE, position: 4, field: "retryAt" }],
  });
  assert.deepEqual(
    shiftedSecondPassRequests.slice(resync.resynchronizedAt.rightPosition - 1),
    baselineRequests.slice(resync.resynchronizedAt.leftPosition - 1),
  );

  const actualLimit = await shiftedSecondPass
    .factory(SOURCE, () => BASE_CLOCK - 2_000)
    .search({
      text: QUERY,
      owner: "gamma",
      page: 1,
      limit: 10,
    });
  assert.deepEqual(actualLimit, okResult);
  assert.deepEqual(
    shiftedSecondPass.replays[1].remainingPositions,
    [2, 3, 4, 5],
  );
});
