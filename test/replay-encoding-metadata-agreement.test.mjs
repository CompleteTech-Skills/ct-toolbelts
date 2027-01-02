import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { compareConnectorReplayMetadata } from "../packages/connectors/src/connector-replay-metadata-parity.ts";
import {
  assertConnectorReplayRowEncoding,
  checkConnectorReplayRowEncoding,
} from "../packages/connectors/src/connector-replay-row-encoding.ts";

const endpoint = "https://catalog.example.test/search";
const queryParameter = "query";
const searchText = "toolbelt";
const page = 1;
const requestUrl = `${endpoint}?${queryParameter}=${encodeURIComponent(searchText)}&page=${page}`;
const searchInput = { text: searchText, page };

const expectedListings = [
  {
    source: "synthetic-catalog",
    name: "Café 工具",
    listingUrl: "https://items.example.test/cafe-1",
    description: "Multilingual helper 🚀",
    provider: "Example Labs",
    scores: [{ label: "relevance", value: 91, max: 100 }],
    official: { basis: "publisher" },
    tags: ["i18n", "日本語"],
    categories: ["testing"],
  },
  {
    source: "synthetic-catalog",
    name: "Café 工具",
    listingUrl: "https://items.example.test/cafe-2",
    description: "Second listing with repeated name",
    provider: "Example Labs",
    scores: [{ label: "relevance", value: 72, max: 100 }],
    categories: ["automation"],
  },
  {
    source: "synthetic-catalog",
    name: "Ledger Check 𝄞",
    listingUrl: "https://items.example.test/ledger-3",
    description: "Plain audit listing",
    provider: "North Star Tools",
    scores: [{ label: "stars", value: 18, max: 100 }],
    tags: ["audit"],
    categories: ["quality"],
  },
];

const expectedPage = {
  results: expectedListings,
  dropped: 0,
  more: true,
  total: { count: 7, exact: true },
};

const literalRawText = [
  "{",
  '  "items": [',
  "    {",
  '      "source": "synthetic-catalog",',
  '      "name": "Café 工具",',
  '      "listingUrl": "https://items.example.test/cafe-1",',
  '      "description": "Multilingual helper 🚀",',
  '      "provider": "Example Labs",',
  '      "scores": [{ "label": "relevance", "value": 91, "max": 100 }],',
  '      "official": { "basis": "publisher" },',
  '      "tags": ["i18n", "日本語"],',
  '      "categories": ["testing"]',
  "    },",
  "    {",
  '      "source": "synthetic-catalog",',
  '      "name": "Café 工具",',
  '      "listingUrl": "https://items.example.test/cafe-2",',
  '      "description": "Second listing with repeated name",',
  '      "provider": "Example Labs",',
  '      "scores": [{ "label": "relevance", "value": 72, "max": 100 }],',
  '      "categories": ["automation"]',
  "    },",
  "    {",
  '      "source": "synthetic-catalog",',
  '      "name": "Ledger Check 𝄞",',
  '      "listingUrl": "https://items.example.test/ledger-3",',
  '      "description": "Plain audit listing",',
  '      "provider": "North Star Tools",',
  '      "scores": [{ "label": "stars", "value": 18, "max": 100 }],',
  '      "tags": ["audit"],',
  '      "categories": ["quality"]',
  "    }",
  "  ],",
  '  "more": true,',
  '  "total": { "count": 7, "exact": true }',
  "}",
].join("\n");

const escapedReorderedRawText = [
  "{",
  '  "total": { "exact": true, "count": 7 },',
  '  "more": true,',
  '  "items": [',
  "    {",
  '      "categories": ["testing"],',
  '      "tags": ["i18n", "\\u65e5\\u672c\\u8a9e"],',
  '      "official": { "basis": "publisher" },',
  '      "scores": [{ "max": 100, "value": 91, "label": "relevance" }],',
  '      "provider": "Example Labs",',
  '      "description": "Multilingual helper \\uD83D\\uDE80",',
  '      "listingUrl": "https://items.example.test/cafe-1",',
  '      "name": "Caf\\u00e9 \\u5de5\\u5177",',
  '      "source": "synthetic-catalog"',
  "    },",
  "    {",
  '      "categories": ["automation"],',
  '      "scores": [{ "value": 72, "max": 100, "label": "relevance" }],',
  '      "provider": "Example Labs",',
  '      "description": "Second listing with repeated name",',
  '      "listingUrl": "https://items.example.test/cafe-2",',
  '      "name": "Caf\\u00e9 \\u5de5\\u5177",',
  '      "source": "synthetic-catalog"',
  "    },",
  "    {",
  '      "tags": ["audit"],',
  '      "categories": ["quality"],',
  '      "scores": [{ "label": "stars", "max": 100, "value": 18 }],',
  '      "provider": "North Star Tools",',
  '      "description": "Plain audit listing",',
  '      "listingUrl": "https://items.example.test/ledger-3",',
  '      "name": "Ledger Check \\uD834\\uDD1E",',
  '      "source": "synthetic-catalog"',
  "    }",
  "  ]",
  "}",
].join("\n");

