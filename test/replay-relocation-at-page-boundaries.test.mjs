import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import { compareReplayPageSizeEquivalence } from "../packages/core/src/replay-page-size-equivalence.ts";

const endpoint = "https://catalog.example.test/search";
const source = "synthetic-catalog";

function requestUrl(limit, page) {
  const url = new URL(endpoint);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
}

function makeListing(name, slug, fields = {}) {
  const checked = checkListing({
    source,
    name,
    listingUrl: `https://items.example.test/${slug}`,
    scores: [{ label: "match", value: 1 }],
    ...fields,
  });
  assert.ok(checked, `expected synthetic listing ${name} to be valid`);
  return checked;
}

function exchange(limit, page, body, status = 200) {
  return {
    request: { method: "GET", url: requestUrl(limit, page), auth: "none" },
    response: { status, body },
  };
}

function recording(fixtureSet, exchanges) {
  return { fixtureSet, exchanges };
}

function page(items, more) {
  return { items, more };
}

function combineRows(rows) {
  return {
    ok: true,
    results: rows,
    more: false,
    dropped: 0,
  };
}

function createCapturingFactory() {
  const captured = {
    1: { rows: [], locations: [], lastResult: null },
    2: { rows: [], locations: [], lastResult: null },
  };

  function factory(fetch, replayNumber) {
    const bucket = captured[replayNumber];
    return {
      async search({ limit, page: pageNumber }) {
        const response = await fetch(requestUrl(limit, pageNumber), {
          method: "GET",
          headers: {},
          redirect: "error",
        });
        if (response.status >= 500) {
          const failure = {
            ok: false,
            kind: "offline",
            message: "The source could not be reached.",
          };
          bucket.lastResult = failure;
          return failure;
        }
        if (response.status !== 200) {
          const failure = {
            ok: false,
            kind: "bad-response",
            message: "The source returned an invalid response.",
          };
          bucket.lastResult = failure;
          return failure;
        }
        const body = JSON.parse(await response.text());
        const result = {
          ok: true,
          results: body.items,
          more: body.more,
          dropped: 0,
        };
        body.items.forEach((item, index) => {
          bucket.rows.push(item);
          bucket.locations.push({
            listingUrl: item.listingUrl,
            page: pageNumber,
            row: index + 1,
          });
        });
        bucket.lastResult = result;
        return result;
      },
    };
  }

  return { factory, captured };
}

