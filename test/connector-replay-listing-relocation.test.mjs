import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import { compareConnectorReplayMetadata } from "../packages/connectors/src/connector-replay-metadata-parity.ts";

const makeListing = (name, url, overrides = {}) => ({
  source: "synthetic-catalog",
  name,
  listingUrl: url,
  scores: [{ label: "fit", value: 0.8 }],
  ...overrides,
});

const makePage = (results, overrides = {}) => ({
  ok: true,
  results,
  more: false,
  dropped: 0,
  ...overrides,
});

test("distinguishes a three-way rotation with a lost provider and changed tags from arrivals and departures", () => {
  const alphaBefore = makeListing("Alpha", "https://items.example.test/alpha", {
    provider: "acme-labs",
    tags: ["search"],
  });
  const betaBefore = makeListing("Beta", "https://items.example.test/beta", {
    provider: "beta-org",
    tags: ["docs", "cli"],
  });
  const gammaBefore = makeListing("Gamma", "https://items.example.test/gamma", {
    provider: "gamma-org",
    tags: ["lint"],
    official: { basis: "publisher" },
  });

  const { provider: _droppedProvider, ...alphaWithoutProvider } = alphaBefore;
  const betaChangedTags = {
    ...betaBefore,
    tags: ["docs", "automation"],
  };
  const gammaReorderedKeys = {
    official: { basis: "publisher" },
    tags: ["lint"],
    provider: "gamma-org",
    scores: [{ value: 0.8, label: "fit" }],
    listingUrl: gammaBefore.listingUrl,
    name: gammaBefore.name,
    source: gammaBefore.source,
  };

  const previous = makePage([alphaBefore, betaBefore, gammaBefore]);
  const next = makePage([
    betaChangedTags,
    gammaReorderedKeys,
    alphaWithoutProvider,
  ]);

  const report = compareConnectorReplayListingRelocation(previous, next);
  assert.deepEqual(report, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/alpha",
        previousPosition: 1,
        nextPosition: 3,
        moved: true,
        changedFields: ["provider"],
        lostFields: ["provider"],
        addedFields: [],
      },
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/beta",
        previousPosition: 2,
        nextPosition: 1,
        moved: true,
        changedFields: ["tags"],
        lostFields: [],
        addedFields: [],
      },
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/gamma",
        previousPosition: 3,
        nextPosition: 2,
        moved: true,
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

  // Field values are not leaked into the report.
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("acme-labs"), false);
  assert.equal(serialized.includes("automation"), false);
});

test("pairs listings by source and listing URL even when two rows share the same display name", () => {
  const first = makeListing("Shared Name", "https://items.example.test/one", {
    description: "First item description",
  });
  const second = makeListing("Shared Name", "https://items.example.test/two", {
    description: "Second item description",
    tags: ["keep"],
  });
  const otherSource = makeListing(
    "Shared Name",
    "https://items.example.test/one",
    {
      source: "other-catalog",
      description: "Different source same URL",
    },
  );

  const report = compareConnectorReplayListingRelocation(
    makePage([first, second, otherSource]),
    makePage([
      otherSource,
      { ...second, description: "Updated second description" },
      first,
    ]),
  );

  assert.deepEqual(report, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/one",
        previousPosition: 1,
        nextPosition: 3,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/two",
        previousPosition: 2,
        nextPosition: 2,
        moved: false,
        changedFields: ["description"],
        lostFields: [],
        addedFields: [],
      },
      {
        source: "other-catalog",
        listingUrl: "https://items.example.test/one",
        previousPosition: 3,
        nextPosition: 1,
        moved: true,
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
});

test("flags repeated source and listing URL identities as ambiguous without pairing by name or dropping occurrences", () => {
  const repeatedA = makeListing("Name A", "https://items.example.test/dup");
  const repeatedB = makeListing("Name B", "https://items.example.test/dup", {
    provider: "dup-provider",
  });
  const uniqueStay = makeListing("Unique", "https://items.example.test/unique");
  const oneSideDup = makeListing(
    "One Side",
    "https://items.example.test/only-next-dup",
  );
  const onlyPrevDup = makeListing(
    "Only Prev",
    "https://items.example.test/only-prev-dup",
  );

  const report = compareConnectorReplayListingRelocation(
    makePage([repeatedA, uniqueStay, repeatedB, onlyPrevDup, onlyPrevDup]),
    makePage([uniqueStay, repeatedA, oneSideDup, oneSideDup]),
  );

  assert.deepEqual(report, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/unique",
        previousPosition: 2,
        nextPosition: 1,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [],
    ambiguous: [
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/dup",
        previousPositions: [1, 3],
        nextPositions: [2],
      },
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/only-next-dup",
        previousPositions: [],
        nextPositions: [3, 4],
      },
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/only-prev-dup",
        previousPositions: [4, 5],
        nextPositions: [],
      },
    ],
    pageMetadataChanged: [],
  });
});