function savedRawExchange(
  rawText,
  status = 200,
  headers = { "content-type": "application/json; charset=utf-8" },
) {
  return {
    exchanges: [
      {
        request: { method: "GET", url: requestUrl, auth: "none" },
        response: { status, headers, rawText },
      },
    ],
  };
}

function createSyntheticConnector(fetch, onResult) {
  return {
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = new URL(endpoint);
      url.searchParams.set(queryParameter, input.text);
      if (input.owner !== undefined) url.searchParams.set("owner", input.owner);
      url.searchParams.set("page", String(input.page));
      const response = await requestJson(fetch, url.href, { now: () => 0 });
      if (!response.ok) {
        onResult?.(response);
        return response;
      }
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items)
      ) {
        const failure = {
          ok: false,
          kind: "bad-response",
          message: "Unexpected synthetic search payload.",
        };
        onResult?.(failure);
        return failure;
      }
      const results = [];
      let dropped = 0;
      for (const rawItem of body.items) {
        const listing = checkListing(rawItem);
        if (listing === null) {
          dropped += 1;
          continue;
        }
        results.push(listing);
      }
      const result = {
        ok: true,
        results,
        more: body.more,
        ...(body.total === undefined ? {} : { total: body.total }),
        dropped,
      };
      onResult?.(result);
      return result;
    },
  };
}

test("row encoding and metadata parity agree across escaped vs literal Unicode and reordered keys", async () => {
  assert.match(escapedReorderedRawText, /\\u00e9/);
  assert.match(escapedReorderedRawText, /\\uD83D\\uDE80/);
  assert.match(escapedReorderedRawText, /\\uD834\\uDD1E/);

  const decodedByReplay = [];
  const literalReport = await assertConnectorReplayRowEncoding(
    (fetch) =>
      createSyntheticConnector(fetch, (result) => {
        decodedByReplay.push(result);
      }),
    {
      endpoint,
      queryParameter,
      searchText,
      page,
      rawText: literalRawText,
      expected: expectedPage,
    },
  );
  const escapedReport = await assertConnectorReplayRowEncoding(
    (fetch) =>
      createSyntheticConnector(fetch, (result) => {
        decodedByReplay.push(result);
      }),
    {
      endpoint,
      queryParameter,
      searchText,
      page,
      rawText: escapedReorderedRawText,
      expected: expectedPage,
    },
  );

  assert.deepEqual(literalReport, {
    ok: true,
    outcome: "matched",
    checkedRows: 3,
    expectedDropped: 0,
    actualDropped: 0,
    failureKind: null,
    disagreements: [],
  });
  assert.deepEqual(escapedReport, literalReport);

  assert.equal(decodedByReplay.length, 2);
  for (const result of decodedByReplay) {
    assert.equal(result.ok, true);
    assert.equal(result.results.length, expectedListings.length);
    for (let index = 0; index < expectedListings.length; index += 1) {
      assert.deepEqual(result.results[index], expectedListings[index]);
    }
  }

  const parity = await compareConnectorReplayMetadata(
    (fetch) => createSyntheticConnector(fetch),
    savedRawExchange(literalRawText),
    savedRawExchange(escapedReorderedRawText),
    searchInput,
  );
  assert.deepEqual(parity, { equal: true });
});

test("detects a single score, category, or provider change without blaming unchanged rows", async () => {
  const cases = [
    {
      label: "score",
      mutate: (items) => {
        items[1].scores[0].value = 50;
      },
      expectedPosition: 2,
      expectedParityField: "results[1].scores[0].value",
      expectedRow: 2,
      expectedEncodingField: "scores[0].value",
      expectedKind: "value-mismatch",
      expectedOutcome: "mismatch",
    },
    {
      label: "category",
      mutate: (items) => {
        items[0].categories[0] = "security";
      },
      expectedPosition: 1,
      expectedParityField: "results[0].categories[0]",
      expectedRow: 1,
      expectedEncodingField: "categories[0]",
      expectedKind: "value-mismatch",
      expectedOutcome: "mismatch",
    },
    {
      label: "provider",
      mutate: (items) => {
        items[2].provider = "Other Labs";
      },
      expectedPosition: 3,
      expectedParityField: "results[2].provider",
      expectedRow: 3,
      expectedEncodingField: "provider",
      expectedKind: "value-mismatch",
      expectedOutcome: "mismatch",
    },
    {
      label: "dropped optional tags",
      mutate: (items) => {
        delete items[0].tags;
      },
      expectedPosition: 1,
      expectedParityField: "results[0].tags",
      expectedRow: 1,
      expectedEncodingField: "tags",
      expectedKind: "lost-optional-field",
      expectedOutcome: "lost-optional-field",
    },
  ];

  for (const testCase of cases) {
    const altered = JSON.parse(escapedReorderedRawText);
    testCase.mutate(altered.items);
    assert.equal(altered.items.length, expectedListings.length);
    assert.deepEqual(
      altered.items.map((item) => item.listingUrl),
      expectedListings.map((item) => item.listingUrl),
    );
    const alteredRawText = JSON.stringify(altered);

    const parity = await compareConnectorReplayMetadata(
      (fetch) => createSyntheticConnector(fetch),
      savedRawExchange(literalRawText),
      savedRawExchange(alteredRawText),
      searchInput,
    );
    assert.deepEqual(
      parity,
      {
        equal: false,
        difference: {
          position: testCase.expectedPosition,
          field: testCase.expectedParityField,
        },
      },
      `${testCase.label}: parity mismatch`,
    );

    const encodingReport = await checkConnectorReplayRowEncoding(
      (fetch) => createSyntheticConnector(fetch),
      {
        endpoint,
        queryParameter,
        searchText,
        page,
        rawText: alteredRawText,
        expected: expectedPage,
      },
    );
    assert.equal(encodingReport.ok, false, `${testCase.label}: encoding ok`);
    assert.equal(
      encodingReport.outcome,
      testCase.expectedOutcome,
      `${testCase.label}: encoding outcome`,
    );
    assert.deepEqual(
      encodingReport.disagreements.map(({ row, field, kind }) => ({
        row,
        field,
        kind,
      })),
      [
        {
          row: testCase.expectedRow,
          field: testCase.expectedEncodingField,
          kind: testCase.expectedKind,
        },
      ],
      `${testCase.label}: only changed row should be blamed`,
    );
    const serialized = JSON.stringify(encodingReport);
    assert.doesNotMatch(serialized, /Multilingual helper/);
    assert.doesNotMatch(serialized, /North Star Tools/);
    assert.doesNotMatch(serialized, /Other Labs/);
  }
});

