import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  analyzeInferenceDisagreementSensitivity,
  formatDisagreementSensitivityMarkdown,
} from "../experiments/inference-disagreement-sensitivity.ts";

function makeEntry(overrides = {}) {
  return {
    id: "skill:synthetic/example",
    name: "example-skill",
    description: "Synthetic test listing.",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

test("joins synthetic paired reviews by ID and reports accuracy, match buckets, and provenance", () => {
  // Expected worked-out categories from inferFields:
  // - skill:sec -> security (name: security-audit-helper)
  // - skill:dev -> software-development (name: typescript-api-builder)
  // - skill:doc -> documents-and-files (name: pdf-file-converter)
  // - skill:data -> data-and-analysis (name: csv-analytics-helper)
  const listings = deepFreeze([
    makeEntry({
      id: "skill:doc",
      name: "pdf-file-converter",
      description: "Convert PDF documents and files.",
    }),
    makeEntry({
      id: "skill:sec",
      name: "security-audit-helper",
      description: "Audit security vulnerabilities and credentials.",
    }),
    makeEntry({
      id: "skill:data",
      name: "csv-analytics-helper",
      description: "Analyze CSV datasets and statistical metrics.",
    }),
    makeEntry({
      id: "skill:dev",
      name: "typescript-api-builder",
      description: "Build TypeScript backend API software.",
    }),
  ]);

  // Deliberately supply reviews in different orders to prove join is strictly by ID.
  const reviewer1 = deepFreeze({
    reviewer: "reviewer-a",
    items: [
      { id: "skill:data", category: "research-and-search" }, // disagrees; inferred=data-and-analysis -> neither
      { id: "skill:sec", category: "security" }, // agrees; inferred=security -> both
      { id: "skill:dev", category: "software-development" }, // disagrees; inferred=software-development -> r1 only
      { id: "skill:doc", category: "documents-and-files" }, // disagrees; inferred=documents-and-files -> r1 only
    ],
  });

  const reviewer2 = deepFreeze({
    reviewer: "reviewer-b",
    items: [
      { id: "skill:dev", category: "infrastructure" },
      { id: "skill:doc", category: "writing-and-content" },
      { id: "skill:sec", category: "security" },
      { id: "skill:data", category: "business-and-finance" },
    ],
  });

  const report = analyzeInferenceDisagreementSensitivity(
    listings,
    reviewer1,
    reviewer2,
    { dataKind: "synthetic" },
  );

  // Provenance separation
  assert.equal(report.provenance.dataKind, "synthetic");
  assert.equal(report.provenance.isSynthetic, true);
  assert.equal(report.provenance.claimsNewHumanEvaluation, false);
  assert.match(report.provenance.note, /synthetic/i);

  // Paired sample totals
  assert.equal(report.sample.totalListings, 4);
  assert.equal(report.sample.eligibleListings, 4);
  assert.equal(report.sample.pairedCount, 4);
  assert.equal(report.sample.evaluatedCount, 4);
  assert.equal(report.sample.reviewersAgreedCount, 1);
  assert.equal(report.sample.reviewersDisagreedCount, 3);
  assert.equal(report.sample.reviewerAgreementRate, 1 / 4);

  // Accuracy against each reviewer on the same paired sample
  assert.deepEqual(report.reviewer1, {
    reviewer: "reviewer-a",
    correct: 3,
    wrong: 1,
    abstained: 0,
    total: 4,
    accuracyIncludingAbstentions: 3 / 4,
    accuracyWhenAnswered: 3 / 4,
  });
  assert.deepEqual(report.reviewer2, {
    reviewer: "reviewer-b",
    correct: 1,
    wrong: 3,
    abstained: 0,
    total: 4,
    accuracyIncludingAbstentions: 1 / 4,
    accuracyWhenAnswered: 1 / 4,
  });

  // Sensitivity gap
  assert.equal(report.sensitivity.accuracyDelta, 0.5);
  assert.equal(report.sensitivity.absoluteAccuracyGap, 0.5);
  assert.equal(report.sensitivity.accuracyWhenAnsweredGap, 0.5);

  // Match buckets (both / one / neither / abstained)
  assert.deepEqual(report.matches, {
    matchedBoth: 1,
    matchedOne: 2,
    matchedReviewer1Only: 2,
    matchedReviewer2Only: 0,
    matchedNeither: 1,
    abstained: 0,
  });

  // Disagreement subset breakdown
  assert.deepEqual(report.disagreementMatches, {
    total: 3,
    matchedReviewer1Only: 2,
    matchedReviewer2Only: 0,
    matchedNeither: 1,
    abstained: 0,
  });

  // Invariants
  assert.equal(
    report.matches.matchedBoth +
      report.matches.matchedOne +
      report.matches.matchedNeither +
      report.matches.abstained,
    report.sample.pairedCount,
  );
  assert.equal(report.unpaired.total, 0);
  assert.equal(report.sourceStated.total, 0);
});

test("opposite reviewer orders preserve aggregate counts and swap per-reviewer metrics", () => {
  const listings = [
    makeEntry({
      id: "skill:1",
      name: "security-scanner",
      description: "Scan code for security vulnerabilities.",
    }),
    makeEntry({
      id: "skill:2",
      name: "pdf-extractor",
      description: "Extract text from PDF files.",
    }),
    makeEntry({
      id: "skill:3",
      name: "test-runner",
      description: "Run automated testing and validation.",
    }),
  ];

  const reviewA = {
    reviewer: "alpha",
    items: [
      { id: "skill:1", category: "security" },
      { id: "skill:2", category: "documents-and-files" },
      { id: "skill:3", category: "infrastructure" },
    ],
  };

  const reviewB = {
    reviewer: "beta",
    items: [
      { id: "skill:1", category: "security" },
      { id: "skill:2", category: "documents-and-files" },
      { id: "skill:3", category: "testing-and-quality" },
    ],
  };

  const forward = analyzeInferenceDisagreementSensitivity(
    listings,
    reviewA,
    reviewB,
  );
  const reversed = analyzeInferenceDisagreementSensitivity(
    listings,
    reviewB,
    reviewA,
  );

  // Ensure the delta is non-zero so swapping reviewer order genuinely flips the sign.
  assert.notEqual(forward.sensitivity.accuracyDelta, 0);

  // Order-invariant sample and match totals
  assert.deepEqual(forward.sample, reversed.sample);
  assert.equal(forward.matches.matchedBoth, reversed.matches.matchedBoth);
  assert.equal(forward.matches.matchedOne, reversed.matches.matchedOne);
  assert.equal(forward.matches.matchedNeither, reversed.matches.matchedNeither);
  assert.equal(forward.matches.abstained, reversed.matches.abstained);

  // Swapped reviewer metrics
  assert.deepEqual(forward.reviewer1, reversed.reviewer2);
  assert.deepEqual(forward.reviewer2, reversed.reviewer1);
  assert.equal(
    forward.matches.matchedReviewer1Only,
    reversed.matches.matchedReviewer2Only,
  );
  assert.equal(
    forward.matches.matchedReviewer2Only,
    reversed.matches.matchedReviewer1Only,
  );

  // Delta flips sign; absolute gap unchanged
  assert.equal(
    forward.sensitivity.accuracyDelta,
    reversed.sensitivity.accuracyDelta === null
      ? null
      : -reversed.sensitivity.accuracyDelta,
  );
  assert.equal(
    forward.sensitivity.absoluteAccuracyGap,
    reversed.sensitivity.absoluteAccuracyGap,
  );
});

test("changed labels shift accuracy, match buckets, and disagreement rate accordingly", () => {
  const listings = [
    makeEntry({
      id: "skill:sec",
      name: "security-audit",
      description: "Audit security threats and permissions.",
    }),
    makeEntry({
      id: "skill:dev",
      name: "web-app-builder",
      description: "Develop TypeScript web application software.",
    }),
  ];

  const reviewer1 = {
    reviewer: "r1",
    items: [
      { id: "skill:sec", category: "security" },
      { id: "skill:dev", category: "software-development" },
    ],
  };

  const reviewer2Before = {
    reviewer: "r2",
    items: [
      { id: "skill:sec", category: "security" },
      { id: "skill:dev", category: "software-development" },
    ],
  };

  const reviewer2After = {
    reviewer: "r2",
    items: [
      { id: "skill:sec", category: "security" },
      { id: "skill:dev", category: "infrastructure" },
    ],
  };

  const before = analyzeInferenceDisagreementSensitivity(
    listings,
    reviewer1,
    reviewer2Before,
  );
  const after = analyzeInferenceDisagreementSensitivity(
    listings,
    reviewer1,
    reviewer2After,
  );

  assert.equal(before.sample.reviewersAgreedCount, 2);
  assert.equal(before.matches.matchedBoth, 2);
  assert.equal(before.matches.matchedOne, 0);
  assert.equal(before.sensitivity.absoluteAccuracyGap, 0);

  assert.equal(after.sample.reviewersAgreedCount, 1);
  assert.equal(after.sample.reviewersDisagreedCount, 1);
  assert.equal(after.matches.matchedBoth, 1);
  assert.equal(after.matches.matchedReviewer1Only, 1);
  assert.equal(after.reviewer1.accuracyIncludingAbstentions, 1);
  assert.equal(after.reviewer2.accuracyIncludingAbstentions, 0.5);
  assert.equal(after.sensitivity.absoluteAccuracyGap, 0.5);
});

test("tracks missing reviews, blank abstentions, inference abstentions, and unknown review IDs", () => {
  const listings = [
    makeEntry({
      id: "skill:paired",
      name: "security-audit",
      description: "Audit security vulnerabilities.",
    }),
    makeEntry({
      id: "skill:blank-r2",
      name: "pdf-converter",
      description: "Convert PDF documents.",
    }),
    makeEntry({
      id: "skill:missing-r1",
      name: "test-validator",
      description: "Validate tests and coverage.",
    }),
    makeEntry({
      id: "skill:neither",
      name: "misc-helper",
      description: "General utility.",
    }),
    makeEntry({
      id: "skill:abstain-paired",
      name: "opaque-item",
      description: "An item whose inference abstains.",
    }),
  ];

  const reviewer1 = {
    reviewer: "r1",
    items: [
      { id: "skill:paired", category: "security" },
      { id: "skill:blank-r2", category: "documents-and-files" },
      // skill:missing-r1 intentionally omitted
      { id: "skill:neither", category: "" },
      { id: "skill:abstain-paired", category: "other" },
      { id: "skill:ghost-1", category: "security" },
    ],
  };

  const reviewer2 = {
    reviewer: "r2",
    items: [
      { id: "skill:paired", category: "security" },
      { id: "skill:blank-r2", category: "" },
      { id: "skill:missing-r1", category: "testing-and-quality" },
      // skill:neither intentionally omitted
      { id: "skill:abstain-paired", category: "other" },
      { id: "skill:ghost-2", category: "infrastructure" },
    ],
  };

  const report = analyzeInferenceDisagreementSensitivity(
    listings,
    reviewer1,
    reviewer2,
    {
      dataKind: "synthetic",
      infer(entry) {
        if (entry.id === "skill:abstain-paired") {
          const clone = { ...entry };
          delete clone.category;
          return clone;
        }
        return inferFields(entry);
      },
    },
  );

  // Only skill:paired and skill:abstain-paired are paired.
  assert.equal(report.sample.totalListings, 5);
  assert.equal(report.sample.eligibleListings, 5);
  assert.equal(report.sample.pairedCount, 2);
  assert.equal(report.sample.evaluatedCount, 1);

  // Inference abstention appears in matches and per-reviewer accuracy
  assert.equal(report.matches.matchedBoth, 1);
  assert.equal(report.matches.abstained, 1);
  assert.equal(report.reviewer1.abstained, 1);
  assert.equal(report.reviewer1.accuracyIncludingAbstentions, 0.5);
  assert.equal(report.reviewer1.accuracyWhenAnswered, 1);
  assert.equal(report.reviewer2.accuracyIncludingAbstentions, 0.5);
  assert.equal(report.reviewer2.accuracyWhenAnswered, 1);

  // Reviewer & inference abstentions
  assert.deepEqual(report.abstentions, {
    reviewer1BlankCount: 1,
    reviewer2BlankCount: 1,
    reviewer1MissingCount: 1,
    reviewer2MissingCount: 1,
    inferenceAbstainedOnPairedCount: 1,
    inferenceAbstainedOnUnpairedCount: 0,
  });

  // Unpaired rows
  assert.equal(report.unpaired.total, 3);
  assert.equal(report.unpaired.reviewer1OnlyCount, 1);
  assert.equal(report.unpaired.reviewer2OnlyCount, 1);
  assert.equal(report.unpaired.neitherCount, 1);
  assert.deepEqual(
    report.unpaired.rows.map((row) => row.id),
    ["skill:blank-r2", "skill:missing-r1", "skill:neither"],
  );

  // Unknown review IDs surfaced separately
  assert.deepEqual(report.unknownReviewIds, {
    reviewer1: ["skill:ghost-1"],
    reviewer2: ["skill:ghost-2"],
  });
});

test("leaves source-stated categories untouched and does not call inference on them", () => {
  const statedEntry = makeEntry({
    id: "skill:stated",
    name: "security-audit",
    description: "Audit security vulnerabilities.",
    category: { value: "communication", origin: "stated" },
  });
  const eligibleEntry = makeEntry({
    id: "skill:eligible",
    name: "pdf-converter",
    description: "Convert PDF documents and files.",
  });

  const calledIds = [];
  const report = analyzeInferenceDisagreementSensitivity(
    [statedEntry, eligibleEntry],
    {
      reviewer: "r1",
      items: [
        { id: "skill:stated", category: "security" },
        { id: "skill:eligible", category: "documents-and-files" },
      ],
    },
    {
      reviewer: "r2",
      items: [
        { id: "skill:stated", category: "security" },
        { id: "skill:eligible", category: "documents-and-files" },
      ],
    },
    {
      dataKind: "synthetic",
      infer(entry) {
        calledIds.push(entry.id);
        return inferFields(entry);
      },
    },
  );

  // infer() must ONLY have been called for the eligible listing.
  assert.deepEqual(calledIds, ["skill:eligible"]);

  // Original stated entry remains untouched.
  assert.deepEqual(statedEntry.category, {
    value: "communication",
    origin: "stated",
  });

  assert.equal(report.sample.totalListings, 2);
  assert.equal(report.sample.eligibleListings, 1);
  assert.equal(report.sample.pairedCount, 1);

  assert.equal(report.sourceStated.total, 1);
  assert.deepEqual(report.sourceStated.rows, [
    {
      id: "skill:stated",
      name: "security-audit",
      statedCategory: "communication",
      reviewer1Category: "security",
      reviewer2Category: "security",
      untouched: true,
    },
  ]);
});

test("returns null rates when paired sample is empty", () => {
  const report = analyzeInferenceDisagreementSensitivity(
    [],
    { reviewer: "r1", items: [] },
    { reviewer: "r2", items: [] },
  );

  assert.equal(report.sample.pairedCount, 0);
  assert.equal(report.sample.reviewerAgreementRate, null);
  assert.equal(report.reviewer1.accuracyIncludingAbstentions, null);
  assert.equal(report.reviewer1.accuracyWhenAnswered, null);
  assert.equal(report.reviewer2.accuracyIncludingAbstentions, null);
  assert.equal(report.reviewer2.accuracyWhenAnswered, null);
  assert.equal(report.sensitivity.accuracyDelta, null);
  assert.equal(report.sensitivity.absoluteAccuracyGap, null);
  assert.equal(report.sensitivity.accuracyWhenAnsweredGap, null);
});

test("distinguishes hand-labelled provenance without claiming a new human evaluation", () => {
  const report = analyzeInferenceDisagreementSensitivity(
    [],
    { reviewer: "r1", items: [] },
    { reviewer: "r2", items: [] },
    { dataKind: "hand-labelled" },
  );

  assert.equal(report.provenance.dataKind, "hand-labelled");
  assert.equal(report.provenance.isSynthetic, false);
  assert.equal(report.provenance.claimsNewHumanEvaluation, false);
  assert.match(report.provenance.note, /hand-labelled/i);
  assert.match(report.provenance.note, /does not claim/i);
});

test("rejects malformed inputs without side effects", () => {
  const validListing = makeEntry({ id: "skill:ok" });

  assert.throws(
    () =>
      analyzeInferenceDisagreementSensitivity(
        "not-an-array",
        { reviewer: "r1", items: [] },
        { reviewer: "r2", items: [] },
      ),
    TypeError,
  );

  assert.throws(
    () =>
      analyzeInferenceDisagreementSensitivity(
        [validListing, makeEntry({ id: "skill:ok" })],
        { reviewer: "r1", items: [] },
        { reviewer: "r2", items: [] },
      ),
    /duplicate listing IDs/,
  );

  assert.throws(
    () =>
      analyzeInferenceDisagreementSensitivity(
        [validListing],
        {
          reviewer: "r1",
          items: [
            { id: "skill:ok", category: "security" },
            { id: "skill:ok", category: "other" },
          ],
        },
        { reviewer: "r2", items: [] },
      ),
    /duplicate IDs/,
  );

  assert.throws(
    () =>
      analyzeInferenceDisagreementSensitivity(
        [validListing],
        {
          reviewer: "r1",
          items: [{ id: "skill:ok", category: "not-a-category" }],
        },
        { reviewer: "r2", items: [] },
      ),
    /category/,
  );

  assert.throws(
    () =>
      analyzeInferenceDisagreementSensitivity(
        [validListing],
        { reviewer: "r1", items: [] },
        { reviewer: "r2", items: [] },
        { dataKind: "unknown" },
      ),
    /dataKind/,
  );

  assert.throws(
    () =>
      analyzeInferenceDisagreementSensitivity(
        [validListing],
        { reviewer: "r1", items: [] },
        { reviewer: "r2", items: [] },
        { infer: "nope" },
      ),
    /infer/,
  );
});

test("formatDisagreementSensitivityMarkdown summarizes key metrics and provenance", () => {
  const report = analyzeInferenceDisagreementSensitivity(
    [
      makeEntry({
        id: "skill:1",
        name: "security-audit",
        description: "Audit security threats.",
      }),
    ],
    { reviewer: "r1", items: [{ id: "skill:1", category: "security" }] },
    { reviewer: "r2", items: [{ id: "skill:1", category: "infrastructure" }] },
    { dataKind: "synthetic" },
  );

  const markdown = formatDisagreementSensitivityMarkdown(report);
  assert.match(markdown, /synthetic/i);
  assert.match(markdown, /does not claim a new human evaluation/i);
  assert.match(markdown, /Matched both: 0/);
  assert.match(markdown, /Matched one: 1/);
  assert.match(markdown, /Matched neither: 0/);
  assert.match(markdown, /Source-stated \(untouched\): 0/);
});
