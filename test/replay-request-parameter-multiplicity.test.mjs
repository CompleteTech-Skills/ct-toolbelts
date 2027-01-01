import assert from "node:assert/strict";
import test from "node:test";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";

const callUrl = (fetch, url) =>
  fetch(url, { method: "GET", headers: {}, redirect: "error" });

const repeatedExchange = (search) => ({
  request: {
    method: "GET",
    url: `https://catalog.example.test/search?${search}`,
    auth: "none",
  },
  response: { status: 200, body: { answer: "ok" } },
});

test("compares complete ordered values for each recognized dimension", async () => {
  const cases = [
    {
      name: "repeated equal values",
      expected: "q=widgets&q=widgets&page=2&page=2",
      observed: "q=widgets&q=widgets&page=2&page=2",
      equal: true,
    },
    {
      name: "an extra empty value",
      expected: "q=widgets",
      observed: "q=widgets&q=",
      dimensions: ["query"],
    },
    {
      name: "encoded separators remain inside their value",
      expected: "q=red%26blue&q=green%3Dgold&page=2&page=3",
      observed: "page=2&page=3&q=red%26blue&q=green%3Dgold",
      equal: true,
    },
    {
      name: "a differing later page value",
      expected: "page=2&page=3",
      observed: "page=2&page=4",
      dimensions: ["page"],
    },
    {
      name: "reordered independent dimensions",
      expected: "q=widgets&owner=sample&page=2&limit=10",
      observed: "limit=10&page=2&owner=sample&q=widgets",
      equal: true,
    },
  ];

  for (const scenario of cases) {
    const ledger = createConnectorReplayRequestLedger({
      exchanges: [repeatedExchange(scenario.expected)],
    });
    const pending = callUrl(
      ledger.fetch,
      `https://catalog.example.test/search?${scenario.observed}`,
    );
    if (scenario.equal) await pending;
    else await assert.rejects(pending, UnexpectedRequestError);

    if (scenario.equal) {
      assert.deepEqual(ledger.compare(), { equal: true }, scenario.name);
    } else {
      assert.deepEqual(
        ledger.compare(),
        {
          equal: false,
          difference: {
            position: 1,
            kind: "request-mismatch",
            dimensions: scenario.dimensions,
          },
        },
        scenario.name,
      );
    }
  }
});
