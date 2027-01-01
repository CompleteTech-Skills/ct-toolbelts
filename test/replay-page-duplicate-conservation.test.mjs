import assert from "node:assert/strict";
import test from "node:test";
import { analyzeConnectorReplayPageReplacements } from "../packages/core/src/connector-replay-page-replacements.ts";
import { compareConnectorReplayListingMultiplicity } from "../packages/core/src/connector-replay-listing-multiplicity.ts";

const listing = (name, path) => ({
  source: "synthetic-catalog",
  name,
  listingUrl: `https://catalog.example.test/listings/${name.toLowerCase().replaceAll(" ", "-")}`,
  path,
  sourceVersion: "1.0.0",
  scores: [{ label: "fit", value: 7, max: 10 }],
});

const ok = (results) => ({ ok: true, results, more: false, dropped: 0 });
const input = {
  text: "local replay",
  owner: "synthetic-owner",
  limit: 3,
  page: 2,
};
const attempt = (result) => ({ source: "synthetic-catalog", input, result });

test("middle page replacement preserves duplicate counts and exposes a same-name folder trade", () => {
  const shared = listing("Shared Tool", "skills/shared");
  const middleOnly = listing("Middle Tool", "skills/middle");
  const tail = listing("Tail Tool", "skills/tail");
  const otherFolder = listing("Shared Tool", "skills/alternate-shared");

  const originalMiddle = [shared, middleOnly, shared];
  const reorderedMiddle = [shared, shared, middleOnly];
  const finalMiddle = [shared, middleOnly, otherFolder];
  const unrelatedPageOne = [shared, listing("First Page Tool", "skills/first")];
  const unrelatedPageThree = [tail];

  const replay = analyzeConnectorReplayPageReplacements([
    attempt(ok(originalMiddle)),
    attempt({ ok: false, kind: "offline", message: "synthetic interruption" }),
    attempt(ok(reorderedMiddle)),
    attempt(ok(finalMiddle)),
  ]);

  assert.deepEqual(replay.groups[0].failedAttempts, [2]);
  assert.deepEqual(
    replay.groups[0].comparisons.map((comparison) => comparison.attempts),
    [
      [1, 3],
      [3, 4],
    ],
  );
  assert.equal(
    replay.groups[0].comparisons[0].multiplicity.multisetMatches,
    true,
  );
  assert.equal(replay.groups[0].comparisons[0].multiplicity.orderChanged, true);
  assert.equal(
    replay.groups[0].comparisons[1].multiplicity.multisetMatches,
    false,
  );
  assert.equal(
    replay.groups[0].comparisons[1].multiplicity.totals.expectedRows,
    3,
  );
  assert.equal(
    replay.groups[0].comparisons[1].multiplicity.totals.actualRows,
    3,
  );

  const expectedReplay = [
    ...unrelatedPageOne,
    ...originalMiddle,
    ...unrelatedPageThree,
  ];
  const finalReplay = [
    ...unrelatedPageOne,
    ...finalMiddle,
    ...unrelatedPageThree,
  ];
  const conservation = compareConnectorReplayListingMultiplicity(
    ok(expectedReplay),
    ok(finalReplay),
  );
  const handEnumerated = [
    unrelatedPageOne[0],
    unrelatedPageOne[1],
    shared,
    middleOnly,
    shared,
    tail,
  ];
  const handComparison = compareConnectorReplayListingMultiplicity(
    ok(handEnumerated),
    ok(finalReplay),
  );

  assert.equal(expectedReplay.length, finalReplay.length);
  assert.deepEqual(
    expectedReplay.map((row) => row.name).sort(),
    finalReplay.map((row) => row.name).sort(),
  );
  assert.equal(conservation.multisetMatches, false);
  assert.equal(conservation.totals.expectedRows, 6);
  assert.equal(conservation.totals.actualRows, 6);
  assert.deepEqual(
    conservation.missing.map(({ row, count }) => [row.path, count]),
    [["skills/shared", 1]],
  );
  assert.deepEqual(
    conservation.extra.map(({ row, count }) => [row.path, count]),
    [["skills/alternate-shared", 1]],
  );
  assert.equal(handComparison.multisetMatches, conservation.multisetMatches);
  assert.deepEqual(handComparison.missing, conservation.missing);
  assert.deepEqual(handComparison.extra, conservation.extra);
});
