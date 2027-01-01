import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import {
  compareReplayPagesFieldPresence,
  roundTripViaJson,
} from "../packages/connectors/src/connector-replay-field-presence.ts";
import {
  assertConnectorReplayRowEncoding,
  checkConnectorReplayRowEncoding,
} from "../packages/connectors/src/connector-replay-row-encoding.ts";

const endpoint = "https://catalog.example.test/search";
const queryParameter = "query";
const searchText = "namesake";
const owner = "sample-owner";

const SHARED_NAME = "Shared Tool";
const ESCAPED_DESC = "Caf\\u00E9 \\u65E5\\u672C\\u8A9E \\uD83D\\uDE80";
const LITERAL_DESC = "Café 日本語 🚀";

function rawPage1Text() {
  return [
    "{",
    '  "items": [',
    "    {",
    '      "source": "synthetic-catalog",',
    `      "name": "${SHARED_NAME}",`,
    '      "listingUrl": "https://items.example.test/shared-alpha",',
    `      "description": "${ESCAPED_DESC}",`,
    '      "provider": "Example Labs",',
    '      "repo": "github.com/example-org/sample-skills",',
    '      "path": "skills/alpha",',
    '      "scores": [{ "label": "quality", "value": 0, "max": 100 }],',
    '      "official": { "basis": "publisher" },',
    '      "tags": ["alpha"],',
    '      "categories": ["encoding"]',
    "    },",
    "    {",
    '      "source": "synthetic-catalog",',
    `      "name": "${SHARED_NAME}",`,
    '      "listingUrl": "https://items.example.test/shared-beta",',
    `      "description": "${LITERAL_DESC}",`,
    '      "provider": "Example Labs",',
    '      "repo": "github.com/example-org/sample-skills",',
    '      "path": "skills/beta",',
    '      "scores": [{ "label": "quality", "value": 0, "max": 100 }],',
    '      "tags": ["beta"],',
    '      "categories": ["encoding"]',
    "    }",
    "  ],",
    '  "more": true,',
    '  "total": { "count": 4, "exact": false }',
    "}",
  ].join("\n");
}

function rawPage2Text() {
  return [
    "{",
    '  "items": [',
    "    {",
    '      "source": "synthetic-catalog",',
    `      "name": "${SHARED_NAME}",`,
    '      "listingUrl": "https://items.example.test/shared-beta-restored",',
    `      "description": "${ESCAPED_DESC}",`,
    '      "provider": "Example Labs",',
    '      "repo": "github.com/example-org/sample-skills",',
    '      "path": "skills/beta",',
    '      "scores": [],',
    '      "tags": [],',
    '      "categories": []',
    "    },",
    "    {",
    '      "source": "synthetic-catalog",',
    `      "name": "${SHARED_NAME}",`,
    '      "listingUrl": "https://items.example.test/shared-gamma",',
    `      "description": "${LITERAL_DESC}",`,
    '      "provider": "Example Labs",',
    '      "repo": "github.com/example-org/sample-skills",',
    '      "path": "skills/gamma",',
    '      "scores": [{ "label": "quality", "value": 0 }],',
    '      "official": false,',
    '      "tags": ["gamma"]',
    "    }",
    "  ],",
    '  "more": false,',
    '  "total": { "count": 4, "exact": false }',
    "}",
  ].join("\n");
}

function expectedPageFromRaw(rawText) {
  const parsed = JSON.parse(rawText);
  const results = parsed.items.map((item) => {
    const accepted = checkListing(item);
    assert.ok(accepted, `expected synthetic item ${item.path} to be accepted`);
    return accepted;
  });
  return {
    results,
    dropped: 0,
    more: parsed.more,
    total: parsed.total,
  };
}

function createFixtureConnectorFactory(behavior = {}) {
  const capturedByPage = new Map();

  const factory = (fetch) => ({
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = new URL(endpoint);
      url.searchParams.set(queryParameter, input.text);
      if (input.owner !== undefined) url.searchParams.set("owner", input.owner);
      url.searchParams.set("page", String(input.page));

      const response = await requestJson(fetch, url.href, { now: () => 0 });
      if (!response.ok) return response;

      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items)
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Invalid synthetic response.",
        };
      }

      const results = [];
      let dropped = 0;
      for (let index = 0; index < body.items.length; index += 1) {
        const listing = checkListing(body.items[index]);
        if (listing === null) {
          dropped += 1;
          continue;
        }
        if (
          behavior.omitDescriptionOnPage === input.page &&
          behavior.omitDescriptionOnRow === index + 1
        ) {
          delete listing.description;
        }
        results.push(listing);
      }

      const pageResult = {
        ok: true,
        results,
        more: behavior.flipMoreOnPage === input.page ? !body.more : body.more,
        total:
          behavior.wrongTotalOnPage === input.page && body.total
            ? { count: body.total.count + 1, exact: !body.total.exact }
            : body.total,
        dropped:
          behavior.wrongDroppedOnPage === input.page ? dropped + 1 : dropped,
      };
      capturedByPage.set(input.page, pageResult);
      return pageResult;
    },
  });

  return { factory, capturedByPage };
}

