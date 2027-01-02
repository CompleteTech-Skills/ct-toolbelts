import assert from "node:assert/strict";
import test from "node:test";
import { analyzeHintBenefitByTopic } from "../experiments/hint-benefit-by-topic.ts";
import {
  TOP_RESULT_LIMIT,
  analyzeHintTriggerLoss,
  formatHintTriggerLossMarkdown,
} from "../experiments/comparison-hint-trigger-loss.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

const obs = (
  sampleId,
  condition,
  searched,
  selectedIds = [],
  trial = "t1",
  agent = "agent-a",
) => ({
  agent,
  sampleId,
  trial,
  condition,
  searched,
  selectedIds,
});

function buildPairs(observations) {
  return analyzeHintBenefitByTopic({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  }).pairs;
}

test("distinguishes unsearched, top-five miss, missed selection, and acceptable selection separately for index and plain", () => {
  const pairs = buildPairs([
    // Unsearched without hint, acceptable selection with hint (index hits, plain misses)
    obs("single-pdf-paraphrase", "without-hint", false),
    obs("single-pdf-paraphrase", "with-hint", true, ["tool:pdf-extract"]),
    // Searched both times; wrong selection with hint even though index had answer in top 5
    obs("single-house-style-literal", "without-hint", true, [
      "skill:house-style-lint",
    ]),
    obs("single-house-style-literal", "with-hint", true, ["skill:unrelated"]),
  ]);

  const report = analyzeHintTriggerLoss({
    expectations: SEARCH_CHOICE_SAMPLES,
    pairs,
    comparisonJobs: [
      {
        id: "single-pdf-paraphrase",
        wording: "different",
        index: { hit: true, tokens: 40 },
        plain: { hit: false, tokens: 65 },
        worse: false,
      },
      {
        id: "single-house-style-literal",
        wording: "same",
        index: { hit: true, tokens: 30 },
        plain: { hit: true, tokens: 25 },
        worse: true,
      },
    ],
    indexRankings: [
      {
        sampleId: "single-pdf-paraphrase",
        rankedIds: ["d1", "tool:pdf-extract", "d2", "d3", "d4"],
      },
      {
        sampleId: "single-house-style-literal",
        rankedIds: ["skill:house-style-lint", "d1", "d2", "d3", "d4"],
      },
    ],
    plainRankings: [
      {
        sampleId: "single-pdf-paraphrase",
        rankedIds: ["d1", "d2", "d3", "d4", "d5", "tool:pdf-extract"],
      },
      {
        sampleId: "single-house-style-literal",
        rankedIds: ["d1", "skill:house-style-lint", "d2", "d3", "d4"],
      },
    ],
    actualTokenEstimates: [
      {
        agent: "agent-a",
        sampleId: "single-pdf-paraphrase",
        trial: "t1",
        condition: "without-hint",
        tokens: 120,
      },
      {
        agent: "agent-a",
        sampleId: "single-pdf-paraphrase",
        trial: "t1",
        condition: "with-hint",
        tokens: 155,
      },
    ],
  });

  assert.equal(TOP_RESULT_LIMIT, 5);
  assert.equal(report.overall.pairCount, 2);

  const pdf = report.entries.find(
    (e) => e.sampleId === "single-pdf-paraphrase",
  );
  assert.equal(pdf.wording, "paraphrase");
  assert.equal(pdf.comparisonWording, "different");

  // Without hint: never searched, so both rankings and result costs are hypothetical.
  assert.equal(pdf.withoutHint.index.outcome, "search-not-attempted");
  assert.equal(pdf.withoutHint.index.rankingBasis, "hypothetical");
  assert.equal(pdf.withoutHint.index.acceptableInTopFive, true);
  assert.equal(pdf.withoutHint.index.costBasis, "hypothetical-not-searched");
  assert.equal(pdf.withoutHint.index.hypotheticalResultTokens, 40);

  assert.equal(pdf.withoutHint.plain.outcome, "search-not-attempted");
  assert.equal(pdf.withoutHint.plain.rankingBasis, "hypothetical");
  assert.equal(pdf.withoutHint.plain.acceptableInTopFive, false);
  assert.equal(pdf.withoutHint.plain.firstAcceptableRank, 6);
  assert.equal(pdf.withoutHint.plain.hypotheticalResultTokens, 65);
  assert.equal(pdf.withoutHint.actualSuppliedTokens, 120);

  // With hint: searched; index succeeds, plain lacks correct answer in top 5.
  assert.equal(pdf.withHint.index.outcome, "acceptable-selection");
  assert.equal(pdf.withHint.index.rankingBasis, "attempted");
  assert.equal(pdf.withHint.index.selectedInTopFive, true);
  assert.equal(pdf.withHint.index.costBasis, "supplied-search-result-cost");
  assert.equal(pdf.withHint.plain.outcome, "top-five-miss");
  assert.equal(pdf.withHint.plain.firstAcceptableRank, 6);
  assert.equal(pdf.withHint.actualSuppliedTokens, 155);

  const style = report.entries.find(
    (e) => e.sampleId === "single-house-style-literal",
  );
  assert.equal(style.wording, "literal");
  assert.equal(style.comparisonWorse, true);
  assert.equal(style.withHint.index.outcome, "missed-selection");
  assert.equal(style.withHint.plain.outcome, "missed-selection");
  assert.equal(style.withHint.actualSuppliedTokens, null);

  // Actual tokens and hypothetical result costs are reported separately.
  assert.deepEqual(report.overall.withoutHint.actualSuppliedTokens, {
    knownCount: 1,
    missingCount: 1,
    total: 120,
  });
  assert.deepEqual(report.overall.withoutHint.index.hypotheticalResultTokens, {
    attemptedCount: 1,
    attemptedTotal: 30,
    hypotheticalNoSearchCount: 1,
    hypotheticalNoSearchTotal: 40,
    missingCount: 0,
  });
  assert.deepEqual(report.overall.withHint.plain.hypotheticalResultTokens, {
    attemptedCount: 2,
    attemptedTotal: 90,
    hypotheticalNoSearchCount: 0,
    hypotheticalNoSearchTotal: 0,
    missingCount: 0,
  });
  assert.equal(report.byWording.paraphrase.pairCount, 1);
  assert.equal(report.byWording.literal.pairCount, 1);
  assert.equal(report.byWording.unspecified.pairCount, 0);

  const md = formatHintTriggerLossMarkdown(report);
  assert.match(md, /Offline analysis/);
  assert.match(md, /Actual supplied token estimates/);
  assert.match(md, /hypothetical/);
  assert.match(md, /search-not-attempted/);
  assert.match(md, /top-five-miss/);
  assert.match(md, /missed-selection/);
  assert.equal(md, formatHintTriggerLossMarkdown(report));
});

