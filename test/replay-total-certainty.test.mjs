import assert from "node:assert/strict";
import test from "node:test";
import { compareReplayTotalCertainty } from "../packages/core/src/replay-total-certainty.ts";

const listing = (name) => ({
  source: "synthetic.example",
  name,
  listingUrl: `https://example.test/${name}`,
  scores: [],
});
const success = (names = [], { total, dropped = 0, more = false } = {}) => ({
  ok: true,
  results: names.map(listing),
  dropped,
  more,
  ...(total === undefined ? {} : { total }),
});
const failure = { ok: false, kind: "offline", message: "synthetic failure" };
const entry = (query, run, page, result) => ({ query, run, page, result });

test("separates a count change from equal-count increased certainty", () => {
  const [summary] = compareReplayTotalCertainty([
    entry(
      "q",
      "first",
      1,
      success(["a"], { total: { count: 2, exact: false }, more: true }),
    ),
    entry(
      "q",
      "first",
      2,
      success(["b"], { total: { count: 3, exact: false }, more: true }),
    ),
    entry(
      "q",
      "first",
      3,
      success(["c"], { total: { count: 3, exact: true } }),
    ),
  ]);
  assert.deepEqual(summary.finalExact, { count: 3, exact: true });
  assert.deepEqual(summary.changes, [
    {
      page: 2,
      kind: "count-changed",
      previous: { count: 2, exact: false },
      current: { count: 3, exact: false },
    },
    {
      page: 3,
      kind: "became-exact",
      previous: { count: 3, exact: false },
      current: { count: 3, exact: true },
    },
  ]);
  assert.deepEqual(summary.runs[0], {
    run: "first",
    pages: [
      {
        page: 1,
        attempt: 1,
        outcome: "success",
        total: { count: 2, exact: false },
        returned: 1,
        dropped: 0,
        more: true,
      },
      {
        page: 2,
        attempt: 1,
        outcome: "success",
        total: { count: 3, exact: false },
        returned: 1,
        dropped: 0,
        more: true,
      },
      {
        page: 3,
        attempt: 1,
        outcome: "success",
        total: { count: 3, exact: true },
        returned: 1,
        dropped: 0,
        more: false,
      },
    ],
    complete: true,
    comparable: true,
    observed: 3,
    finalExact: { count: 3, exact: true },
    matchesFinalExact: true,
    blockers: [],
  });
});

test("a failed page followed by retry is visible and does not support a conclusion", () => {
  const [summary] = compareReplayTotalCertainty([
    entry(
      "q",
      "retry",
      1,
      success(["a"], { total: { count: 2, exact: true }, more: true }),
    ),
    entry("q", "retry", 2, failure),
    entry(
      "q",
      "retry",
      2,
      success(["b"], { total: { count: 2, exact: true } }),
    ),
  ]);
  const [run] = summary.runs;
  assert.equal(run.complete, true);
  assert.equal(run.comparable, false);
  assert.equal(run.matchesFinalExact, null);
  assert.deepEqual(run.blockers, ["retried-page:2"]);
  assert.deepEqual(
    run.pages.filter((page) => page.page === 2).map((page) => page.outcome),
    ["failure", "success"],
  );
});

test("reports page gaps and dropped rows against an exact count", () => {
  const [summary] = compareReplayTotalCertainty([
    entry(
      "q",
      "gap",
      1,
      success(["a"], { total: { count: 2, exact: false }, more: true }),
    ),
    entry(
      "q",
      "gap",
      3,
      success(["b"], { total: { count: 2, exact: true }, dropped: 1 }),
    ),
  ]);
  assert.equal(summary.runs[0].complete, false);
  assert.equal(summary.runs[0].comparable, false);
  assert.deepEqual(summary.runs[0].blockers, [
    "page-gap:2",
    "dropped-rows:3:1",
  ]);
});

test("keeps missing totals distinct and accepts a complete exact-zero run", () => {
  const result = compareReplayTotalCertainty([
    entry("unknown", "no-total", 1, success(["a"])),
    entry(
      "zero",
      "empty",
      1,
      success([], { total: { count: 0, exact: true } }),
    ),
  ]);
  assert.equal(result[0].finalExact, null);
  assert.equal(result[0].runs[0].matchesFinalExact, null);
  assert.deepEqual(result[0].runs[0].blockers, ["no-final-exact-total"]);
  assert.deepEqual(result[1].finalExact, { count: 0, exact: true });
  assert.equal(result[1].runs[0].complete, true);
  assert.equal(result[1].runs[0].comparable, true);
  assert.equal(result[1].runs[0].observed, 0);
  assert.equal(result[1].runs[0].matchesFinalExact, true);
});

test("flags a missing page between observed pages", () => {
  const [summary] = compareReplayTotalCertainty([
    entry(
      "q",
      "gapped",
      1,
      success([], { total: { count: 0, exact: true }, more: true }),
    ),
    entry("q", "gapped", 3, success([])),
  ]);
  assert.deepEqual(summary.runs[0].blockers, ["page-gap:2"]);
});
