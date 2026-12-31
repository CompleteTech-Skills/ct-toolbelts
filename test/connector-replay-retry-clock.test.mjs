import assert from "node:assert/strict";
import test from "node:test";
import { checkConnectorReplayRetryClock } from "../packages/connectors/src/connector-replay-retry-clock.ts";

const input = { text: "synthetic query" };
const failure = (kind, retryAt) => ({
  ok: false,
  kind,
  message: `synthetic ${kind}`,
  ...(retryAt === undefined ? {} : { retryAt }),
});
const success = {
  ok: true,
  results: [],
  more: false,
  dropped: 0,
};

function fixtureFactory(responses, clocks) {
  return (source, now) => {
    clocks[source] = now;
    let position = 0;
    return {
      async search() {
        const response = responses[source][position++];
        return typeof response === "function" ? response(now) : response;
      },
    };
  };
}

test("checks ordered retry timing independently for simultaneous sources", async () => {
  const clocks = {};
  const expectations = [
    { source: "alpha", input, expected: failure("limit-reached", 0) },
    { source: "beta", input, expected: failure("offline") },
    { source: "alpha", input, expected: failure("offline") },
    { source: "beta", input, expected: failure("limit-reached") },
    { source: "alpha", input, expected: failure("limit-reached") },
    { source: "beta", input, expected: success },
    { source: "alpha", input, expected: success },
  ];
  const report = await checkConnectorReplayRetryClock(
    fixtureFactory(
      {
        alpha: [
          (now) => failure("limit-reached", now()),
          failure("offline"),
          failure("limit-reached"),
          success,
        ],
        beta: [failure("offline"), failure("limit-reached"), success],
      },
      clocks,
    ),
    0,
    expectations,
  );

  assert.equal(clocks.alpha(), 0);
  assert.equal(clocks.beta(), 0);
  assert.deepEqual(report, {
    ok: true,
    checked: 7,
    passed: 7,
    failed: 0,
    differences: [],
  });
});

test("reports stale, missing, and unexpected retry timestamps by field", async () => {
  const report = await checkConnectorReplayRetryClock(
    fixtureFactory(
      {
        source: [
          failure("limit-reached", 120),
          failure("offline", 120),
          failure("limit-reached", 120),
        ],
      },
      {},
    ),
    100,
    [
      { source: "source", input, expected: failure("limit-reached", 0) },
      { source: "source", input, expected: failure("offline") },
      { source: "source", input, expected: failure("limit-reached") },
    ],
  );

  assert.deepEqual(report, {
    ok: false,
    checked: 3,
    passed: 0,
    failed: 3,
    differences: [
      { source: "source", position: 1, field: "retryAt" },
      { source: "source", position: 2, field: "retryAt" },
      { source: "source", position: 3, field: "retryAt" },
    ],
  });
});

test("finds a wrong failure kind even when retry timing matches", async () => {
  const report = await checkConnectorReplayRetryClock(
    fixtureFactory({ source: [failure("offline", 56)] }, {}),
    50,
    [{ source: "source", input, expected: failure("limit-reached", 55) }],
  );

  assert.deepEqual(report.differences, [
    { source: "source", position: 1, field: "kind" },
    { source: "source", position: 1, field: "retryAt" },
  ]);
});

test("rejects an empty expectation sequence", async () => {
  await assert.rejects(
    checkConnectorReplayRetryClock(
      () => ({ search: async () => success }),
      0,
      [],
    ),
    /At least one retry clock expectation is required/,
  );
});
