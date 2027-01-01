import assert from "node:assert/strict";
import test from "node:test";
import { buildReplayRankingComparisonCoverage } from "../packages/core/src/replay-ranking-comparison-coverage.ts";
import { compareReplayRankingDifferences } from "../packages/core/src/replay-ranking-differences.ts";

const listing = (name, source = "catalog", options = {}) => ({
  source,
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
  scores: [],
  ...options,
});

const success = (results, options = {}) => ({
  ok: true,
  results,
  more: false,
  dropped: 0,
  ...options,
});

const failure = (kind = "offline", message = "synthetic failure") => ({
  ok: false,
  kind,
  message,
});

function assertCoverageInvariants(report) {
  const { summary, pages } = report;
  assert.equal(pages.length, summary.totalPages);
  assert.equal(
    summary.comparablePages +
      summary.firstFailedPages +
      summary.secondFailedPages +
      summary.bothFailedPages,
    summary.sharedPages,
  );
  assert.equal(
    summary.firstFailedPages +
      summary.secondFailedPages +
      summary.bothFailedPages,
    summary.skippedPages,
  );
  assert.equal(
    summary.sharedPages +
      summary.missingFirstPages +
      summary.missingSecondPages,
    summary.totalPages,
  );
  assert.equal(
    summary.equalComparablePages + summary.differentComparablePages,
    summary.comparablePages,
  );
  assert.equal(report.differences.length, summary.differentComparablePages);
  pages.forEach((entry, index) => {
    assert.equal(entry.page, index + 1);
  });
}

test("reports repeated listing URLs with differing multiplicities and omits descriptions", () => {
  const first = [
    success([
      listing("Alpha", "catalog", { description: "secret-alpha-one" }),
      listing("Alpha", "catalog", { description: "secret-alpha-two" }),
      listing("Beta", "catalog", { description: "secret-beta-one" }),
    ]),
    success([
      listing("Alpha", "catalog", { description: "secret-alpha-three" }),
      listing("Alpha", "catalog", { description: "secret-alpha-four" }),
      listing("Beta", "catalog", { description: "secret-beta-two" }),
    ]),
  ];
  const second = [
    success([
      listing("Alpha", "catalog", { description: "other-alpha-one" }),
      listing("Beta", "catalog", { description: "other-beta-one" }),
      listing("Alpha", "catalog", { description: "other-alpha-two" }),
    ]),
    success([
      listing("Alpha", "catalog", { description: "other-alpha-three" }),
      listing("Beta", "catalog", { description: "other-beta-two" }),
      listing("Beta", "catalog", { description: "other-beta-three" }),
    ]),
  ];

  const report = buildReplayRankingComparisonCoverage(first, second);
  assertCoverageInvariants(report);

  assert.deepEqual(report.summary, {
    totalPages: 2,
    firstPages: 2,
    secondPages: 2,
    sharedPages: 2,
    comparablePages: 2,
    equalComparablePages: 0,
    differentComparablePages: 2,
    emptyComparablePages: 0,
    skippedPages: 0,
    firstFailedPages: 0,
    secondFailedPages: 0,
    bothFailedPages: 0,
    missingFirstPages: 0,
    missingSecondPages: 0,
  });

  assert.deepEqual(report.differences, [
    {
      kind: "reorder",
      page: 1,
      position: 2,
      first: {
        source: "catalog",
        name: "Alpha",
        listingUrl: "https://items.example.test/alpha",
      },
      second: {
        source: "catalog",
        name: "Beta",
        listingUrl: "https://items.example.test/beta",
      },
      firstPosition: 3,
      secondPosition: 3,
    },
    {
      kind: "membership",
      page: 2,
      position: 2,
      first: {
        source: "catalog",
        name: "Alpha",
        listingUrl: "https://items.example.test/alpha",
      },
      second: {
        source: "catalog",
        name: "Beta",
        listingUrl: "https://items.example.test/beta",
      },
      firstPosition: 3,
      secondPosition: null,
    },
  ]);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("description"), false);
  assert.equal(serialized.includes("secret-"), false);
  assert.equal(serialized.includes("other-"), false);
});

