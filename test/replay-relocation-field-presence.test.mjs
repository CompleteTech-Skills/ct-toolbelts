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
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const source = "synthetic-catalog";
const searchBase = "https://catalog.example.test/search";
const fixedNow = () => Date.UTC(2026, 11, 30);

function makeListing(name, url, overrides = {}) {
  return {
    source,
    name,
    listingUrl: url,
    description: `Synthetic description for ${name}.`,
    provider: "Synthetic Provider",
    sourceVersion: "1.2.3",
    scores: [{ label: "quality", value: 0, max: 0 }],
    official: { basis: "listed-by-owner" },
    tags: ["alpha"],
    categories: ["testing-and-quality"],
    ...overrides,
  };
}

function pageUrl(page) {
  return `${searchBase}?q=relocation&page=${page}`;
}

function createOfflineConnector(fetch) {
  return {
    source,
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const response = await requestJson(fetch, pageUrl(input.page), {
        now: fixedNow,
      });
      if (!response.ok) return response;
      const body = response.body;
      const rawResults = Array.isArray(body?.results) ? body.results : [];
      const results = [];
      let dropped = 0;
      for (const item of rawResults) {
        const checked = checkListing(item);
        if (checked === null) dropped += 1;
        else results.push(checked);
      }
      return {
        ok: true,
        results,
        more: Boolean(body?.more),
        dropped,
      };
    },
  };
}

function makeFixture(page, status, body) {
  return {
    exchanges: [
      {
        request: { method: "GET", url: pageUrl(page), auth: "none" },
        response: {
          status,
          headers: { "content-type": "application/json" },
          body: roundTripViaJson(body),
        },
      },
    ],
  };
}

async function replayPage(saved, page) {
  const replayFetch = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = createOfflineConnector(replayFetch);
  const result = await connector.search({ text: "relocation", page });
  replayFetch.assertComplete();
  return result;
}

function pairFieldPresenceByRelocation(previous, next, report, page = 1) {
  assert.equal(report.comparable, true);
  const prevByKey = new Map();
  const nextByKey = new Map();
  for (const item of previous.results) {
    prevByKey.set(JSON.stringify([item.source, item.listingUrl]), item);
  }
  for (const item of next.results) {
    nextByKey.set(JSON.stringify([item.source, item.listingUrl]), item);
  }

  return report.matched.map((entry) => {
    const key = JSON.stringify([entry.source, entry.listingUrl]);
    const diffs = compareListingFieldPresence(
      prevByKey.get(key),
      nextByKey.get(key),
      page,
      entry.nextPosition,
    );
    return {
      listingUrl: entry.listingUrl,
      previousPosition: entry.previousPosition,
      nextPosition: entry.nextPosition,
      moved: entry.moved,
      changedFields: entry.changedFields,
      lostFields: entry.lostFields,
      addedFields: entry.addedFields,
      differences: diffs,
    };
  });
}

