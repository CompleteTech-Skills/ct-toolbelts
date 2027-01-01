import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { assertPageAccounting } from "../packages/connectors/src/connector-page-accounting-kit.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import {
  assertReplayScoreContract,
  checkReplayScoreContract,
} from "../packages/connectors/src/connector-replay-score-contract.ts";

const searchUrl = (query, page) => {
  const url = new URL("https://catalog.example.test/search");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "10");
  if (page !== 1) url.searchParams.set("page", String(page));
  return url.href;
};

const exchange = (query, page, status, body) => ({
  request: { method: "GET", url: searchUrl(query, page), auth: "none" },
  response: { status, body },
});

const beforeListing = {
  source: "catalog-alpha.example",
  name: "shared-tool",
  listingUrl: "https://catalog-alpha.example/skills/alpha-org/shared-tool",
  repo: "github.com/alpha-org/alpha-tools",
  path: "skills/shared-tool",
  official: { basis: "publisher-domain" },
  scores: [{ label: "rating", value: 0, max: 5 }],
};

const missingScoreListing = {
  source: "catalog-alpha.example",
  name: "unscored-tool",
  listingUrl: "https://catalog-alpha.example/skills/alpha-org/unscored-tool",
  repo: "github.com/alpha-org/alpha-tools",
  path: "skills/unscored-tool",
  scores: [],
};

const afterListing = {
  source: "catalog-beta.example",
  name: "shared-tool",
  listingUrl: "https://catalog-beta.example/skills/beta-org/shared-tool",
  repo: "github.com/beta-org/beta-tools",
  path: "packages/shared-tool",
  scores: [{ label: "rating", value: 84, max: 100 }],
};

function createReplayConnector(fixture) {
  const ledger = createConnectorReplayRequestLedger(fixture);
  const connector = {
    source: "synthetic-combined",
    async search(input, signal) {
      const page = input.page ?? 1;
      const response = await requestJson(
        ledger.fetch,
        searchUrl(input.text, page),
        {
          signal,
          now: () => 1_700_000_000_000,
        },
      );
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items) ||
        typeof body.more !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      const results = [];
      let dropped = 0;
      for (const item of body.items) {
        const listing = checkListing(item);
        if (listing === null) dropped += 1;
        else results.push(listing);
      }
      return {
        ok: true,
        results,
        dropped,
        more: body.more,
        ...(body.total === undefined ? {} : { total: body.total }),
      };
    },
  };
  return { connector, ledger };
}

async function collectPages(connector, query, maxPages = 5) {
  const pages = [];
  const rows = [];
  const byPage = new Map();
  for (let page = 1; page <= maxPages; page += 1) {
    const input = { text: query, limit: 10, page };
    const result = await connector.search(input);
    pages.push({ page, input, result });
    byPage.set(page, result);
    if (!result.ok) break;
    rows.push(...result.results);
    if (!result.more) break;
  }
  const cachedConnector = {
    source: connector.source,
    async search(input) {
      const page = input.page ?? 1;
      if (!byPage.has(page)) {
        throw new Error(`Page ${page} was not fetched.`);
      }
      return byPage.get(page);
    },
  };
  return { pages, rows, cachedConnector };
}

const ownershipSnapshot = (listing) => ({
  source: listing.source,
  name: listing.name,
  repo: listing.repo,
  path: listing.path,
  official: listing.official,
  scores: listing.scores,
});

