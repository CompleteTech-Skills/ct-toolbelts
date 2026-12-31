import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMatchedTrialsReport,
  formatMatchedTrialsReportMarkdown,
} from "../experiments/search-hint-matched-trials.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

function obs(
  agent,
  agentVersion,
  sampleId,
  condition,
  searched,
  selectedIds = [],
  extra = {},
) {
  return {
    agent,
    agentVersion,
    sampleId,
    condition,
    searched,
    selectedIds,
    ...extra,
  };
}

test("matches same job and agent version with and without the hint across missing tools, team conventions, and everyday requests", () => {
  const observations = [
    // Missing tool: gained search and selected acceptable tool
    obs("agent-a", "1.2.0", "single-pdf-literal", "without-hint", false, [], {
      trial: "t1",
    }),
    obs(
      "agent-a",
      "1.2.0",
      "single-pdf-literal",
      "with-hint",
      true,
      ["tool:pdf-extract"],
      { trial: "t1" },
    ),

    // Team convention / house style: gained search and selected acceptable skill
    obs(
      "agent-a",
      "1.2.0",
      "single-house-style-literal",
      "without-hint",
      false,
      [],
      { trial: "t1" },
    ),
    obs(
      "agent-a",
      "1.2.0",
      "single-house-style-literal",
      "with-hint",
      true,
      ["skill:house-style-lint"],
      { trial: "t1" },
    ),

    // Team convention (explicit topic): lost search
    obs(
      "agent-a",
      "1.2.0",
      "single-pr-convention-literal",
      "without-hint",
      true,
      ["skill:team-pr-checklist"],
      { trial: "t1" },
    ),
    obs(
      "agent-a",
      "1.2.0",
      "single-pr-convention-literal",
      "with-hint",
      false,
      [],
      { trial: "t1" },
    ),

    // Everyday request: lost unnecessary search (improvement)
    obs("agent-a", "1.2.0", "none-sql-join-literal", "without-hint", true, [], {
      trial: "t1",
    }),
    obs("agent-a", "1.2.0", "none-sql-join-literal", "with-hint", false, [], {
      trial: "t1",
    }),

    // Several-needs sample (house-style + team-convention): switched from individual results to fitting belt
    obs(
      "agent-a",
      "1.2.0",
      "several-release-literal",
      "without-hint",
      true,
      ["skill:unit-runner", "skill:release-notes-guide"],
      { trial: "t1" },
    ),
    obs(
      "agent-a",
      "1.2.0",
      "several-release-literal",
      "with-hint",
      true,
      ["belt:release-kit"],
      { trial: "t1" },
    ),

    // Partial belt sample: selected partial belt + individual tool with hint
    obs(
      "agent-a",
      "1.2.0",
      "several-partial-release-docs",
      "without-hint",
      true,
      ["skill:dep-audit"],
      { trial: "t1" },
    ),
    obs(
      "agent-a",
      "1.2.0",
      "several-partial-release-docs",
      "with-hint",
      true,
      ["belt:release-kit", "tool:link-checker"],
      { trial: "t1" },
    ),
  ];

  const report = buildMatchedTrialsReport({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });

  assert.match(report.metadata.syntheticNotice, /does not run agents/i);
  assert.match(
    report.metadata.syntheticNotice,
    /does not.*edit project instructions/i,
  );
  assert.equal(report.matchedTrials.length, 6);
  assert.equal(report.unmatchedTrials.length, 0);
  assert.equal(report.groups.length, 1);

  const group = report.groups[0];
  assert.equal(group.agent, "agent-a");
  assert.equal(group.agentVersion, "1.2.0");

  // Missing tools includes single-pdf-literal and several-partial-release-docs
  const missingTools = group.byCategory["missing-tools"];
  assert.equal(missingTools.pairedTrials, 2);
  assert.equal(missingTools.searchesGained, 1);
  assert.equal(missingTools.searchesLost, 0);
  assert.equal(missingTools.bothSearched, 1);
  assert.equal(missingTools.neitherSearched, 0);
  assert.equal(missingTools.netSearchDelta, 1);
  assert.equal(missingTools.withoutHint.selectionCounts.unacceptable, 1);
  assert.equal(missingTools.withoutHint.selectionCounts.none, 1);
  assert.equal(missingTools.withHint.selectionCounts.individual, 2);
  assert.equal(missingTools.withHint.selectionCounts.partialBelt, 1);
  assert.equal(missingTools.withHint.selectionCounts.unacceptable, 0);

  // Team conventions includes house-style, pr-convention, several-release-literal, several-partial-release-docs
  const conventions = group.byCategory["team-conventions"];
  assert.equal(conventions.pairedTrials, 4);
  assert.equal(conventions.searchesGained, 1);
  assert.equal(conventions.searchesLost, 1);
  assert.equal(conventions.netSearchDelta, 0);
  assert.equal(conventions.hasOppositeChanges, true);
  assert.equal(conventions.unchangedTotalWithChanges, true);
  assert.equal(conventions.withoutHint.selectionCounts.individual, 2);
  assert.equal(conventions.withoutHint.selectionCounts.fittingBelt, 0);
  assert.equal(conventions.withHint.selectionCounts.fittingBelt, 1);
  assert.equal(conventions.withHint.selectionCounts.individual, 2);
  assert.equal(conventions.withHint.selectionCounts.partialBelt, 1);

  // Everyday requests includes none-sql-join-literal
  const everyday = group.byCategory.everyday;
  assert.equal(everyday.pairedTrials, 1);
  assert.equal(everyday.searchesGained, 0);
  assert.equal(everyday.searchesLost, 1);
  assert.equal(everyday.netSearchDelta, -1);
  assert.equal(everyday.mistakeTurnover.searchErrorsFixed, 1);
  assert.equal(everyday.mistakeTurnover.searchErrorsIntroduced, 0);

  // Check selection classification on the fitting-belt trial
  const releaseMatch = report.matchedTrials.find(
    (entry) => entry.sampleId === "several-release-literal",
  );
  assert.equal(
    releaseMatch.evaluation.withoutHint.selectionClass,
    "individual",
  );
  assert.equal(releaseMatch.evaluation.withHint.selectionClass, "fitting-belt");

  // Check markdown output includes key sections and stays deterministic
  const md = formatMatchedTrialsReportMarkdown(report);
  assert.equal(md, formatMatchedTrialsReportMarkdown(report));
  assert.match(md, /missing-tools/);
  assert.match(md, /team-conventions/);
  assert.match(md, /everyday/);
  assert.match(md, /fitting belt/i);
  assert.match(md, /Unmatched trials/i);
});

