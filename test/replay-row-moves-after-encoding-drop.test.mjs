import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import {
  DEFAULT_ROW_ENCODING_FIXTURE,
  checkConnectorReplayRowEncoding,
} from "../packages/connectors/src/connector-replay-row-encoding.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const ENDPOINT = "https://catalog.example.test/search";
const QUERY_PARAMETER = "query";
const SEARCH_TEXT = "toolbelt";
const PRIMARY_SOURCE = "synthetic-catalog";
const SECONDARY_SOURCE = "secondary-catalog";

const parsedDefaultFixture = JSON.parse(DEFAULT_ROW_ENCODING_FIXTURE);
const multilingualItem = structuredClone(parsedDefaultFixture.items[0]);
const surrogateItem = structuredClone(parsedDefaultFixture.items[1]);

const hasLoneSurrogate = (text) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    text,
  );

const stripLoneSurrogates = (text) =>
  text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    "\uFFFD",
  );

function buildSearchUrl(page = 1) {
  const url = new URL(ENDPOINT);
  url.searchParams.set(QUERY_PARAMETER, SEARCH_TEXT);
  url.searchParams.set("page", String(page));
  return url.href;
}

/**
 * Serializes a JSON fixture while keeping lone surrogates escaped so the
 * replay transport delivers the exact raw encoding text.
 */
function serializeRawFixture(payload) {
  return JSON.stringify(payload, null, 2);
}

function makeListing(source, name, listingUrl, description, overrides = {}) {
  return {
    source,
    name,
    listingUrl,
    description,
    scores: [{ label: "rank", value: 3, max: 10 }],
    ...overrides,
  };
}

function createTextDropConnector(fetch, behavior = {}) {
  return {
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = buildSearchUrl(input.page);
      const response = await requestJson(fetch, url, { now: () => 0 });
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
          message: "Invalid synthetic replay payload.",
        };
      }

      const results = [];
      let dropped = 0;

      for (const rawItem of body.items) {
        const listing = checkListing(rawItem);
        if (listing === null) {
          dropped += 1;
          continue;
        }
        if (
          behavior.dropLoneSurrogateRows &&
          typeof listing.description === "string" &&
          hasLoneSurrogate(listing.description)
        ) {
          dropped += 1;
          continue;
        }
        results.push(listing);
      }

      return {
        ok: true,
        results,
        more: body.more,
        ...(body.total === undefined ? {} : { total: body.total }),
        dropped,
      };
    },
  };
}

