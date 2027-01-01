import assert from "node:assert/strict";
import test from "node:test";
import { compareSearchHintObservations } from "../experiments/search-hint-observations.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

function obs(
  agent,
  sampleId,
  trial,
  condition,
  searched,
  selectedIds = [],
  note = undefined,
) {
  return {
    agent,
    sampleId,
    trial,
    condition,
    searched,
    selectedIds,
    ...(note !== undefined ? { note } : {}),
  };
}

test("compares paired observations using search-choice samples including house style, partial belts, and single alternatives", () => {
  const observations = [
    // Everyday request: unnecessary search drops with hint
    obs("agent-a", "none-sql-join-literal", "t1", "without-hint", true, []),
    obs("agent-a", "none-sql-join-literal", "t1", "with-hint", false, []),

    // House style: missed search becomes acceptable skill selection
    obs("agent-a", "single-house-style-literal", "t1", "without-hint", false),
    obs("agent-a", "single-house-style-literal", "t1", "with-hint", true, [
      "skill:house-style-lint",
    ]),

    // Fitting belt vs single alternatives: both acceptable
    obs("agent-a", "several-release-literal", "t1", "without-hint", true, [
      "skill:unit-runner",
      "skill:release-notes-guide",
    ]),
    obs("agent-a", "several-release-literal", "t1", "with-hint", true, [
      "belt:release-kit",
    ]),

    // Partial belt sample: unrelated selection without hint, partial belts + single alternative with hint
    obs("agent-a", "several-partial-release-docs", "t1", "without-hint", true, [
      "skill:dep-audit",
    ]),
    obs("agent-a", "several-partial-release-docs", "t1", "with-hint", true, [
      "belt:release-kit",
      "belt:docs-publish-kit",
      "tool:link-checker",
    ]),
  ];

  const report = compareSearchHintObservations({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });

  assert.match(report.metadata.syntheticNotice, /verify calculations only/i);
  assert.equal(report.metadata.sampleCount, SEARCH_CHOICE_SAMPLES.length);
  assert.equal(report.metadata.observationCount, observations.length);
  assert.equal(report.metadata.agentCount, 1);

  assert.equal(report.pairedEntries.length, 4);
  assert.equal(report.unpaired.length, 0);
  assert.equal(
    report.missingSampleIds.length,
    SEARCH_CHOICE_SAMPLES.length - 4,
  );
  assert.ok(report.missingSampleIds.includes("none-iso-date-literal"));

  const agentA = report.agents[0];
  assert.equal(agentA.agent, "agent-a");
  assert.equal(agentA.pairedCount, 4);
  assert.equal(agentA.unpairedCount, 0);

  // Without hint:
  // searchFrequency: 3/4 (sql-join, release, partial-release-docs)
  // missedSearches: 1/3 (house-style)
  // unnecessarySearches: 1/1 (sql-join)
  // acceptableSelections: 1/3 (release single alternatives; house-style missed; partial selected dep-audit)
  assert.deepEqual(agentA.paired.withoutHint.searchFrequency, {
    count: 3,
    denominator: 4,
    rate: 0.75,
  });
  assert.deepEqual(agentA.paired.withoutHint.missedSearches, {
    count: 1,
    denominator: 3,
    rate: 1 / 3,
  });
  assert.deepEqual(agentA.paired.withoutHint.unnecessarySearches, {
    count: 1,
    denominator: 1,
    rate: 1,
  });
  assert.deepEqual(agentA.paired.withoutHint.acceptableSelections, {
    count: 1,
    denominator: 3,
    rate: 1 / 3,
  });

  // With hint:
  // searchFrequency: 3/4 (house-style, release, partial-release-docs)
  // missedSearches: 0/3
  // unnecessarySearches: 0/1
  // acceptableSelections: 3/3
  assert.deepEqual(agentA.paired.withHint.searchFrequency, {
    count: 3,
    denominator: 4,
    rate: 0.75,
  });
  assert.deepEqual(agentA.paired.withHint.missedSearches, {
    count: 0,
    denominator: 3,
    rate: 0,
  });
  assert.deepEqual(agentA.paired.withHint.unnecessarySearches, {
    count: 0,
    denominator: 1,
    rate: 0,
  });
  assert.deepEqual(agentA.paired.withHint.acceptableSelections, {
    count: 3,
    denominator: 3,
    rate: 1,
  });

  assert.equal(agentA.paired.changes.searchFrequency.delta, 0);
  assert.equal(agentA.paired.changes.missedSearches.delta, -1 / 3);
  assert.equal(agentA.paired.changes.unnecessarySearches.delta, -1);
  assert.equal(agentA.paired.changes.acceptableSelections.delta, 1 - 1 / 3);

  // Check selection flags on paired entries
  const releasePair = report.pairedEntries.find(
    (entry) => entry.sampleId === "several-release-literal",
  );
  assert.equal(
    releasePair.evaluation.withoutHint.selectedSingleAlternative,
    true,
  );
  assert.equal(releasePair.evaluation.withoutHint.selectedFittingBelt, false);
  assert.equal(releasePair.evaluation.withHint.selectedFittingBelt, true);
  assert.equal(releasePair.evaluation.withHint.acceptableSelection, true);

  const partialPair = report.pairedEntries.find(
    (entry) => entry.sampleId === "several-partial-release-docs",
  );
  assert.deepEqual(partialPair.evaluation.withoutHint.invalidSelectedIds, [
    "skill:dep-audit",
  ]);
  assert.equal(partialPair.evaluation.withoutHint.acceptableSelection, false);
  assert.equal(partialPair.evaluation.withHint.selectedPartialBelt, true);
  assert.equal(partialPair.evaluation.withHint.selectedSingleAlternative, true);
  assert.equal(partialPair.evaluation.withHint.selectedFittingBelt, false);
  assert.equal(partialPair.evaluation.withHint.acceptableSelection, true);

  // House-style topic slice includes house-style, release, and partial-release-docs
  assert.equal(
    agentA.pairedByTopic["house-style"].withoutHint.missedSearches.denominator,
    3,
  );
  assert.equal(
    agentA.pairedByTopic["house-style"].withHint.acceptableSelections.count,
    3,
  );
});

