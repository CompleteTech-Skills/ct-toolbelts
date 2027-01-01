import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { diagnoseReplayRequestResynchronization } from "../packages/connectors/src/replay-request-resynchronization.ts";

const makeUrl = (route, page, options = {}) => {
  const url = new URL(`https://catalog.example.test${route}`);
  url.searchParams.set("q", "widgets");
  url.searchParams.set("limit", "10");
  url.searchParams.set("page", String(page));
  if (options.owner !== undefined) url.searchParams.set("owner", options.owner);
  return url.href;
};

const makeExchange = (route, page, answer, options = {}) => ({
  request: {
    method: "GET",
    url: makeUrl(route, page, options),
    auth: "none",
  },
  response: {
    status: 200,
    body: { answer },
  },
});

const makeTrace = (exchanges) => ({
  source: "catalog",
  query: "widgets",
  requests: exchanges.map((exchange) => ({ url: exchange.request.url })),
});

const send = (fetch, exchange) =>
  fetch(exchange.request.url, {
    method: "GET",
    headers: {},
    redirect: "error",
  });

const withRetryFixture = {
  exchanges: [
    makeExchange("/search", 1, "search-1"),
    makeExchange("/search", 1, "search-1-retry"),
    makeExchange("/details", 1, "details-1"),
    makeExchange("/details", 2, "details-2"),
  ],
};

const withoutRetryFixture = {
  exchanges: [
    makeExchange("/search", 1, "search-1"),
    makeExchange("/details", 1, "details-1"),
    makeExchange("/details", 2, "details-2"),
  ],
};

const ownerChangeFixture = {
  exchanges: [
    makeExchange("/search", 1, "search-1"),
    makeExchange("/search", 1, "search-1-other-owner", {
      owner: "other-owner",
    }),
    makeExchange("/details", 1, "details-1"),
    makeExchange("/details", 2, "details-2"),
  ],
};

test("omitting a retry before a route change sharing page 1 reports ledger route mismatch, missing-retry ambiguity, and one unused response", async () => {
  const ledger = createConnectorReplayRequestLedger(withRetryFixture);
  const replay = createReplayFetch(withRetryFixture, {
    mode: "sequential",
    trackCompletion: true,
  });

  const bodies = [];
  for (const call of withoutRetryFixture.exchanges) {
    const ledgerResponse = await send(ledger.fetch, call);
    const replayResponse = await send(replay, call);
    const ledgerBody = await ledgerResponse.text();
    assert.equal(ledgerBody, await replayResponse.text());
    bodies.push(JSON.parse(ledgerBody).answer);
  }

  // Sequential replay matches by canonical URL, so it skips the unconsumed retry at position 2.
  assert.deepEqual(bodies, ["search-1", "details-1", "details-2"]);
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [2]);
  assert.throws(() => replay.assertComplete(), /unused fixture positions: 2\./);

  // The ledger compares in call order and flags the route change at position 2 (page is still 1).
  assert.deepEqual(ledger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["route"],
    },
  });

  assert.deepEqual(
    diagnoseReplayRequestResynchronization(
      makeTrace(withRetryFixture.exchanges),
      makeTrace(withoutRetryFixture.exchanges),
    ),
    {
      comparable: true,
      source: "catalog",
      query: "widgets",
      difference: {
        kind: "missing-retry",
        leftPosition: 2,
        rightPosition: 2,
        fields: [],
      },
      resynchronizedAt: { leftPosition: 3, rightPosition: 2 },
      ambiguous: true,
    },
  );
});

