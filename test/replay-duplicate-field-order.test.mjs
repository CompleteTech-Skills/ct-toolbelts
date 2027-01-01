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

test("passes a clean replay with repeated metadata values and two identically named listings", async () => {
  const expected = {
    ok: true,
    results: [
      listing("shared-name", {
        listingUrl: "https://items.example.test/shared-1",
        scores: [
          { label: "rank", value: 0 },
          { label: "rank", value: "0" },
          { label: "quality", value: 8, max: 10 },
        ],
        categories: ["testing", "testing", "quality"],
        tags: ["alpha", "beta", "alpha"],
      }),
      listing("shared-name", {
        listingUrl: "https://items.example.test/shared-2",
        scores: [{ label: "rank", value: 1, max: 5 }],
        categories: [],
      }),
    ],
  };

  const actual = okResult([
    listing("shared-name", {
      listingUrl: "https://items.example.test/shared-1",
      scores: [
        { label: "rank", value: 0 },
        { label: "rank", value: "0" },
        { label: "quality", value: 8, max: 10 },
      ],
      categories: ["testing", "testing", "quality"],
      tags: ["alpha", "beta", "alpha"],
    }),
    listing("shared-name", {
      listingUrl: "https://items.example.test/shared-2",
      scores: [{ label: "rank", value: 1, max: 5 }],
      categories: [],
    }),
  ]);

  const report = compareReplayDuplicateFieldOrder(expected, actual);
  assert.deepEqual(report, { ok: true, listingsChecked: 2 });
  assert.deepEqual(assertReplayDuplicateFieldOrder(expected, actual), report);
  assert.match(formatReplayDuplicateFieldOrderReport(report), /matched/);
});

test("distinguishes numeric zero from text zero in scores", async () => {
  const expected = {
    ok: true,
    results: [
      listing("zero-check", {
        scores: [{ label: "rank", value: 0 }],
      }),
    ],
  };
  const actual = okResult([
    listing("zero-check", {
      scores: [{ label: "rank", value: "0" }],
    }),
  ]);

  const report = compareReplayDuplicateFieldOrder(expected, actual);
  assert.equal(report.ok, false);
  assert.equal(report.difference.kind, "missing");
  assert.equal(report.difference.listingIndex, 0);
  assert.equal(report.difference.field, "scores");
  assert.equal(report.difference.position, 0);
  assert.deepEqual(report.difference.expected, { label: "rank", value: 0 });
  assert.deepEqual(report.difference.actual, { label: "rank", value: "0" });
});

test("compares score label, typed value, and optional max together", async () => {
  const base = {
    ok: true,
    results: [
      listing("score-tuple", {
        scores: [{ label: "fit", value: 5, max: 10 }],
      }),
    ],
  };

  const differentMax = compareReplayDuplicateFieldOrder(
    base,
    okResult([
      listing("score-tuple", {
        scores: [{ label: "fit", value: 5 }],
      }),
    ]),
  );
  assert.equal(differentMax.ok, false);
  assert.equal(differentMax.difference.field, "scores");
  assert.equal(differentMax.difference.position, 0);

  const differentLabel = compareReplayDuplicateFieldOrder(
    base,
    okResult([
      listing("score-tuple", {
        scores: [{ label: "other", value: 5, max: 10 }],
      }),
    ]),
  );
  assert.equal(differentLabel.ok, false);
  assert.equal(differentLabel.difference.field, "scores");
  assert.equal(differentLabel.difference.position, 0);
});

