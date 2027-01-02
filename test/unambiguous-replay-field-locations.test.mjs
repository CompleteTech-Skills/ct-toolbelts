import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import {
  compareListingFieldPresence,
  compareReplayPagesFieldPresence,
  roundTripViaJson,
} from "../packages/connectors/src/connector-replay-field-presence.ts";

function baseListing(name, overrides = {}) {
  return {
    source: "synthetic-catalog",
    name,
    listingUrl: `https://items.example.test/${name.toLowerCase()}`,
    description: `Synthetic value for ${name} that must never appear in reports.`,
    provider: "Synthetic Provider",
    sourceVersion: "1.2.3",
    scores: [{ label: "quality", value: 0, max: 0 }],
    official: { basis: "listed-by-owner" },
    tags: ["alpha"],
    categories: ["testing-and-quality"],
    ...overrides,
  };
}

test("retains ordinary names and bracketed indexes unchanged", () => {
  const original = baseListing("Ordinary", {
    scores: [{ label: "quality", value: 0, max: 0 }],
    tags: [],
  });
  const replayed = {
    ...original,
    scores: [{ label: "quality", value: 0 }],
    tags: ["alpha"],
    official: { basis: "listed-by-owner", verified: true },
  };
  delete replayed.sourceVersion;

  const diffs = compareListingFieldPresence(original, replayed, 1, 2);
  assert.deepEqual(diffs, [
    {
      page: 1,
      listing: 2,
      field: "official.verified",
      kind: "invented",
      original: "absent",
      replayed: "boolean",
    },
    {
      page: 1,
      listing: 2,
      field: "scores[0].max",
      kind: "lost",
      original: "zero",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 2,
      field: "sourceVersion",
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 2,
      field: "tags[0]",
      kind: "invented",
      original: "absent",
      replayed: "string",
    },
  ]);

  // Existing connector contract remains valid on round-tripped ordinary listings.
  const validated = checkListing(baseListing("ContractCheck"));
  assert.ok(validated);
  assert.deepEqual(
    compareListingFieldPresence(validated, roundTripViaJson(validated), 1, 1),
    [],
  );
});

