import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import {
  PUBLIC_LISTING_FIELDS,
  compareListingRoundtrip,
  formatDivergences,
  roundTripListingThroughJson,
  runListingReplayRoundtrip,
  runListingReplaySuite,
} from "../packages/connectors/src/replay-listing-field-roundtrip.ts";

const baseUrl = "https://catalog.example.test/search";
const source = "synthetic-catalog";
const sampleHash =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function pageUrl(fixture, page) {
  return `${baseUrl}?fixture=${fixture}&page=${page}`;
}

function makeListing(name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://items.example.test/${name.toLowerCase()}`,
    scores: [{ label: "quality", value: 42, max: 100 }],
    ...overrides,
  };
}

test("PUBLIC_LISTING_FIELDS covers every public SourceListing field", () => {
  assert.deepEqual(PUBLIC_LISTING_FIELDS, [
    "source",
    "name",
    "listingUrl",
    "description",
    "provider",
    "repo",
    "path",
    "refAndPath",
    "sourceVersion",
    "contentHash",
    "scores",
    "official",
    "tags",
    "categories",
  ]);
});

test("full public field set round-trips through JSON and checkListing without divergence", async () => {
  const fullRow = makeListing("Full-Detail", {
    description: "Synthetic tool description with trimmed edges",
    provider: "Synthetic Provider",
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
    refAndPath: "main:skills/site-check",
    sourceVersion: "1.4.2",
    contentHash: sampleHash,
    scores: [
      { label: "quality", value: 0, max: 0 },
      { label: "rank", value: "A+", max: 10 },
      { label: "downloads", value: 1234 },
    ],
    official: { basis: "listed-by-owner" },
    tags: ["zeta", "alpha", "middle"],
    categories: ["testing-and-quality", "docs"],
  });

  const report = await runListingReplayRoundtrip({
    name: "full-public-fields",
    pages: [
      {
        page: 1,
        url: pageUrl("full-public-fields", 1),
        rows: [fullRow],
        more: false,
      },
    ],
  });

  assert.equal(report.equal, true);
  assert.equal(report.pagesChecked, 1);
  assert.equal(report.rowsAccepted, 1);
  assert.equal(report.rowsDropped, 0);
  assert.equal(report.rowsRejectedOnReplay, 0);
  assert.deepEqual(report.divergences, []);

  const accepted = report.pages[0].accepted[0];
  for (const field of PUBLIC_LISTING_FIELDS) {
    assert.equal(Object.hasOwn(accepted, field), true, `missing ${field}`);
  }
  assert.deepEqual(accepted.tags, ["zeta", "alpha", "middle"]);
  assert.deepEqual(accepted.categories, ["testing-and-quality", "docs"]);
  assert.deepEqual(accepted.scores, fullRow.scores);
});

test("same optional fields at multiple levels of detail stay consistent after JSON replay", async () => {
  const minimalRow = makeListing("Minimal", {
    scores: [{ label: "relevance", value: 0 }],
  });
  const partialRow = makeListing("Partial", {
    sourceVersion: "0.9.0",
    path: ".",
    scores: [{ label: "relevance", value: "7/10" }],
    tags: ["beta", "alpha"],
  });
  const detailedRow = makeListing("Detailed", {
    description: "Detailed synthetic listing",
    provider: "Example Org",
    repo: "github.com/example-org/toolkit",
    path: "tools/lint/check",
    refAndPath: "refs/tags/v2.0.0:tools/lint/check",
    sourceVersion: "2.0.0",
    contentHash: sampleHash,
    scores: [
      { label: "relevance", value: 9.5, max: 10 },
      { label: "freshness", value: 100, max: 100 },
    ],
    official: { basis: "org-verified" },
    tags: ["lint", "format", "check"],
    categories: ["code-quality"],
  });

  const report = await runListingReplayRoundtrip({
    name: "detail-levels",
    pages: [
      {
        page: 1,
        url: pageUrl("detail-levels", 1),
        rows: [minimalRow, partialRow, detailedRow],
        more: false,
      },
    ],
  });

  assert.equal(report.equal, true);
  assert.equal(report.rowsAccepted, 3);
  assert.equal(report.divergences.length, 0);

  const [minimal, partial, detailed] = report.pages[0].replayed;
  assert.equal(Object.hasOwn(minimal, "official"), false);
  assert.equal(Object.hasOwn(minimal, "sourceVersion"), false);
  assert.equal(Object.hasOwn(minimal, "path"), false);
  assert.equal(Object.hasOwn(minimal, "tags"), false);

  assert.equal(partial.path, ".");
  assert.equal(partial.sourceVersion, "0.9.0");
  assert.deepEqual(partial.tags, ["beta", "alpha"]);
  assert.equal(Object.hasOwn(partial, "official"), false);

  assert.equal(detailed.path, "tools/lint/check");
  assert.equal(detailed.sourceVersion, "2.0.0");
  assert.deepEqual(detailed.official, { basis: "org-verified" });
  assert.deepEqual(detailed.tags, ["lint", "format", "check"]);
});