test("locates the first missing, extra, or reordered duplicate score, category, or tag", async () => {
  const missingTag = compareReplayDuplicateFieldOrder(
    {
      ok: true,
      results: [listing("tags-missing", { tags: ["a", "a", "b"] })],
    },
    okResult([listing("tags-missing", { tags: ["a", "b"] })]),
  );
  assert.equal(missingTag.ok, false);
  assert.equal(missingTag.difference.kind, "missing");
  assert.equal(missingTag.difference.field, "tags");
  assert.equal(missingTag.difference.position, 1);

  const extraCategory = compareReplayDuplicateFieldOrder(
    {
      ok: true,
      results: [listing("cat-extra", { categories: ["ops", "qa"] })],
    },
    okResult([listing("cat-extra", { categories: ["ops", "ops", "qa"] })]),
  );
  assert.equal(extraCategory.ok, false);
  assert.equal(extraCategory.difference.kind, "extra");
  assert.equal(extraCategory.difference.field, "categories");
  assert.equal(extraCategory.difference.position, 1);

  const reorderedScore = compareReplayDuplicateFieldOrder(
    {
      ok: true,
      results: [
        listing("score-order", {
          scores: [
            { label: "a", value: 1 },
            { label: "b", value: 2 },
            { label: "a", value: 1 },
          ],
        }),
      ],
    },
    okResult([
      listing("score-order", {
        scores: [
          { label: "a", value: 1 },
          { label: "a", value: 1 },
          { label: "b", value: 2 },
        ],
      }),
    ]),
  );
  assert.equal(reorderedScore.ok, false);
  assert.equal(reorderedScore.difference.kind, "reordered");
  assert.equal(reorderedScore.difference.field, "scores");
  assert.equal(reorderedScore.difference.position, 1);
  assert.equal(reorderedScore.difference.expectedPosition, 1);
  assert.equal(reorderedScore.difference.actualPosition, 2);
});

test("distinguishes an absent optional array from an empty array", async () => {
  const absentExpected = {
    ok: true,
    results: [listing("optional-tags")],
  };
  const emptyActual = okResult([listing("optional-tags", { tags: [] })]);

  const report = compareReplayDuplicateFieldOrder(absentExpected, emptyActual);
  assert.equal(report.ok, false);
  assert.equal(report.difference.kind, "absent-vs-empty");
  assert.equal(report.difference.field, "tags");
  assert.equal(report.difference.position, 0);
  assert.equal(report.difference.expected, undefined);
  assert.deepEqual(report.difference.actual, []);

  const reverse = compareReplayDuplicateFieldOrder(
    { ok: true, results: [listing("optional-categories", { categories: [] })] },
    okResult([listing("optional-categories")]),
  );
  assert.equal(reverse.ok, false);
  assert.equal(reverse.difference.kind, "absent-vs-empty");
  assert.equal(reverse.difference.field, "categories");
});

test("preserves the difference between duplicate listings and duplicate fields on one listing", async () => {
  const twoSameName = {
    ok: true,
    results: [
      listing("dup", {
        listingUrl: "https://items.example.test/dup-1",
        tags: ["one"],
      }),
      listing("dup", {
        listingUrl: "https://items.example.test/dup-2",
        tags: ["two"],
      }),
    ],
  };

  const missingDuplicateListing = compareReplayDuplicateFieldOrder(
    twoSameName,
    okResult([
      listing("dup", {
        listingUrl: "https://items.example.test/dup-1",
        tags: ["one"],
      }),
    ]),
  );
  assert.equal(missingDuplicateListing.ok, false);
  assert.equal(
    missingDuplicateListing.difference.kind,
    "duplicate-listing-missing",
  );
  assert.equal(missingDuplicateListing.difference.listingIndex, 1);
  assert.equal(missingDuplicateListing.difference.field, "results");

  const extraDuplicateListing = compareReplayDuplicateFieldOrder(
    {
      ok: true,
      results: [twoSameName.results[0]],
    },
    okResult(twoSameName.results),
  );
  assert.equal(extraDuplicateListing.ok, false);
  assert.equal(
    extraDuplicateListing.difference.kind,
    "duplicate-listing-extra",
  );
  assert.equal(extraDuplicateListing.difference.listingIndex, 1);
  assert.equal(extraDuplicateListing.difference.field, "results");

  const wrongSecondListingMetadata = compareReplayDuplicateFieldOrder(
    twoSameName,
    okResult([
      listing("dup", {
        listingUrl: "https://items.example.test/dup-1",
        tags: ["one"],
      }),
      listing("dup", {
        listingUrl: "https://items.example.test/dup-2",
        tags: ["one", "two"],
      }),
    ]),
  );
  assert.equal(wrongSecondListingMetadata.ok, false);
  assert.equal(wrongSecondListingMetadata.difference.listingIndex, 1);
  assert.equal(wrongSecondListingMetadata.difference.field, "tags");
  assert.equal(wrongSecondListingMetadata.difference.kind, "extra");
  assert.equal(wrongSecondListingMetadata.difference.position, 0);
});