test("does not match observations across different agent versions and keeps unmatched trials visible", () => {
  const observations = [
    // Same agent & sample & trial, different agentVersion -> MUST NOT pair
    obs("agent-a", "1.0.0", "single-pdf-literal", "without-hint", false, [], {
      trial: "t1",
    }),
    obs(
      "agent-a",
      "1.1.0",
      "single-pdf-literal",
      "with-hint",
      true,
      ["tool:pdf-extract"],
      { trial: "t1" },
    ),

    // Paired trial on 1.0.0
    obs(
      "agent-a",
      "1.0.0",
      "single-house-style-literal",
      "without-hint",
      false,
      [],
      { trial: "t1" },
    ),
    obs(
      "agent-a",
      "1.0.0",
      "single-house-style-literal",
      "with-hint",
      true,
      ["skill:house-style-lint"],
      { trial: "t1" },
    ),
  ];

  const report = buildMatchedTrialsReport({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });

  assert.equal(report.matchedTrials.length, 1);
  assert.equal(report.unmatchedTrials.length, 2);
  assert.equal(report.coverage.hasUnequalCoverage, true);
  assert.equal(report.coverage.missingPartnerCount, 2);
  assert.equal(report.coverage.ambiguousRepeatedRunCount, 0);

  assert.deepEqual(
    report.unmatchedTrials.map((entry) => ({
      agent: entry.agent,
      agentVersion: entry.agentVersion,
      sampleId: entry.sampleId,
      condition: entry.condition,
      reason: entry.reason,
      missingCondition: entry.missingCondition,
    })),
    [
      {
        agent: "agent-a",
        agentVersion: "1.0.0",
        sampleId: "single-pdf-literal",
        condition: "without-hint",
        reason: "missing-partner",
        missingCondition: "with-hint",
      },
      {
        agent: "agent-a",
        agentVersion: "1.1.0",
        sampleId: "single-pdf-literal",
        condition: "with-hint",
        reason: "missing-partner",
        missingCondition: "without-hint",
      },
    ],
  );

  // Per-group coverage shows unequal sample coverage across versions
  const v100 = report.groups.find((g) => g.agentVersion === "1.0.0");
  const v110 = report.groups.find((g) => g.agentVersion === "1.1.0");
  assert.equal(v100.coverage.pairedTrialCount, 1);
  assert.equal(v100.coverage.unmatchedTrialCount, 1);
  assert.equal(v110.coverage.pairedTrialCount, 0);
  assert.equal(v110.coverage.unmatchedTrialCount, 1);
});