test("official false versus absent is normalized by checkListing and distinguished by comparison", () => {
  const withOfficialFalse = makeListing("Official-Check", { official: false });
  const withOfficialAbsent = makeListing("Official-Check");
  const withEmptyBasis = makeListing("Official-Check", {
    official: { basis: "   " },
  });

  // Raw comparison must report official: false vs absent explicitly.
  const rawDivergences = compareListingRoundtrip(
    "official-check",
    1,
    1,
    withOfficialFalse,
    withOfficialAbsent,
  );
  assert.deepEqual(rawDivergences, [
    {
      fixture: "official-check",
      page: 1,
      row: 1,
      field: "official",
      kind: "missing",
      original: false,
      replayed: undefined,
    },
  ]);

  // checkListing drops official: false and empty basis so both become absent.
  const checkedFalse = checkListing(withOfficialFalse);
  const checkedAbsent = checkListing(withOfficialAbsent);
  const checkedEmptyBasis = checkListing(withEmptyBasis);
  assert.ok(checkedFalse);
  assert.ok(checkedAbsent);
  assert.ok(checkedEmptyBasis);
  assert.equal(Object.hasOwn(checkedFalse, "official"), false);
  assert.equal(Object.hasOwn(checkedAbsent, "official"), false);
  assert.equal(Object.hasOwn(checkedEmptyBasis, "official"), false);

  // Re-validating after JSON round-trip stays absent.
  const roundTripped = roundTripListingThroughJson(checkedFalse);
  assert.ok(roundTripped.revalidated);
  assert.equal(Object.hasOwn(roundTripped.revalidated, "official"), false);
});

test("mixed sibling rows rotating optional fields stay isolated across a page boundary", async () => {
  function rotatingRows(pagePrefix) {
    return [
      makeListing(`${pagePrefix}-A`, {
        sourceVersion: "1.0.0",
        scores: [{ label: "quality", value: 10, max: 20 }],
        tags: ["first", "second"],
      }),
      makeListing(`${pagePrefix}-B`, {
        path: "skills/b",
        official: { basis: "publisher" },
        scores: [{ label: "quality", value: "high" }],
      }),
      makeListing(`${pagePrefix}-C`, {
        official: false,
        repo: "github.com/example-org/c-repo",
        categories: ["ops", "ci"],
        scores: [{ label: "quality", value: 0, max: 0 }],
      }),
      makeListing(`${pagePrefix}-D`, {
        description: "Only description and version",
        sourceVersion: "3.2.1-beta.1",
        tags: ["  ", ""],
        scores: [{ label: "quality", value: 5 }],
      }),
    ];
  }

  const report = await runListingReplayRoundtrip({
    name: "rotating-siblings-paged",
    pages: [
      {
        page: 1,
        url: pageUrl("rotating-siblings-paged", 1),
        rows: rotatingRows("P1"),
        more: true,
      },
      {
        page: 2,
        url: pageUrl("rotating-siblings-paged", 2),
        rows: rotatingRows("P2"),
        more: false,
      },
    ],
  });

  assert.equal(report.equal, true);
  assert.equal(report.pagesChecked, 2);
  assert.equal(report.rowsAccepted, 8);
  assert.equal(report.rowsDropped, 0);
  assert.deepEqual(report.divergences, []);

  // Verify the same presence pattern repeated identically on page 1 and page 2.
  for (let index = 0; index < 4; index += 1) {
    const p1Fields = PUBLIC_LISTING_FIELDS.filter((field) =>
      Object.hasOwn(report.pages[0].replayed[index], field),
    );
    const p2Fields = PUBLIC_LISTING_FIELDS.filter((field) =>
      Object.hasOwn(report.pages[1].replayed[index], field),
    );
    assert.deepEqual(p1Fields, p2Fields, `field mismatch at sibling ${index}`);
  }

  // Row D had only blank tags, so checkListing omits tags on both pages.
  assert.equal(Object.hasOwn(report.pages[0].replayed[3], "tags"), false);
  assert.equal(Object.hasOwn(report.pages[1].replayed[3], "tags"), false);
  // Row C had official: false, so checkListing omits official on both pages.
  assert.equal(Object.hasOwn(report.pages[0].replayed[2], "official"), false);
  assert.equal(Object.hasOwn(report.pages[1].replayed[2], "official"), false);
});