test("fixture encoding keeps escaped and literal namesake descriptions equivalent while supporting zero scores, false markers, and empty lists", () => {
  const page1Raw = rawPage1Text();
  const page2Raw = rawPage2Text();
  assert.match(page1Raw, /\\u00E9/);
  assert.match(page1Raw, /\\u65E5\\u672C\\u8A9E/);
  assert.match(page1Raw, /\\uD83D\\uDE80/);
  assert.ok(page1Raw.includes(LITERAL_DESC));
  assert.match(page2Raw, /\\u00E9/);
  assert.ok(page2Raw.includes(LITERAL_DESC));

  const page1 = expectedPageFromRaw(page1Raw);
  const page2 = expectedPageFromRaw(page2Raw);

  assert.equal(page1.results[0].name, page1.results[1].name);
  assert.notEqual(page1.results[0].path, page1.results[1].path);
  assert.equal(page1.results[0].description, LITERAL_DESC);
  assert.equal(page1.results[1].description, LITERAL_DESC);
  assert.equal(page1.results[0].scores[0].value, 0);
  assert.equal(page1.results[1].scores[0].value, 0);
  assert.equal(page1.more, true);
  assert.equal(page1.total.count, 4);
  assert.equal(page1.total.exact, false);

  // Empty scores array is preserved; empty tags/categories and boolean official: false normalize to absent.
  assert.deepEqual(page2.results[0].scores, []);
  assert.equal(Object.hasOwn(page2.results[0], "tags"), false);
  assert.equal(Object.hasOwn(page2.results[0], "categories"), false);
  assert.equal(Object.hasOwn(page2.results[1], "official"), false);
  assert.equal(page2.results[1].scores[0].value, 0);
  assert.equal(page2.more, false);
  assert.equal(page2.total.count, 4);
  assert.equal(page2.total.exact, false);
});

test("baseline replay across encoded namesake pages matches both row diagnostics and JSON round-trip field presence", async () => {
  const page1Raw = rawPage1Text();
  const page2Raw = rawPage2Text();
  const expectedPage1 = expectedPageFromRaw(page1Raw);
  const expectedPage2 = expectedPageFromRaw(page2Raw);
  const { factory, capturedByPage } = createFixtureConnectorFactory();

  const report1 = await assertConnectorReplayRowEncoding(factory, {
    endpoint,
    queryParameter,
    searchText,
    owner,
    page: 1,
    rawText: page1Raw,
    expected: expectedPage1,
  });
  const report2 = await assertConnectorReplayRowEncoding(factory, {
    endpoint,
    queryParameter,
    searchText,
    owner,
    page: 2,
    rawText: page2Raw,
    expected: expectedPage2,
  });

  assert.deepEqual(report1, {
    ok: true,
    outcome: "matched",
    checkedRows: 2,
    expectedDropped: 0,
    actualDropped: 0,
    failureKind: null,
    disagreements: [],
  });
  assert.deepEqual(report2, {
    ok: true,
    outcome: "matched",
    checkedRows: 2,
    expectedDropped: 0,
    actualDropped: 0,
    failureKind: null,
    disagreements: [],
  });

  const expectedPages = [
    { page: 1, results: expectedPage1.results },
    { page: 2, results: expectedPage2.results },
  ];
  const replayedPages = roundTripViaJson([
    { page: 1, results: capturedByPage.get(1).results },
    { page: 2, results: capturedByPage.get(2).results },
  ]);

  assert.deepEqual(
    compareReplayPagesFieldPresence(expectedPages, replayedPages),
    {
      equal: true,
      pagesChecked: 2,
      listingsChecked: 4,
      differences: [],
    },
  );
});

