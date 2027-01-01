import assert from "node:assert/strict";
import test from "node:test";
import {
  assertReplayDuplicateFieldOrder,
  compareReplayDuplicateFieldOrder,
  formatReplayDuplicateFieldOrderReport,
} from "../packages/connectors/src/replay-duplicate-field-order.ts";

function listing(name, overrides = {}) {
  return {
    source: "synthetic-catalog",
    name,
    listingUrl: `https://items.example.test/${encodeURIComponent(name)}`,
    scores: [],
    ...overrides,
  };
}

function okResult(results) {
  return { ok: true, results, more: false, dropped: 0 };
}

function asExpected(results) {
  return { ok: true, results };
}

function asActual(expected) {
  return okResult(expected.results);
}

test("classifies first score divergence as reordered when counts match despite a trailing insertion or deletion", async () => {
  const rank1 = { label: "rank", value: 1 };
  const rank2 = { label: "rank", value: 2 };
  const rank3 = { label: "rank", value: 3 };

  const expected = asExpected([
    listing("alpha", {
      scores: [rank1, rank2, rank1],
      categories: [],
      tags: ["core", "core", "beta"],
    }),
    listing("beta", {
      scores: [{ label: "rank", value: 9 }],
      categories: [],
      tags: ["other"],
    }),
  ]);
  const actual = okResult([
    listing("alpha", {
      scores: [rank2, rank1, rank1, rank3],
      categories: [],
      tags: ["core", "gamma"],
    }),
    listing("beta", {
      scores: [{ label: "rank", value: 99 }],
      categories: ["extra-cat"],
      tags: ["different"],
    }),
  ]);

  const forward = compareReplayDuplicateFieldOrder(expected, actual);
  assert.equal(forward.ok, false);
  assert.equal(forward.listingsChecked, 1);
  assert.equal(forward.difference.kind, "reordered");
  assert.equal(forward.difference.listingIndex, 0);
  assert.equal(forward.difference.listingName, "alpha");
  assert.equal(forward.difference.field, "scores");
  assert.equal(forward.difference.position, 0);
  assert.equal(forward.difference.expectedPosition, 0);
  assert.equal(forward.difference.actualPosition, 1);
  assert.deepEqual(forward.difference.expected, rank1);
  assert.deepEqual(forward.difference.actual, rank2);
  assert.equal(
    formatReplayDuplicateFieldOrderReport(forward),
    'Replay duplicate field order failed: Listing #0 ("alpha") has a reordered scores entry at position 0.',
  );
  assert.throws(
    () => assertReplayDuplicateFieldOrder(expected, actual),
    (error) =>
      error instanceof Error &&
      error.message === formatReplayDuplicateFieldOrderReport(forward),
  );

  const reversed = compareReplayDuplicateFieldOrder(
    asExpected(actual.results),
    asActual(expected),
  );
  assert.equal(reversed.ok, false);
  assert.equal(reversed.listingsChecked, 1);
  assert.equal(reversed.difference.kind, "reordered");
  assert.equal(reversed.difference.listingIndex, 0);
  assert.equal(reversed.difference.listingName, "alpha");
  assert.equal(reversed.difference.field, "scores");
  assert.equal(reversed.difference.position, 0);
  assert.equal(reversed.difference.expectedPosition, 0);
  assert.equal(reversed.difference.actualPosition, 1);
  assert.deepEqual(reversed.difference.expected, rank2);
  assert.deepEqual(reversed.difference.actual, rank1);
  assert.equal(
    formatReplayDuplicateFieldOrderReport(reversed),
    'Replay duplicate field order failed: Listing #0 ("alpha") has a reordered scores entry at position 0.',
  );
});