test("keeps same-name listings with different score scales, genuine zero, and missing score distinct across a continuing empty page", async () => {
  const query = "shared-tool";
  const { connector, ledger } = createReplayConnector({
    exchanges: [
      exchange(query, 1, 200, {
        items: [beforeListing, missingScoreListing],
        more: true,
        total: { count: 3, exact: true },
      }),
      exchange(query, 2, 200, {
        items: [],
        more: true,
        total: { count: 3, exact: true },
      }),
      exchange(query, 3, 200, {
        items: [afterListing],
        more: false,
        total: { count: 3, exact: true },
      }),
    ],
  });

  const { pages, rows, cachedConnector } = await collectPages(connector, query);
  assert.deepEqual(
    pages.map((entry) => entry.page),
    [1, 2, 3],
  );
  assert.deepEqual(ledger.compare(), { equal: true });

  const pageReport = await assertPageAccounting(cachedConnector, [
    {
      id: "page-1-before-empty",
      input: { text: query, limit: 10, page: 1 },
      expected: {
        outcome: "listings",
        names: ["shared-tool", "unscored-tool"],
        dropped: 0,
        more: true,
        total: { count: 3, exact: true },
      },
    },
    {
      id: "page-2-empty-continues",
      input: { text: query, limit: 10, page: 2 },
      expected: {
        outcome: "empty",
        names: [],
        dropped: 0,
        more: true,
        total: { count: 3, exact: true },
      },
    },
    {
      id: "page-3-after-empty",
      input: { text: query, limit: 10, page: 3 },
      expected: {
        outcome: "listings",
        names: ["shared-tool"],
        dropped: 0,
        more: false,
        total: { count: 3, exact: true },
      },
    },
  ]);
  assert.equal(pageReport.passed, 3);

  const scoreReport = await assertReplayScoreContract(cachedConnector, [
    {
      id: "scores-page-1",
      input: { text: query, limit: 10, page: 1 },
      expected: {
        ok: true,
        listings: [beforeListing, missingScoreListing],
      },
    },
    {
      id: "scores-page-2-empty",
      input: { text: query, limit: 10, page: 2 },
      expected: { ok: true, listings: [] },
    },
    {
      id: "scores-page-3",
      input: { text: query, limit: 10, page: 3 },
      expected: { ok: true, listings: [afterListing] },
    },
  ]);
  assert.equal(scoreReport.passed, 3);

  assert.deepEqual(rows.map(ownershipSnapshot), [
    ownershipSnapshot(beforeListing),
    ownershipSnapshot(missingScoreListing),
    ownershipSnapshot(afterListing),
  ]);
  assert.strictEqual(rows[0].scores[0].value, 0);
  assert.strictEqual(rows[0].scores[0].max, 5);
  assert.deepEqual(rows[1].scores, []);
  assert.strictEqual(rows[2].scores[0].value, 84);
  assert.strictEqual(rows[2].scores[0].max, 100);
});

test("stops at an empty middle page that ends the search and leaves later fixture pages unused", async () => {
  const query = "shared-tool";
  const { connector, ledger } = createReplayConnector({
    exchanges: [
      exchange(query, 1, 200, {
        items: [beforeListing, missingScoreListing],
        more: true,
        total: { count: 2, exact: true },
      }),
      exchange(query, 2, 200, {
        items: [],
        more: false,
        total: { count: 2, exact: true },
      }),
      exchange(query, 3, 200, {
        items: [afterListing],
        more: false,
      }),
    ],
  });

  const { pages, rows, cachedConnector } = await collectPages(connector, query);
  assert.deepEqual(
    pages.map((entry) => entry.page),
    [1, 2],
  );
  assert.deepEqual(ledger.compare(), {
    equal: false,
    difference: {
      position: 3,
      kind: "unused-response",
      dimensions: [],
    },
  });

  const pageReport = await assertPageAccounting(cachedConnector, [
    {
      id: "page-1-before-stop",
      input: { text: query, limit: 10, page: 1 },
      expected: {
        outcome: "listings",
        names: ["shared-tool", "unscored-tool"],
        dropped: 0,
        more: true,
        total: { count: 2, exact: true },
      },
    },
    {
      id: "page-2-empty-ends-search",
      input: { text: query, limit: 10, page: 2 },
      expected: {
        outcome: "empty",
        names: [],
        dropped: 0,
        more: false,
        total: { count: 2, exact: true },
      },
    },
  ]);
  assert.equal(pageReport.passed, 2);

  const scoreReport = await assertReplayScoreContract(cachedConnector, [
    {
      id: "scores-page-1-before-stop",
      input: { text: query, limit: 10, page: 1 },
      expected: {
        ok: true,
        listings: [beforeListing, missingScoreListing],
      },
    },
    {
      id: "scores-page-2-empty-stop",
      input: { text: query, limit: 10, page: 2 },
      expected: { ok: true, listings: [] },
    },
  ]);
  assert.equal(scoreReport.passed, 2);

  assert.deepEqual(rows.map(ownershipSnapshot), [
    ownershipSnapshot(beforeListing),
    ownershipSnapshot(missingScoreListing),
  ]);
});