test("reports arrivals, departures, added fields, and page metadata changes separately from positions", () => {
  const staying = makeListing("Stay", "https://items.example.test/stay");
  const departing = makeListing("Gone", "https://items.example.test/gone");
  const arriving = makeListing("New", "https://items.example.test/new");

  const report = compareConnectorReplayListingRelocation(
    makePage([staying, departing], {
      more: false,
      total: { count: 2, exact: true },
      dropped: 0,
    }),
    makePage([arriving, { ...staying, categories: ["testing"] }], {
      more: true,
      total: { count: 3, exact: false },
      dropped: 1,
    }),
  );

  assert.deepEqual(report, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/stay",
        previousPosition: 1,
        nextPosition: 2,
        moved: true,
        changedFields: ["categories"],
        lostFields: [],
        addedFields: ["categories"],
      },
    ],
    arrivals: [
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/new",
        nextPosition: 1,
      },
    ],
    departures: [
      {
        source: "synthetic-catalog",
        listingUrl: "https://items.example.test/gone",
        previousPosition: 2,
      },
    ],
    ambiguous: [],
    pageMetadataChanged: ["dropped", "more", "total"],
  });
});

test("reports comparison unavailable when either page failed and leaves inputs untouched", () => {
  const okPage = makePage([
    makeListing("Alpha", "https://items.example.test/alpha"),
  ]);
  const failedPage = {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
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
  assert.deepEqual(
    compareConnectorReplayListingRelocation(failedPage, failedPage),
    {
      comparable: false,
      reason: "failed-result",
      previousOk: false,
      nextOk: false,
    },
  );

  assert.deepEqual(okPage, okSnapshot);
  assert.deepEqual(failedPage, failedSnapshot);
});

test("handles identical pages, empty pages, and preserves exact positional parity check", async () => {
  assert.deepEqual(
    compareConnectorReplayListingRelocation(makePage([]), makePage([])),
    {
      comparable: true,
      exactOrder: true,
      reordered: false,
      matched: [],
      arrivals: [],
      departures: [],
      ambiguous: [],
      pageMetadataChanged: [],
    },
  );

  const alpha = makeListing("Alpha", "https://items.example.test/alpha");
  const beta = makeListing("Beta", "https://items.example.test/beta");

  const identical = compareConnectorReplayListingRelocation(
    makePage([alpha, beta]),
    makePage([alpha, beta]),
  );
  assert.equal(identical.comparable, true);
  assert.equal(identical.exactOrder, true);
  assert.equal(identical.reordered, false);

  const endpoint = "https://catalog.example.test/search";
  const request = { method: "GET", url: endpoint, auth: "none" };
  const makeSaved = (results) => ({
    exchanges: [
      {
        request,
        response: { status: 200, body: { results, more: false } },
      },
    ],
  });
  const positionalParity = await compareConnectorReplayMetadata(
    (fetch) => ({
      async search() {
        const response = await fetch(endpoint, {
          method: "GET",
          headers: {},
          redirect: "error",
        });
        const body = JSON.parse(await response.text());
        return {
          ok: true,
          results: body.results,
          more: body.more,
          dropped: 0,
        };
      },
    }),
    makeSaved([alpha, beta]),
    makeSaved([beta, alpha]),
    { text: "sample" },
  );
  assert.deepEqual(positionalParity, {
    equal: false,
    difference: { position: 1, field: "results[0].listingUrl" },
  });
});
