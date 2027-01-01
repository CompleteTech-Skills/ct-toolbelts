import assert from "node:assert/strict";
import test from "node:test";
import { compareLookupDeliveryPairs } from "../packages/core/src/estimate-lookup-delivery-pairs.ts";

const key = (overrides = {}) => ({
  source: "synthetic:lookup-delivery",
  server: "alpha",
  tool: "search",
  revision: "r1",
  observationId: "sample-1",
  ...overrides,
});
const full = (overrides = {}) => ({
  ...key(),
  side: "full-definition",
  context: "x".repeat(20),
  ...overrides,
});
const lookup = (overrides = {}) => ({
  ...key(),
  side: "lookup",
  context: "x".repeat(8),
  ...overrides,
});

test("compares paired full and lookup estimates and measured differences", () => {
  const result = compareLookupDeliveryPairs([
    full({ measuredTokens: 4 }),
    lookup({ measuredTokens: 3 }),
  ]);
  assert.deepEqual(result.pairs[0], {
    ...key(),
    status: "paired",
    evidence: "fixture",
    fullEstimatedTokens: 5,
    lookupEstimatedTokens: 2,
    estimatedDifference: -3,
    fullMeasuredTokens: 4,
    lookupMeasuredTokens: 3,
    measuredDifference: -1,
    signsDisagree: false,
  });
  assert.equal(result.pairCount, 1);
  assert.equal(result.signComparedCount, 1);
  assert.equal(result.signDisagreementCount, 0);
});

test("keeps incomplete and ambiguous pairs visible and excludes them from paired totals", () => {
  const result = compareLookupDeliveryPairs([
    full({ observationId: "missing-lookup", measuredTokens: 0 }),
    full({ observationId: "duplicate", context: "a" }),
    full({ observationId: "duplicate", context: "b" }),
    lookup({ observationId: "duplicate", measuredTokens: 1 }),
    lookup({ observationId: "empty", context: "", measuredTokens: 0 }),
  ]);
  assert.equal(result.pairs.length, 3);
  assert.equal(
    result.pairs.find((p) => p.observationId === "missing-lookup").status,
    "incomplete",
  );
  assert.equal(
    result.pairs.find((p) => p.observationId === "duplicate").status,
    "ambiguous",
  );
  assert.equal(
    result.pairs.find((p) => p.observationId === "empty").status,
    "incomplete",
  );
  assert.equal(result.incompleteCount, 2);
  assert.equal(result.ambiguousCount, 1);
  assert.equal(result.pairCount, 0);
  assert.equal(result.signDisagreementCount, 0);
});

test("separates same tool names by server and definition revision", () => {
  const rows = [
    full({ server: "alpha", revision: "r1" }),
    lookup({ server: "alpha", revision: "r1" }),
    full({ server: "beta", revision: "r1" }),
    lookup({ server: "beta", revision: "r1" }),
    full({ server: "alpha", revision: "r2" }),
    lookup({ server: "alpha", revision: "r2" }),
  ];
  const result = compareLookupDeliveryPairs(rows);
  assert.equal(result.pairCount, 3);
  assert.deepEqual(
    result.pairs.map(({ server, revision }) => [server, revision]),
    [
      ["alpha", "r1"],
      ["beta", "r1"],
      ["alpha", "r2"],
    ],
  );
});

test("reports disagreement only for opposite nonzero signs", () => {
  const result = compareLookupDeliveryPairs([
    full({ context: "xxxx", measuredTokens: 2 }),
    lookup({ context: "xxxxx", measuredTokens: 0 }),
  ]);
  const pair = result.pairs[0];
  assert.equal(pair.fullEstimatedTokens, 1);
  assert.equal(pair.lookupEstimatedTokens, 2);
  assert.equal(pair.estimatedDifference, 1);
  assert.equal(pair.measuredDifference, -2);
  assert.equal(pair.signsDisagree, true);
  assert.equal(result.signDisagreementCount, 1);
});

test("does not report disagreement when the estimated difference is zero", () => {
  const result = compareLookupDeliveryPairs([
    full({ context: "xxxx", measuredTokens: 2 }),
    lookup({ context: "xxxx", measuredTokens: 3 }),
  ]);
  const pair = result.pairs[0];
  assert.equal(pair.estimatedDifference, 0);
  assert.equal(pair.measuredDifference, 1);
  assert.equal(pair.signsDisagree, false);
  assert.equal(result.signComparedCount, 1);
  assert.equal(result.signDisagreementCount, 0);
  assert.equal(result.signDisagreementRate, 0);
});

test("does not report disagreement when the measured difference is zero", () => {
  const result = compareLookupDeliveryPairs([
    full({ context: "xxxx", measuredTokens: 2 }),
    lookup({ context: "xxxxx", measuredTokens: 2 }),
  ]);
  const pair = result.pairs[0];
  assert.equal(pair.estimatedDifference, 1);
  assert.equal(pair.measuredDifference, 0);
  assert.equal(pair.signsDisagree, false);
  assert.equal(result.signComparedCount, 1);
  assert.equal(result.signDisagreementCount, 0);
  assert.equal(result.signDisagreementRate, 0);
});

test("does not claim measured error when one or both supplied counts are absent", () => {
  const result = compareLookupDeliveryPairs([
    full(),
    lookup({ measuredTokens: 0 }),
  ]);
  assert.equal(result.pairs[0].status, "paired");
  assert.equal(result.pairs[0].measuredDifference, null);
  assert.equal(result.pairs[0].signsDisagree, null);
  assert.equal(result.signComparedCount, 0);
});

test("rejects invalid side and counts", () => {
  assert.throws(
    () => compareLookupDeliveryPairs([{ ...full(), side: "other" }]),
    TypeError,
  );
  assert.throws(
    () => compareLookupDeliveryPairs([full({ measuredTokens: -1 })]),
    RangeError,
  );
});