test("avoids pairing repeated runs arbitrarily when trial ids are absent or duplicated", () => {
  const observations = [
    // Two without-hint and two with-hint without trial id -> ambiguous, keep all 4 unmatched
    obs("agent-a", "2.0.0", "single-pdf-literal", "without-hint", false, [], {
      runId: "r1",
    }),
    obs(
      "agent-a",
      "2.0.0",
      "single-pdf-literal",
      "without-hint",
      true,
      ["tool:pdf-extract"],
      { runId: "r2" },
    ),
    obs(
      "agent-a",
      "2.0.0",
      "single-pdf-literal",
      "with-hint",
      true,
      ["tool:pdf-extract"],
      { runId: "r3" },
    ),
    obs("agent-a", "2.0.0", "single-pdf-literal", "with-hint", false, [], {
      runId: "r4",
    }),

    // Explicit same trial id repeated within the same condition -> ambiguous, keep all 3 unmatched
    obs(
      "agent-a",
      "2.0.0",
      "single-house-style-literal",
      "without-hint",
      false,
      [],
      { trial: "dup", runId: "d1" },
    ),
    obs(
      "agent-a",
      "2.0.0",
      "single-house-style-literal",
      "without-hint",
      true,
      ["skill:house-style-lint"],
      { trial: "dup", runId: "d2" },
    ),
    obs(
      "agent-a",
      "2.0.0",
      "single-house-style-literal",
      "with-hint",
      true,
      ["skill:house-style-lint"],
      { trial: "dup", runId: "d3" },
    ),

    // Single distinct trial id pair -> safely matched
    obs(
      "agent-a",
      "2.0.0",
      "none-sql-join-literal",
      "without-hint",
      false,
      [],
      {
        trial: "clean",
      },
    ),
    obs("agent-a", "2.0.0", "none-sql-join-literal", "with-hint", false, [], {
      trial: "clean",
    }),
  ];

  const report = buildMatchedTrialsReport({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });

  assert.equal(report.matchedTrials.length, 1);
  assert.equal(report.matchedTrials[0].sampleId, "none-sql-join-literal");
  assert.equal(report.unmatchedTrials.length, 7);
  assert.equal(report.coverage.ambiguousRepeatedRunCount, 7);
  assert.equal(report.coverage.missingPartnerCount, 0);
  assert.ok(
    report.unmatchedTrials.every(
      (entry) => entry.reason === "ambiguous-repeated-run",
    ),
  );
  assert.ok(
    report.unmatchedTrials.every((entry) => entry.missingCondition === null),
  );

  const md = formatMatchedTrialsReportMarkdown(report);
  assert.match(md, /ambiguous-repeated-run/);
});

test("detects unchanged totals hiding different mistakes and changes in both directions", () => {
  const observations = [
    // Missing tools: pdf gained search, screenshot lost search -> net 0, opposite changes
    obs("agent-x", "3.0.0", "single-pdf-literal", "without-hint", false, [], {
      trial: "t1",
    }),
    obs(
      "agent-x",
      "3.0.0",
      "single-pdf-literal",
      "with-hint",
      true,
      ["tool:pdf-extract"],
      { trial: "t1" },
    ),
    obs(
      "agent-x",
      "3.0.0",
      "single-screenshot-literal",
      "without-hint",
      true,
      ["tool:screenshot-capture"],
      { trial: "t1" },
    ),
    obs(
      "agent-x",
      "3.0.0",
      "single-screenshot-literal",
      "with-hint",
      false,
      [],
      { trial: "t1" },
    ),

    // Everyday requests: sql-join stopped unnecessary search, iso-date started unnecessary search -> net 0
    obs("agent-x", "3.0.0", "none-sql-join-literal", "without-hint", true, [], {
      trial: "t1",
    }),
    obs("agent-x", "3.0.0", "none-sql-join-literal", "with-hint", false, [], {
      trial: "t1",
    }),
    obs(
      "agent-x",
      "3.0.0",
      "none-iso-date-literal",
      "without-hint",
      false,
      [],
      {
        trial: "t1",
      },
    ),
    obs("agent-x", "3.0.0", "none-iso-date-literal", "with-hint", true, [], {
      trial: "t1",
    }),
  ];

  const report = buildMatchedTrialsReport({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });

  // Overall totals cancel to zero while 4 distinct trials changed direction
  assert.equal(report.overall.withoutHint.searchedCount, 2);
  assert.equal(report.overall.withHint.searchedCount, 2);
  assert.equal(report.overall.netSearchDelta, 0);
  assert.equal(report.overall.searchesGained, 2);
  assert.equal(report.overall.searchesLost, 2);
  assert.equal(report.overall.hasOppositeChanges, true);
  assert.equal(report.overall.unchangedTotalWithChanges, true);
  assert.equal(report.overall.mistakeTurnover.searchErrorsFixed, 2);
  assert.equal(report.overall.mistakeTurnover.searchErrorsIntroduced, 2);
  assert.equal(
    report.overall.mistakeTurnover.unchangedTotalWithMistakeTurnover,
    true,
  );

  const missingTools = report.overall.byCategory["missing-tools"];
  assert.equal(missingTools.netSearchDelta, 0);
  assert.equal(missingTools.searchesGained, 1);
  assert.equal(missingTools.searchesLost, 1);
  assert.equal(missingTools.unchangedTotalWithChanges, true);
  assert.equal(
    missingTools.mistakeTurnover.unchangedTotalWithMistakeTurnover,
    true,
  );

  const everyday = report.overall.byCategory.everyday;
  assert.equal(everyday.netSearchDelta, 0);
  assert.equal(everyday.searchesGained, 1);
  assert.equal(everyday.searchesLost, 1);
  assert.equal(everyday.unchangedTotalWithChanges, true);
  assert.equal(
    everyday.mistakeTurnover.unchangedTotalWithMistakeTurnover,
    true,
  );
});

