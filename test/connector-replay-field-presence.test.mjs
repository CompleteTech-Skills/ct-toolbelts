import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import {
  classifyFieldValue,
  compareListingFieldPresence,
  compareReplayPagesFieldPresence,
  roundTripViaJson,
} from "../packages/connectors/src/connector-replay-field-presence.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const source = "synthetic-catalog";
const searchBase = "https://catalog.example.test/search";

function baseListing(name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://items.example.test/${name.toLowerCase()}`,
    description: `Synthetic description for ${name} that must not leak.`,
    provider: "Synthetic Provider",
    sourceVersion: "2.1.0",
    scores: [{ label: "quality", value: 0, max: 0 }],
    official: { basis: "listed-by-owner" },
    tags: ["alpha", "beta"],
    categories: ["testing-and-quality"],
    ...overrides,
  };
}

function pageUrl(page) {
  return `${searchBase}?q=presence&page=${page}`;
}

function createConnector(fetch) {
  return {
    source,
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = pageUrl(input.page);
      const response = await requestJson(fetch, url, {
        now: () => Date.UTC(2026, 11, 30),
      });
      if (!response.ok) return response;
      const body = response.body;
      return {
        ok: true,
        results: body.results.map(checkListing).filter((item) => item !== null),
        more: Boolean(body.more),
        dropped: 0,
      };
    },
  };
}

test("classifyFieldValue distinguishes absent, undefined, null, empty list, zero, and empty string", () => {
  assert.equal(classifyFieldValue(false, undefined), "absent");
  assert.equal(classifyFieldValue(true, undefined), "undefined");
  assert.equal(classifyFieldValue(true, null), "null");
  assert.equal(classifyFieldValue(true, []), "empty-list");
  assert.equal(classifyFieldValue(true, ["a"]), "list");
  assert.equal(classifyFieldValue(true, 0), "zero");
  assert.equal(classifyFieldValue(true, -0), "zero");
  assert.equal(classifyFieldValue(true, 5), "number");
  assert.equal(classifyFieldValue(true, ""), "empty-string");
  assert.equal(classifyFieldValue(true, "text"), "string");
  assert.equal(classifyFieldValue(true, false), "boolean");
  assert.equal(classifyFieldValue(true, {}), "object");
});

