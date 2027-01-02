import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import {
  classifyFieldValue,
  compareReplayPagesFieldPresence,
  roundTripViaJson,
} from "../packages/connectors/src/connector-replay-field-presence.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";
import { compareReplayPageSizeEquivalence } from "../packages/core/src/replay-page-size-equivalence.ts";

const SOURCE = "synthetic-catalog";
const ENDPOINT = "https://catalog.example.test/search";
const DUP_URL = "https://items.example.test/listings/repeated";
const MID_URL = "https://items.example.test/listings/middle";
const END_URL = "https://items.example.test/listings/trailing";
const FIXED_NOW = () => Date.UTC(2026, 11, 30);

function requestUrl(text, limit, page) {
  const url = new URL(ENDPOINT);
  url.searchParams.set("q", text);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
}

function exchange(text, limit, page, items, more) {
  return {
    request: {
      method: "GET",
      url: requestUrl(text, limit, page),
      auth: "none",
    },
    response: {
      status: 200,
      headers: { "content-type": "application/json" },
      body: roundTripViaJson({ items, more }),
    },
  };
}

function recording(fixtureSet, exchanges) {
  return { fixtureSet, exchanges };
}

function createOfflineConnector(fetch) {
  return {
    source: SOURCE,
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = requestUrl(input.text, input.limit, input.page);
      const response = await requestJson(fetch, url, { now: FIXED_NOW });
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
          message: "Invalid fixture page.",
        };
      }
      const results = [];
      let dropped = 0;
      for (const raw of body.items) {
        const checked = checkListing(raw);
        if (checked === null) dropped += 1;
        else results.push(checked);
      }
      return {
        ok: true,
        results,
        more: body.more,
        dropped,
      };
    },
  };
}

async function collectAllPages(saved, input, limit) {
  const replay = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = createOfflineConnector(replay);
  const pages = [];
  const results = [];
  let dropped = 0;
  let page = 1;
  while (true) {
    const result = await connector.search({ ...input, limit, page });
    assert.equal(result.ok, true);
    pages.push({ page, results: result.results });
    results.push(...result.results);
    dropped += result.dropped;
    if (!result.more) break;
    page += 1;
  }
  replay.assertComplete?.();
  return {
    pages,
    combined: { ok: true, results, more: false, dropped },
  };
}

function summarizeAggregates(rows) {
  const urlCounts = new Map();
  const versions = [];
  const providers = [];
  let emptyScoreArrays = 0;
  let zeroScoreEntries = 0;
  let tagsPresent = 0;
  let categoriesPresent = 0;
  let officialPresent = 0;
  let descriptionPresent = 0;

  for (const row of rows) {
    urlCounts.set(row.listingUrl, (urlCounts.get(row.listingUrl) ?? 0) + 1);
    if (Object.hasOwn(row, "sourceVersion")) versions.push(row.sourceVersion);
    if (Object.hasOwn(row, "provider")) providers.push(row.provider);
    if (row.scores.length === 0) emptyScoreArrays += 1;
    for (const score of row.scores) {
      if (score.value === 0) zeroScoreEntries += 1;
    }
    if (Object.hasOwn(row, "tags")) tagsPresent += 1;
    if (Object.hasOwn(row, "categories")) categoriesPresent += 1;
    if (Object.hasOwn(row, "official")) officialPresent += 1;
    if (Object.hasOwn(row, "description")) descriptionPresent += 1;
  }

  return {
    rowCount: rows.length,
    urlCounts: Object.fromEntries([...urlCounts.entries()].sort()),
    versions: [...versions].sort(),
    providers: [...providers].sort(),
    emptyScoreArrays,
    zeroScoreEntries,
    tagsPresent,
    categoriesPresent,
    officialPresent,
    descriptionPresent,
  };
}

function baseOrderedRawListings() {
  return [
    {
      source: SOURCE,
      name: "Repeated Tool",
      listingUrl: DUP_URL,
      description: "First occurrence with zero score and empty tags.",
      provider: "Provider Alpha",
      scores: [{ label: "quality", value: 0, max: 0 }],
      official: { basis: "listed-by-owner" },
      tags: [],
    },
    {
      source: SOURCE,
      name: "Middle Tool",
      listingUrl: MID_URL,
      scores: [],
      tags: ["alpha"],
      categories: ["testing-and-quality"],
    },
    {
      source: SOURCE,
      name: "Repeated Tool",
      listingUrl: DUP_URL,
      provider: "Provider Beta",
      sourceVersion: "2.0.0",
      scores: [{ label: "quality", value: 7, max: 10 }],
      tags: ["beta"],
      categories: [],
    },
    {
      source: SOURCE,
      name: "Trailing Tool",
      listingUrl: END_URL,
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-check",
      scores: [{ label: "rank", value: 0 }],
    },
  ];
}

