import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayListingMultiplicity } from "../packages/core/src/connector-replay-listing-multiplicity.ts";

const makeListing = (overrides = {}) => ({
  source: "synthetic-a",
  name: "Shared Tool",
  listingUrl: "https://listings.example.test/tools/shared",
  path: "skills/shared",
  sourceVersion: "1.0.0",
  scores: [{ label: "quality", value: 8, max: 10 }],
  ...overrides,
});

const okResult = (results, dropped = 0, more = false) => ({
  ok: true,
  results,
  dropped,
  more,
});

test("matches identical multisets including exact duplicates", () => {
  const row = makeListing();
  const report = compareConnectorReplayListingMultiplicity(
    okResult([row, { ...row }], 1),
    okResult([{ ...row }, { ...row }], 1),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.matches, true);
  assert.equal(report.multisetMatches, true);
  assert.equal(report.orderMatches, true);
  assert.equal(report.orderChanged, false);
  assert.equal(report.droppedMatches, true);
  assert.equal(report.droppedDifference, null);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.extra, []);
  assert.deepEqual(report.orderChanges, []);
  assert.deepEqual(report.totals, {
    expectedRows: 2,
    actualRows: 2,
    missingCount: 0,
    extraCount: 0,
  });
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].variants.length, 1);
  assert.equal(report.groups[0].variants[0].expectedCount, 2);
  assert.equal(report.groups[0].variants[0].actualCount, 2);
});

test("detects duplicate counts that cancel in the overall total", () => {
  const urlOne = "https://listings.example.test/tools/one";
  const urlTwo = "https://listings.example.test/tools/two";
  const rowA = makeListing({ listingUrl: urlOne, name: "Alpha" });
  const rowB = makeListing({ listingUrl: urlTwo, name: "Beta" });

  const report = compareConnectorReplayListingMultiplicity(
    okResult([rowA, rowA, rowB]),
    okResult([rowA, rowB, rowB]),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.matches, false);
  assert.equal(report.multisetMatches, false);
  assert.equal(report.orderChanged, false);
  assert.equal(report.droppedMatches, true);
  assert.deepEqual(report.totals, {
    expectedRows: 3,
    actualRows: 3,
    missingCount: 1,
    extraCount: 1,
  });
  assert.equal(report.missing.length, 1);
  assert.equal(report.missing[0].listingUrl, urlOne);
  assert.equal(report.missing[0].count, 1);
  assert.equal(report.missing[0].expectedCount, 2);
  assert.equal(report.missing[0].actualCount, 1);

  assert.equal(report.extra.length, 1);
  assert.equal(report.extra[0].listingUrl, urlTwo);
  assert.equal(report.extra[0].count, 1);
  assert.equal(report.extra[0].expectedCount, 1);
  assert.equal(report.extra[0].actualCount, 2);
});

test("keeps exact duplicates distinct from folder, version, and score differences on the same URL", () => {
  const base = makeListing();
  const diffFolder = makeListing({ path: "skills/alt-folder" });
  const diffVersion = makeListing({ sourceVersion: "2.0.0" });
  const diffScore = makeListing({
    scores: [{ label: "quality", value: 9, max: 10 }],
  });

  const report = compareConnectorReplayListingMultiplicity(
    okResult([base, base, diffFolder, diffVersion, diffScore]),
    okResult([base, diffFolder, diffFolder, diffVersion, diffScore]),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.matches, false);
  assert.equal(report.multisetMatches, false);
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].expectedCount, 5);
  assert.equal(report.groups[0].actualCount, 5);
  assert.equal(report.groups[0].variants.length, 4);
  assert.deepEqual(report.totals, {
    expectedRows: 5,
    actualRows: 5,
    missingCount: 1,
    extraCount: 1,
  });
  assert.equal(report.missing[0].row.path, "skills/shared");
  assert.equal(report.extra[0].row.path, "skills/alt-folder");
});

test("treats key order differences and undefined optional fields as equivalent", () => {
  const expectedRow = {
    source: "synthetic-a",
    name: "Tool",
    listingUrl: "https://listings.example.test/tools/key-order",
    path: undefined,
    scores: [{ label: "fit", value: 5, max: 10 }],
  };
  const actualRow = {
    listingUrl: "https://listings.example.test/tools/key-order",
    scores: [{ max: 10, value: 5, label: "fit" }],
    name: "Tool",
    source: "synthetic-a",
  };

  const report = compareConnectorReplayListingMultiplicity(
    okResult([expectedRow]),
    okResult([actualRow]),
  );

  assert.equal(report.matches, true);
  assert.equal(report.multisetMatches, true);
  assert.equal(report.orderMatches, true);
  assert.equal(report.orderChanged, false);
});

