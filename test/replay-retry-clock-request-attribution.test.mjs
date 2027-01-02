import assert from "node:assert/strict";
import test from "node:test";
import {
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import { checkConnectorReplayRetryClock } from "../packages/connectors/src/connector-replay-retry-clock.ts";

const SOURCE = "synthetic.catalog.test";
const TEXT = "same synthetic query";
const ENDPOINT = "https://synthetic.catalog.test/search";

function searchUrl(input) {
  const checked = checkSearchInput(input);
  const url = new URL(ENDPOINT);
  url.searchParams.set("q", checked.text);
  url.searchParams.set("owner", checked.owner);
  url.searchParams.set("limit", String(checked.limit));
  url.searchParams.set("page", String(checked.page));
  return url.href;
}

function exchange(owner, page, status, retryAfter) {
  return {
    request: {
      method: "GET",
      url: searchUrl({ text: TEXT, owner, limit: 2, page }),
      auth: "none",
    },
    response: {
      status,
      headers: {
        "content-type": "application/json",
        ...(retryAfter == null ? {} : { "retry-after": retryAfter }),
      },
      body:
        status === 429
          ? { error: "synthetic limit" }
          : { results: [], more: false },
    },
  };
}

function createReplay(now, options = {}) {
  const ledger = createConnectorReplayRequestLedger({
    exchanges: [
      exchange(
        "cedar-team",
        1,
        429,
        options.firstRetryAfter === null
          ? undefined
          : (options.firstRetryAfter ?? "5"),
      ),
      exchange("birch-team", 1, 429, options.secondRetryAfter ?? "9"),
      exchange("cedar-team", 2, 200),
    ],
  });
  const connector = {
    async search(input) {
      const response = await requestJson(ledger.fetch, searchUrl(input), {
        now: () => now,
      });
      if (!response.ok) return response;
      const body = response.body;
      assert.deepEqual(body, { results: [], more: false });
      return { ok: true, results: [], more: false, dropped: 0 };
    },
  };
  const factory = (source) => {
    assert.equal(source, SOURCE);
    return connector;
  };
  const inputs = [
    { text: TEXT, owner: "cedar-team", limit: 2, page: 1 },
    { text: TEXT, owner: "birch-team", limit: 2, page: 1 },
    { text: TEXT, owner: "cedar-team", limit: 2, page: 2 },
  ];
  return { factory, inputs, ledger };
}

function failure(retryAt) {
  return {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    ...(retryAt === undefined ? {} : { retryAt }),
  };
}

function expectedAt(now, first = 5_000, second = 9_000) {
  return [
    {
      source: SOURCE,
      input: { text: TEXT, owner: "cedar-team", limit: 2, page: 1 },
      expected: failure(now + first),
    },
    {
      source: SOURCE,
      input: { text: TEXT, owner: "birch-team", limit: 2, page: 1 },
      expected: failure(now + second),
    },
    {
      source: SOURCE,
      input: { text: TEXT, owner: "cedar-team", limit: 2, page: 2 },
      expected: { ok: true, results: [], more: false, dropped: 0 },
    },
  ];
}

test("attributes retry clock differences while sequential replay preserves request positions", async () => {
  for (const now of [1_000, 20_000]) {
    const replay = createReplay(now);
    const report = await checkConnectorReplayRetryClock(
      replay.factory,
      now,
      expectedAt(now),
    );

    assert.deepEqual(report, {
      ok: true,
      checked: 3,
      passed: 3,
      failed: 0,
      differences: [],
    });
    assert.deepEqual(replay.ledger.compare(), { equal: true });
  }
});

test("swapped retry times identify only their source result positions", async () => {
  const now = 7_000;
  const replay = createReplay(now);
  const expectations = expectedAt(now);
  [expectations[0].expected.retryAt, expectations[1].expected.retryAt] = [
    expectations[1].expected.retryAt,
    expectations[0].expected.retryAt,
  ];

  const report = await checkConnectorReplayRetryClock(
    replay.factory,
    now,
    expectations,
  );

  assert.deepEqual(report, {
    ok: false,
    checked: 3,
    passed: 1,
    failed: 2,
    differences: [
      { source: SOURCE, position: 1, field: "retryAt" },
      { source: SOURCE, position: 2, field: "retryAt" },
    ],
  });
  assert.deepEqual(replay.ledger.compare(), { equal: true });
});

test("missing retry time is attributed before a successful empty later page", async () => {
  const now = 13_000;
  const replay = createReplay(now, { firstRetryAfter: null });
  const report = await checkConnectorReplayRetryClock(
    replay.factory,
    now,
    expectedAt(now),
  );

  assert.deepEqual(report, {
    ok: false,
    checked: 3,
    passed: 2,
    failed: 1,
    differences: [{ source: SOURCE, position: 1, field: "retryAt" }],
  });
  assert.deepEqual(replay.ledger.compare(), { equal: true });
});