async function replayPage(rawText, behavior = {}) {
  const replay = createReplayFetch(
    {
      exchanges: [
        {
          request: { method: "GET", url: buildSearchUrl(1), auth: "none" },
          response: {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" },
            rawText,
          },
        },
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = createTextDropConnector(replay, behavior);
  const result = await connector.search({ text: SEARCH_TEXT, page: 1 });
  replay.assertComplete();
  return result;
}

test("default row encoding fixture reports a dropped surrogate row when rejected in memory", async () => {
  assert.match(DEFAULT_ROW_ENCODING_FIXTURE, /\\uD800/);
  assert.ok(hasLoneSurrogate(surrogateItem.description));

  const droppedReport = await checkConnectorReplayRowEncoding(
    (fetch) => createTextDropConnector(fetch, { dropLoneSurrogateRows: true }),
    {
      endpoint: ENDPOINT,
      queryParameter: QUERY_PARAMETER,
      searchText: SEARCH_TEXT,
      rawText: DEFAULT_ROW_ENCODING_FIXTURE,
      expected: {
        results: [multilingualItem],
        dropped: 1,
        more: true,
        total: { count: 5, exact: true },
      },
    },
  );
  assert.equal(droppedReport.ok, true);
  assert.equal(droppedReport.outcome, "matched");
  assert.equal(droppedReport.actualDropped, 1);

  const retainedPage = await replayPage(DEFAULT_ROW_ENCODING_FIXTURE, {
    dropLoneSurrogateRows: false,
  });
  const droppedPage = await replayPage(DEFAULT_ROW_ENCODING_FIXTURE, {
    dropLoneSurrogateRows: true,
  });
  assert.equal(retainedPage.ok, true);
  assert.equal(droppedPage.ok, true);

  const relocation = compareConnectorReplayListingRelocation(
    retainedPage,
    droppedPage,
  );
  assert.deepEqual(relocation, {
    comparable: true,
    exactOrder: false,
    reordered: false,
    matched: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: multilingualItem.listingUrl,
        previousPosition: 1,
        nextPosition: 1,
        moved: false,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: surrogateItem.listingUrl,
        previousPosition: 2,
      },
    ],
    ambiguous: [],
    pageMetadataChanged: ["dropped"],
  });
});

test("dropping the surrogate row shifts later rows, then correcting it while moving and editing another listing reports exact pairings and changes", async () => {
  const movableBefore = makeListing(
    PRIMARY_SOURCE,
    "Moved Tool",
    "https://items.example.test/later-3",
    "Original description before relocation",
    { tags: ["alpha"] },
  );
  const trailingItem = makeListing(
    PRIMARY_SOURCE,
    "Trailing Tool",
    "https://items.example.test/trailing-4",
    "Stable trailing row",
    { tags: ["stable"] },
  );

  const initialPayload = {
    items: [multilingualItem, surrogateItem, movableBefore, trailingItem],
    more: true,
    total: { count: 4, exact: true },
  };
  const initialRawText = serializeRawFixture(initialPayload);
  assert.match(initialRawText, /\\ud800/i);

  // 1. Replaying with the lone-surrogate row dropped shifts rows 3 and 4 up.
  const fullBeforeDrop = await replayPage(initialRawText, {
    dropLoneSurrogateRows: false,
  });
  const droppedPage = await replayPage(initialRawText, {
    dropLoneSurrogateRows: true,
  });

  assert.equal(fullBeforeDrop.ok, true);
  assert.equal(droppedPage.ok, true);
  assert.equal(droppedPage.dropped, 1);
  assert.deepEqual(
    droppedPage.results.map((row) => [row.source, row.listingUrl]),
    [
      [PRIMARY_SOURCE, multilingualItem.listingUrl],
      [PRIMARY_SOURCE, movableBefore.listingUrl],
      [PRIMARY_SOURCE, trailingItem.listingUrl],
    ],
  );

  const dropShiftReport = compareConnectorReplayListingRelocation(
    fullBeforeDrop,
    droppedPage,
  );
  assert.deepEqual(dropShiftReport, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: multilingualItem.listingUrl,
        previousPosition: 1,
        nextPosition: 1,
        moved: false,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: movableBefore.listingUrl,
        previousPosition: 3,
        nextPosition: 2,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: trailingItem.listingUrl,
        previousPosition: 4,
        nextPosition: 3,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: surrogateItem.listingUrl,
        previousPosition: 2,
      },
    ],
    ambiguous: [],
    pageMetadataChanged: ["dropped"],
  });

  // 2. Check the dropped replay against the full expectation via the row encoding helper.
  const rowEncodingMismatch = await checkConnectorReplayRowEncoding(
    (fetch) => createTextDropConnector(fetch, { dropLoneSurrogateRows: true }),
    {
      endpoint: ENDPOINT,
      queryParameter: QUERY_PARAMETER,
      searchText: SEARCH_TEXT,
      rawText: initialRawText,
      expected: {
        results: initialPayload.items,
        dropped: 0,
        more: true,
        total: { count: 4, exact: true },
      },
    },
  );
  assert.equal(rowEncodingMismatch.ok, false);
  assert.equal(rowEncodingMismatch.outcome, "dropped-row");
  assert.equal(rowEncodingMismatch.actualDropped, 1);

  // 3. Correct the affected surrogate row, move movableBefore to position 1, and change only its description.
  const correctedSurrogate = {
    ...surrogateItem,
    description: stripLoneSurrogates(surrogateItem.description),
  };
  assert.equal(hasLoneSurrogate(correctedSurrogate.description), false);

  const movableEdited = {
    ...movableBefore,
    description: "Updated description after relocation",
  };

  const correctedPayload = {
    items: [movableEdited, multilingualItem, correctedSurrogate, trailingItem],
    more: true,
    total: { count: 4, exact: true },
  };
  const correctedRawText = serializeRawFixture(correctedPayload);

  const correctedRowCheck = await checkConnectorReplayRowEncoding(
    (fetch) => createTextDropConnector(fetch, { dropLoneSurrogateRows: true }),
    {
      endpoint: ENDPOINT,
      queryParameter: QUERY_PARAMETER,
      searchText: SEARCH_TEXT,
      rawText: correctedRawText,
      expected: {
        results: correctedPayload.items,
        dropped: 0,
        more: true,
        total: { count: 4, exact: true },
      },
    },
  );
  assert.equal(correctedRowCheck.ok, true);
  assert.equal(correctedRowCheck.outcome, "matched");
  assert.equal(correctedRowCheck.actualDropped, 0);

  const correctedPage = await replayPage(correctedRawText, {
    dropLoneSurrogateRows: true,
  });
  assert.equal(correctedPage.ok, true);
  assert.equal(correctedPage.dropped, 0);
  assert.deepEqual(
    correctedPage.results.map((row) => [row.source, row.listingUrl]),
    [
      [PRIMARY_SOURCE, movableEdited.listingUrl],
      [PRIMARY_SOURCE, multilingualItem.listingUrl],
      [PRIMARY_SOURCE, correctedSurrogate.listingUrl],
      [PRIMARY_SOURCE, trailingItem.listingUrl],
    ],
  );

  // Compare dropped page -> corrected/moved/edited page.
  const afterDropRelocation = compareConnectorReplayListingRelocation(
    droppedPage,
    correctedPage,
  );
  assert.deepEqual(afterDropRelocation, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: multilingualItem.listingUrl,
        previousPosition: 1,
        nextPosition: 2,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: movableBefore.listingUrl,
        previousPosition: 2,
        nextPosition: 1,
        moved: true,
        changedFields: ["description"],
        lostFields: [],
        addedFields: [],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: trailingItem.listingUrl,
        previousPosition: 3,
        nextPosition: 4,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: correctedSurrogate.listingUrl,
        nextPosition: 3,
      },
    ],
    departures: [],
    ambiguous: [],
    pageMetadataChanged: ["dropped"],
  });

  // Compare un-dropped initial page -> corrected/moved/edited page.
  const fullToCorrected = compareConnectorReplayListingRelocation(
    fullBeforeDrop,
    correctedPage,
  );
  assert.deepEqual(fullToCorrected, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: multilingualItem.listingUrl,
        previousPosition: 1,
        nextPosition: 2,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: surrogateItem.listingUrl,
        previousPosition: 2,
        nextPosition: 3,
        moved: true,
        changedFields: ["description"],
        lostFields: [],
        addedFields: [],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: movableBefore.listingUrl,
        previousPosition: 3,
        nextPosition: 1,
        moved: true,
        changedFields: ["description"],
        lostFields: [],
        addedFields: [],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: trailingItem.listingUrl,
        previousPosition: 4,
        nextPosition: 4,
        moved: false,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [],
    ambiguous: [],
    pageMetadataChanged: [],
  });

  // Field text must never leak into the relocation report.
  const serializedReport = JSON.stringify(afterDropRelocation);
  assert.equal(serializedReport.includes("Original description"), false);
  assert.equal(serializedReport.includes("Updated description"), false);
});