test("two page layouts reconcile identical ordered listings with boundary-straddling duplicates", async () => {
  const input = { text: "resize" };
  const raw = baseOrderedRawListings();

  // Layout A (limit 2): repeated listing sits on page 1 row 1 and page 2 row 1.
  const layoutTwo = recording("resize-field-presence-v1", [
    exchange(input.text, 2, 1, raw.slice(0, 2), true),
    exchange(input.text, 2, 2, raw.slice(2, 4), false),
  ]);
  // Layout B (limit 3): both occurrences of the repeated listing land on page 1.
  const layoutThree = recording("resize-field-presence-v1", [
    exchange(input.text, 3, 1, raw.slice(0, 3), true),
    exchange(input.text, 3, 2, raw.slice(3, 4), false),
  ]);

  const first = await collectAllPages(layoutTwo, input, 2);
  const second = await collectAllPages(layoutThree, input, 3);

  // Confirm raw duplicate placement straddles the boundary in layout 2 only.
  assert.equal(first.pages.length, 2);
  assert.equal(first.pages[0].results[0].listingUrl, DUP_URL);
  assert.equal(first.pages[1].results[0].listingUrl, DUP_URL);
  assert.equal(second.pages.length, 2);
  assert.equal(second.pages[0].results[0].listingUrl, DUP_URL);
  assert.equal(second.pages[0].results[2].listingUrl, DUP_URL);

  // Assert decoded per-occurrence records directly, including empty collections,
  // absent fields, and numeric zero scores.
  for (const rows of [first.combined.results, second.combined.results]) {
    assert.equal(rows.length, 4);

    assert.equal(rows[0].listingUrl, DUP_URL);
    assert.equal(rows[0].provider, "Provider Alpha");
    assert.equal(
      rows[0].description,
      "First occurrence with zero score and empty tags.",
    );
    assert.deepEqual(rows[0].official, { basis: "listed-by-owner" });
    assert.deepEqual(rows[0].scores, [{ label: "quality", value: 0, max: 0 }]);
    assert.equal(classifyFieldValue(true, rows[0].scores[0].value), "zero");
    assert.equal(Object.hasOwn(rows[0], "sourceVersion"), false);
    assert.equal(Object.hasOwn(rows[0], "tags"), false);
    assert.equal(Object.hasOwn(rows[0], "categories"), false);

    assert.equal(rows[1].listingUrl, MID_URL);
    assert.deepEqual(rows[1].scores, []);
    assert.equal(classifyFieldValue(true, rows[1].scores), "empty-list");
    assert.deepEqual(rows[1].tags, ["alpha"]);
    assert.deepEqual(rows[1].categories, ["testing-and-quality"]);
    assert.equal(Object.hasOwn(rows[1], "provider"), false);
    assert.equal(Object.hasOwn(rows[1], "official"), false);
    assert.equal(Object.hasOwn(rows[1], "sourceVersion"), false);

    assert.equal(rows[2].listingUrl, DUP_URL);
    assert.equal(rows[2].provider, "Provider Beta");
    assert.equal(rows[2].sourceVersion, "2.0.0");
    assert.deepEqual(rows[2].scores, [{ label: "quality", value: 7, max: 10 }]);
    assert.deepEqual(rows[2].tags, ["beta"]);
    assert.equal(Object.hasOwn(rows[2], "categories"), false);
    assert.equal(Object.hasOwn(rows[2], "description"), false);
    assert.equal(Object.hasOwn(rows[2], "official"), false);

    assert.equal(rows[3].listingUrl, END_URL);
    assert.equal(rows[3].repo, "github.com/example-org/sample-skills");
    assert.equal(rows[3].path, "skills/site-check");
    assert.deepEqual(rows[3].scores, [{ label: "rank", value: 0 }]);
    assert.equal(Object.hasOwn(rows[3], "provider"), false);
    assert.equal(Object.hasOwn(rows[3], "tags"), false);
    assert.equal(Object.hasOwn(rows[3], "categories"), false);
  }

  // Reconcile the three reports.
  const equivalence = await compareReplayPageSizeEquivalence({
    factory: createOfflineConnector,
    firstRecording: layoutTwo,
    secondRecording: layoutThree,
    input,
    firstLimit: 2,
    secondLimit: 3,
  });
  assert.deepEqual(equivalence, { status: "completed", equal: true });

  const flattenedPresence = compareReplayPagesFieldPresence(
    [{ page: 1, results: first.combined.results }],
    [{ page: 1, results: second.combined.results }],
  );
  assert.equal(flattenedPresence.equal, true);
  assert.equal(flattenedPresence.pagesChecked, 1);
  assert.equal(flattenedPresence.listingsChecked, 4);
  assert.deepEqual(flattenedPresence.differences, []);

  const associations = compareConnectorReplayFieldAssociations(
    first.combined,
    second.combined,
  );
  assert.equal(associations.comparable, true);
  assert.equal(associations.status, "match");
  assert.equal(associations.matches, true);
  assert.equal(associations.associationsMatch, true);
  assert.equal(associations.orderMatches, true);
  assert.equal(associations.orderChanged, false);
  assert.equal(associations.totals.expectedRows, 4);
  assert.equal(associations.totals.actualRows, 4);
  assert.equal(associations.totals.exactMatchCount, 4);

  const dupGroup = associations.groups.find(
    (group) => group.listingUrl === DUP_URL,
  );
  assert.ok(dupGroup);
  assert.equal(dupGroup.status, "matched");
  assert.equal(dupGroup.expectedCount, 2);
  assert.equal(dupGroup.actualCount, 2);
  assert.equal(dupGroup.exactMatches.length, 2);

  // Comparing unflattened pages directly sees page-boundary slot differences,
  // showing why page-size reconciliation compares the flattened sequence.
  const unflattenedPresence = compareReplayPagesFieldPresence(
    first.pages,
    second.pages,
  );
  assert.equal(unflattenedPresence.equal, false);
  assert.equal(
    unflattenedPresence.differences.some(
      (diff) =>
        diff.page === 1 &&
        diff.listing === 3 &&
        diff.field === "$listing" &&
        diff.kind === "invented",
    ),
    true,
  );
  assert.equal(
    unflattenedPresence.differences.some(
      (diff) =>
        diff.page === 2 &&
        diff.listing === 2 &&
        diff.field === "$listing" &&
        diff.kind === "lost",
    ),
    true,
  );
});