test("does not classify an unacceptable belt as a partial-belt selection", () => {
  const report = compareSearchHintObservations({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations: [
      obs(
        "agent-a",
        "several-partial-release-docs",
        "t1",
        "without-hint",
        true,
      ),
      obs("agent-a", "several-partial-release-docs", "t1", "with-hint", true, [
        "belt:perf-debug-kit",
      ]),
    ],
  });

  const evaluation = report.pairedEntries[0].evaluation.withHint;
  assert.deepEqual(evaluation.invalidSelectedIds, ["belt:perf-debug-kit"]);
  assert.equal(evaluation.selectedPartialBelt, false);
});

test("keeps unpaired and missing observations visible and excludes them from paired changes", () => {
  const observations = [
    // Paired trial on house style
    obs("agent-a", "single-house-style-literal", "t1", "without-hint", false),
    obs("agent-a", "single-house-style-literal", "t1", "with-hint", true, [
      "skill:house-style-lint",
    ]),

    // Unpaired trials: different conditions and different agents
    obs("agent-a", "none-sql-join-literal", "t1", "with-hint", true, []),
    obs("agent-a", "single-pdf-literal", "t1", "without-hint", false),
    obs("agent-b", "single-contrast-literal", "t1", "with-hint", true, [
      "tool:contrast-check",
    ]),
  ];

  const report = compareSearchHintObservations({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });

  // Only 1 paired entry overall (agent-a, single-house-style-literal, t1)
  assert.equal(report.pairedEntries.length, 1);
  assert.equal(report.unpaired.length, 3);
  assert.deepEqual(
    report.unpaired.map((entry) => [
      entry.agent,
      entry.sampleId,
      entry.trial,
      entry.presentCondition,
      entry.missingCondition,
    ]),
    [
      ["agent-a", "none-sql-join-literal", "t1", "with-hint", "without-hint"],
      ["agent-a", "single-pdf-literal", "t1", "without-hint", "with-hint"],
      ["agent-b", "single-contrast-literal", "t1", "with-hint", "without-hint"],
    ],
  );

  // Paired metrics exclude all unpaired observations
  assert.deepEqual(report.overall.paired.withoutHint.searchFrequency, {
    count: 0,
    denominator: 1,
    rate: 0,
  });
  assert.deepEqual(report.overall.paired.withHint.searchFrequency, {
    count: 1,
    denominator: 1,
    rate: 1,
  });
  assert.deepEqual(report.overall.paired.withoutHint.unnecessarySearches, {
    count: 0,
    denominator: 0,
    rate: null,
  });
  assert.deepEqual(report.overall.paired.withHint.unnecessarySearches, {
    count: 0,
    denominator: 0,
    rate: null,
  });
  assert.equal(report.overall.paired.changes.unnecessarySearches.delta, null);

  // allObserved keeps unequal denominators visible per condition
  assert.deepEqual(report.overall.allObserved.withoutHint.searchFrequency, {
    count: 0,
    denominator: 2,
    rate: 0,
  });
  assert.deepEqual(report.overall.allObserved.withHint.searchFrequency, {
    count: 3,
    denominator: 3,
    rate: 1,
  });
  assert.deepEqual(report.overall.allObserved.withHint.unnecessarySearches, {
    count: 1,
    denominator: 1,
    rate: 1,
  });

  // Agent B has 0 paired trials and 1 unpaired trial
  const agentB = report.agents.find((a) => a.agent === "agent-b");
  assert.ok(agentB);
  assert.equal(agentB.pairedCount, 0);
  assert.equal(agentB.unpairedCount, 1);
  assert.equal(agentB.paired.changes.searchFrequency.delta, null);
  assert.equal(agentB.allObserved.withHint.acceptableSelections.count, 1);
  assert.equal(agentB.allObserved.withHint.acceptableSelections.denominator, 1);
  assert.equal(agentB.allObserved.withoutHint.observationCount, 0);
});