test("classifies first score divergence as missing when expected has more copies even though it appears later", async () => {
  const rank1 = { label: "rank", value: 1 };
  const rank2 = { label: "rank", value: 2 };
  const rank3 = { label: "rank", value: 3 };

  const expected = asExpected([
    listing("missing-dup", {
      scores: [rank1, rank2, rank1],
      categories: [],
      tags: ["one", "two", "one"],
    }),
    listing("second-row", {
      scores: [{ label: "rank", value: 5 }],
      categories: [],
      tags: ["ok"],
    }),
  ]);
  const actual = okResult([
    listing("missing-dup", {
      scores: [rank2, rank1, rank3],
      categories: [],
      tags: ["one", "two", "one", "extra"],
    }),
  ]);

  const forward = compareReplayDuplicateFieldOrder(expected, actual);
  assert.equal(forward.ok, false);
  assert.equal(forward.listingsChecked, 1);
  assert.equal(forward.difference.kind, "missing");
  assert.equal(forward.difference.listingIndex, 0);
  assert.equal(forward.difference.listingName, "missing-dup");
  assert.equal(forward.difference.field, "scores");
  assert.equal(forward.difference.position, 0);
  assert.equal(forward.difference.actualPosition, undefined);
  assert.deepEqual(forward.difference.expected, rank1);
  assert.deepEqual(forward.difference.actual, rank2);
  assert.equal(
    formatReplayDuplicateFieldOrderReport(forward),
    'Replay duplicate field order failed: Listing #0 ("missing-dup") is missing scores entry at position 0.',
  );

  const reversed = compareReplayDuplicateFieldOrder(
    asExpected(actual.results),
    asActual(expected),
  );
  assert.equal(reversed.ok, false);
  assert.equal(reversed.listingsChecked, 1);
  assert.equal(reversed.difference.kind, "extra");
  assert.equal(reversed.difference.listingIndex, 0);
  assert.equal(reversed.difference.listingName, "missing-dup");
  assert.equal(reversed.difference.field, "scores");
  assert.equal(reversed.difference.position, 0);
  assert.equal(reversed.difference.actualPosition, undefined);
  assert.deepEqual(reversed.difference.expected, rank2);
  assert.deepEqual(reversed.difference.actual, rank1);
  assert.equal(
    formatReplayDuplicateFieldOrderReport(reversed),
    'Replay duplicate field order failed: Listing #0 ("missing-dup") has an extra scores entry at position 0.',
  );
});

test("classifies first score divergence as extra when actual has more copies of the observed value despite a later deletion", async () => {
  const rank1 = { label: "rank", value: 1 };
  const rank2 = { label: "rank", value: 2 };
  const rank3 = { label: "rank", value: 3 };

  const expected = asExpected([
    listing("extra-dup", {
      scores: [rank1, rank2, rank3],
      categories: [],
      tags: ["x", "y", "x"],
    }),
    listing("later-listing", {
      scores: [{ label: "rank", value: 1 }],
      categories: [],
      tags: ["a"],
    }),
  ]);
  const actual = okResult([
    listing("extra-dup", {
      scores: [rank2, rank1, rank2],
      categories: [],
      tags: ["x", "x"],
    }),
    listing("later-listing", {
      scores: [{ label: "rank", value: 2 }],
      categories: [],
      tags: ["b"],
    }),
  ]);

  const forward = compareReplayDuplicateFieldOrder(expected, actual);
  assert.equal(forward.ok, false);
  assert.equal(forward.listingsChecked, 1);
  assert.equal(forward.difference.kind, "extra");
  assert.equal(forward.difference.listingIndex, 0);
  assert.equal(forward.difference.listingName, "extra-dup");
  assert.equal(forward.difference.field, "scores");
  assert.equal(forward.difference.position, 0);
  assert.deepEqual(forward.difference.expected, rank1);
  assert.deepEqual(forward.difference.actual, rank2);
  assert.equal(
    formatReplayDuplicateFieldOrderReport(forward),
    'Replay duplicate field order failed: Listing #0 ("extra-dup") has an extra scores entry at position 0.',
  );

  const reversed = compareReplayDuplicateFieldOrder(
    asExpected(actual.results),
    asActual(expected),
  );
  assert.equal(reversed.ok, false);
  assert.equal(reversed.listingsChecked, 1);
  assert.equal(reversed.difference.kind, "missing");
  assert.equal(reversed.difference.listingIndex, 0);
  assert.equal(reversed.difference.listingName, "extra-dup");
  assert.equal(reversed.difference.field, "scores");
  assert.equal(reversed.difference.position, 0);
  assert.deepEqual(reversed.difference.expected, rank2);
  assert.deepEqual(reversed.difference.actual, rank1);
  assert.equal(
    formatReplayDuplicateFieldOrderReport(reversed),
    'Replay duplicate field order failed: Listing #0 ("extra-dup") is missing scores entry at position 0.',
  );
});