test("continues past an early reorder across outages and retains global page numbers", () => {
  const first = [
    success([
      listing("First", "catalog", { description: "desc-first" }),
      listing("Second", "catalog", { description: "desc-second" }),
    ]),
    failure("offline", "private outage detail 1"),
    success([listing("OnlyFirst")]),
    failure("limit-reached", "private outage detail 2"),
    success([listing("Keep")]),
    success([listing("Alpha"), listing("Beta")]),
  ];
  const second = [
    success([
      listing("Second", "catalog", { description: "desc-second-alt" }),
      listing("First", "catalog", { description: "desc-first-alt" }),
    ]),
    success([listing("OnlySecond")]),
    failure("sign-in-needed", "private auth detail"),
    failure("bad-response", "private parse detail"),
    success([listing("Keep")]),
    success([listing("Beta"), listing("Alpha")]),
  ];

  // Existing comparator still stops at the first difference.
  const firstDiff = compareReplayRankingDifferences(first, second);
  assert.equal(firstDiff.equal, false);
  assert.equal(firstDiff.comparablePages, 1);
  assert.equal(firstDiff.skippedPages, 0);
  assert.equal(firstDiff.difference.page, 1);

  const report = buildReplayRankingComparisonCoverage(first, second);
  assertCoverageInvariants(report);

  assert.deepEqual(report.summary, {
    totalPages: 6,
    firstPages: 6,
    secondPages: 6,
    sharedPages: 6,
    comparablePages: 3,
    equalComparablePages: 1,
    differentComparablePages: 2,
    emptyComparablePages: 0,
    skippedPages: 3,
    firstFailedPages: 1,
    secondFailedPages: 1,
    bothFailedPages: 1,
    missingFirstPages: 0,
    missingSecondPages: 0,
  });

  assert.deepEqual(
    report.pages.map((entry) => ({
      page: entry.page,
      status: entry.status,
      equal: entry.equal,
      differencePage: entry.difference?.page ?? null,
    })),
    [
      { page: 1, status: "comparable", equal: false, differencePage: 1 },
      { page: 2, status: "first-failed", equal: null, differencePage: null },
      { page: 3, status: "second-failed", equal: null, differencePage: null },
      { page: 4, status: "both-failed", equal: null, differencePage: null },
      { page: 5, status: "comparable", equal: true, differencePage: null },
      { page: 6, status: "comparable", equal: false, differencePage: 6 },
    ],
  );

  assert.equal(report.pages[1].first.ok, false);
  assert.equal(report.pages[1].first.kind, "offline");
  assert.deepEqual(report.pages[1].second, {
    ok: true,
    resultCount: 1,
    empty: false,
  });

  assert.deepEqual(report.pages[2].first, {
    ok: true,
    resultCount: 1,
    empty: false,
  });
  assert.deepEqual(report.pages[2].second, {
    ok: false,
    kind: "sign-in-needed",
  });

  assert.deepEqual(report.pages[3].first, {
    ok: false,
    kind: "limit-reached",
  });
  assert.deepEqual(report.pages[3].second, {
    ok: false,
    kind: "bad-response",
  });

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("description"), false);
  assert.equal(serialized.includes("private outage"), false);
  assert.equal(serialized.includes("private auth"), false);
  assert.equal(serialized.includes("private parse"), false);
});

test("distinguishes trailing empty successes as comparable or missing counterparts", () => {
  const pairedEmpty = buildReplayRankingComparisonCoverage(
    [success([listing("One")]), success([])],
    [success([listing("One")]), success([])],
  );
  assertCoverageInvariants(pairedEmpty);
  assert.deepEqual(pairedEmpty.summary, {
    totalPages: 2,
    firstPages: 2,
    secondPages: 2,
    sharedPages: 2,
    comparablePages: 2,
    equalComparablePages: 2,
    differentComparablePages: 0,
    emptyComparablePages: 1,
    skippedPages: 0,
    firstFailedPages: 0,
    secondFailedPages: 0,
    bothFailedPages: 0,
    missingFirstPages: 0,
    missingSecondPages: 0,
  });
  assert.deepEqual(pairedEmpty.pages[1], {
    page: 2,
    status: "comparable",
    first: { ok: true, resultCount: 0, empty: true },
    second: { ok: true, resultCount: 0, empty: true },
    equal: true,
    difference: null,
  });

  const trailingMissingSecond = buildReplayRankingComparisonCoverage(
    [success([listing("One")]), success([])],
    [success([listing("One")])],
  );
  assertCoverageInvariants(trailingMissingSecond);
  assert.equal(trailingMissingSecond.summary.missingSecondPages, 1);
  assert.equal(trailingMissingSecond.summary.emptyComparablePages, 0);
  assert.deepEqual(trailingMissingSecond.pages[1], {
    page: 2,
    status: "missing-second",
    first: { ok: true, resultCount: 0, empty: true },
    second: null,
    equal: null,
    difference: null,
  });

  const trailingMissingFirst = buildReplayRankingComparisonCoverage(
    [success([listing("One")])],
    [success([listing("One")]), success([])],
  );
  assertCoverageInvariants(trailingMissingFirst);
  assert.equal(trailingMissingFirst.summary.missingFirstPages, 1);
  assert.deepEqual(trailingMissingFirst.pages[1], {
    page: 2,
    status: "missing-first",
    first: null,
    second: { ok: true, resultCount: 0, empty: true },
    equal: null,
    difference: null,
  });
});