test("records the failed request after a continuing empty page while keeping earlier listing ownership intact", async () => {
  const query = "shared-tool";
  const { connector, ledger } = createReplayConnector({
    exchanges: [
      exchange(query, 1, 200, {
        items: [beforeListing, missingScoreListing],
        more: true,
      }),
      exchange(query, 2, 200, {
        items: [],
        more: true,
      }),
      exchange(query, 3, 503, { error: "synthetic upstream outage" }),
    ],
  });

  const { pages, rows, cachedConnector } = await collectPages(connector, query);
  assert.deepEqual(
    pages.map((entry) => entry.page),
    [1, 2, 3],
  );
  assert.deepEqual(ledger.compare(), { equal: true });

  const pageReport = await assertPageAccounting(cachedConnector, [
    {
      id: "page-1-before-outage",
      input: { text: query, limit: 10, page: 1 },
      expected: {
        outcome: "listings",
        names: ["shared-tool", "unscored-tool"],
        dropped: 0,
        more: true,
        total: null,
      },
    },
    {
      id: "page-2-empty-before-outage",
      input: { text: query, limit: 10, page: 2 },
      expected: {
        outcome: "empty",
        names: [],
        dropped: 0,
        more: true,
        total: null,
      },
    },
    {
      id: "page-3-fixture-failure",
      input: { text: query, limit: 10, page: 3 },
      expected: {
        ok: false,
        outcome: "failure",
        failureKind: "offline",
      },
    },
  ]);
  assert.equal(pageReport.passed, 3);

  const scoreReport = await assertReplayScoreContract(cachedConnector, [
    {
      id: "scores-page-1-before-outage",
      input: { text: query, limit: 10, page: 1 },
      expected: {
        ok: true,
        listings: [beforeListing, missingScoreListing],
      },
    },
    {
      id: "scores-page-2-empty-before-outage",
      input: { text: query, limit: 10, page: 2 },
      expected: { ok: true, listings: [] },
    },
    {
      id: "scores-page-3-failure",
      input: { text: query, limit: 10, page: 3 },
      expected: { ok: false, failureKind: "offline" },
    },
  ]);
  assert.equal(scoreReport.passed, 3);

  assert.deepEqual(rows.map(ownershipSnapshot), [
    ownershipSnapshot(beforeListing),
    ownershipSnapshot(missingScoreListing),
  ]);
});

test("detects score-scale confusion and missing-vs-zero drift between same-name listings", async () => {
  const query = "shared-tool";
  const swappedScaleAfter = {
    ...afterListing,
    scores: [{ label: "rating", value: 0, max: 5 }],
  };
  const missingZeroBefore = {
    ...beforeListing,
    scores: [],
  };
  const { connector } = createReplayConnector({
    exchanges: [
      exchange(query, 1, 200, {
        items: [missingZeroBefore],
        more: true,
      }),
      exchange(query, 2, 200, {
        items: [],
        more: true,
      }),
      exchange(query, 3, 200, {
        items: [swappedScaleAfter],
        more: false,
      }),
    ],
  });

  const { cachedConnector } = await collectPages(connector, query);
  const scoreReport = await checkReplayScoreContract(cachedConnector, [
    {
      id: "page-1-expects-genuine-zero",
      input: { text: query, limit: 10, page: 1 },
      expected: { ok: true, listings: [beforeListing] },
    },
    {
      id: "page-3-expects-100-scale",
      input: { text: query, limit: 10, page: 3 },
      expected: { ok: true, listings: [afterListing] },
    },
  ]);
  assert.equal(scoreReport.ok, false);
  assert.deepEqual(
    scoreReport.differences.map(({ page, source, field }) => [
      page,
      source,
      field,
    ]),
    [
      [1, "catalog-alpha.example", "scores[0]"],
      [3, "catalog-beta.example", "scores[0].value"],
      [3, "catalog-beta.example", "scores[0].max"],
    ],
  );
});
