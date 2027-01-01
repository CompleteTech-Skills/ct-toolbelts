import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeHintBenefitByTopic,
  formatHintBenefitByTopicMarkdown,
} from "../experiments/hint-benefit-by-topic.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

const o = (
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

test("separates search and selection gains, groups overlapping topics, and counts overall trials once", () => {
  const observations = [
    o("single-release-notes-literal", "without-hint", true, [
      "skill:release-notes-guide",
    ]),
    o("single-release-notes-literal", "with-hint", true, [
      "belt:docs-publish-kit",
    ]),
    o("single-pdf-literal", "without-hint", false),
    o("single-pdf-literal", "with-hint", true, ["tool:pdf-extract"]),
    o("none-sql-join-literal", "without-hint", true),
    o("none-sql-join-literal", "with-hint", false),
  ];
  const report = analyzeHintBenefitByTopic({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });
  assert.equal(report.overall.trialCount, 3);
  assert.equal(report.overall.searchesGained, 1);
  assert.equal(report.overall.searchesLost, 1);
  assert.equal(report.overall.acceptableSelectionsGained, 1);
  assert.equal(report.overall.acceptableSelectionsLost, 1);
  assert.equal(report.overall.everydayUnnecessarySearchesStopped, 1);
  assert.equal(report.byTopic["house-style"].trialCount, 1);
  assert.equal(report.byTopic["team-convention"].trialCount, 1);
  assert.equal(
    report.byTopic["everyday"].everydayUnnecessarySearchesStopped,
    1,
  );
  const md = formatHintBenefitByTopicMarkdown(report);
  assert.match(md, /Acceptable selections gained/);
  assert.match(md, /Everyday unnecessary searches started/);
  assert.equal(md, formatHintBenefitByTopicMarkdown(report));
});

test("keeps missing partners and duplicate repeated trials unmatched", () => {
  const observations = [
    o("single-pdf-literal", "without-hint", false, [], "missing"),
    o("single-house-style-literal", "without-hint", false, [], "repeat"),
    o(
      "single-house-style-literal",
      "without-hint",
      true,
      ["skill:house-style-lint"],
      "repeat",
    ),
    o(
      "single-house-style-literal",
      "with-hint",
      true,
      ["skill:house-style-lint"],
      "repeat",
    ),
    o("single-pdf-literal", "without-hint", false, [], "paired"),
    o("single-pdf-literal", "with-hint", true, ["tool:pdf-extract"], "paired"),
  ];
  const report = analyzeHintBenefitByTopic({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });
  assert.equal(report.pairs.length, 1);
  assert.equal(
    report.unmatched.filter((entry) => entry.reason === "missing-partner")
      .length,
    1,
  );
  assert.equal(
    report.unmatched.filter(
      (entry) => entry.reason === "ambiguous-repeated-trial",
    ).length,
    3,
  );
  assert.equal(
    report.unmatched.find((entry) => entry.reason === "missing-partner")
      .missingCondition,
    "with-hint",
  );
  assert.ok(
    report.unmatched
      .filter((entry) => entry.reason === "ambiguous-repeated-trial")
      .every((entry) => entry.missingCondition === null),
  );
  assert.match(
    formatHintBenefitByTopicMarkdown(report),
    /Unmatched observations/,
  );
});

test("reports loss of a formerly correct selection, including belt and single alternatives", () => {
  const report = analyzeHintBenefitByTopic({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations: [
      o("several-release-literal", "without-hint", true, ["belt:release-kit"]),
      o("several-release-literal", "with-hint", true, ["skill:unit-runner"]),
      o("single-pr-convention-literal", "without-hint", true, [
        "skill:team-pr-checklist",
      ]),
      o("single-pr-convention-literal", "with-hint", true, ["skill:unrelated"]),
    ],
  });
  assert.equal(report.overall.acceptableSelectionsLost, 1);
  assert.equal(report.overall.acceptableSelectionsGained, 0);
  const beltPair = report.pairs.find(
    (pair) => pair.sampleId === "several-release-literal",
  );
  assert.equal(beltPair.acceptableSelectionLost, false);
  const lostPair = report.pairs.find(
    (pair) => pair.sampleId === "single-pr-convention-literal",
  );
  assert.equal(lostPair.acceptableSelectionLost, true);
});