test("accounts for wholly incomparable traces with zero comparable pages", () => {
  const first = [
    failure("offline"),
    success([listing("A")]),
    failure("limit-reached"),
    success([listing("ExtraFirst")]),
  ];
  const second = [
    success([listing("B")]),
    failure("bad-response"),
    failure("sign-in-needed"),
  ];

  const report = buildReplayRankingComparisonCoverage(first, second);
  assertCoverageInvariants(report);

  assert.deepEqual(report.summary, {
    totalPages: 4,
    firstPages: 4,
    secondPages: 3,
    sharedPages: 3,
    comparablePages: 0,
    equalComparablePages: 0,
    differentComparablePages: 0,
    emptyComparablePages: 0,
    skippedPages: 3,
    firstFailedPages: 1,
    secondFailedPages: 1,
    bothFailedPages: 1,
    missingFirstPages: 0,
    missingSecondPages: 1,
  });

  assert.deepEqual(
    report.pages.map((entry) => entry.status),
    ["first-failed", "second-failed", "both-failed", "missing-second"],
  );
  assert.deepEqual(report.differences, []);
});

test("handles empty traces and empty-versus-non-empty comparable pairs", () => {
  const emptyReport = buildReplayRankingComparisonCoverage([], []);
  assertCoverageInvariants(emptyReport);
  assert.deepEqual(emptyReport.summary, {
    totalPages: 0,
    firstPages: 0,
    secondPages: 0,
    sharedPages: 0,
    comparablePages: 0,
    equalComparablePages: 0,
    differentComparablePages: 0,
    emptyComparablePages: 0,
    skippedPages: 0,
    firstFailedPages: 0,
    secondFailedPages: 0,
    bothFailedPages: 0,
    missingFirstPages: 0,
    missingSecondPages: 0,
  });

  const asymmetric = buildReplayRankingComparisonCoverage(
    [success([])],
    [success([listing("Gamma")])],
  );
  assertCoverageInvariants(asymmetric);
  assert.equal(asymmetric.summary.comparablePages, 1);
  assert.equal(asymmetric.summary.emptyComparablePages, 0);
  assert.equal(asymmetric.summary.differentComparablePages, 1);
  assert.deepEqual(asymmetric.pages[0], {
    page: 1,
    status: "comparable",
    first: { ok: true, resultCount: 0, empty: true },
    second: { ok: true, resultCount: 1, empty: false },
    equal: false,
    difference: {
      kind: "membership",
      page: 1,
      position: 1,
      first: null,
      second: {
        source: "catalog",
        name: "Gamma",
        listingUrl: "https://items.example.test/gamma",
      },
      firstPosition: null,
      secondPosition: null,
    },
  });
});

test("distinguishes identical names from different sources sharing a listing URL", () => {
  const sharedUrl = "https://shared.example.test/item";
  const fromAlpha = listing("SameName", "alpha", {
    listingUrl: sharedUrl,
    description: "alpha desc",
  });
  const fromBeta = listing("SameName", "beta", {
    listingUrl: sharedUrl,
    description: "beta desc",
  });

  const report = buildReplayRankingComparisonCoverage(
    [success([fromAlpha, fromBeta])],
    [success([fromBeta, fromAlpha])],
  );
  assertCoverageInvariants(report);
  assert.equal(report.differences.length, 1);
  assert.deepEqual(report.differences[0], {
    kind: "reorder",
    page: 1,
    position: 1,
    first: { source: "alpha", name: "SameName", listingUrl: sharedUrl },
    second: { source: "beta", name: "SameName", listingUrl: sharedUrl },
    firstPosition: 2,
    secondPosition: 2,
  });
});

test("rejects malformed traces and invalid listing entries", () => {
  assert.throws(
    () => buildReplayRankingComparisonCoverage(null, []),
    TypeError,
  );
  assert.throws(() => buildReplayRankingComparisonCoverage([], {}), TypeError);
  assert.throws(
    () => buildReplayRankingComparisonCoverage([{ ok: false }], [success([])]),
    TypeError,
  );
  assert.throws(
    () =>
      buildReplayRankingComparisonCoverage(
        [
          {
            ok: true,
            results: [{ name: "missing-source" }],
            more: false,
            dropped: 0,
          },
        ],
        [success([])],
      ),
    TypeError,
  );
});
