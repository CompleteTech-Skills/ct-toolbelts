import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import {
  compareReplayPagesFieldPresence,
  roundTripViaJson,
} from "../packages/connectors/src/connector-replay-field-presence.ts";

const source = "synthetic-catalog";
const listing = (name, slug, overrides = {}) => ({
  source,
  name,
  listingUrl: `https://listings.example.test/${slug}`,
  scores: [{ label: "quality", value: 0 }],
  ...overrides,
});

function acceptedListing(value) {
  const result = checkListing(value);
  assert.ok(result, `expected ${value.name} to satisfy the connector contract`);
  return result;
}

const page = (results) => ({
  ok: true,
  results,
  more: false,
  dropped: 0,
});

test("JSON replay preserves sparse fields across relocation and one-sided identity ambiguity", () => {
  const zeroScoreMoved = acceptedListing(
    listing("Moved zero", "moved-zero", { tags: [] }),
  );
  const repeatedBeforeA = acceptedListing(
    listing("Repeated A", "repeated", { provider: "provider-a" }),
  );
  const repeatedBeforeB = acceptedListing(
    listing("Repeated B", "repeated", { provider: "provider-b" }),
  );
  const editedStable = acceptedListing(
    listing("Stable", "stable", { tags: ["before"] }),
  );
  const repeatedAfter = acceptedListing(
    listing("Repeated survivor", "repeated", { provider: "provider-a" }),
  );
  const editedStableAfter = acceptedListing({
    ...editedStable,
    tags: ["after"],
  });

  // The contract accepts an empty tag list as input and normalizes it to absent.
  assert.equal(Object.hasOwn(zeroScoreMoved, "tags"), false);
  assert.equal(Object.hasOwn(zeroScoreMoved, "provider"), false);
  assert.equal(zeroScoreMoved.scores[0].value, 0);

  const beforePages = [
    { page: 1, results: [zeroScoreMoved, repeatedBeforeA, editedStable] },
    { page: 2, results: [repeatedBeforeB] },
  ];
  const afterPages = [
    { page: 1, results: [editedStableAfter, zeroScoreMoved, repeatedAfter] },
    { page: 2, results: [] },
  ];
  const replayedBeforePages = roundTripViaJson(beforePages);
  const replayedAfterPages = roundTripViaJson(afterPages);

  assert.deepEqual(
    compareReplayPagesFieldPresence(beforePages, replayedBeforePages),
    {
      equal: true,
      pagesChecked: 2,
      listingsChecked: 4,
      differences: [],
    },
  );
  assert.deepEqual(
    compareReplayPagesFieldPresence(afterPages, replayedAfterPages),
    {
      equal: true,
      pagesChecked: 2,
      listingsChecked: 3,
      differences: [],
    },
  );

  const beforeRelocation = compareConnectorReplayListingRelocation(
    page(beforePages.flatMap(({ results }) => results)),
    page(afterPages.flatMap(({ results }) => results)),
  );
  const replayedRelocation = compareConnectorReplayListingRelocation(
    page(replayedBeforePages.flatMap(({ results }) => results)),
    page(replayedAfterPages.flatMap(({ results }) => results)),
  );

  assert.deepEqual(replayedRelocation, beforeRelocation);
  assert.deepEqual(beforeRelocation.matched, [
    {
      source,
      listingUrl: zeroScoreMoved.listingUrl,
      previousPosition: 1,
      nextPosition: 2,
      moved: true,
      changedFields: [],
      lostFields: [],
      addedFields: [],
    },
    {
      source,
      listingUrl: editedStable.listingUrl,
      previousPosition: 3,
      nextPosition: 1,
      moved: true,
      changedFields: ["tags"],
      lostFields: [],
      addedFields: [],
    },
  ]);
  assert.deepEqual(beforeRelocation.ambiguous, [
    {
      source,
      listingUrl: repeatedBeforeA.listingUrl,
      previousPositions: [2, 4],
      nextPositions: [3],
    },
  ]);
  assert.deepEqual(beforeRelocation.arrivals, []);
  assert.deepEqual(beforeRelocation.departures, []);
});