test("detects and reports divergences by fixture, page, row, field, original, and replayed values", async () => {
  const fixture = {
    name: "mutated-replay",
    pages: [
      {
        page: 1,
        url: pageUrl("mutated-replay", 1),
        rows: [
          makeListing("Row-One", {
            sourceVersion: "1.0.0",
            path: "skills/one",
            scores: [{ label: "quality", value: 80, max: 100 }],
            tags: ["alpha", "beta"],
          }),
        ],
        more: true,
      },
      {
        page: 2,
        url: pageUrl("mutated-replay", 2),
        rows: [
          makeListing("Row-Two", {
            official: { basis: "listed-by-owner" },
            scores: [{ label: "quality", value: 50, max: 100 }],
          }),
          makeListing("Row-Three", {
            scores: [{ label: "quality", value: 10 }],
          }),
        ],
        more: false,
      },
    ],
  };

  const report = await runListingReplayRoundtrip(fixture, {
    transformReplayed(listing, ctx) {
      if (ctx.page === 1 && ctx.row === 1) {
        return {
          ...listing,
          sourceVersion: "2.0.0",
          path: "skills/one-moved",
          scores: [{ label: "quality", value: 80, max: 50 }],
          tags: ["beta", "alpha"],
        };
      }
      if (ctx.page === 2 && ctx.row === 1) {
        return {
          ...listing,
          official: false,
        };
      }
      if (ctx.page === 2 && ctx.row === 2) {
        return {
          ...listing,
          listingUrl: "http://insecure.example.test/row-three",
        };
      }
      return listing;
    },
  });

  assert.equal(report.equal, false);
  assert.equal(report.rowsRejectedOnReplay, 1);

  const byField = (page, row, field) =>
    report.divergences.find(
      (entry) =>
        entry.fixture === "mutated-replay" &&
        entry.page === page &&
        entry.row === row &&
        entry.field === field,
    );

  assert.deepEqual(byField(1, 1, "sourceVersion"), {
    fixture: "mutated-replay",
    page: 1,
    row: 1,
    field: "sourceVersion",
    kind: "changed",
    original: "1.0.0",
    replayed: "2.0.0",
  });
  assert.deepEqual(byField(1, 1, "path"), {
    fixture: "mutated-replay",
    page: 1,
    row: 1,
    field: "path",
    kind: "changed",
    original: "skills/one",
    replayed: "skills/one-moved",
  });
  assert.deepEqual(byField(1, 1, "scores[0].max"), {
    fixture: "mutated-replay",
    page: 1,
    row: 1,
    field: "scores[0].max",
    kind: "changed",
    original: 100,
    replayed: 50,
  });
  assert.deepEqual(byField(1, 1, "tags[0]"), {
    fixture: "mutated-replay",
    page: 1,
    row: 1,
    field: "tags[0]",
    kind: "changed",
    original: "alpha",
    replayed: "beta",
  });
  assert.deepEqual(byField(1, 1, "tags[1]"), {
    fixture: "mutated-replay",
    page: 1,
    row: 1,
    field: "tags[1]",
    kind: "changed",
    original: "beta",
    replayed: "alpha",
  });
  assert.deepEqual(byField(2, 1, "official"), {
    fixture: "mutated-replay",
    page: 2,
    row: 1,
    field: "official",
    kind: "missing",
    original: { basis: "listed-by-owner" },
    replayed: undefined,
  });
  assert.equal(byField(2, 2, "$listing")?.kind, "dropped");

  const formatted = formatDivergences(report.divergences);
  assert.match(formatted, /mutated-replay page=1 row=1 field=sourceVersion/);
  assert.match(formatted, /original="1\.0\.0" replayed="2\.0\.0"/);
  assert.match(
    formatted,
    /original=\{"basis":"listed-by-owner"\} replayed=absent/,
  );
});