test("inserting a retry before a route change sharing page 1 rejects the extra retry, reports route mismatch, and leaves zero remaining responses when continuing", async () => {
  const ledger = createConnectorReplayRequestLedger(withoutRetryFixture);
  const replay = createReplayFetch(withoutRetryFixture, {
    mode: "sequential",
    trackCompletion: true,
  });

  const [first, retry, detailsOne, detailsTwo] = withRetryFixture.exchanges;

  assert.equal(
    JSON.parse(await (await send(ledger.fetch, first)).text()).answer,
    "search-1",
  );
  assert.equal(
    JSON.parse(await (await send(replay, first)).text()).answer,
    "search-1",
  );

  await assert.rejects(send(ledger.fetch, retry), UnexpectedRequestError);
  await assert.rejects(send(replay, retry), UnexpectedRequestError);
  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [2, 3]);

  assert.equal(
    JSON.parse(await (await send(ledger.fetch, detailsOne)).text()).answer,
    "details-1",
  );
  assert.equal(
    JSON.parse(await (await send(replay, detailsOne)).text()).answer,
    "details-1",
  );
  assert.equal(
    JSON.parse(await (await send(ledger.fetch, detailsTwo)).text()).answer,
    "details-2",
  );
  assert.equal(
    JSON.parse(await (await send(replay, detailsTwo)).text()).answer,
    "details-2",
  );

  assert.equal(replay.remainingCount, 0);
  assert.deepEqual(replay.remainingPositions, []);
  assert.doesNotThrow(() => replay.assertComplete());

  assert.deepEqual(ledger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["route"],
    },
  });

  assert.deepEqual(
    diagnoseReplayRequestResynchronization(
      makeTrace(withoutRetryFixture.exchanges),
      makeTrace(withRetryFixture.exchanges),
    ),
    {
      comparable: true,
      source: "catalog",
      query: "widgets",
      difference: {
        kind: "inserted-retry",
        leftPosition: 2,
        rightPosition: 2,
        fields: [],
      },
      resynchronizedAt: { leftPosition: 2, rightPosition: 3 },
      ambiguous: true,
    },
  );
});

test("an owner change at the retry position is distinguishable from a retry against both fixtures", async () => {
  // Against the fixture without a retry: resynchronization reports inserted-request (not inserted-retry) and is unambiguous.
  const baseLedger = createConnectorReplayRequestLedger(withoutRetryFixture);
  const baseReplay = createReplayFetch(withoutRetryFixture, {
    mode: "sequential",
    trackCompletion: true,
  });

  for (let index = 0; index < ownerChangeFixture.exchanges.length; index += 1) {
    const call = ownerChangeFixture.exchanges[index];
    if (index === 1) {
      await assert.rejects(
        send(baseLedger.fetch, call),
        UnexpectedRequestError,
      );
      await assert.rejects(send(baseReplay, call), UnexpectedRequestError);
    } else {
      const ledgerBody = await (await send(baseLedger.fetch, call)).text();
      assert.equal(ledgerBody, await (await send(baseReplay, call)).text());
    }
  }

  assert.equal(baseReplay.remainingCount, 0);
  assert.deepEqual(baseReplay.remainingPositions, []);
  assert.deepEqual(baseLedger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["route", "owner"],
    },
  });
  assert.deepEqual(
    diagnoseReplayRequestResynchronization(
      makeTrace(withoutRetryFixture.exchanges),
      makeTrace(ownerChangeFixture.exchanges),
    ),
    {
      comparable: true,
      source: "catalog",
      query: "widgets",
      difference: {
        kind: "inserted-request",
        leftPosition: 2,
        rightPosition: 2,
        fields: [],
      },
      resynchronizedAt: { leftPosition: 2, rightPosition: 3 },
      ambiguous: false,
    },
  );

  // Against the fixture with a retry: both ledger and resynchronization name owner, and the retry at position 2 stays unconsumed.
  const retryLedger = createConnectorReplayRequestLedger(withRetryFixture);
  const retryReplay = createReplayFetch(withRetryFixture, {
    mode: "sequential",
    trackCompletion: true,
  });

  for (let index = 0; index < ownerChangeFixture.exchanges.length; index += 1) {
    const call = ownerChangeFixture.exchanges[index];
    if (index === 1) {
      await assert.rejects(
        send(retryLedger.fetch, call),
        UnexpectedRequestError,
      );
      await assert.rejects(send(retryReplay, call), UnexpectedRequestError);
    } else {
      const ledgerBody = await (await send(retryLedger.fetch, call)).text();
      assert.equal(ledgerBody, await (await send(retryReplay, call)).text());
    }
  }

  assert.equal(retryReplay.remainingCount, 1);
  assert.deepEqual(retryReplay.remainingPositions, [2]);
  assert.deepEqual(retryLedger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["owner"],
    },
  });
  assert.deepEqual(
    diagnoseReplayRequestResynchronization(
      makeTrace(withRetryFixture.exchanges),
      makeTrace(ownerChangeFixture.exchanges),
    ),
    {
      comparable: true,
      source: "catalog",
      query: "widgets",
      difference: {
        kind: "changed-request",
        leftPosition: 2,
        rightPosition: 2,
        fields: ["owner"],
      },
      resynchronizedAt: { leftPosition: 3, rightPosition: 3 },
      ambiguous: true,
    },
  );
});