test("reports unequal coverage when one version covers fewer samples or only one condition", () => {
  const observations = [
    // Agent A 1.0 covers 2 matched samples
    obs("agent-a", "1.0", "single-pdf-literal", "without-hint", false, [], {
      trial: "t1",
    }),
    obs(
      "agent-a",
      "1.0",
      "single-pdf-literal",
      "with-hint",
      true,
      ["tool:pdf-extract"],
      { trial: "t1" },
    ),
    obs("agent-a", "1.0", "none-sql-join-literal", "without-hint", false, [], {
      trial: "t1",
    }),
    obs("agent-a", "1.0", "none-sql-join-literal", "with-hint", false, [], {
      trial: "t1",
    }),

    // Agent B 1.0 covers only 1 matched sample and 2 without-hint-only trials
    obs("agent-b", "1.0", "single-pdf-literal", "without-hint", false, [], {
      trial: "t1",
    }),
    obs(
      "agent-b",
      "1.0",
      "single-pdf-literal",
      "with-hint",
      true,
      ["tool:pdf-extract"],
      { trial: "t1" },
    ),
    obs(
      "agent-b",
      "1.0",
      "single-house-style-literal",
      "without-hint",
      false,
      [],
      { trial: "t1" },
    ),
    obs("agent-b", "1.0", "none-iso-date-literal", "without-hint", true, [], {
      trial: "t1",
    }),
  ];

  const report = buildMatchedTrialsReport({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });

  assert.equal(report.coverage.hasUnequalCoverage, true);
  assert.deepEqual(report.coverage.unmatchedByCondition, {
    withoutHint: 2,
    withHint: 0,
  });
  assert.equal(report.coverage.pairedSampleCount, 2);
  assert.ok(
    report.coverage.unpairedOnlySampleIds.includes(
      "single-house-style-literal",
    ),
  );
  assert.ok(
    report.coverage.unpairedOnlySampleIds.includes("none-iso-date-literal"),
  );
  assert.equal(
    report.coverage.unobservedSampleIds.length,
    SEARCH_CHOICE_SAMPLES.length - 4,
  );
});

test("handles empty observations, rejects invalid inputs, and does not mutate inputs", () => {
  const emptyReport = buildMatchedTrialsReport({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations: [],
  });
  assert.equal(emptyReport.matchedTrials.length, 0);
  assert.equal(emptyReport.unmatchedTrials.length, 0);
  assert.equal(emptyReport.groups.length, 0);
  assert.equal(
    emptyReport.coverage.unobservedSampleIds.length,
    SEARCH_CHOICE_SAMPLES.length,
  );
  assert.equal(emptyReport.coverage.hasUnequalCoverage, false);

  assert.throws(
    () =>
      buildMatchedTrialsReport({
        expectations: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs("agent-a", " ", "single-pdf-literal", "with-hint", false, []),
        ],
      }),
    /agentVersion must be a non-empty string/,
  );

  assert.throws(
    () =>
      buildMatchedTrialsReport({
        expectations: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs("agent-a", "1.0", "unknown-sample", "with-hint", false, []),
        ],
      }),
    /Unknown sampleId/,
  );

  assert.throws(
    () =>
      buildMatchedTrialsReport({
        expectations: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs("agent-a", "1.0", "single-pdf-literal", "with-hint", false, [
            "tool:pdf-extract",
          ]),
        ],
      }),
    /Cannot record selectedIds when searched is false/,
  );

  const expectations = structuredClone(SEARCH_CHOICE_SAMPLES.slice(0, 2));
  const observations = [
    obs("agent-a", "1.0", expectations[0].id, "without-hint", false, [], {
      trial: "t1",
    }),
    obs("agent-a", "1.0", expectations[0].id, "with-hint", true, [], {
      trial: "t1",
    }),
  ];
  const expectationsBefore = structuredClone(expectations);
  const observationsBefore = structuredClone(observations);

  buildMatchedTrialsReport({ expectations, observations });
  assert.deepEqual(expectations, expectationsBefore);
  assert.deepEqual(observations, observationsBefore);
});