test("moving a page boundary without reordering keeps flattened equivalence and stable identities", async () => {
  const items = [
    makeListing("Alpha", "alpha"),
    makeListing("Beta", "beta"),
    makeListing("Gamma", "gamma"),
    makeListing("Delta", "delta"),
    makeListing("Epsilon", "epsilon"),
  ];
  const firstRecording = recording("boundary-shift-v1", [
    exchange(2, 1, page(items.slice(0, 2), true)),
    exchange(2, 2, page(items.slice(2, 4), true)),
    exchange(2, 3, page(items.slice(4, 5), false)),
  ]);
  const secondRecording = recording("boundary-shift-v1", [
    exchange(3, 1, page(items.slice(0, 3), true)),
    exchange(3, 2, page(items.slice(3, 5), false)),
  ]);
  const { factory, captured } = createCapturingFactory();

  const equivalence = await compareReplayPageSizeEquivalence({
    factory,
    firstRecording,
    secondRecording,
    input: { text: "boundary shift" },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.deepEqual(equivalence, { status: "completed", equal: true });

  // Gamma moved across the page boundary solely because the page size changed.
  assert.deepEqual(captured[1].locations[2], {
    listingUrl: items[2].listingUrl,
    page: 2,
    row: 1,
  });
  assert.deepEqual(captured[2].locations[2], {
    listingUrl: items[2].listingUrl,
    page: 1,
    row: 3,
  });

  const relocation = compareConnectorReplayListingRelocation(
    combineRows(captured[1].rows),
    combineRows(captured[2].rows),
  );

  assert.deepEqual(relocation, {
    comparable: true,
    exactOrder: true,
    reordered: false,
    matched: items.map((item, index) => ({
      source,
      listingUrl: item.listingUrl,
      previousPosition: index + 1,
      nextPosition: index + 1,
      moved: false,
      changedFields: [],
      lostFields: [],
      addedFields: [],
    })),
    arrivals: [],
    departures: [],
    ambiguous: [],
    pageMetadataChanged: [],
  });
});

test("relocating a listing across the seam and editing another row reports separate evidence", async () => {
  const alpha = makeListing("Alpha", "alpha");
  const beta = makeListing("Beta", "beta");
  const gamma = makeListing("Gamma", "gamma");
  const delta = makeListing("Delta", "delta");
  const epsilonBefore = makeListing("Epsilon", "epsilon", {
    description: "Original description",
  });
  const epsilonAfter = makeListing("Epsilon", "epsilon", {
    description: "Updated description",
  });

  const firstRecording = recording("seam-relocation-v1", [
    exchange(2, 1, page([alpha, beta], true)),
    exchange(2, 2, page([gamma, delta], true)),
    exchange(2, 3, page([epsilonBefore], false)),
  ]);
  // Gamma moves across the seam from position 3 to 4; Delta moves from 4 to 3;
  // Epsilon stays at position 5 with a changed optional description field.
  const secondRecording = recording("seam-relocation-v1", [
    exchange(3, 1, page([alpha, beta, delta], true)),
    exchange(3, 2, page([gamma, epsilonAfter], false)),
  ]);
  const { factory, captured } = createCapturingFactory();

  const equivalence = await compareReplayPageSizeEquivalence({
    factory,
    firstRecording,
    secondRecording,
    input: { text: "seam move" },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.deepEqual(equivalence, {
    status: "completed",
    equal: false,
    difference: {
      index: 3,
      field: "listingUrl",
      first: { page: 2, row: 1 },
      second: { page: 1, row: 3 },
    },
  });

  const relocation = compareConnectorReplayListingRelocation(
    combineRows(captured[1].rows),
    combineRows(captured[2].rows),
  );

  assert.deepEqual(relocation, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source,
        listingUrl: alpha.listingUrl,
        previousPosition: 1,
        nextPosition: 1,
        moved: false,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source,
        listingUrl: beta.listingUrl,
        previousPosition: 2,
        nextPosition: 2,
        moved: false,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source,
        listingUrl: gamma.listingUrl,
        previousPosition: 3,
        nextPosition: 4,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source,
        listingUrl: delta.listingUrl,
        previousPosition: 4,
        nextPosition: 3,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source,
        listingUrl: epsilonBefore.listingUrl,
        previousPosition: 5,
        nextPosition: 5,
        moved: false,
        changedFields: ["description"],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [],
    ambiguous: [],
    pageMetadataChanged: [],
  });
});

test("duplicate source and URL pairs across a page boundary are marked ambiguous", async () => {
  const alpha = makeListing("Alpha", "alpha");
  const duplicate = makeListing("Shared", "shared");
  const omega = makeListing("Omega", "omega");

  const firstRecording = recording("duplicate-identity-v1", [
    exchange(2, 1, page([alpha, duplicate], true)),
    exchange(2, 2, page([duplicate, omega], false)),
  ]);
  const secondRecording = recording("duplicate-identity-v1", [
    exchange(3, 1, page([alpha, duplicate, duplicate], true)),
    exchange(3, 2, page([omega], false)),
  ]);
  const { factory, captured } = createCapturingFactory();

  const equivalence = await compareReplayPageSizeEquivalence({
    factory,
    firstRecording,
    secondRecording,
    input: { text: "duplicate pair" },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.deepEqual(equivalence, { status: "completed", equal: true });

  const relocation = compareConnectorReplayListingRelocation(
    combineRows(captured[1].rows),
    combineRows(captured[2].rows),
  );

  assert.deepEqual(relocation, {
    comparable: true,
    exactOrder: false,
    reordered: false,
    matched: [
      {
        source,
        listingUrl: alpha.listingUrl,
        previousPosition: 1,
        nextPosition: 1,
        moved: false,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source,
        listingUrl: omega.listingUrl,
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
    ambiguous: [
      {
        source,
        listingUrl: duplicate.listingUrl,
        previousPositions: [2, 3],
        nextPositions: [2, 3],
      },
    ],
    pageMetadataChanged: [],
  });
});

test("interrupted recordings and failed pages cannot be reported as relocated", async () => {
  const alpha = makeListing("Alpha", "alpha");
  const beta = makeListing("Beta", "beta");

  const missingNextPage = recording("interrupted-missing-page-v1", [
    exchange(2, 1, page([alpha, beta], true)),
  ]);
  const completeRecording = recording("interrupted-missing-page-v1", [
    exchange(3, 1, page([alpha, beta], false)),
  ]);
  const missingRun = createCapturingFactory();

  const missingResult = await compareReplayPageSizeEquivalence({
    factory: missingRun.factory,
    firstRecording: missingNextPage,
    secondRecording: completeRecording,
    input: { text: "interrupted" },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.deepEqual(missingResult, {
    status: "interrupted",
    side: "first",
    message: "No saved exchange matches this request.",
  });

  const completeFirst = recording("interrupted-offline-page-v1", [
    exchange(2, 1, page([alpha, beta], false)),
  ]);
  const failedSecond = recording("interrupted-offline-page-v1", [
    exchange(1, 1, page([alpha], true)),
    exchange(1, 2, { error: "temporary outage" }, 503),
  ]);
  const failedRun = createCapturingFactory();

  const failedResult = await compareReplayPageSizeEquivalence({
    factory: failedRun.factory,
    firstRecording: completeFirst,
    secondRecording: failedSecond,
    input: { text: "interrupted" },
    firstLimit: 2,
    secondLimit: 1,
  });

  assert.deepEqual(failedResult, {
    status: "interrupted",
    side: "second",
    message: "Connector returned offline.",
  });
  assert.deepEqual(
    compareConnectorReplayListingRelocation(
      failedRun.captured[1].lastResult,
      failedRun.captured[2].lastResult,
    ),
    {
      comparable: false,
      reason: "failed-result",
      previousOk: true,
      nextOk: false,
    },
  );
});