test("duplicate listing URLs within one source stay ambiguous and cannot masquerade as edits after a drop shift", async () => {
  const duplicateUrl = "https://items.example.test/duplicate-same-source";
  const dupFirst = makeListing(
    PRIMARY_SOURCE,
    "Duplicate Variant A",
    duplicateUrl,
    "Variant A description",
  );
  const dupSecond = makeListing(
    PRIMARY_SOURCE,
    "Duplicate Variant B",
    duplicateUrl,
    "Variant B description",
  );
  const uniqueBefore = makeListing(
    PRIMARY_SOURCE,
    "Unique Movable",
    "https://items.example.test/unique-movable",
    "Before edit",
  );

  const rawBefore = serializeRawFixture({
    items: [multilingualItem, surrogateItem, dupFirst, uniqueBefore, dupSecond],
    more: false,
    total: { count: 5, exact: true },
  });
  const droppedPage = await replayPage(rawBefore, {
    dropLoneSurrogateRows: true,
  });
  assert.equal(droppedPage.ok, true);
  assert.equal(droppedPage.dropped, 1);
  assert.deepEqual(
    droppedPage.results.map((row) => [row.source, row.listingUrl]),
    [
      [PRIMARY_SOURCE, multilingualItem.listingUrl],
      [PRIMARY_SOURCE, duplicateUrl],
      [PRIMARY_SOURCE, uniqueBefore.listingUrl],
      [PRIMARY_SOURCE, duplicateUrl],
    ],
  );

  const correctedSurrogate = {
    ...surrogateItem,
    description: stripLoneSurrogates(surrogateItem.description),
  };
  const uniqueEdited = {
    ...uniqueBefore,
    description: "After edit",
  };
  const dupFirstEdited = {
    ...dupFirst,
    description: "Edited duplicate variant A description",
  };

  const rawCorrected = serializeRawFixture({
    items: [
      uniqueEdited,
      multilingualItem,
      correctedSurrogate,
      dupSecond,
      dupFirstEdited,
    ],
    more: false,
    total: { count: 5, exact: true },
  });
  const correctedPage = await replayPage(rawCorrected, {
    dropLoneSurrogateRows: true,
  });
  assert.equal(correctedPage.ok, true);
  assert.equal(correctedPage.dropped, 0);

  const relocation = compareConnectorReplayListingRelocation(
    droppedPage,
    correctedPage,
  );
  assert.deepEqual(relocation, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: multilingualItem.listingUrl,
        previousPosition: 1,
        nextPosition: 2,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: uniqueBefore.listingUrl,
        previousPosition: 3,
        nextPosition: 1,
        moved: true,
        changedFields: ["description"],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: correctedSurrogate.listingUrl,
        nextPosition: 3,
      },
    ],
    departures: [],
    ambiguous: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: duplicateUrl,
        previousPositions: [2, 4],
        nextPositions: [4, 5],
      },
    ],
    pageMetadataChanged: ["dropped"],
  });

  // Ambiguous duplicate URL must not appear in matched, arrivals, or departures.
  assert.equal(
    relocation.matched.some((entry) => entry.listingUrl === duplicateUrl),
    false,
  );
  assert.equal(
    relocation.arrivals.some((entry) => entry.listingUrl === duplicateUrl),
    false,
  );
  assert.equal(
    relocation.departures.some((entry) => entry.listingUrl === duplicateUrl),
    false,
  );
});