test("JSON serialization turns negative zero score into positive zero and is reported", async () => {
  const report = await runListingReplayRoundtrip({
    name: "negative-zero-score",
    pages: [
      {
        page: 1,
        url: pageUrl("negative-zero-score", 1),
        rows: [
          makeListing("Signed-Zero", {
            scores: [{ label: "delta", value: -0, max: 0 }],
          }),
        ],
        more: false,
      },
    ],
  });

  // In the first replay, JSON.stringify(-0) produces "0" before checkListing runs.
  assert.equal(report.equal, true);
  assert.equal(Object.is(report.pages[0].replayed[0].scores[0].value, 0), true);

  // Comparing an in-memory -0 listing against its JSON round-tripped copy detects it.
  const original = checkListing(
    makeListing("Signed-Zero", {
      scores: [{ label: "delta", value: -0, max: 0 }],
    }),
  );
  assert.ok(original);
  const { revalidated } = roundTripListingThroughJson(original);
  assert.ok(revalidated);
  const diffs = compareListingRoundtrip(
    "negative-zero-score",
    1,
    1,
    original,
    revalidated,
  );
  assert.equal(diffs.length, 1);
  assert.equal(diffs[0].field, "scores[0].value");
  assert.equal(Object.is(diffs[0].original, -0), true);
  assert.equal(Object.is(diffs[0].replayed, 0), true);
  assert.match(formatDivergences(diffs), /original=-0 replayed=0/);
});

test("runListingReplaySuite aggregates reports across multiple fixtures", async () => {
  const suite = await runListingReplaySuite([
    {
      name: "fixture-one",
      pages: [
        {
          page: 1,
          url: pageUrl("fixture-one", 1),
          rows: [makeListing("One", { tags: ["a", "b"] })],
          more: false,
        },
      ],
    },
    {
      name: "fixture-two",
      pages: [
        {
          page: 1,
          url: pageUrl("fixture-two", 1),
          rows: [makeListing("Two", { official: { basis: "owner" } })],
          more: false,
        },
      ],
    },
  ]);

  assert.equal(suite.equal, true);
  assert.equal(suite.fixtureCount, 2);
  assert.equal(suite.reports.length, 2);
  assert.deepEqual(suite.divergences, []);
});

test("rejects invalid fixture definitions", async () => {
  await assert.rejects(
    () => runListingReplayRoundtrip({ name: "   ", pages: [] }),
    RangeError,
  );
  await assert.rejects(
    () =>
      runListingReplayRoundtrip({
        name: "bad-page",
        pages: [
          { page: 0, url: pageUrl("bad-page", 0), rows: [], more: false },
        ],
      }),
    RangeError,
  );
  await assert.rejects(
    () =>
      runListingReplayRoundtrip({
        name: "dup-page",
        pages: [
          { page: 1, url: pageUrl("dup-page", 1), rows: [], more: true },
          { page: 1, url: pageUrl("dup-page", 2), rows: [], more: false },
        ],
      }),
    RangeError,
  );
});
