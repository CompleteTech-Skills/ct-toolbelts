import assert from "node:assert/strict";
import test from "node:test";
import { compareReplayPageSizeFailureCut } from "../packages/core/src/replay-page-size-failure-cut.ts";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";

const endpoint = "https://synthetic.example.test/search";
const query = "shared synthetic query";
const fixtureSet = "terminal-empty-versus-failure-v1";

function requestUrl(input) {
  const url = new URL(endpoint);
  url.searchParams.set("q", input.text);
  url.searchParams.set("limit", String(input.limit));
  url.searchParams.set("page", String(input.page));
  return url.href;
}

function listing(name, metadata = {}) {
  return {
    source: "synthetic.example",
    name,
    listingUrl: `https://items.synthetic.example.test/${name.toLowerCase()}`,
    scores: [{ label: "fit", value: 0.75 }],
    ...metadata,
  };
}

function exchange(limit, page, status, body, headers = {}) {
  return {
    request: {
      method: "GET",
      url: requestUrl({ text: query, limit, page }),
      auth: "none",
    },
    response: { status, body, headers },
  };
}

function successExchange(limit, page, items, hasNext, extra = {}) {
  return exchange(limit, page, 200, { items, hasNext, ...extra });
}

function recording(exchanges) {
  return { fixtureSet, exchanges };
}

function factory(fetch, replayNumber, requests) {
  return {
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      requests.push({ replay: replayNumber, ...input });

      const response = await requestJson(fetch, requestUrl(input), {
        now: () => 1_800_000_000_000,
      });
      if (!response.ok) return response;
      const body = response.body;
      // A synthetic local adapter condition exercises the documented kind.
      if (
        typeof body === "object" &&
        body !== null &&
        body.localFailure === "not-installed"
      ) {
        return {
          ok: false,
          kind: "not-installed",
          message: "Synthetic connector is unavailable.",
        };
      }
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items) ||
        typeof body.hasNext !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The synthetic response is invalid.",
        };
      }

      const results = [];
      let dropped = 0;
      for (const item of body.items) {
        const normalized = checkListing(item);
        if (normalized) results.push(normalized);
        else dropped += 1;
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

test("terminal empty success differs from every failure after the same prefix and stays run-local", async () => {
  const prefixListing = listing("Prefix result", {
    provider: "  synthetic team  ",
    tags: ["  local  "],
    sourceVersion: "v1",
  });
  const normalizedPrefix = {
    ...prefixListing,
    name: "Prefix result",
    listingUrl: "https://items.synthetic.example.test/prefix%20result",
    provider: "synthetic team",
    tags: ["local"],
  };
  const emptyTerminal = recording([
    successExchange(2, 1, [prefixListing], true, {
      total: { count: 1, exact: false },
    }),
    successExchange(2, 2, [], false, { total: { count: 1, exact: true } }),
  ]);
  const failures = [
    {
      kind: "offline",
      exchange: exchange(3, 2, 503, { error: "synthetic outage" }),
      message: "The source could not be reached.",
    },
    {
      kind: "limit-reached",
      exchange: exchange(
        3,
        2,
        429,
        { error: "synthetic limit" },
        { "retry-after": "5" },
      ),
      message: "The source rate limit was reached.",
      retryAt: 1_800_000_005_000,
    },
    {
      kind: "sign-in-needed",
      exchange: exchange(3, 2, 401, { error: "synthetic sign-in" }),
      message: "The source requires sign-in.",
    },
    {
      kind: "bad-response",
      exchange: successExchange(3, 2, [], undefined),
      message: "The synthetic response is invalid.",
    },
    {
      kind: "not-installed",
      exchange: exchange(3, 2, 200, { localFailure: "not-installed" }),
      message: "Synthetic connector is unavailable.",
      owner: "unavailable",
    },
  ];

  for (const failure of failures) {
    const requests = [];
    const failedRecording = recording([
      successExchange(3, 1, [prefixListing], true, {
        total: { count: 1, exact: false },
      }),
      ...(failure.exchange ? [failure.exchange] : []),
    ]);
    const result = await compareReplayPageSizeFailureCut({
      factory: (fetch, replayNumber) => factory(fetch, replayNumber, requests),
      firstRecording: emptyTerminal,
      secondRecording: failedRecording,
      input: { text: query },
      firstLimit: 2,
      secondLimit: 3,
    });

    assert.equal(result.status, "prefix-match", failure.kind);
    assert.equal(result.commonPrefixCount, 1, failure.kind);
    assert.deepEqual(result.commonPrefix[0].source, normalizedPrefix.source);
    assert.deepEqual(result.commonPrefix[0].name, normalizedPrefix.name);
    assert.deepEqual(result.first.trace[0], {
      ok: true,
      results: [normalizedPrefix],
      more: true,
      dropped: 0,
      total: { count: 1, exact: false },
    });
    assert.deepEqual(result.first.trace[1], {
      ok: true,
      results: [],
      more: false,
      dropped: 0,
      total: { count: 1, exact: true },
    });
    assert.deepEqual(result.first.terminal, { kind: "completed" });
    assert.deepEqual(result.first.remainingExchangePositions, []);
    assert.equal(result.second.pagesCompleted, 1, failure.kind);
    assert.deepEqual(result.second.trace[0], result.first.trace[0]);
    assert.deepEqual(result.second.terminal, {
      kind: "failure",
      page: 2,
      failureKind: failure.kind,
      message: failure.message,
      ...(failure.retryAt === undefined ? {} : { retryAt: failure.retryAt }),
    });
    assert.deepEqual(result.second.remainingExchangePositions, []);

    const expectedRequests = [
      { replay: 1, text: query, limit: 2, page: 1 },
      { replay: 1, text: query, limit: 2, page: 2 },
      { replay: 2, text: query, limit: 3, page: 1 },
      { replay: 2, text: query, limit: 3, page: 2 },
    ];
    assert.deepEqual(requests, expectedRequests, failure.kind);
  }

  const freshRequests = [];
  const fresh = await compareReplayPageSizeFailureCut({
    factory: (fetch, replayNumber) =>
      factory(fetch, replayNumber, freshRequests),
    firstRecording: recording([
      successExchange(4, 1, [prefixListing], true, {
        total: { count: 1, exact: false },
      }),
      successExchange(4, 2, [], false, { total: { count: 1, exact: true } }),
    ]),
    secondRecording: recording([
      successExchange(5, 1, [prefixListing], true, {
        total: { count: 1, exact: false },
      }),
      successExchange(5, 2, [], false, { total: { count: 1, exact: true } }),
    ]),
    input: { text: query },
    firstLimit: 4,
    secondLimit: 5,
  });
  assert.equal(fresh.status, "complete-equal");
  assert.deepEqual(fresh.first.terminal, { kind: "completed" });
  assert.deepEqual(fresh.second.terminal, { kind: "completed" });
  assert.equal(fresh.first.limit, 4);
  assert.equal(fresh.second.limit, 5);
  assert.deepEqual(fresh.first.remainingExchangePositions, []);
  assert.deepEqual(fresh.second.remainingExchangePositions, []);
  assert.deepEqual(freshRequests, [
    { replay: 1, text: query, limit: 4, page: 1 },
    { replay: 1, text: query, limit: 4, page: 2 },
    { replay: 2, text: query, limit: 5, page: 1 },
    { replay: 2, text: query, limit: 5, page: 2 },
  ]);
});