test("treats rank 5 as in top five and rank 6 as a top-five miss", () => {
  const pairs = buildPairs([
    obs("single-release-notes-paraphrase", "without-hint", true, []),
    obs("single-release-notes-paraphrase", "with-hint", true, [
      "skill:release-notes-guide",
    ]),
  ]);

  const report = analyzeHintTriggerLoss({
    expectations: SEARCH_CHOICE_SAMPLES,
    pairs,
    indexRankings: [
      {
        sampleId: "single-release-notes-paraphrase",
        rankedIds: ["d1", "d2", "d3", "d4", "skill:release-notes-guide"],
        resultTokens: 50,
      },
    ],
    plainRankings: [
      {
        sampleId: "single-release-notes-paraphrase",
        rankedIds: ["d1", "d2", "d3", "d4", "d5", "skill:release-notes-guide"],
        resultTokens: 60,
      },
    ],
  });

  const entry = report.entries[0];
  assert.equal(entry.withoutHint.index.firstAcceptableRank, 5);
  assert.equal(entry.withoutHint.index.acceptableInTopFive, true);
  assert.equal(entry.withoutHint.index.outcome, "missed-selection");
  assert.equal(entry.withHint.index.outcome, "acceptable-selection");

  assert.equal(entry.withoutHint.plain.firstAcceptableRank, 6);
  assert.equal(entry.withoutHint.plain.acceptableInTopFive, false);
  assert.equal(entry.withoutHint.plain.outcome, "top-five-miss");
  assert.equal(entry.withHint.plain.outcome, "top-five-miss");
});

test("handles everyday no-search jobs and missing ranking evidence separately", () => {
  const pairs = buildPairs([
    obs("none-sql-join-paraphrase", "without-hint", true),
    obs("none-sql-join-paraphrase", "with-hint", false),
    obs("single-pr-convention-paraphrase", "without-hint", true, [
      "skill:team-pr-checklist",
    ]),
    obs("single-pr-convention-paraphrase", "with-hint", false),
  ]);

  const report = analyzeHintTriggerLoss({
    expectations: SEARCH_CHOICE_SAMPLES,
    pairs,
    // Supply index ranking for PR convention only; omit plain ranking.
    indexRankings: [
      {
        sampleId: "single-pr-convention-paraphrase",
        rankedIds: ["skill:team-pr-checklist"],
      },
    ],
  });

  const everyday = report.entries.find(
    (e) => e.sampleId === "none-sql-join-paraphrase",
  );
  assert.equal(everyday.withoutHint.index.outcome, "no-search-unnecessary");
  assert.equal(everyday.withoutHint.plain.outcome, "no-search-unnecessary");
  assert.equal(everyday.withHint.index.outcome, "no-search-not-searched");
  assert.equal(everyday.withHint.index.rankingBasis, "hypothetical");
  assert.equal(everyday.withHint.index.acceptableInTopFive, null);
  assert.equal(everyday.withHint.index.costBasis, "missing");

  const pr = report.entries.find(
    (e) => e.sampleId === "single-pr-convention-paraphrase",
  );
  assert.equal(pr.withoutHint.index.outcome, "acceptable-selection");
  assert.equal(pr.withoutHint.plain.outcome, "missing-ranking-evidence");
  assert.equal(pr.withoutHint.plain.rankingEvidencePresent, false);
  assert.equal(pr.withoutHint.plain.acceptableInTopFive, null);
  assert.equal(pr.withHint.index.outcome, "search-not-attempted");
  assert.equal(pr.withHint.plain.outcome, "search-not-attempted");
  assert.equal(pr.withHint.plain.rankingEvidencePresent, false);

  assert.equal(report.overall.withoutHint.noSearchJobs, 1);
  assert.equal(report.overall.withoutHint.jobsWithAcceptableAnswers, 1);
  assert.equal(
    report.overall.withoutHint.plain.outcomes.missingRankingEvidence,
    1,
  );
  assert.equal(report.overall.withoutHint.index.outcomes.searchNotAttempted, 0);
});

