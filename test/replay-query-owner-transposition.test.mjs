import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const endpoint = "https://catalog.example.test/search";
const defaultLimit = 10;

function encodeUrl(
  { query, owner, limit = defaultLimit, page },
  { encoding = "standard", reverseParams = false } = {},
) {
  const url = new URL(endpoint);
  const entries = [
    ["q", query],
    ["owner", owner],
    ["limit", String(limit)],
    ["page", String(page)],
  ];
  if (reverseParams) entries.reverse();
  for (const [name, value] of entries) {
    url.searchParams.append(name, value);
  }
  if (encoding === "equivalent") {
    url.search = url.search
      .replaceAll("+", "%20")
      .replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase());
  }
  return url.href;
}

function makeFixture(entries) {
  return {
    exchanges: entries.map(
      ({
        query,
        owner,
        page,
        limit = defaultLimit,
        encoding,
        reverseParams,
        id,
      }) => ({
        request: {
          method: "GET",
          url: encodeUrl(
            { query, owner, limit, page },
            { encoding, reverseParams },
          ),
          auth: "none",
        },
        response: {
          status: 200,
          body: { id, page, query, owner },
        },
      }),
    ),
  };
}

function createSyntheticConnector(fetch, fault = "none") {
  return {
    source: "synthetic-catalog",
    async search({
      query,
      owner,
      limit = defaultLimit,
      page = 1,
      encoding = "standard",
      reverseParams = false,
    }) {
      const isContinuation = page > 1;
      let sentQuery = query;
      let sentOwner = owner;
      let sentPage = page;

      if (isContinuation) {
        if (fault === "swap-query-owner") {
          sentQuery = owner;
          sentOwner = query;
        } else if (fault === "change-owner") {
          sentOwner = `${owner}-other`;
        } else if (fault === "change-query") {
          sentQuery = `${query}-other`;
        } else if (fault === "change-page") {
          sentPage = page + 1;
        }
      }

      const url = encodeUrl(
        { query: sentQuery, owner: sentOwner, limit, page: sentPage },
        { encoding, reverseParams },
      );
      const response = await fetch(url, {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      return JSON.parse(await response.text());
    },
  };
}

function searchFixture(query, owner, idPrefix, pages = [1, 2]) {
  return makeFixture(
    pages.map((page) => ({
      query,
      owner,
      page,
      id: `${idPrefix}-page-${page}`,
    })),
  );
}

test("identical query and owner values mask a continuation-page transposition", async () => {
  const fixture = searchFixture("alpha", "alpha", "identical");
  const ledger = createConnectorReplayRequestLedger(fixture);
  const tracked = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });

  const ledgerConnector = createSyntheticConnector(
    ledger.fetch,
    "swap-query-owner",
  );
  const trackedConnector = createSyntheticConnector(
    tracked,
    "swap-query-owner",
  );

  const ledgerPages = [
    await ledgerConnector.search({ query: "alpha", owner: "alpha", page: 1 }),
    await ledgerConnector.search({ query: "alpha", owner: "alpha", page: 2 }),
  ];
  const trackedPages = [
    await trackedConnector.search({ query: "alpha", owner: "alpha", page: 1 }),
    await trackedConnector.search({ query: "alpha", owner: "alpha", page: 2 }),
  ];

  assert.deepEqual(ledgerPages, [
    { id: "identical-page-1", page: 1, query: "alpha", owner: "alpha" },
    { id: "identical-page-2", page: 2, query: "alpha", owner: "alpha" },
  ]);
  assert.deepEqual(trackedPages, ledgerPages);
  assert.deepEqual(ledger.compare(), { equal: true });
  assert.equal(tracked.remainingCount, 0);
  assert.deepEqual(tracked.remainingPositions, []);
  assert.doesNotThrow(() => tracked.assertComplete());
});