test("distinguishes literal dots and bracketed numbers from nested paths", () => {
  const original = {
    scores: [{ label: "quality", value: 0, max: 0 }],
    "scores[0].max": 0,
    "scores[0]": { max: 0 },
    official: { basis: "listed-by-owner", ".basis": "nested-dot" },
    "official.basis": "literal-dot",
    "official.": { basis: "trailing-dot" },
    tags: ["first", "second"],
    "tags[1]": "literal-tag",
    "[0]": "literal-bracket-zero",
    0: "numeric-string-key",
  };
  const replayed = {
    scores: [{ label: "quality", value: 0 }],
    official: { basis: "changed-nested" },
    tags: ["first"],
  };

  const diffs = compareListingFieldPresence(original, replayed, 1, 1);
  const fields = diffs.map((d) => d.field);

  // Every reported location must be unique.
  assert.equal(new Set(fields).size, fields.length);

  assert.deepEqual(diffs, [
    {
      page: 1,
      listing: 1,
      field: '["0"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["[0]"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: 'official[".basis"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: "official.basis",
      kind: "changed",
      original: "string",
      replayed: "string",
    },
    {
      page: 1,
      listing: 1,
      field: '["official."]',
      kind: "lost",
      original: "object",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["official.basis"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: "scores[0].max",
      kind: "lost",
      original: "zero",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["scores[0]"]',
      kind: "lost",
      original: "object",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["scores[0].max"]',
      kind: "lost",
      original: "zero",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: "tags[1]",
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["tags[1]"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
  ]);

  // Array index [0] vs object keys "0" and "[0]" at nested and root positions.
  const nestedArrayVsObject = compareListingFieldPresence(
    { scores: ["a"], items: { 0: "b", "[0]": "c" } },
    { scores: ["d"], items: { 0: "e", "[0]": "f" } },
    1,
    1,
  );
  assert.deepEqual(
    nestedArrayVsObject.map((d) => d.field),
    ['items["0"]', 'items["[0]"]', "scores[0]"],
  );

  // Root array [0] vs root object key "0" and "[0]".
  assert.equal(compareListingFieldPresence(["a"], ["b"])[0].field, "[0]");
  assert.equal(
    compareListingFieldPresence({ 0: "a" }, { 0: "b" })[0].field,
    '["0"]',
  );
  assert.equal(
    compareListingFieldPresence({ "[0]": "a" }, { "[0]": "b" })[0].field,
    '["[0]"]',
  );
});

test("handles empty keys at root and nested levels without collision", () => {
  const original = {
    "": { a: 0, "": "nested-empty" },
    a: { "": 1 },
  };
  const replayed = {
    "": { a: 2 },
    a: { "": 1, other: [] },
  };

  const diffs = compareListingFieldPresence(original, replayed, 1, 1);
  assert.deepEqual(diffs, [
    {
      page: 1,
      listing: 1,
      field: '[""][""]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '[""].a',
      kind: "changed",
      original: "zero",
      replayed: "number",
    },
    {
      page: 1,
      listing: 1,
      field: "a.other",
      kind: "invented",
      original: "absent",
      replayed: "empty-list",
    },
  ]);

  // Root empty key is distinct from root value itself.
  const rootEmptyDiff = compareListingFieldPresence({ "": 0 }, {}, 1, 1);
  assert.deepEqual(rootEmptyDiff, [
    {
      page: 1,
      listing: 1,
      field: '[""]',
      kind: "lost",
      original: "zero",
      replayed: "absent",
    },
  ]);
  const rootReplacedDiff = compareListingFieldPresence({ "": 0 }, [], 1, 1);
  assert.equal(rootReplacedDiff[0].field, "");
});

test("distinguishes quotes, backslashes, and sentinel names", () => {
  const original = {
    'a"b': "quote-value",
    "a\\b": "slash-value",
    'a\\"b': "slash-quote-value",
    "a\\": { '"b': "split-pair" },
    $page: "literal-page-key",
    $listing: "literal-listing-key",
  };
  const replayed = {
    'a"b': "quote-changed",
    "a\\b": "slash-changed",
    'a\\"b': "slash-quote-changed",
    "a\\": {},
  };

  const diffs = compareListingFieldPresence(original, replayed, 1, 1);
  const fields = diffs.map((d) => d.field);
  assert.equal(new Set(fields).size, fields.length);

  assert.deepEqual(diffs, [
    {
      page: 1,
      listing: 1,
      field: '["$listing"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["$page"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["a\\"b"]',
      kind: "changed",
      original: "string",
      replayed: "string",
    },
    {
      page: 1,
      listing: 1,
      field: '["a\\\\"]["\\"b"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["a\\\\\\"b"]',
      kind: "changed",
      original: "string",
      replayed: "string",
    },
    {
      page: 1,
      listing: 1,
      field: '["a\\\\b"]',
      kind: "changed",
      original: "string",
      replayed: "string",
    },
  ]);

  const serialized = JSON.stringify(diffs);
  assert.equal(serialized.includes("quote-value"), false);
  assert.equal(serialized.includes("slash-value"), false);
  assert.equal(serialized.includes("split-pair"), false);
  assert.equal(serialized.includes("literal-page-key"), false);
  assert.equal(serialized.includes("literal-listing-key"), false);
});

test("reports deterministic multi-page diffs with zero vs absent scores, empty tags, and no raw values", () => {
  const secretOne = "RAW_SECRET_VALUE_ONE_7c1d";
  const secretTwo = "RAW_SECRET_VALUE_TWO_9a4e";

  const page1Original = {
    description: secretOne,
    scores: [{ label: "quality", value: 0, max: 0 }],
    "scores[0].max": secretOne,
    tags: [],
    "": secretOne,
  };
  const page1Replayed = {
    description: secretTwo,
    scores: [{ label: "quality", value: 0 }],
    tags: [],
    'a"b': secretTwo,
  };

  const page2Original = {
    "official.basis": secretOne,
    official: { basis: secretOne },
    "a\\b": 0,
    tags: [],
  };
  const page2Replayed = {
    official: { basis: secretTwo },
    "a\\b": 5,
    "[0]": secretTwo,
    tags: [secretTwo],
  };

  // Pass pages and object keys in different orders to assert determinism.
  const reportA = compareReplayPagesFieldPresence(
    [
      { page: 1, results: [page1Original] },
      { page: 2, results: [page2Original] },
    ],
    [
      { page: 1, results: [page1Replayed] },
      { page: 2, results: [page2Replayed] },
    ],
  );

  const reverseKeys = (obj) =>
    Object.fromEntries(Object.entries(obj).reverse());

  const reportB = compareReplayPagesFieldPresence(
    [
      { page: 2, results: [reverseKeys(page2Original)] },
      { page: 1, results: [reverseKeys(page1Original)] },
    ],
    [
      { page: 2, results: [reverseKeys(page2Replayed)] },
      { page: 1, results: [reverseKeys(page1Replayed)] },
    ],
  );

  assert.deepEqual(reportA, reportB);
  assert.equal(reportA.equal, false);
  assert.equal(reportA.pagesChecked, 2);
  assert.equal(reportA.listingsChecked, 2);

  assert.deepEqual(reportA.differences, [
    {
      page: 1,
      listing: 1,
      field: '[""]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["a\\"b"]',
      kind: "invented",
      original: "absent",
      replayed: "string",
    },
    {
      page: 1,
      listing: 1,
      field: "description",
      kind: "changed",
      original: "string",
      replayed: "string",
    },
    {
      page: 1,
      listing: 1,
      field: "scores[0].max",
      kind: "lost",
      original: "zero",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["scores[0].max"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 2,
      listing: 1,
      field: '["[0]"]',
      kind: "invented",
      original: "absent",
      replayed: "string",
    },
    {
      page: 2,
      listing: 1,
      field: '["a\\\\b"]',
      kind: "changed",
      original: "zero",
      replayed: "number",
    },
    {
      page: 2,
      listing: 1,
      field: "official.basis",
      kind: "changed",
      original: "string",
      replayed: "string",
    },
    {
      page: 2,
      listing: 1,
      field: '["official.basis"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
    {
      page: 2,
      listing: 1,
      field: "tags[0]",
      kind: "invented",
      original: "absent",
      replayed: "string",
    },
  ]);

  const serialized = JSON.stringify(reportA);
  assert.equal(serialized.includes(secretOne), false);
  assert.equal(serialized.includes(secretTwo), false);
});

test("distinguishes empty tags from absent tags alongside literal tags key", () => {
  const original = {
    tags: [],
    "tags[0]": "literal-element",
  };
  const replayed = {};
  const diffs = compareListingFieldPresence(original, replayed, 1, 1);
  assert.deepEqual(diffs, [
    {
      page: 1,
      listing: 1,
      field: "tags",
      kind: "lost",
      original: "empty-list",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: '["tags[0]"]',
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
  ]);
});