test("rejects ambiguous joins, duplicate entries, unknown ids, and inconsistent hits", () => {
  const basePair = buildPairs([
    obs("single-pdf-literal", "without-hint", false),
    obs("single-pdf-literal", "with-hint", true, ["tool:pdf-extract"]),
  ]);

  // Duplicate paired observation
  assert.throws(
    () =>
      analyzeHintTriggerLoss({
        expectations: SEARCH_CHOICE_SAMPLES,
        pairs: [...basePair, basePair[0]],
      }),
    /duplicate paired observation/i,
  );

  // Duplicate expectation id
  assert.throws(
    () =>
      analyzeHintTriggerLoss({
        expectations: [SEARCH_CHOICE_SAMPLES[0], SEARCH_CHOICE_SAMPLES[0]],
        pairs: basePair,
      }),
    /duplicate expectation id/i,
  );

  // Duplicate comparison job id
  assert.throws(
    () =>
      analyzeHintTriggerLoss({
        expectations: SEARCH_CHOICE_SAMPLES,
        pairs: basePair,
        comparisonJobs: [
          {
            id: "single-pdf-literal",
            wording: "same",
            index: { hit: true, tokens: 10 },
            plain: { hit: true, tokens: 10 },
            worse: false,
          },
          {
            id: "single-pdf-literal",
            wording: "same",
            index: { hit: true, tokens: 10 },
            plain: { hit: true, tokens: 10 },
            worse: false,
          },
        ],
      }),
    /duplicate comparison job/i,
  );

  // Duplicate index ranking
  assert.throws(
    () =>
      analyzeHintTriggerLoss({
        expectations: SEARCH_CHOICE_SAMPLES,
        pairs: basePair,
        indexRankings: [
          { sampleId: "single-pdf-literal", rankedIds: ["tool:pdf-extract"] },
          { sampleId: "single-pdf-literal", rankedIds: ["other"] },
        ],
      }),
    /duplicate index ranking/i,
  );

  // Duplicate plain ranking
  assert.throws(
    () =>
      analyzeHintTriggerLoss({
        expectations: SEARCH_CHOICE_SAMPLES,
        pairs: basePair,
        plainRankings: [
          { sampleId: "single-pdf-literal", rankedIds: ["tool:pdf-extract"] },
          { sampleId: "single-pdf-literal", rankedIds: ["tool:pdf-extract"] },
        ],
      }),
    /duplicate plain ranking/i,
  );

  // Duplicate actual token estimate
  assert.throws(
    () =>
      analyzeHintTriggerLoss({
        expectations: SEARCH_CHOICE_SAMPLES,
        pairs: basePair,
        actualTokenEstimates: [
          {
            agent: "agent-a",
            sampleId: "single-pdf-literal",
            trial: "t1",
            condition: "with-hint",
            tokens: 100,
          },
          {
            agent: "agent-a",
            sampleId: "single-pdf-literal",
            trial: "t1",
            condition: "with-hint",
            tokens: 110,
          },
        ],
      }),
    /duplicate actual token estimate/i,
  );

  // Unknown sample id in comparisonJobs
  assert.throws(
    () =>
      analyzeHintTriggerLoss({
        expectations: SEARCH_CHOICE_SAMPLES,
        pairs: basePair,
        comparisonJobs: [
          {
            id: "unknown-sample",
            wording: "same",
            index: { hit: false, tokens: 0 },
            plain: { hit: false, tokens: 0 },
            worse: false,
          },
        ],
      }),
    /unknown sampleId/i,
  );

  // Hit disagreement between comparison job and ranking evidence
  assert.throws(
    () =>
      analyzeHintTriggerLoss({
        expectations: SEARCH_CHOICE_SAMPLES,
        pairs: basePair,
        comparisonJobs: [
          {
            id: "single-pdf-literal",
            wording: "same",
            index: { hit: false, tokens: 10 },
            plain: { hit: true, tokens: 10 },
            worse: true,
          },
        ],
        indexRankings: [
          { sampleId: "single-pdf-literal", rankedIds: ["tool:pdf-extract"] },
        ],
      }),
    /inconsistent index hit/i,
  );

  // Negative actual token estimate
  assert.throws(
    () =>
      analyzeHintTriggerLoss({
        expectations: SEARCH_CHOICE_SAMPLES,
        pairs: basePair,
        actualTokenEstimates: [
          {
            agent: "agent-a",
            sampleId: "single-pdf-literal",
            trial: "t1",
            condition: "with-hint",
            tokens: -5,
          },
        ],
      }),
    /finite non-negative/i,
  );
});