test("keeps repeated-tag divergence on the first listing when scores and empty categories match", async () => {
  const sharedScores = [
    { label: "rank", value: 1 },
    { label: "rank", value: 2 },
  ];

  const expected = asExpected([
    listing("tags-first", {
      scores: sharedScores,
      categories: [],
      tags: ["alpha", "beta", "alpha"],
    }),
    listing("tags-second", {
      scores: [{ label: "rank", value: 1 }],
      categories: [],
      tags: ["z"],
    }),
  ]);
  const actual = okResult([
    listing("tags-first", {
      scores: sharedScores,
      categories: [],
      tags: ["alpha", "alpha", "beta", "gamma"],
    }),
    listing("tags-second", {
      scores: [{ label: "rank", value: 9 }],
      categories: [],
      tags: ["different"],
    }),
  ]);

  const forward = compareReplayDuplicateFieldOrder(expected, actual);
  assert.equal(forward.ok, false);
  assert.equal(forward.listingsChecked, 1);
  assert.equal(forward.difference.kind, "reordered");
  assert.equal(forward.difference.listingIndex, 0);
  assert.equal(forward.difference.listingName, "tags-first");
  assert.equal(forward.difference.field, "tags");
  assert.equal(forward.difference.position, 1);
  assert.equal(forward.difference.expectedPosition, 1);
  assert.equal(forward.difference.actualPosition, 2);
  assert.equal(forward.difference.expected, "beta");
  assert.equal(forward.difference.actual, "alpha");
  assert.equal(
    formatReplayDuplicateFieldOrderReport(forward),
    'Replay duplicate field order failed: Listing #0 ("tags-first") has a reordered tags entry at position 1.',
  );

  const reversed = compareReplayDuplicateFieldOrder(
    asExpected(actual.results),
    asActual(expected),
  );
  assert.equal(reversed.ok, false);
  assert.equal(reversed.listingsChecked, 1);
  assert.equal(reversed.difference.kind, "reordered");
  assert.equal(reversed.difference.listingIndex, 0);
  assert.equal(reversed.difference.listingName, "tags-first");
  assert.equal(reversed.difference.field, "tags");
  assert.equal(reversed.difference.position, 1);
  assert.equal(reversed.difference.expectedPosition, 1);
  assert.equal(reversed.difference.actualPosition, 2);
  assert.equal(reversed.difference.expected, "alpha");
  assert.equal(reversed.difference.actual, "beta");
});