test("locates omitted optional description on only the second namesake row and confirms restoration on the next page", async () => {
  const page1Raw = rawPage1Text();
  const page2Raw = rawPage2Text();
  const expectedPage1 = expectedPageFromRaw(page1Raw);
  const expectedPage2 = expectedPageFromRaw(page2Raw);
  const { factory, capturedByPage } = createFixtureConnectorFactory({
    omitDescriptionOnPage: 1,
    omitDescriptionOnRow: 2,
  });

  const report1 = await checkConnectorReplayRowEncoding(factory, {
    endpoint,
    queryParameter,
    searchText,
    owner,
    page: 1,
    rawText: page1Raw,
    expected: expectedPage1,
  });
  const report2 = await checkConnectorReplayRowEncoding(factory, {
    endpoint,
    queryParameter,
    searchText,
    owner,
    page: 2,
    rawText: page2Raw,
    expected: expectedPage2,
  });

  assert.equal(report1.ok, false);
  assert.equal(report1.outcome, "lost-optional-field");
  assert.equal(report1.checkedRows, 2);
  assert.equal(report1.expectedDropped, 0);
  assert.equal(report1.actualDropped, 0);
  assert.equal(report1.failureKind, null);
  assert.deepEqual(
    report1.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [{ row: 2, field: "description", kind: "lost-optional-field" }],
  );
  assert.doesNotMatch(JSON.stringify(report1), /Café 日本語/);

  assert.deepEqual(report2, {
    ok: true,
    outcome: "matched",
    checkedRows: 2,
    expectedDropped: 0,
    actualDropped: 0,
    failureKind: null,
    disagreements: [],
  });

  const actualPage1 = capturedByPage.get(1);
  const actualPage2 = capturedByPage.get(2);
  assert.equal(actualPage1.more, true);
  assert.deepEqual(actualPage1.total, { count: 4, exact: false });
  assert.equal(actualPage1.dropped, 0);
  assert.equal(actualPage2.more, false);
  assert.deepEqual(actualPage2.total, { count: 4, exact: false });
  assert.equal(actualPage2.dropped, 0);
  assert.equal(actualPage1.results[0].description, LITERAL_DESC);
  assert.equal(Object.hasOwn(actualPage1.results[1], "description"), false);
  assert.equal(actualPage2.results[0].description, LITERAL_DESC);
  assert.equal(actualPage2.results[1].description, LITERAL_DESC);

  const expectedPages = [
    { page: 1, results: expectedPage1.results },
    { page: 2, results: expectedPage2.results },
  ];
  const replayedPages = roundTripViaJson([
    { page: 1, results: actualPage1.results },
    { page: 2, results: actualPage2.results },
  ]);
  const presenceReport = compareReplayPagesFieldPresence(
    expectedPages,
    replayedPages,
  );

  assert.deepEqual(presenceReport, {
    equal: false,
    pagesChecked: 2,
    listingsChecked: 4,
    differences: [
      {
        page: 1,
        listing: 2,
        field: "description",
        kind: "lost",
        original: "string",
        replayed: "absent",
      },
    ],
  });

  // Both diagnostics agree on the exact row position and affected field.
  assert.equal(
    report1.disagreements[0].row,
    presenceReport.differences[0].listing,
  );
  assert.equal(
    report1.disagreements[0].field,
    presenceReport.differences[0].field,
  );
  assert.equal(presenceReport.differences[0].page, 1);
});

test("reports page-level totals and metadata mismatches independently from the lost optional field on row 2", async () => {
  const page1Raw = rawPage1Text();
  const expectedPage1 = expectedPageFromRaw(page1Raw);
  const { factory, capturedByPage } = createFixtureConnectorFactory({
    omitDescriptionOnPage: 1,
    omitDescriptionOnRow: 2,
    flipMoreOnPage: 1,
    wrongTotalOnPage: 1,
    wrongDroppedOnPage: 1,
  });

  const report = await checkConnectorReplayRowEncoding(factory, {
    endpoint,
    queryParameter,
    searchText,
    owner,
    page: 1,
    rawText: page1Raw,
    expected: expectedPage1,
  });

  assert.equal(report.ok, false);
  assert.equal(report.outcome, "mismatch");
  assert.equal(report.checkedRows, 2);
  assert.equal(report.expectedDropped, 0);
  assert.equal(report.actualDropped, 1);
  assert.deepEqual(
    report.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [
      { row: null, field: "more", kind: "metadata-mismatch" },
      { row: null, field: "total.count", kind: "metadata-mismatch" },
      { row: null, field: "total.exact", kind: "metadata-mismatch" },
      { row: null, field: "dropped", kind: "metadata-mismatch" },
      { row: 2, field: "description", kind: "lost-optional-field" },
    ],
  );

  // Page-level metadata errors do not appear as listing field diffs after JSON round trip.
  const presenceReport = compareReplayPagesFieldPresence(
    [{ page: 1, results: expectedPage1.results }],
    [{ page: 1, results: roundTripViaJson(capturedByPage.get(1).results) }],
  );
  assert.deepEqual(presenceReport, {
    equal: false,
    pagesChecked: 1,
    listingsChecked: 2,
    differences: [
      {
        page: 1,
        listing: 2,
        field: "description",
        kind: "lost",
        original: "string",
        replayed: "absent",
      },
    ],
  });
});