test("catches continuation-page query and owner swap across Unicode, space, and literal plus searches", async () => {
  const searches = [
    { id: "unicode", query: "café", owner: "über" },
    { id: "space", query: "tool belt", owner: "open org" },
    { id: "plus", query: "C++", owner: "a+b" },
  ];

  for (const { id, query, owner } of searches) {
    const fixture = searchFixture(query, owner, id);
    const ledger = createConnectorReplayRequestLedger(fixture);
    const tracked = createReplayFetch(fixture, {
      mode: "sequential",
      trackCompletion: true,
    });

    const ledgerConnector = createSyntheticConnector(
      ledger.fetch,
      "swap-query-owner",
    );
    const trackedConnector = createSyntheticConnector(
      tracked,
      "swap-query-owner",
    );

    const firstLedger = await ledgerConnector.search({ query, owner, page: 1 });
    assert.deepEqual(firstLedger, {
      id: `${id}-page-1`,
      page: 1,
      query,
      owner,
    });
    await assert.rejects(
      ledgerConnector.search({ query, owner, page: 2 }),
      UnexpectedRequestError,
    );
    assert.deepEqual(ledger.compare(), {
      equal: false,
      difference: {
        position: 2,
        kind: "request-mismatch",
        dimensions: ["query", "owner"],
      },
    });

    const firstTracked = await trackedConnector.search({
      query,
      owner,
      page: 1,
    });
    assert.deepEqual(firstTracked, firstLedger);
    await assert.rejects(
      trackedConnector.search({ query, owner, page: 2 }),
      UnexpectedRequestError,
    );
    assert.equal(tracked.remainingCount, 1);
    assert.deepEqual(tracked.remainingPositions, [2]);
    assert.throws(
      () => tracked.assertComplete(),
      /unused fixture positions: 2/,
    );
  }
});

test("distinguishes owner change, query change, page change, and equivalent encoding", async () => {
  const query = "café tool++";
  const owner = "atelier + co";
  const cases = [
    {
      name: "swap-query-owner",
      fault: "swap-query-owner",
      dimensions: ["query", "owner"],
    },
    {
      name: "change-owner",
      fault: "change-owner",
      dimensions: ["owner"],
    },
    {
      name: "change-query",
      fault: "change-query",
      dimensions: ["query"],
    },
    {
      name: "change-page",
      fault: "change-page",
      dimensions: ["page"],
    },
  ];

  for (const entry of cases) {
    const fixture = searchFixture(query, owner, entry.name);
    const ledger = createConnectorReplayRequestLedger(fixture);
    const connector = createSyntheticConnector(ledger.fetch, entry.fault);

    await connector.search({ query, owner, page: 1 });
    await assert.rejects(
      connector.search({ query, owner, page: 2 }),
      UnexpectedRequestError,
    );
    assert.deepEqual(ledger.compare(), {
      equal: false,
      difference: {
        position: 2,
        kind: "request-mismatch",
        dimensions: entry.dimensions,
      },
    });
  }

  const fixture = searchFixture(query, owner, "equivalent");
  const ledger = createConnectorReplayRequestLedger(fixture);
  const tracked = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const ledgerConnector = createSyntheticConnector(ledger.fetch, "none");
  const trackedConnector = createSyntheticConnector(tracked, "none");

  for (const [connector] of [[ledgerConnector], [trackedConnector]]) {
    const first = await connector.search({
      query,
      owner,
      page: 1,
      encoding: "equivalent",
      reverseParams: true,
    });
    const second = await connector.search({
      query,
      owner,
      page: 2,
      encoding: "equivalent",
      reverseParams: true,
    });
    assert.deepEqual(first, { id: "equivalent-page-1", page: 1, query, owner });
    assert.deepEqual(second, {
      id: "equivalent-page-2",
      page: 2,
      query,
      owner,
    });
  }

  assert.deepEqual(ledger.compare(), { equal: true });
  assert.equal(tracked.remainingCount, 0);
  assert.deepEqual(tracked.remainingPositions, []);
  assert.doesNotThrow(() => tracked.assertComplete());
});