test("checks listing identity when metadata is identical", () => {
  const expected = {
    ok: true,
    results: [
      listing("dup", {
        listingUrl: "https://items.example.test/dup-1",
        tags: ["x"],
      }),
      listing("dup", {
        listingUrl: "https://items.example.test/dup-2",
        tags: ["x"],
      }),
    ],
  };
  const actual = okResult([
    expected.results[0],
    listing("other", {
      listingUrl: "https://items.example.test/other-3",
      tags: ["x"],
    }),
  ]);

  const report = compareReplayDuplicateFieldOrder(expected, actual);
  assert.equal(report.ok, false);
  assert.equal(report.difference.kind, "duplicate-listing-missing");
  assert.equal(
    report.difference.listingUrl,
    "https://items.example.test/dup-2",
  );
  assert.equal(report.difference.field, "results");
});

test("aligns after a middle duplicate listing is removed", () => {
  const expected = {
    ok: true,
    results: [
      listing("dup", {
        listingUrl: "https://items.example.test/dup-1",
        tags: ["a"],
      }),
      listing("dup", {
        listingUrl: "https://items.example.test/dup-2",
        tags: ["b"],
      }),
      listing("other", {
        listingUrl: "https://items.example.test/other-3",
        tags: ["c"],
      }),
    ],
  };
  const actual = okResult([expected.results[0], expected.results[2]]);

  const report = compareReplayDuplicateFieldOrder(expected, actual);
  assert.equal(report.ok, false);
  assert.equal(report.difference.kind, "duplicate-listing-missing");
  assert.equal(
    report.difference.listingUrl,
    "https://items.example.test/dup-2",
  );
  assert.equal(report.difference.field, "results");
});

test("handles expected and unexpected failure results", async () => {
  const failureMatch = compareReplayDuplicateFieldOrder(
    { ok: false, kind: "offline" },
    { ok: false, kind: "offline", message: "offline" },
  );
  assert.deepEqual(failureMatch, { ok: true, listingsChecked: 0 });

  const failureMismatch = compareReplayDuplicateFieldOrder(
    { ok: false, kind: "offline" },
    { ok: false, kind: "bad-response", message: "bad" },
  );
  assert.equal(failureMismatch.ok, false);
  assert.equal(failureMismatch.difference.kind, "failure-mismatch");
  assert.equal(failureMismatch.difference.expected, "offline");
  assert.equal(failureMismatch.difference.actual, "bad-response");

  const unexpectedFailure = compareReplayDuplicateFieldOrder(
    { ok: true, results: [listing("a")] },
    { ok: false, kind: "limit-reached", message: "rate limited" },
  );
  assert.equal(unexpectedFailure.ok, false);
  assert.equal(unexpectedFailure.difference.kind, "unexpected-failure");

  const unexpectedSuccess = compareReplayDuplicateFieldOrder(
    { ok: false, kind: "sign-in-needed" },
    okResult([]),
  );
  assert.equal(unexpectedSuccess.ok, false);
  assert.equal(unexpectedSuccess.difference.kind, "unexpected-success");

  assert.throws(() =>
    assertReplayDuplicateFieldOrder(
      { ok: false, kind: "offline" },
      okResult([]),
    ),
  );
});
