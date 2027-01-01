import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayMetadata } from "../packages/connectors/src/connector-replay-metadata-parity.ts";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { compareReplayPageSizeEquivalence } from "../packages/core/src/replay-page-size-equivalence.ts";

const endpoint = "https://catalog.example.test/search";
const source = "synthetic-catalog";
const fixtureSet = "metadata-page-cuts-v1";

function requestUrl(limit, page, text = "synthetic") {
  const url = new URL(endpoint);
  url.searchParams.set("q", text);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
}

function listing(name, slug, metadata = {}) {
  const result = checkListing({
    source,
    name,
    listingUrl: `https://items.example.test/${slug}`,
    scores: [{ label: "match", value: 1 }],
    ...metadata,
  });
  assert.ok(result, `expected valid synthetic listing ${name}`);
  return result;
}

function exchange(limit, page, items, more, status = 200) {
  return {
    request: {
      method: "GET",
      url: requestUrl(limit, page),
      auth: "none",
    },
    response: {
      status,
      body: status === 200 ? { items, more } : { error: "synthetic outage" },
    },
  };
}

function recording(exchanges) {
  return { fixtureSet, exchanges };
}

function pageRecordings(rows, limit) {
  const exchanges = [];
  for (let offset = 0; offset < rows.length; offset += limit) {
    const page = Math.floor(offset / limit) + 1;
    const items = rows.slice(offset, offset + limit);
    exchanges.push(exchange(limit, page, items, offset + limit < rows.length));
  }
  return recording(exchanges);
}

function replayFactory(fetch) {
  return {
    async search({ text, limit, page }) {
      const response = await fetch(requestUrl(limit, page, text), {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      if (response.status !== 200) {
        return {
          ok: false,
          kind: "offline",
          message: "The synthetic source is unavailable.",
        };
      }
      const body = JSON.parse(await response.text());
      return { ok: true, results: body.items, more: body.more, dropped: 0 };
    },
  };
}

function flattenedRecording(rows) {
  return pageRecordings(rows, 50);
}

async function compareFlattenedMetadata(first, second) {
  return compareConnectorReplayMetadata(
    (fetch) => replayFactory(fetch),
    flattenedRecording(first),
    flattenedRecording(second),
    { text: "synthetic", limit: 50, page: 1 },
  );
}

const fixedRows = () => [
  listing("Shared", "shared", {
    description: "First occurrence description",
    provider: "first-provider",
    sourceVersion: "first-version",
  }),
  listing("Middle", "middle", {
    description: "Middle description",
    provider: "middle-provider",
    sourceVersion: "middle-version",
  }),
  listing("Shared", "shared", {
    description: "Boundary occurrence description",
    provider: "boundary-provider",
    sourceVersion: "boundary-version",
  }),
  listing("Last", "last", {
    description: "Last description",
    provider: "last-provider",
    sourceVersion: "last-version",
  }),
];

test("finds metadata changed on one repeated identity across shifted page cuts", async () => {
  const firstRows = fixedRows();
  const secondRows = fixedRows();
  secondRows[2] = listing("Shared", "shared", {
    description: "Changed boundary description",
    provider: "boundary-provider",
    sourceVersion: "boundary-version",
  });

  const equivalence = await compareReplayPageSizeEquivalence({
    factory: replayFactory,
    firstRecording: pageRecordings(firstRows, 2),
    secondRecording: pageRecordings(secondRows, 3),
    input: { text: "synthetic" },
    firstLimit: 2,
    secondLimit: 3,
  });
  assert.deepEqual(equivalence, {
    status: "completed",
    equal: false,
    difference: {
      index: 3,
      field: "description",
      first: { page: 2, row: 1 },
      second: { page: 1, row: 3 },
    },
  });

  assert.deepEqual(await compareFlattenedMetadata(firstRows, secondRows), {
    equal: false,
    difference: { position: 3, field: "results[2].description" },
  });
});

test("clean repartition compares equal in both page and flattened metadata views", async () => {
  const rows = fixedRows();
  assert.deepEqual(
    await compareReplayPageSizeEquivalence({
      factory: replayFactory,
      firstRecording: pageRecordings(rows, 2),
      secondRecording: pageRecordings(rows, 3),
      input: { text: "synthetic" },
      firstLimit: 2,
      secondLimit: 3,
    }),
    { status: "completed", equal: true },
  );
  assert.deepEqual(await compareFlattenedMetadata(rows, fixedRows()), {
    equal: true,
  });
});

test("reports an identity change separately from metadata and incomplete replay", async () => {
  const firstRows = fixedRows();
  const changedIdentity = fixedRows();
  changedIdentity[2] = listing("Shared moved", "different-identity", {
    description: "Boundary occurrence description",
    provider: "boundary-provider",
    sourceVersion: "boundary-version",
  });
  assert.deepEqual(
    await compareReplayPageSizeEquivalence({
      factory: replayFactory,
      firstRecording: pageRecordings(firstRows, 2),
      secondRecording: pageRecordings(changedIdentity, 3),
      input: { text: "synthetic" },
      firstLimit: 2,
      secondLimit: 3,
    }),
    {
      status: "completed",
      equal: false,
      difference: {
        index: 3,
        field: "listingUrl",
        first: { page: 2, row: 1 },
        second: { page: 1, row: 3 },
      },
    },
  );
  assert.deepEqual(await compareFlattenedMetadata(firstRows, changedIdentity), {
    equal: false,
    difference: { position: 3, field: "results[2].listingUrl" },
  });

  const interrupted = recording([exchange(2, 1, firstRows.slice(0, 2), true)]);
  const incomplete = await compareReplayPageSizeEquivalence({
    factory: replayFactory,
    firstRecording: interrupted,
    secondRecording: pageRecordings(firstRows, 3),
    input: { text: "synthetic" },
    firstLimit: 2,
    secondLimit: 3,
  });
  assert.deepEqual(incomplete, {
    status: "interrupted",
    side: "first",
    message: "No saved exchange matches this request.",
  });
  assert.notDeepEqual(incomplete, { status: "completed", equal: true });
});