test("reports first differing request before later unused responses and detects early stop or extra calls", async () => {
  const query = "C++ tools";
  const owner = "café + org";
  const threePageFixture = searchFixture(query, owner, "three-page", [1, 2, 3]);

  const mismatchLedger = createConnectorReplayRequestLedger(threePageFixture);
  const mismatchTracked = createReplayFetch(threePageFixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const mismatchConnector = createSyntheticConnector(
    mismatchLedger.fetch,
    "swap-query-owner",
  );
  const trackedMismatchConnector = createSyntheticConnector(
    mismatchTracked,
    "swap-query-owner",
  );

  await mismatchConnector.search({ query, owner, page: 1 });
  await assert.rejects(
    mismatchConnector.search({ query, owner, page: 2 }),
    UnexpectedRequestError,
  );
  assert.deepEqual(mismatchLedger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["query", "owner"],
    },
  });

  await trackedMismatchConnector.search({ query, owner, page: 1 });
  await assert.rejects(
    trackedMismatchConnector.search({ query, owner, page: 2 }),
    UnexpectedRequestError,
  );
  assert.equal(mismatchTracked.remainingCount, 2);
  assert.deepEqual(mismatchTracked.remainingPositions, [2, 3]);
  assert.throws(
    () => mismatchTracked.assertComplete(),
    /unused fixture positions: 2, 3/,
  );

  const earlyStopLedger = createConnectorReplayRequestLedger(threePageFixture);
  const earlyStopTracked = createReplayFetch(threePageFixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  await createSyntheticConnector(earlyStopLedger.fetch).search({
    query,
    owner,
    page: 1,
  });
  await createSyntheticConnector(earlyStopTracked).search({
    query,
    owner,
    page: 1,
  });
  assert.deepEqual(earlyStopLedger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "unused-response",
      dimensions: [],
    },
  });
  assert.equal(earlyStopTracked.remainingCount, 2);
  assert.deepEqual(earlyStopTracked.remainingPositions, [2, 3]);
  assert.throws(
    () => earlyStopTracked.assertComplete(),
    /unused fixture positions: 2, 3/,
  );

  const twoPageFixture = searchFixture(query, owner, "two-page", [1, 2]);
  const extraLedger = createConnectorReplayRequestLedger(twoPageFixture);
  const extraConnector = createSyntheticConnector(extraLedger.fetch);
  await extraConnector.search({ query, owner, page: 1 });
  await extraConnector.search({ query, owner, page: 2 });
  await assert.rejects(
    extraConnector.search({ query, owner, page: 3 }),
    UnexpectedRequestError,
  );
  assert.deepEqual(extraLedger.compare(), {
    equal: false,
    difference: {
      position: 3,
      kind: "extra-call",
      dimensions: [],
    },
  });
});

test("clean rerun with fresh fixtures passes for identical, Unicode, space, and literal plus searches", async () => {
  const runs = [
    { id: "identical", query: "alpha", owner: "alpha" },
    { id: "unicode", query: "café", owner: "über" },
    { id: "space", query: "tool belt", owner: "open org" },
    { id: "plus", query: "C++", owner: "a+b" },
  ];

  for (const { id, query, owner } of runs) {
    const failedFixture = searchFixture(query, owner, `${id}-failed`);
    const failedLedger = createConnectorReplayRequestLedger(failedFixture);
    const failedConnector = createSyntheticConnector(
      failedLedger.fetch,
      "swap-query-owner",
    );
    await failedConnector.search({ query, owner, page: 1 });
    if (query === owner) {
      await failedConnector.search({ query, owner, page: 2 });
      assert.deepEqual(failedLedger.compare(), { equal: true });
    } else {
      await assert.rejects(
        failedConnector.search({ query, owner, page: 2 }),
        UnexpectedRequestError,
      );
      assert.deepEqual(failedLedger.compare(), {
        equal: false,
        difference: {
          position: 2,
          kind: "request-mismatch",
          dimensions: ["query", "owner"],
        },
      });
    }

    const freshFixture = searchFixture(query, owner, `${id}-clean`);
    const cleanLedger = createConnectorReplayRequestLedger(freshFixture);
    const cleanTracked = createReplayFetch(freshFixture, {
      mode: "sequential",
      trackCompletion: true,
    });
    const cleanLedgerConnector = createSyntheticConnector(
      cleanLedger.fetch,
      "none",
    );
    const cleanTrackedConnector = createSyntheticConnector(
      cleanTracked,
      "none",
    );

    const ledgerResults = [
      await cleanLedgerConnector.search({ query, owner, page: 1 }),
      await cleanLedgerConnector.search({ query, owner, page: 2 }),
    ];
    const trackedResults = [
      await cleanTrackedConnector.search({ query, owner, page: 1 }),
      await cleanTrackedConnector.search({ query, owner, page: 2 }),
    ];

    assert.deepEqual(ledgerResults, [
      { id: `${id}-clean-page-1`, page: 1, query, owner },
      { id: `${id}-clean-page-2`, page: 2, query, owner },
    ]);
    assert.deepEqual(trackedResults, ledgerResults);
    assert.deepEqual(cleanLedger.compare(), { equal: true });
    assert.equal(cleanTracked.remainingCount, 0);
    assert.deepEqual(cleanTracked.remainingPositions, []);
    assert.doesNotThrow(() => cleanTracked.assertComplete());
  }
});