test("JSON replay round trip preserves validated listings including zero scores and optional fields", async () => {
  const originalListingOne = checkListing(
    baseListing("One", {
      scores: [
        { label: "quality", value: 0, max: 0 },
        { label: "downloads", value: 42 },
      ],
    }),
  );
  const originalListingTwo = checkListing(
    baseListing("Two", {
      provider: "Second Provider",
      sourceVersion: "0.0.1",
      scores: [{ label: "rank", value: "0" }],
      official: { basis: "org-verified" },
      tags: ["gamma"],
      categories: ["docs"],
    }),
  );
  assert.ok(originalListingOne);
  assert.ok(originalListingTwo);

  const replayFetch = createReplayFetch(
    {
      exchanges: [
        {
          request: { method: "GET", url: pageUrl(1), auth: "none" },
          response: {
            status: 200,
            headers: { "content-type": "application/json" },
            body: roundTripViaJson({
              results: [originalListingOne],
              more: true,
            }),
          },
        },
        {
          request: { method: "GET", url: pageUrl(2), auth: "none" },
          response: {
            status: 200,
            headers: { "content-type": "application/json" },
            body: roundTripViaJson({
              results: [originalListingTwo],
              more: false,
            }),
          },
        },
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );

  const connector = createConnector(replayFetch);
  const page1 = await connector.search({ text: "presence", page: 1 });
  const page2 = await connector.search({ text: "presence", page: 2 });
  assert.equal(page1.ok, true);
  assert.equal(page2.ok, true);
  replayFetch.assertComplete();

  const report = compareReplayPagesFieldPresence(
    [
      { page: 1, results: [originalListingOne] },
      { page: 2, results: [originalListingTwo] },
    ],
    [
      { page: 1, results: page1.results },
      { page: 2, results: page2.results },
    ],
  );
  assert.deepEqual(report, {
    equal: true,
    pagesChecked: 2,
    listingsChecked: 2,
    differences: [],
  });
});

test("distinguishes absent optional fields from explicit empty lists and numeric zero", () => {
  const withoutOptional = baseListing("Minimal", {
    scores: [{ label: "quality", value: 0 }],
  });
  delete withoutOptional.tags;
  delete withoutOptional.categories;
  delete withoutOptional.sourceVersion;
  delete withoutOptional.provider;
  delete withoutOptional.official;

  const withEmptyAndZero = {
    ...withoutOptional,
    scores: [{ label: "quality", value: 0, max: 0 }],
    tags: [],
    categories: [],
  };

  const invented = compareListingFieldPresence(
    withoutOptional,
    withEmptyAndZero,
    1,
    1,
  );
  assert.deepEqual(invented, [
    {
      page: 1,
      listing: 1,
      field: "categories",
      kind: "invented",
      original: "absent",
      replayed: "empty-list",
    },
    {
      page: 1,
      listing: 1,
      field: "scores[0].max",
      kind: "invented",
      original: "absent",
      replayed: "zero",
    },
    {
      page: 1,
      listing: 1,
      field: "tags",
      kind: "invented",
      original: "absent",
      replayed: "empty-list",
    },
  ]);

  const lost = compareListingFieldPresence(
    withEmptyAndZero,
    withoutOptional,
    2,
    3,
  );
  assert.deepEqual(lost, [
    {
      page: 2,
      listing: 3,
      field: "categories",
      kind: "lost",
      original: "empty-list",
      replayed: "absent",
    },
    {
      page: 2,
      listing: 3,
      field: "scores[0].max",
      kind: "lost",
      original: "zero",
      replayed: "absent",
    },
    {
      page: 2,
      listing: 3,
      field: "tags",
      kind: "lost",
      original: "empty-list",
      replayed: "absent",
    },
  ]);
});

test("reports deliberate omissions and invented meaning-changing fields across pages without dumping descriptions", () => {
  const secretMarker = "DO_NOT_DUMP_DESCRIPTION_9f8e7d";
  const page1Listing1 = baseListing("Alpha", {
    description: secretMarker,
    sourceVersion: "1.0.0",
    provider: "Acme Synthetic",
    scores: [{ label: "quality", value: 0, max: 100 }],
    official: { basis: "publisher-domain" },
    tags: ["a"],
    categories: ["cat-1"],
  });
  const page2Listing2 = baseListing("Beta", {
    description: `Second ${secretMarker}`,
    sourceVersion: "3.4.5",
    provider: "Beta Synthetic",
    scores: [{ label: "quality", value: 75, max: 100 }],
    official: { basis: "org-registry" },
    tags: ["b"],
    categories: ["cat-2"],
  });

  // Deliberate omissions on page 1: sourceVersion, official.basis, and description
  const page1Replayed = { ...page1Listing1 };
  delete page1Replayed.sourceVersion;
  delete page1Replayed.description;
  page1Replayed.official = {};

  // Extra field that changes meaning on page 2, plus mutated description and dropped max
  const page2Replayed = {
    ...page2Listing2,
    description: "Rewritten description text",
    provider: "",
    scores: [{ label: "quality", value: 75 }],
    official: { basis: "org-registry", verified: true },
    deprecated: true,
    tags: ["b", "extra"],
  };

  const report = compareReplayPagesFieldPresence(
    [
      { page: 1, results: [page1Listing1] },
      { page: 2, results: [baseListing("Filler"), page2Listing2] },
    ],
    [
      { page: 1, results: [page1Replayed] },
      { page: 2, results: [baseListing("Filler"), page2Replayed] },
    ],
  );

  assert.equal(report.equal, false);
  assert.equal(report.pagesChecked, 2);
  assert.equal(report.listingsChecked, 3);
  assert.deepEqual(report.differences, [
    {
      page: 1,
      listing: 1,
      field: "description",
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: "official.basis",
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: "sourceVersion",
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 2,
      listing: 2,
      field: "deprecated",
      kind: "invented",
      original: "absent",
      replayed: "boolean",
    },
    {
      page: 2,
      listing: 2,
      field: "description",
      kind: "changed",
      original: "string",
      replayed: "string",
    },
    {
      page: 2,
      listing: 2,
      field: "official.verified",
      kind: "invented",
      original: "absent",
      replayed: "boolean",
    },
    {
      page: 2,
      listing: 2,
      field: "provider",
      kind: "changed",
      original: "string",
      replayed: "empty-string",
    },
    {
      page: 2,
      listing: 2,
      field: "scores[0].max",
      kind: "lost",
      original: "number",
      replayed: "absent",
    },
    {
      page: 2,
      listing: 2,
      field: "tags[1]",
      kind: "invented",
      original: "absent",
      replayed: "string",
    },
  ]);

  const serializedReport = JSON.stringify(report);
  assert.equal(serializedReport.includes(secretMarker), false);
  assert.equal(serializedReport.includes("Rewritten description text"), false);
  assert.equal(serializedReport.includes("publisher-domain"), false);
  assert.equal(serializedReport.includes("org-registry"), false);
});

test("ignores object key order and reports missing or extra pages and listings", () => {
  const original = baseListing("Order");
  const reordered = Object.fromEntries(Object.entries(original).reverse());
  assert.deepEqual(compareListingFieldPresence(original, reordered, 1, 1), []);

  const report = compareReplayPagesFieldPresence(
    [
      { page: 1, results: [original, baseListing("Second")] },
      { page: 2, results: [baseListing("Third")] },
    ],
    [
      { page: 1, results: [reordered] },
      { page: 3, results: [baseListing("Extra")] },
    ],
  );
  assert.equal(report.equal, false);
  assert.equal(report.pagesChecked, 3);
  assert.equal(report.listingsChecked, 1);
  assert.deepEqual(report.differences, [
    {
      page: 1,
      listing: 2,
      field: "$listing",
      kind: "lost",
      original: "object",
      replayed: "absent",
    },
    {
      page: 2,
      listing: 0,
      field: "$page",
      kind: "lost",
      original: "object",
      replayed: "absent",
    },
    {
      page: 3,
      listing: 0,
      field: "$page",
      kind: "invented",
      original: "absent",
      replayed: "object",
    },
  ]);
});

test("rejects invalid or duplicate page numbers", () => {
  assert.throws(
    () =>
      compareReplayPagesFieldPresence(
        [{ page: 0, results: [] }],
        [{ page: 0, results: [] }],
      ),
    RangeError,
  );
  assert.throws(
    () =>
      compareReplayPagesFieldPresence(
        [
          { page: 1, results: [] },
          { page: 1, results: [] },
        ],
        [{ page: 1, results: [] }],
      ),
    RangeError,
  );
});

test("distinguishes own undefined property dropped by serialization from absent property", () => {
  const original = { ...baseListing("Undef"), provider: undefined };
  const replayed = roundTripViaJson(original);
  assert.equal(Object.hasOwn(original, "provider"), true);
  assert.equal(Object.hasOwn(replayed, "provider"), false);

  const diffs = compareListingFieldPresence(original, replayed, 1, 1);
  assert.deepEqual(diffs, [
    {
      page: 1,
      listing: 1,
      field: "provider",
      kind: "lost",
      original: "undefined",
      replayed: "absent",
    },
  ]);
});