test("reports reordered equivalent responses separately from missing and extra occurrences", () => {
  const first = makeListing({ name: "First", path: "skills/first" });
  const second = makeListing({ name: "Second", path: "skills/second" });

  const report = compareConnectorReplayListingMultiplicity(
    okResult([first, second, first]),
    okResult([first, first, second]),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.matches, true);
  assert.equal(report.multisetMatches, true);
  assert.equal(report.orderMatches, false);
  assert.equal(report.orderChanged, true);
  assert.equal(report.droppedMatches, true);
  assert.equal(report.droppedDifference, null);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.extra, []);
  assert.deepEqual(report.orderChanges, [
    {
      index: 1,
      position: 2,
      expected: {
        source: "synthetic-a",
        listingUrl: first.listingUrl,
        name: "Second",
      },
      actual: {
        source: "synthetic-a",
        listingUrl: first.listingUrl,
        name: "First",
      },
    },
    {
      index: 2,
      position: 3,
      expected: {
        source: "synthetic-a",
        listingUrl: first.listingUrl,
        name: "First",
      },
      actual: {
        source: "synthetic-a",
        listingUrl: first.listingUrl,
        name: "Second",
      },
    },
  ]);
});

test("separates the same URL on two different sources", () => {
  const sharedUrl = "https://listings.example.test/tools/same-url";
  const fromA = makeListing({ source: "source-a", listingUrl: sharedUrl });
  const fromB = makeListing({ source: "source-b", listingUrl: sharedUrl });

  const report = compareConnectorReplayListingMultiplicity(
    okResult([fromA, fromB]),
    okResult([fromA, fromA]),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.matches, false);
  assert.equal(report.multisetMatches, false);
  assert.equal(report.groups.length, 2);
  assert.equal(report.groups[0].source, "source-a");
  assert.equal(report.groups[0].extraCount, 1);
  assert.equal(report.groups[1].source, "source-b");
  assert.equal(report.groups[1].missingCount, 1);
  assert.equal(report.missing[0].source, "source-b");
  assert.equal(report.extra[0].source, "source-a");
});

test("never collapses rows merely because the name matches", () => {
  const first = makeListing({
    name: "Identical Name",
    listingUrl: "https://listings.example.test/tools/one",
  });
  const second = makeListing({
    name: "Identical Name",
    listingUrl: "https://listings.example.test/tools/two",
  });

  const report = compareConnectorReplayListingMultiplicity(
    okResult([first, second]),
    okResult([first, first]),
  );

  assert.equal(report.multisetMatches, false);
  assert.equal(report.missing.length, 1);
  assert.equal(report.missing[0].listingUrl, second.listingUrl);
  assert.equal(report.extra.length, 1);
  assert.equal(report.extra[0].listingUrl, first.listingUrl);
});

test("reports connector dropped count differences separately from row occurrences", () => {
  const row = makeListing();
  const report = compareConnectorReplayListingMultiplicity(
    okResult([row], 1),
    okResult([row], 3),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.multisetMatches, true);
  assert.equal(report.orderMatches, true);
  assert.equal(report.orderChanged, false);
  assert.equal(report.droppedMatches, false);
  assert.equal(report.matches, false);
  assert.deepEqual(report.droppedDifference, {
    expected: 1,
    actual: 3,
    delta: 2,
  });
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.extra, []);
});

test("reports a failure instead of a successful empty page as non-comparable", () => {
  const report = compareConnectorReplayListingMultiplicity(okResult([], 0), {
    ok: false,
    kind: "offline",
    message: "synthetic network failure",
  });

  assert.equal(report.comparable, false);
  assert.equal(report.matches, false);
  assert.equal(report.multisetMatches, false);
  assert.equal(report.orderMatches, false);
  assert.equal(report.orderChanged, false);
  assert.equal(report.droppedMatches, false);
  assert.equal(report.droppedDifference, null);
  assert.deepEqual(report.expected, {
    outcome: "ok",
    rowCount: 0,
    dropped: 0,
  });
  assert.deepEqual(report.actual, {
    outcome: "failure",
    failureKind: "offline",
    rowCount: null,
    dropped: null,
  });
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.extra, []);
  assert.deepEqual(report.groups, []);
  assert.deepEqual(report.totals, {
    expectedRows: 0,
    actualRows: null,
    missingCount: 0,
    extraCount: 0,
  });
});

test("matches failures with the same kind and rejects different kinds", () => {
  const same = compareConnectorReplayListingMultiplicity(
    { ok: false, kind: "limit-reached", message: "first" },
    { ok: false, kind: "limit-reached", message: "second" },
  );
  assert.equal(same.comparable, false);
  assert.equal(same.matches, true);

  const different = compareConnectorReplayListingMultiplicity(
    { ok: false, kind: "limit-reached", message: "first" },
    { ok: false, kind: "bad-response", message: "second" },
  );
  assert.equal(different.comparable, false);
  assert.equal(different.matches, false);
});

test("clones returned rows so callers cannot mutate inputs", () => {
  const input = makeListing({ tags: ["alpha"] });
  const report = compareConnectorReplayListingMultiplicity(
    okResult([input]),
    okResult([]),
  );
  report.missing[0].row.tags.push("mutated");
  assert.deepEqual(input.tags, ["alpha"]);
});

test("rejects malformed connector results", () => {
  assert.throws(
    () => compareConnectorReplayListingMultiplicity(null, okResult([])),
    TypeError,
  );
  assert.throws(
    () =>
      compareConnectorReplayListingMultiplicity(okResult([], -1), okResult([])),
    TypeError,
  );
  assert.throws(
    () =>
      compareConnectorReplayListingMultiplicity(
        okResult([
          { source: "a", listingUrl: "https://example.test", name: "x" },
        ]),
        okResult([]),
      ),
    TypeError,
  );
});