test("handles an empty search page consistently across both helpers", async () => {
  const emptyFirstRaw =
    '{"items":[],"more":false,"total":{"count":0,"exact":true}}';
  const emptySecondRaw =
    '{"total":{"exact":true,"count":0},"more":false,"items":[]}';
  const expectedEmpty = {
    results: [],
    dropped: 0,
    more: false,
    total: { count: 0, exact: true },
  };

  const report = await assertConnectorReplayRowEncoding(
    (fetch) => createSyntheticConnector(fetch),
    {
      endpoint,
      queryParameter,
      searchText,
      page,
      rawText: emptyFirstRaw,
      expected: expectedEmpty,
    },
  );
  assert.deepEqual(report, {
    ok: true,
    outcome: "matched",
    checkedRows: 0,
    expectedDropped: 0,
    actualDropped: 0,
    failureKind: null,
    disagreements: [],
  });

  const emptyParity = await compareConnectorReplayMetadata(
    (fetch) => createSyntheticConnector(fetch),
    savedRawExchange(emptyFirstRaw),
    savedRawExchange(emptySecondRaw),
    searchInput,
  );
  assert.deepEqual(emptyParity, { equal: true });

  const emptyVsFilled = await compareConnectorReplayMetadata(
    (fetch) => createSyntheticConnector(fetch),
    savedRawExchange(emptyFirstRaw),
    savedRawExchange(literalRawText),
    searchInput,
  );
  assert.deepEqual(emptyVsFilled, {
    equal: false,
    difference: { position: 1, field: "results[0]" },
  });
});

test("reports documented failure results without dropping into body text", async () => {
  const limitedFactory = (fetch) => ({
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = new URL(endpoint);
      url.searchParams.set(queryParameter, input.text);
      url.searchParams.set("page", String(input.page));
      return requestJson(fetch, url.href, { now: () => 0 });
    },
  });

  const report = await checkConnectorReplayRowEncoding(
    (fetch) => createSyntheticConnector(fetch),
    {
      endpoint,
      queryParameter,
      searchText,
      page,
      rawText: '{"error":"rate limited"}',
      expected: expectedPage,
    },
  );
  assert.equal(report.ok, false);
  assert.equal(report.outcome, "lost-response");
  assert.equal(report.failureKind, "bad-response");
  assert.equal(report.actualDropped, null);
  assert.deepEqual(
    report.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [{ row: null, field: "$response", kind: "lost-response" }],
  );

  const sameFailureParity = await compareConnectorReplayMetadata(
    limitedFactory,
    savedRawExchange("{}", 429, {
      "content-type": "application/json",
      "retry-after": "30",
    }),
    savedRawExchange("{}", 429, {
      "content-type": "application/json",
      "retry-after": "60",
    }),
    searchInput,
  );
  assert.deepEqual(sameFailureParity, { equal: true });

  const diffFailureParity = await compareConnectorReplayMetadata(
    limitedFactory,
    savedRawExchange("{}", 429, {
      "content-type": "application/json",
      "retry-after": "30",
    }),
    savedRawExchange("not-json", 200, { "content-type": "application/json" }),
    searchInput,
  );
  assert.deepEqual(diffFailureParity, {
    equal: false,
    difference: { position: 1, field: "kind" },
  });

  const successVsFailureParity = await compareConnectorReplayMetadata(
    (fetch) => createSyntheticConnector(fetch),
    savedRawExchange(literalRawText),
    savedRawExchange("{}", 429, {
      "content-type": "application/json",
      "retry-after": "30",
    }),
    searchInput,
  );
  assert.deepEqual(successVsFailureParity, {
    equal: false,
    difference: { position: 1, field: "ok" },
  });
});