test("reports absent versus empty categories and tags as controls in both directions", async () => {
  const absentCategoriesExpected = asExpected([
    listing("cat-control", {
      scores: [{ label: "rank", value: 1 }],
      tags: ["dup", "dup"],
    }),
    listing("later", {
      scores: [{ label: "rank", value: 2 }],
    }),
  ]);
  const emptyCategoriesActual = okResult([
    listing("cat-control", {
      scores: [{ label: "rank", value: 1 }],
      categories: [],
      tags: ["dup"],
    }),
    listing("later", {
      scores: [{ label: "rank", value: 9 }],
    }),
  ]);

  const forward = compareReplayDuplicateFieldOrder(
    absentCategoriesExpected,
    emptyCategoriesActual,
  );
  assert.equal(forward.ok, false);
  assert.equal(forward.listingsChecked, 1);
  assert.equal(forward.difference.kind, "absent-vs-empty");
  assert.equal(forward.difference.listingIndex, 0);
  assert.equal(forward.difference.field, "categories");
  assert.equal(forward.difference.position, 0);
  assert.equal(forward.difference.expected, undefined);
  assert.deepEqual(forward.difference.actual, []);
  assert.equal(
    formatReplayDuplicateFieldOrderReport(forward),
    'Replay duplicate field order failed: Listing #0 ("cat-control") differs on categories: absent vs empty array.',
  );

  const reversed = compareReplayDuplicateFieldOrder(
    asExpected(emptyCategoriesActual.results),
    asActual(absentCategoriesExpected),
  );
  assert.equal(reversed.ok, false);
  assert.equal(reversed.listingsChecked, 1);
  assert.equal(reversed.difference.kind, "absent-vs-empty");
  assert.equal(reversed.difference.listingIndex, 0);
  assert.equal(reversed.difference.field, "categories");
  assert.equal(reversed.difference.position, 0);
  assert.deepEqual(reversed.difference.expected, []);
  assert.equal(reversed.difference.actual, undefined);
  assert.equal(
    formatReplayDuplicateFieldOrderReport(reversed),
    'Replay duplicate field order failed: Listing #0 ("cat-control") differs on categories: absent vs empty array.',
  );

  const absentTagsReport = compareReplayDuplicateFieldOrder(
    asExpected([listing("tag-control", { categories: [] })]),
    okResult([listing("tag-control", { categories: [], tags: [] })]),
  );
  assert.equal(absentTagsReport.ok, false);
  assert.equal(absentTagsReport.difference.kind, "absent-vs-empty");
  assert.equal(absentTagsReport.difference.field, "tags");
  assert.equal(absentTagsReport.difference.position, 0);
  assert.equal(
    formatReplayDuplicateFieldOrderReport(absentTagsReport),
    'Replay duplicate field order failed: Listing #0 ("tag-control") differs on tags: absent vs empty array.',
  );
});

test("reports failed connector result controls consistently", async () => {
  const unexpectedFailure = compareReplayDuplicateFieldOrder(
    asExpected([
      listing("ok-expected", {
        scores: [{ label: "rank", value: 1 }],
        categories: [],
        tags: ["a", "a"],
      }),
    ]),
    { ok: false, kind: "offline", message: "offline" },
  );
  assert.equal(unexpectedFailure.ok, false);
  assert.equal(unexpectedFailure.listingsChecked, 0);
  assert.equal(unexpectedFailure.difference.kind, "unexpected-failure");
  assert.equal(unexpectedFailure.difference.field, "ok");
  assert.equal(unexpectedFailure.difference.expected, true);
  assert.equal(unexpectedFailure.difference.actual, "offline");
  assert.equal(
    formatReplayDuplicateFieldOrderReport(unexpectedFailure),
    'Replay duplicate field order failed: Expected ok: true, but replay failed with kind "offline".',
  );
  assert.throws(
    () =>
      assertReplayDuplicateFieldOrder(asExpected([listing("ok-expected")]), {
        ok: false,
        kind: "offline",
        message: "offline",
      }),
    (error) =>
      error instanceof Error &&
      error.message ===
        formatReplayDuplicateFieldOrderReport(unexpectedFailure),
  );

  const unexpectedSuccess = compareReplayDuplicateFieldOrder(
    { ok: false, kind: "limit-reached" },
    okResult([]),
  );
  assert.equal(unexpectedSuccess.ok, false);
  assert.equal(unexpectedSuccess.difference.kind, "unexpected-success");
  assert.equal(
    formatReplayDuplicateFieldOrderReport(unexpectedSuccess),
    "Replay duplicate field order failed: Expected a failure result, but replay returned ok: true.",
  );

  const failureMismatch = compareReplayDuplicateFieldOrder(
    { ok: false, kind: "offline" },
    { ok: false, kind: "bad-response", message: "bad" },
  );
  assert.equal(failureMismatch.ok, false);
  assert.equal(failureMismatch.difference.kind, "failure-mismatch");
  assert.equal(
    formatReplayDuplicateFieldOrderReport(failureMismatch),
    'Replay duplicate field order failed: Expected failure kind "offline", got "bad-response".',
  );

  const matchingFailure = compareReplayDuplicateFieldOrder(
    { ok: false, kind: "sign-in-needed" },
    { ok: false, kind: "sign-in-needed", message: "auth required" },
  );
  assert.deepEqual(matchingFailure, { ok: true, listingsChecked: 0 });
  assert.equal(
    formatReplayDuplicateFieldOrderReport(matchingFailure),
    "Replay duplicate field order matched (0 listing(s) checked).",
  );
});