test("same listing URL across different sources pairs independently and isolates duplicates to their own source", async () => {
  const sharedUrl = "https://items.example.test/shared-cross-source";
  const primarySingle = makeListing(
    PRIMARY_SOURCE,
    "Primary Shared",
    sharedUrl,
    "Primary original description",
  );
  const secondarySingle = makeListing(
    SECONDARY_SOURCE,
    "Secondary Shared",
    sharedUrl,
    "Secondary original description",
  );
  const correctedSurrogate = {
    ...surrogateItem,
    description: stripLoneSurrogates(surrogateItem.description),
  };

  // Part 1: one row per source at sharedUrl -> distinct (source, listingUrl) pairings.
  const singlePerSourceBefore = await replayPage(
    serializeRawFixture({
      items: [multilingualItem, surrogateItem, primarySingle, secondarySingle],
      more: false,
    }),
    { dropLoneSurrogateRows: true },
  );
  const singlePerSourceAfter = await replayPage(
    serializeRawFixture({
      items: [
        { ...secondarySingle, description: "Secondary edited description" },
        multilingualItem,
        correctedSurrogate,
        primarySingle,
      ],
      more: false,
    }),
    { dropLoneSurrogateRows: true },
  );

  const singleRelocation = compareConnectorReplayListingRelocation(
    singlePerSourceBefore,
    singlePerSourceAfter,
  );
  assert.deepEqual(singleRelocation, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: multilingualItem.listingUrl,
        previousPosition: 1,
        nextPosition: 2,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: sharedUrl,
        previousPosition: 2,
        nextPosition: 4,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: SECONDARY_SOURCE,
        listingUrl: sharedUrl,
        previousPosition: 3,
        nextPosition: 1,
        moved: true,
        changedFields: ["description"],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: correctedSurrogate.listingUrl,
        nextPosition: 3,
      },
    ],
    departures: [],
    ambiguous: [],
    pageMetadataChanged: ["dropped"],
  });

  // Part 2: primary repeats sharedUrl while secondary has a single row at sharedUrl.
  const primaryDupA = makeListing(
    PRIMARY_SOURCE,
    "Primary Dup A",
    sharedUrl,
    "Primary dup A",
  );
  const primaryDupB = makeListing(
    PRIMARY_SOURCE,
    "Primary Dup B",
    sharedUrl,
    "Primary dup B",
  );
  const mixedBefore = await replayPage(
    serializeRawFixture({
      items: [
        multilingualItem,
        surrogateItem,
        primaryDupA,
        secondarySingle,
        primaryDupB,
      ],
      more: false,
    }),
    { dropLoneSurrogateRows: true },
  );
  const mixedAfter = await replayPage(
    serializeRawFixture({
      items: [
        { ...secondarySingle, description: "Secondary edited description" },
        correctedSurrogate,
        { ...primaryDupA, description: "Primary dup A edited" },
        multilingualItem,
        primaryDupB,
      ],
      more: false,
    }),
    { dropLoneSurrogateRows: true },
  );

  const mixedRelocation = compareConnectorReplayListingRelocation(
    mixedBefore,
    mixedAfter,
  );
  assert.deepEqual(mixedRelocation, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: multilingualItem.listingUrl,
        previousPosition: 1,
        nextPosition: 4,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: SECONDARY_SOURCE,
        listingUrl: sharedUrl,
        previousPosition: 3,
        nextPosition: 1,
        moved: true,
        changedFields: ["description"],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: correctedSurrogate.listingUrl,
        nextPosition: 2,
      },
    ],
    departures: [],
    ambiguous: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: sharedUrl,
        previousPositions: [2, 4],
        nextPositions: [3, 5],
      },
    ],
    pageMetadataChanged: ["dropped"],
  });

  // Part 3: both sources repeat sharedUrl -> separate ambiguous entries per source.
  const secondaryDupA = makeListing(
    SECONDARY_SOURCE,
    "Secondary Dup A",
    sharedUrl,
    "Secondary dup A",
  );
  const secondaryDupB = makeListing(
    SECONDARY_SOURCE,
    "Secondary Dup B",
    sharedUrl,
    "Secondary dup B",
  );
  const bothDupBefore = await replayPage(
    serializeRawFixture({
      items: [
        surrogateItem,
        primaryDupA,
        secondaryDupA,
        primaryDupB,
        secondaryDupB,
      ],
      more: false,
    }),
    { dropLoneSurrogateRows: true },
  );
  const bothDupAfter = await replayPage(
    serializeRawFixture({
      items: [
        secondaryDupB,
        correctedSurrogate,
        { ...primaryDupA, description: "Primary dup A edited" },
        primaryDupB,
        { ...secondaryDupA, description: "Secondary dup A edited" },
      ],
      more: false,
    }),
    { dropLoneSurrogateRows: true },
  );

  const bothDupRelocation = compareConnectorReplayListingRelocation(
    bothDupBefore,
    bothDupAfter,
  );
  assert.deepEqual(bothDupRelocation, {
    comparable: true,
    exactOrder: false,
    reordered: false,
    matched: [],
    arrivals: [
      {
        source: PRIMARY_SOURCE,
        listingUrl: correctedSurrogate.listingUrl,
        nextPosition: 2,
      },
    ],
    departures: [],
    ambiguous: [
      {
        source: SECONDARY_SOURCE,
        listingUrl: sharedUrl,
        previousPositions: [2, 4],
        nextPositions: [1, 5],
      },
      {
        source: PRIMARY_SOURCE,
        listingUrl: sharedUrl,
        previousPositions: [1, 3],
        nextPositions: [3, 4],
      },
    ],
    pageMetadataChanged: ["dropped"],
  });
});

test("reports relocation unavailable when either replayed page fails and leaves inputs untouched", async () => {
  const okPage = await replayPage(DEFAULT_ROW_ENCODING_FIXTURE, {
    dropLoneSurrogateRows: true,
  });
  const failedPage = {
    ok: false,
    kind: "bad-response",
    message: "Synthetic replay failure.",
  };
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
});