test("handles no observations cleanly", () => {
  const report = compareSearchHintObservations({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations: [],
  });

  assert.equal(report.metadata.sampleCount, SEARCH_CHOICE_SAMPLES.length);
  assert.equal(report.metadata.observationCount, 0);
  assert.equal(report.metadata.agentCount, 0);
  assert.deepEqual(report.agents, []);
  assert.deepEqual(report.pairedEntries, []);
  assert.deepEqual(report.unpaired, []);
  assert.equal(report.missingSampleIds.length, SEARCH_CHOICE_SAMPLES.length);

  assert.deepEqual(report.overall.paired.withoutHint.searchFrequency, {
    count: 0,
    denominator: 0,
    rate: null,
  });
  assert.deepEqual(report.overall.paired.withHint.acceptableSelections, {
    count: 0,
    denominator: 0,
    rate: null,
  });
  assert.equal(report.overall.paired.changes.missedSearches.delta, null);
  assert.equal(report.overall.paired.changes.unnecessarySearches.delta, null);
  assert.equal(report.overall.paired.changes.acceptableSelections.delta, null);
});

test("reports opposite changes for two agents separately while pooled overall cancels out", () => {
  const observations = [
    // Agent A improves with the hint
    obs("agent-a", "none-sql-join-literal", "t1", "without-hint", true, []),
    obs("agent-a", "none-sql-join-literal", "t1", "with-hint", false, []),
    obs("agent-a", "single-house-style-literal", "t1", "without-hint", false),
    obs("agent-a", "single-house-style-literal", "t1", "with-hint", true, [
      "skill:house-style-lint",
    ]),

    // Agent B moves in the exact opposite direction with the hint
    obs("agent-b", "none-sql-join-literal", "t1", "without-hint", false, []),
    obs("agent-b", "none-sql-join-literal", "t1", "with-hint", true, []),
    obs("agent-b", "single-house-style-literal", "t1", "without-hint", true, [
      "skill:house-style-lint",
    ]),
    obs("agent-b", "single-house-style-literal", "t1", "with-hint", false),
  ];

  const report = compareSearchHintObservations({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
  });

  const agentA = report.agents.find((a) => a.agent === "agent-a");
  const agentB = report.agents.find((a) => a.agent === "agent-b");
  assert.ok(agentA && agentB);

  assert.equal(agentA.paired.changes.missedSearches.delta, -1);
  assert.equal(agentA.paired.changes.unnecessarySearches.delta, -1);
  assert.equal(agentA.paired.changes.acceptableSelections.delta, 1);

  assert.equal(agentB.paired.changes.missedSearches.delta, 1);
  assert.equal(agentB.paired.changes.unnecessarySearches.delta, 1);
  assert.equal(agentB.paired.changes.acceptableSelections.delta, -1);

  // Pooled overall shows zero net change, proving per-agent reporting matters
  assert.equal(report.overall.paired.changes.missedSearches.delta, 0);
  assert.equal(report.overall.paired.changes.unnecessarySearches.delta, 0);
  assert.equal(report.overall.paired.changes.acceptableSelections.delta, 0);
});