test("shifting sourceVersion between duplicate occurrences preserves aggregates and shows report sensitivity", async () => {
  const input = { text: "shift-version" };
  const expectedRaw = baseOrderedRawListings();
  const shiftedRaw = baseOrderedRawListings();
  // Shift the single optional sourceVersion value from occurrence 2 to occurrence 1.
  shiftedRaw[0].sourceVersion = shiftedRaw[2].sourceVersion;
  delete shiftedRaw[2].sourceVersion;

  const expectedRecording = recording("resize-shift-v1", [
    exchange(input.text, 2, 1, expectedRaw.slice(0, 2), true),
    exchange(input.text, 2, 2, expectedRaw.slice(2, 4), false),
  ]);
  const shiftedRecording = recording("resize-shift-v1", [
    exchange(input.text, 3, 1, shiftedRaw.slice(0, 3), true),
    exchange(input.text, 3, 2, shiftedRaw.slice(3, 4), false),
  ]);

  const expected = await collectAllPages(expectedRecording, input, 2);
  const shifted = await collectAllPages(shiftedRecording, input, 3);

  // Aggregate counts and value multisets remain identical.
  assert.deepEqual(
    summarizeAggregates(expected.combined.results),
    summarizeAggregates(shifted.combined.results),
  );

  // Direct per-occurrence assertions confirm the shift.
  assert.equal(
    Object.hasOwn(expected.combined.results[0], "sourceVersion"),
    false,
  );
  assert.equal(expected.combined.results[2].sourceVersion, "2.0.0");
  assert.equal(shifted.combined.results[0].sourceVersion, "2.0.0");
  assert.equal(
    Object.hasOwn(shifted.combined.results[2], "sourceVersion"),
    false,
  );

  // Page-size equivalence reports the first differing occurrence and its page slots.
  const equivalence = await compareReplayPageSizeEquivalence({
    factory: createOfflineConnector,
    firstRecording: expectedRecording,
    secondRecording: shiftedRecording,
    input,
    firstLimit: 2,
    secondLimit: 3,
  });
  assert.deepEqual(equivalence, {
    status: "completed",
    equal: false,
    difference: {
      index: 1,
      field: "sourceVersion",
      first: { page: 1, row: 1 },
      second: { page: 1, row: 1 },
    },
  });

  // Flattened field presence pinpoints both invented and lost occurrences.
  const presence = compareReplayPagesFieldPresence(
    [{ page: 1, results: expected.combined.results }],
    [{ page: 1, results: shifted.combined.results }],
  );
  assert.equal(presence.equal, false);
  assert.deepEqual(presence.differences, [
    {
      page: 1,
      listing: 1,
      field: "sourceVersion",
      kind: "invented",
      original: "absent",
      replayed: "string",
    },
    {
      page: 1,
      listing: 3,
      field: "sourceVersion",
      kind: "lost",
      original: "string",
      replayed: "absent",
    },
  ]);

  // Field association detects the mismatch but marks the repeated address group
  // ambiguous instead of guessing a pairing between the two unmatched occurrences.
  const associations = compareConnectorReplayFieldAssociations(
    expected.combined,
    shifted.combined,
  );
  assert.equal(associations.status, "ambiguous");
  assert.equal(associations.matches, false);
  assert.equal(associations.associationsMatch, false);
  assert.equal(associations.hasAmbiguousGroups, true);
  assert.equal(associations.hasFieldMismatches, false);
  assert.equal(associations.hasCountMismatches, false);
  assert.equal(associations.totals.exactMatchCount, 2);
  assert.equal(associations.totals.unmatchedExpectedCount, 2);
  assert.equal(associations.totals.unmatchedActualCount, 2);

  const dupGroup = associations.ambiguousGroups[0];
  assert.ok(dupGroup);
  assert.equal(dupGroup.listingUrl, DUP_URL);
  assert.equal(dupGroup.status, "ambiguous");
  assert.equal(dupGroup.exactMatches.length, 0);
  assert.equal(dupGroup.unmatchedExpected.length, 2);
  assert.equal(dupGroup.unmatchedActual.length, 2);
  assert.ok(dupGroup.differingFields.includes("sourceVersion"));
});

