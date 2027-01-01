import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import {
  compareReplayPagesFieldPresence,
  roundTripViaJson,
} from "../packages/connectors/src/connector-replay-field-presence.ts";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";

const sharedUrl = "https://listings.example.test/shared";
const sourceTagThatLooksLikeCategory = "security";

const cases = [
  {
    name: "sparse listing omits provider, tags, and categories",
    raw: {
      source: "catalog-alpha",
      name: "Sparse",
      listingUrl: "https://listings.example.test/sparse",
      scores: [],
    },
    expected: {
      id: 'skill:["url","https://listings.example.test/sparse"]',
      source: "catalog-alpha",
    },
  },
  {
    name: "provider survives while category evidence is absent",
    raw: {
      source: "catalog-alpha",
      name: "Provider only",
      listingUrl: "https://listings.example.test/provider-only",
      provider: "Example Publisher",
      scores: [],
    },
    expected: {
      id: 'skill:["url","https://listings.example.test/provider-only"]',
      source: "catalog-alpha",
      provider: { value: "Example Publisher", origin: "stated" },
    },
  },
  {
    name: "category-like tag stays source evidence without a primary category",
    raw: {
      source: "catalog-alpha",
      name: "Category and tag",
      listingUrl: "https://listings.example.test/category-and-tag",
      tags: [sourceTagThatLooksLikeCategory],
      scores: [],
    },
    expected: {
      id: 'skill:["url","https://listings.example.test/category-and-tag"]',
      source: "catalog-alpha",
      sourceTags: [sourceTagThatLooksLikeCategory],
    },
  },
  {
    name: "multiple categories remain source evidence without a primary category",
    raw: {
      source: "catalog-alpha",
      name: "Several categories",
      listingUrl: "https://listings.example.test/several-categories",
      categories: ["security", "infrastructure"],
      scores: [],
    },
    expected: {
      id: 'skill:["url","https://listings.example.test/several-categories"]',
      source: "catalog-alpha",
      sourceCategories: ["security", "infrastructure"],
    },
  },
  {
    name: "other category remains source evidence without a primary category",
    raw: {
      source: "catalog-alpha",
      name: "Other category",
      listingUrl: "https://listings.example.test/other-category",
      categories: ["other"],
      scores: [],
    },
    expected: {
      id: 'skill:["url","https://listings.example.test/other-category"]',
      source: "catalog-alpha",
      sourceCategories: ["other"],
    },
  },
  {
    name: "empty optional lists are normalized away by the connector",
    raw: {
      source: "catalog-alpha",
      name: "Empty optional lists",
      listingUrl: "https://listings.example.test/empty-lists",
      tags: [],
      categories: [],
      scores: [],
    },
    expected: {
      id: 'skill:["url","https://listings.example.test/empty-lists"]',
      source: "catalog-alpha",
    },
    normalizedAbsent: ["tags", "categories"],
  },
  {
    name: "one source's metadata for a shared listing",
    raw: {
      source: "catalog-alpha",
      name: "Shared listing",
      listingUrl: sharedUrl,
      provider: "Publisher Alpha",
      categories: ["documents-and-files"],
      scores: [],
    },
    expected: {
      id: `skill:["url",${JSON.stringify(sharedUrl)}]`,
      source: "catalog-alpha",
      provider: { value: "Publisher Alpha", origin: "stated" },
      category: { value: "documents-and-files", origin: "stated" },
      sourceCategories: ["documents-and-files"],
    },
  },
  {
    name: "another source can state different metadata for the same listing",
    raw: {
      source: "catalog-beta",
      name: "Shared listing",
      listingUrl: sharedUrl,
      provider: "Publisher Beta",
      categories: ["software-development"],
      scores: [],
    },
    expected: {
      id: `skill:["url",${JSON.stringify(sharedUrl)}]`,
      source: "catalog-beta",
      provider: { value: "Publisher Beta", origin: "stated" },
      category: { value: "software-development", origin: "stated" },
      sourceCategories: ["software-development"],
    },
  },
];

function acceptedListing(raw) {
  const listing = checkListing(raw);
  assert.ok(listing, `expected valid connector listing: ${raw.name}`);
  return listing;
}

function projectListing(listing) {
  return entryFromListing(
    {
      name: listing.name,
      listingUrl: listing.listingUrl,
      sources: [listing.source],
      ...(listing.provider === undefined ? {} : { provider: listing.provider }),
      ...(listing.tags === undefined ? {} : { tags: listing.tags }),
      ...(listing.categories === undefined
        ? {}
        : { categories: listing.categories }),
    },
    { mayBeSaved: true },
  );
}

test("connector replay field presence agrees with sparse index projection and stated provenance", () => {
  const accepted = cases.map(({ raw }) => acceptedListing(raw));
  const originalPages = [{ page: 1, results: accepted }];
  const replayedPages = roundTripViaJson(originalPages);
  const presence = compareReplayPagesFieldPresence(
    originalPages,
    replayedPages,
  );

  assert.deepEqual(presence, {
    equal: true,
    pagesChecked: 1,
    listingsChecked: cases.length,
    differences: [],
  });

  const entries = replayedPages[0].results.map((listing, index) => {
    const scenario = cases[index];
    assert.ok(scenario);
    const entry = checkIndexEntry(projectListing(listing));
    const { source, ...expectedFields } = scenario.expected;
    const expected = {
      name: listing.name,
      kind: { value: "skill", origin: "stated" },
      sources: { value: [source], origin: "stated" },
      private: false,
      mayBeSaved: true,
      ...expectedFields,
    };

    assert.deepEqual(entry, expected, scenario.name);
    for (const field of scenario.normalizedAbsent ?? []) {
      assert.equal(
        Object.hasOwn(listing, field),
        false,
        `${scenario.name}: connector normalized ${field} away`,
      );
    }
    return entry;
  });

  const alphaShared = entries[6];
  const betaShared = entries[7];
  assert.ok(alphaShared);
  assert.ok(betaShared);
  assert.equal(alphaShared.id, betaShared.id);
  assert.deepEqual(alphaShared.sources, {
    value: ["catalog-alpha"],
    origin: "stated",
  });
  assert.deepEqual(betaShared.sources, {
    value: ["catalog-beta"],
    origin: "stated",
  });
  assert.notDeepEqual(alphaShared.provider, betaShared.provider);
  assert.notDeepEqual(alphaShared.category, betaShared.category);
});