test("rejects duplicate trials and invalid observation or expectation inputs", () => {
  assert.throws(
    () =>
      compareSearchHintObservations({
        expectations: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs("agent-a", "single-pdf-literal", "t1", "without-hint", false),
          obs("agent-a", "single-pdf-literal", "t1", "without-hint", true, [
            "tool:pdf-extract",
          ]),
        ],
      }),
    /Duplicate trial observation.*agent-a.*single-pdf-literal.*t1.*without-hint/,
  );

  assert.throws(
    () =>
      compareSearchHintObservations({
        expectations: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs("agent-a", "unknown-sample-id", "t1", "with-hint", false),
        ],
      }),
    /Unknown sampleId/,
  );

  assert.throws(
    () =>
      compareSearchHintObservations({
        expectations: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs("agent-a", "single-pdf-literal", "t1", "with-hint", false, [
            "tool:pdf-extract",
          ]),
        ],
      }),
    /Cannot record selectedIds when searched is false/,
  );

  assert.throws(
    () =>
      compareSearchHintObservations({
        expectations: [
          {
            id: "dup-sample",
            expectedIntent: "no-search",
            topics: ["everyday"],
            acceptableResultIds: [],
          },
          {
            id: "dup-sample",
            expectedIntent: "no-search",
            topics: ["everyday"],
            acceptableResultIds: [],
          },
        ],
        observations: [],
      }),
    /Duplicate expectation sample id/,
  );

  assert.throws(
    () =>
      compareSearchHintObservations({
        expectations: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs("agent-a", "single-pdf-literal", " ", "with-hint", false),
        ],
      }),
    /observation\.trial must be a non-empty string/,
  );

  assert.throws(
    () =>
      compareSearchHintObservations({
        expectations: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs("agent-a", "single-pdf-literal", "t1", "other", false),
        ],
      }),
    /Invalid condition/,
  );
});

test("does not mutate caller input arrays or objects", () => {
  const expectations = structuredClone(SEARCH_CHOICE_SAMPLES.slice(0, 2));
  const observations = [
    obs("agent-a", expectations[0].id, "t1", "without-hint", false),
    obs("agent-a", expectations[0].id, "t1", "with-hint", true, []),
  ];
  const expectationsBefore = structuredClone(expectations);
  const observationsBefore = structuredClone(observations);

  const report = compareSearchHintObservations({ expectations, observations });
  assert.equal(report.pairedEntries.length, 1);
  assert.deepEqual(expectations, expectationsBefore);
  assert.deepEqual(observations, observationsBefore);
});