test("swapping the sole differing optional field across duplicates is distinguished as order-changed", async () => {
  const input = { text: "swap-only-field" };
  const occAlpha = {
    source: SOURCE,
    name: "Repeated Tool",
    listingUrl: DUP_URL,
    provider: "Provider Alpha",
    scores: [{ label: "quality", value: 0, max: 0 }],
  };
  const occBeta = {
    source: SOURCE,
    name: "Repeated Tool",
    listingUrl: DUP_URL,
    provider: "Provider Beta",
    scores: [{ label: "quality", value: 0, max: 0 }],
  };

  const firstRecording = recording("resize-swap-v1", [
    exchange(input.text, 1, 1, [occAlpha], true),
    exchange(input.text, 1, 2, [occBeta], false),
  ]);
  const secondRecording = recording("resize-swap-v1", [
    exchange(input.text, 2, 1, [occBeta, occAlpha], false),
  ]);

  const first = await collectAllPages(firstRecording, input, 1);
  const second = await collectAllPages(secondRecording, input, 2);

  assert.deepEqual(
    summarizeAggregates(first.combined.results),
    summarizeAggregates(second.combined.results),
  );

  // Page-size equivalence catches the order swap immediately.
  const equivalence = await compareReplayPageSizeEquivalence({
    factory: createOfflineConnector,
    firstRecording,
    secondRecording,
    input,
    firstLimit: 1,
    secondLimit: 2,
  });
  assert.deepEqual(equivalence, {
    status: "completed",
    equal: false,
    difference: {
      index: 1,
      field: "provider",
      first: { page: 1, row: 1 },
      second: { page: 1, row: 1 },
    },
  });

  // Flattened field presence reports both position-level string changes.
  const presence = compareReplayPagesFieldPresence(
    [{ page: 1, results: first.combined.results }],
    [{ page: 1, results: second.combined.results }],
  );
  assert.equal(presence.equal, false);
  assert.deepEqual(presence.differences, [
    {
      page: 1,
      listing: 1,
      field: "provider",
      kind: "changed",
      original: "string",
      replayed: "string",
    },
    {
      page: 1,
      listing: 2,
      field: "provider",
      kind: "changed",
      original: "string",
      replayed: "string",
    },
  ]);

  // Because the whole-row multiset matches, the association report classifies
  // this swap as order-changed rather than mismatched or ambiguous.
  const associations = compareConnectorReplayFieldAssociations(
    first.combined,
    second.combined,
  );
  assert.equal(associations.status, "order-changed");
  assert.equal(associations.matches, true);
  assert.equal(associations.associationsMatch, true);
  assert.equal(associations.orderMatches, false);
  assert.equal(associations.orderChanged, true);
  assert.equal(associations.totals.exactMatchCount, 2);
});

test("replay fixture transport refuses unrecorded requests and flags unused exchanges", async () => {
  const input = { text: "boundary" };
  const raw = baseOrderedRawListings();
  const saved = recording("resize-boundary-v1", [
    exchange(input.text, 2, 1, raw.slice(0, 2), true),
    exchange(input.text, 2, 2, raw.slice(2, 4), false),
  ]);

  const replay = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  await assert.rejects(
    () =>
      replay(requestUrl(input.text, 3, 1), {
        method: "GET",
        headers: {},
        redirect: "error",
      }),
    UnexpectedRequestError,
  );
  assert.equal(replay.remainingCount, 2);
  assert.deepEqual(replay.remainingPositions, [1, 2]);
  assert.throws(() => replay.assertComplete?.(), /unused fixture positions/);
});