test("reordered fixture revisions preserve field-presence changes on the listing instead of its old row number", async () => {
  const privateMarker = "PRIVATE_DESCRIPTION_MARKER_4c91";
  const alphaV1 = makeListing("Alpha", "https://items.example.test/alpha", {
    description: `${privateMarker} alpha`,
    provider: "Alpha Org",
    sourceVersion: "1.0.0",
    scores: [{ label: "stars", value: 42, max: 100 }],
    tags: ["search", "cli"],
  });
  const betaV1 = makeListing("Beta", "https://items.example.test/beta", {
    description: `${privateMarker} beta`,
    provider: "Beta Org",
    sourceVersion: "2.0.0",
    scores: [{ label: "quality", value: 0, max: 0 }],
    tags: ["docs"],
  });
  const gammaV1 = makeListing("Gamma", "https://items.example.test/gamma", {
    description: `${privateMarker} gamma`,
    provider: "Gamma Org",
    sourceVersion: "3.0.0",
    scores: [{ label: "fit", value: 7, max: 10 }],
    official: { basis: "org-verified" },
    tags: ["lint"],
  });

  // Alpha moves 1 -> 3, loses optional provider, and clears valid scores list to [].
  const { provider: _droppedProvider, ...alphaWithoutProvider } = alphaV1;
  const alphaV2 = {
    ...alphaWithoutProvider,
    scores: [],
  };
  // Beta moves 2 -> 1 and retains numeric zero scores untouched.
  const betaV2 = { ...betaV1 };
  // Gamma moves 3 -> 2 and drops optional sourceVersion while keeping scores.
  const { sourceVersion: _droppedVersion, ...gammaV2 } = gammaV1;

  const previous = await replayPage(
    makeFixture(1, 200, {
      results: [alphaV1, betaV1, gammaV1],
      more: false,
    }),
    1,
  );
  const next = await replayPage(
    makeFixture(1, 200, {
      results: [betaV2, gammaV2, alphaV2],
      more: false,
    }),
    1,
  );

  assert.equal(previous.ok, true);
  assert.equal(next.ok, true);
  assert.equal(previous.dropped, 0);
  assert.equal(next.dropped, 0);

  // Confirm numeric zero survives serialization and contract validation.
  assert.deepEqual(next.results[0].scores, [
    { label: "quality", value: 0, max: 0 },
  ]);
  assert.equal(
    classifyFieldValue(true, next.results[0].scores[0].value),
    "zero",
  );
  assert.equal(classifyFieldValue(true, next.results[0].scores[0].max), "zero");
  // Confirm empty scores list survives serialization and contract validation.
  assert.deepEqual(next.results[2].scores, []);
  assert.equal(classifyFieldValue(true, next.results[2].scores), "empty-list");

  const relocation = compareConnectorReplayListingRelocation(previous, next);
  assert.equal(relocation.comparable, true);
  assert.equal(relocation.exactOrder, false);
  assert.equal(relocation.reordered, true);
  assert.deepEqual(relocation.arrivals, []);
  assert.deepEqual(relocation.departures, []);
  assert.deepEqual(relocation.ambiguous, []);
  assert.deepEqual(relocation.pageMetadataChanged, []);

  const paired = pairFieldPresenceByRelocation(previous, next, relocation, 1);
  assert.deepEqual(paired, [
    {
      listingUrl: "https://items.example.test/alpha",
      previousPosition: 1,
      nextPosition: 3,
      moved: true,
      changedFields: ["provider", "scores"],
      lostFields: ["provider"],
      addedFields: [],
      differences: [
        {
          page: 1,
          listing: 3,
          field: "provider",
          kind: "lost",
          original: "string",
          replayed: "absent",
        },
        {
          page: 1,
          listing: 3,
          field: "scores[0]",
          kind: "lost",
          original: "object",
          replayed: "absent",
        },
      ],
    },
    {
      listingUrl: "https://items.example.test/beta",
      previousPosition: 2,
      nextPosition: 1,
      moved: true,
      changedFields: [],
      lostFields: [],
      addedFields: [],
      differences: [],
    },
    {
      listingUrl: "https://items.example.test/gamma",
      previousPosition: 3,
      nextPosition: 2,
      moved: true,
      changedFields: ["sourceVersion"],
      lostFields: ["sourceVersion"],
      addedFields: [],
      differences: [
        {
          page: 1,
          listing: 2,
          field: "sourceVersion",
          kind: "lost",
          original: "string",
          replayed: "absent",
        },
      ],
    },
  ]);

  // Contrast with naive positional comparison, which reports Alpha vs Beta at row 1.
  const positional = compareReplayPagesFieldPresence(
    [{ page: 1, results: previous.results }],
    [{ page: 1, results: next.results }],
  );
  assert.equal(positional.equal, false);
  assert.equal(
    positional.differences.some(
      (diff) => diff.listing === 1 && diff.field === "listingUrl",
    ),
    true,
  );

  // Neither report leaks raw descriptions or provider values.
  const combined = JSON.stringify({ relocation, paired });
  assert.equal(combined.includes(privateMarker), false);
  assert.equal(combined.includes("Alpha Org"), false);
  assert.equal(combined.includes("Beta Org"), false);
  assert.equal(combined.includes("Gamma Org"), false);
});

test("distinguishes serialization survivors from undefined and contract-normalized empty tag lists", async () => {
  const original = {
    source,
    name: "SerializeCheck",
    listingUrl: "https://items.example.test/serialize-check",
    provider: undefined,
    sourceVersion: "",
    scores: [{ label: "quality", value: 0, max: 0 }],
    tags: [],
    categories: [],
    extraNull: null,
  };

  // Raw JSON round trip drops own undefined, but keeps empty lists, zero, empty string, and null.
  const roundTripped = roundTripViaJson(original);
  assert.equal(Object.hasOwn(original, "provider"), true);
  assert.equal(Object.hasOwn(roundTripped, "provider"), false);
  assert.deepEqual(compareListingFieldPresence(original, roundTripped, 1, 1), [
    {
      page: 1,
      listing: 1,
      field: "provider",
      kind: "lost",
      original: "undefined",
      replayed: "absent",
    },
  ]);
  assert.equal(classifyFieldValue(true, roundTripped.tags), "empty-list");
  assert.equal(classifyFieldValue(true, roundTripped.categories), "empty-list");
  assert.equal(
    classifyFieldValue(true, roundTripped.sourceVersion),
    "empty-string",
  );
  assert.equal(classifyFieldValue(true, roundTripped.extraNull), "null");
  assert.equal(classifyFieldValue(true, roundTripped.scores[0].value), "zero");

  // Replaying through checkListing keeps valid scores: [] and numeric zero,
  // while omitting empty tags/categories arrays (empty-list -> absent).
  const replayed = await replayPage(
    makeFixture(1, 200, {
      results: [
        {
          ...original,
          scores: [],
        },
      ],
      more: false,
    }),
    1,
  );
  assert.equal(replayed.ok, true);
  assert.equal(replayed.results.length, 1);

  const normalizedDiffs = compareListingFieldPresence(
    roundTripped,
    replayed.results[0],
    1,
    1,
  );
  assert.deepEqual(normalizedDiffs, [
    {
      page: 1,
      listing: 1,
      field: "categories",
      kind: "lost",
      original: "empty-list",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: "extraNull",
      kind: "lost",
      original: "null",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: "scores[0]",
      kind: "lost",
      original: "object",
      replayed: "absent",
    },
    {
      page: 1,
      listing: 1,
      field: "tags",
      kind: "lost",
      original: "empty-list",
      replayed: "absent",
    },
  ]);
});

test("repeated listing URLs with different metadata are marked ambiguous and never confidently paired", async () => {
  const dupUrl = "https://items.example.test/shared";
  const dupOne = makeListing("Shared Variant One", dupUrl, {
    provider: "Provider One",
    tags: ["one"],
    scores: [{ label: "quality", value: 0 }],
  });
  const dupTwo = makeListing("Shared Variant Two", dupUrl, {
    provider: "Provider Two",
    tags: ["two"],
    scores: [{ label: "quality", value: 5 }],
  });
  const uniqueBefore = makeListing(
    "Unique",
    "https://items.example.test/unique",
    {
      provider: "Unique Org",
      scores: [{ label: "quality", value: 0 }],
    },
  );
  const { provider: _dropUniqueProvider, ...uniqueAfter } = uniqueBefore;

  const previous = await replayPage(
    makeFixture(1, 200, {
      results: [dupOne, uniqueBefore, dupTwo],
      more: false,
    }),
    1,
  );
  const next = await replayPage(
    makeFixture(1, 200, {
      results: [uniqueAfter, dupTwo, dupOne],
      more: false,
    }),
    1,
  );

  assert.equal(previous.ok, true);
  assert.equal(next.ok, true);

  const report = compareConnectorReplayListingRelocation(previous, next);
  assert.deepEqual(report, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source,
        listingUrl: "https://items.example.test/unique",
        previousPosition: 2,
        nextPosition: 1,
        moved: true,
        changedFields: ["provider"],
        lostFields: ["provider"],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [],
    ambiguous: [
      {
        source,
        listingUrl: dupUrl,
        previousPositions: [1, 3],
        nextPositions: [2, 3],
      },
    ],
    pageMetadataChanged: [],
  });

  // Only uniquely matched listings receive paired field-presence comparisons.
  const paired = pairFieldPresenceByRelocation(previous, next, report, 1);
  assert.equal(paired.length, 1);
  assert.equal(paired[0].listingUrl, "https://items.example.test/unique");
  assert.deepEqual(paired[0].differences, [
    {
      page: 1,
      listing: 1,
      field: "provider",
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
  ]);
});

test("failed replayed page does not produce a confident pairing and differs from an empty page", async () => {
  const alpha = makeListing("Alpha", "https://items.example.test/alpha", {
    scores: [{ label: "quality", value: 0 }],
  });

  const okPage = await replayPage(
    makeFixture(1, 200, { results: [alpha], more: false }),
    1,
  );
  const failedPage = await replayPage(
    makeFixture(1, 503, { error: "temporarily unavailable" }),
    1,
  );
  const emptyPage = await replayPage(
    makeFixture(1, 200, { results: [], more: false }),
    1,
  );

  assert.equal(okPage.ok, true);
  assert.equal(failedPage.ok, false);
  assert.equal(emptyPage.ok, true);

  const okSnapshot = structuredClone(okPage);
  const failedSnapshot = structuredClone(failedPage);

  assert.deepEqual(
    compareConnectorReplayListingRelocation(okPage, failedPage),
    {
      comparable: false,
      reason: "failed-result",
      previousOk: true,
      nextOk: false,
    },
  );
  assert.deepEqual(
    compareConnectorReplayListingRelocation(failedPage, okPage),
    {
      comparable: false,
      reason: "failed-result",
      previousOk: false,
      nextOk: true,
    },
  );
  assert.deepEqual(okPage, okSnapshot);
  assert.deepEqual(failedPage, failedSnapshot);

  // An empty successful page is comparable and reports Alpha as departed.
  const vsEmpty = compareConnectorReplayListingRelocation(okPage, emptyPage);
  assert.deepEqual(vsEmpty, {
    comparable: true,
    exactOrder: false,
    reordered: false,
    matched: [],
    arrivals: [],
    departures: [
      {
        source,
        listingUrl: "https://items.example.test/alpha",
        previousPosition: 1,
      },
    ],
    ambiguous: [],
    pageMetadataChanged: [],
  });
});
