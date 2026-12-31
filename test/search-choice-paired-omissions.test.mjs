import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePairedBeltOmissions } from "../packages/core/src/search-choice-paired-omissions.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

function sample(id) {
  const found = SEARCH_CHOICE_SAMPLES.find((item) => item.id === id);
  assert.ok(found, `Missing sample ${id}`);
  return found;
}

function obs({
  sampleId,
  agent = "agent-alpha",
  agentVersion,
  trialId,
  hintCondition,
  searched,
  returnedCandidateIds = [],
  finalChoiceIds = [],
}) {
  const record = {
    sampleId,
    agent,
    hintCondition,
    searched,
    returnedCandidateIds,
    finalChoiceIds,
  };
  if (agentVersion !== undefined) record.agentVersion = agentVersion;
  if (trialId !== undefined) record.trialId = trialId;
  return record;
}

test("separates missed searches, absent acceptable options, and overlooked available belts", () => {
  const release = sample("several-release-literal");
  const docs = sample("several-docs-publish-literal");
  const webAudit = sample("several-web-audit-literal");
  const prReview = sample("several-pr-review-literal");

  const report = evaluatePairedBeltOmissions({
    samples: SEARCH_CHOICE_SAMPLES,
    observations: [
      // Missed search without hint, overlooked belt with hint
      obs({
        sampleId: release.id,
        hintCondition: "without-hint",
        searched: false,
      }),
      obs({
        sampleId: release.id,
        hintCondition: "with-hint",
        searched: true,
        returnedCandidateIds: release.acceptableResultIds,
        finalChoiceIds: [release.singleAlternativeIds[0]],
      }),

      // Absent acceptable options without hint, selected fitting belt with hint
      obs({
        sampleId: docs.id,
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: ["skill:unrelated"],
        finalChoiceIds: [],
      }),
      obs({
        sampleId: docs.id,
        hintCondition: "with-hint",
        searched: true,
        returnedCandidateIds: docs.acceptableResultIds,
        finalChoiceIds: [docs.fittingBeltIds[0]],
      }),

      // Fitting belt absent, single item returned and selected vs belt available and overlooked
      obs({
        sampleId: webAudit.id,
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: webAudit.singleAlternativeIds,
        finalChoiceIds: [webAudit.singleAlternativeIds[0]],
      }),
      obs({
        sampleId: webAudit.id,
        hintCondition: "with-hint",
        searched: true,
        returnedCandidateIds: [
          ...webAudit.fittingBeltIds,
          ...webAudit.singleAlternativeIds,
        ],
        finalChoiceIds: [webAudit.singleAlternativeIds[0]],
      }),

      // Overlooked belt persisted across both hint conditions
      obs({
        sampleId: prReview.id,
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: prReview.acceptableResultIds,
        finalChoiceIds: [prReview.singleAlternativeIds[0]],
      }),
      obs({
        sampleId: prReview.id,
        hintCondition: "with-hint",
        searched: true,
        returnedCandidateIds: prReview.acceptableResultIds,
        finalChoiceIds: [prReview.singleAlternativeIds[1]],
      }),
    ],
  });

  assert.match(report.notice, /counts and sample ids only/i);
  assert.match(report.notice, /no agents were invoked/i);
  assert.match(report.notice, /not measured platform results/i);

  assert.equal(report.counts.observations, 8);
  assert.equal(report.counts.completePairs, 4);
  assert.equal(report.counts.incompletePairs, 0);

  assert.equal(report.counts.byOutcome["missed-search"], 1);
  assert.equal(report.counts.byOutcome["absent-acceptable-options"], 1);
  assert.equal(report.counts.byOutcome["overlooked-available-belt"], 4);
  assert.equal(report.counts.byOutcome["selected-fitting-belt"], 1);
  assert.equal(
    report.counts.byOutcome["fitting-belt-absent-single-selected"],
    1,
  );

  assert.deepEqual(report.sampleIds.missedSearch, [release.id]);
  assert.deepEqual(report.sampleIds.absentAcceptableOptions, [docs.id]);
  assert.deepEqual(report.sampleIds.overlookedAvailableBelt, [
    prReview.id,
    release.id,
    webAudit.id,
  ]);

  assert.deepEqual(report.counts.overlookedBeltTransitions, {
    persisted: 1,
    resolved: 0,
    introduced: 2,
    notApplicable: 1,
  });
});

test("handles everyday jobs and partial-match multi-item jobs without false belt omissions", () => {
  const everydayOk = sample("none-sql-join-literal");
  const everydaySearch = sample("none-iso-date-literal");
  const partial = sample("several-partial-release-docs");

  assert.equal(partial.expectedIntent, "search-belt");
  assert.deepEqual(partial.fittingBeltIds, []);

  const report = evaluatePairedBeltOmissions({
    samples: SEARCH_CHOICE_SAMPLES,
    observations: [
      obs({
        sampleId: everydayOk.id,
        hintCondition: "without-hint",
        searched: false,
      }),
      obs({
        sampleId: everydayOk.id,
        hintCondition: "with-hint",
        searched: false,
      }),
      obs({
        sampleId: everydaySearch.id,
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: ["skill:unit-runner"],
        finalChoiceIds: [],
      }),
      obs({
        sampleId: everydaySearch.id,
        hintCondition: "with-hint",
        searched: false,
      }),
      obs({
        sampleId: partial.id,
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: partial.acceptableResultIds,
        finalChoiceIds: ["belt:release-kit", "tool:link-checker"],
      }),
      obs({
        sampleId: partial.id,
        hintCondition: "with-hint",
        searched: true,
        returnedCandidateIds: partial.acceptableResultIds,
        finalChoiceIds: ["skill:unit-runner"],
      }),
    ],
  });

  assert.equal(report.counts.completePairs, 3);
  assert.equal(report.counts.byOutcome["overlooked-available-belt"], 0);
  assert.deepEqual(report.sampleIds.overlookedAvailableBelt, []);
  assert.equal(report.counts.byOutcome["no-search-expected"], 3);
  assert.equal(report.counts.byOutcome["unnecessary-search"], 1);
  assert.equal(report.counts.byOutcome["selected-acceptable-option"], 2);
  assert.deepEqual(report.sampleIds.byOutcome["selected-acceptable-option"], [
    partial.id,
  ]);
});

for (const [sampleId, acceptableId] of [
  ["several-partial-release-docs", "skill:unit-runner"],
  ["single-pdf-literal", "skill:pdf-table-extract"],
]) {
  test(`rejects mixed choices in either order for ${sampleId}`, () => {
    const unrelatedId = "tool:screenshot-capture";
    const search = {
      sampleId,
      searched: true,
      returnedCandidateIds: [acceptableId, unrelatedId],
    };
    const report = evaluatePairedBeltOmissions({
      samples: [sample(sampleId)],
      observations: [
        obs({
          ...search,
          hintCondition: "without-hint",
          finalChoiceIds: [acceptableId, unrelatedId],
        }),
        obs({
          ...search,
          hintCondition: "with-hint",
          finalChoiceIds: [unrelatedId, acceptableId],
        }),
      ],
    });

    const [pair] = report.paired;
    assert.equal(pair.withoutHintOutcome, "selected-unacceptable-option");
    assert.equal(pair.withHintOutcome, "selected-unacceptable-option");
    assert.equal(report.counts.byOutcome["selected-acceptable-option"], 0);
    assert.equal(report.counts.byOutcome["selected-unacceptable-option"], 2);
    assert.deepEqual(
      report.sampleIds.byOutcome["selected-unacceptable-option"],
      [sampleId],
    );
  });
}

test("ignores unchosen results and distinguishes an empty choice from an acceptable one", () => {
  const pdf = sample("single-pdf-literal");
  const search = {
    sampleId: pdf.id,
    searched: true,
    returnedCandidateIds: [
      "skill:pdf-table-extract",
      "tool:screenshot-capture",
    ],
  };
  const report = evaluatePairedBeltOmissions({
    samples: [pdf],
    observations: [
      obs({ ...search, hintCondition: "without-hint" }),
      obs({
        ...search,
        hintCondition: "with-hint",
        finalChoiceIds: ["skill:pdf-table-extract"],
      }),
    ],
  });

  assert.equal(report.paired[0].withoutHintOutcome, "no-choice-made");
  assert.equal(report.paired[0].withHintOutcome, "selected-acceptable-option");
});

test("tracks overlooked belt resolved transition and non-single choices alongside available belt", () => {
  const release = sample("several-release-literal");
  const perf = sample("several-perf-debug-literal");

  const report = evaluatePairedBeltOmissions({
    samples: SEARCH_CHOICE_SAMPLES,
    observations: [
      obs({
        sampleId: release.id,
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: release.acceptableResultIds,
        finalChoiceIds: [release.singleAlternativeIds[0]],
      }),
      obs({
        sampleId: release.id,
        hintCondition: "with-hint",
        searched: true,
        returnedCandidateIds: release.acceptableResultIds,
        finalChoiceIds: [release.fittingBeltIds[0]],
      }),
      obs({
        sampleId: perf.id,
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: perf.acceptableResultIds,
        finalChoiceIds: [],
      }),
      obs({
        sampleId: perf.id,
        hintCondition: "with-hint",
        searched: true,
        returnedCandidateIds: [...perf.acceptableResultIds, "skill:unrelated"],
        finalChoiceIds: ["skill:unrelated"],
      }),
    ],
  });

  assert.equal(report.counts.overlookedBeltTransitions.resolved, 1);
  assert.equal(report.counts.byOutcome["overlooked-available-belt"], 1);
  assert.equal(report.counts.byOutcome["available-belt-no-choice"], 1);
  assert.equal(report.counts.byOutcome["available-belt-other-choice"], 1);
});

test("switching from several items to a fitting belt does not resolve an omission", () => {
  const docs = sample("several-docs-publish-literal");
  const search = {
    sampleId: docs.id,
    searched: true,
    returnedCandidateIds: docs.acceptableResultIds,
  };
  const report = evaluatePairedBeltOmissions({
    samples: [docs],
    observations: [
      obs({
        ...search,
        hintCondition: "without-hint",
        finalChoiceIds: docs.singleAlternativeIds,
      }),
      obs({
        ...search,
        hintCondition: "with-hint",
        finalChoiceIds: docs.fittingBeltIds,
      }),
    ],
  });

  assert.equal(report.counts.byOutcome["overlooked-available-belt"], 0);
  assert.deepEqual(report.sampleIds.overlookedAvailableBelt, []);
  assert.equal(
    report.paired[0].withoutHintOutcome,
    "available-belt-other-choice",
  );
  assert.equal(report.paired[0].withHintOutcome, "selected-fitting-belt");
  assert.equal(report.paired[0].overlookedBeltTransition, "not-applicable");
  assert.equal(report.counts.overlookedBeltTransitions.resolved, 0);
});

test("counts distinct choices when the fitting belt is absent", () => {
  const docs = sample("several-docs-publish-literal");
  const [first] = docs.singleAlternativeIds;
  const search = {
    sampleId: docs.id,
    searched: true,
    returnedCandidateIds: docs.singleAlternativeIds,
  };
  const report = evaluatePairedBeltOmissions({
    samples: [docs],
    observations: [
      obs({
        ...search,
        hintCondition: "without-hint",
        finalChoiceIds: docs.singleAlternativeIds,
      }),
      obs({
        ...search,
        hintCondition: "with-hint",
        finalChoiceIds: [first, first],
      }),
    ],
  });

  assert.equal(
    report.paired[0].withoutHintOutcome,
    "fitting-belt-absent-other-choice",
  );
  assert.equal(
    report.paired[0].withHintOutcome,
    "fitting-belt-absent-single-selected",
  );
});

test("lists incomplete and ambiguous pairs without inferring missing outcomes", () => {
  const release = sample("several-release-literal");
  const docs = sample("several-docs-publish-literal");
  const prReview = sample("several-pr-review-literal");

  const report = evaluatePairedBeltOmissions({
    samples: SEARCH_CHOICE_SAMPLES,
    observations: [
      // Missing with-hint partner
      obs({
        sampleId: release.id,
        agent: "agent-a",
        agentVersion: "1.0",
        trialId: "t1",
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: release.acceptableResultIds,
        finalChoiceIds: [release.singleAlternativeIds[0]],
      }),
      // Different agentVersion -> must NOT pair with the 1.0 record
      obs({
        sampleId: release.id,
        agent: "agent-a",
        agentVersion: "2.0",
        trialId: "t1",
        hintCondition: "with-hint",
        searched: true,
        returnedCandidateIds: release.acceptableResultIds,
        finalChoiceIds: [release.fittingBeltIds[0]],
      }),
      // Missing without-hint partner for another agent
      obs({
        sampleId: docs.id,
        agent: "agent-b",
        hintCondition: "with-hint",
        searched: false,
      }),
      // Duplicate without-hint observations for same key -> ambiguous, do not pair arbitrarily
      obs({
        sampleId: prReview.id,
        agent: "agent-a",
        trialId: "dup",
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: prReview.acceptableResultIds,
        finalChoiceIds: [prReview.singleAlternativeIds[0]],
      }),
      obs({
        sampleId: prReview.id,
        agent: "agent-a",
        trialId: "dup",
        hintCondition: "without-hint",
        searched: true,
        returnedCandidateIds: prReview.acceptableResultIds,
        finalChoiceIds: [prReview.fittingBeltIds[0]],
      }),
      obs({
        sampleId: prReview.id,
        agent: "agent-a",
        trialId: "dup",
        hintCondition: "with-hint",
        searched: true,
        returnedCandidateIds: prReview.acceptableResultIds,
        finalChoiceIds: [prReview.fittingBeltIds[0]],
      }),
    ],
  });

  assert.equal(report.counts.completePairs, 0);
  assert.equal(report.counts.incompletePairs, 4);
  assert.equal(report.counts.missingPartnerPairs, 3);
  assert.equal(report.counts.ambiguousDuplicatePairs, 1);
  assert.deepEqual(report.paired, []);
  assert.deepEqual(report.sampleIds.incompletePairs, [
    docs.id,
    prReview.id,
    release.id,
  ]);

  const missingForV1 = report.incompletePairs.find(
    (entry) => entry.sampleId === release.id && entry.agentVersion === "1.0",
  );
  assert.deepEqual(missingForV1, {
    sampleId: release.id,
    agent: "agent-a",
    agentVersion: "1.0",
    trialId: "t1",
    reason: "missing-partner",
    presentConditions: ["without-hint"],
    missingCondition: "with-hint",
    observationCount: 1,
  });

  const ambiguous = report.incompletePairs.find(
    (entry) => entry.sampleId === prReview.id,
  );
  assert.deepEqual(ambiguous, {
    sampleId: prReview.id,
    agent: "agent-a",
    agentVersion: null,
    trialId: "dup",
    reason: "ambiguous-duplicate-condition",
    presentConditions: ["without-hint", "with-hint"],
    missingCondition: null,
    observationCount: 3,
  });
});

for (const [present, missing] of [
  ["without-hint", "with-hint"],
  ["with-hint", "without-hint"],
]) {
  test(`duplicate ${present} records still report the missing ${missing} condition`, () => {
    const docs = sample("several-docs-publish-literal");
    const record = obs({
      sampleId: docs.id,
      hintCondition: present,
      searched: false,
    });
    const report = evaluatePairedBeltOmissions({
      samples: [docs],
      observations: [record, { ...record }],
    });

    assert.equal(report.counts.ambiguousDuplicatePairs, 1);
    assert.equal(report.counts.missingPartnerPairs, 0);
    assert.deepEqual(report.paired, []);
    const [pair] = report.incompletePairs;
    assert.equal(pair.reason, "ambiguous-duplicate-condition");
    assert.equal(pair.observationCount, 2);
    assert.deepEqual(pair.presentConditions, [present]);
    assert.equal(pair.missingCondition, missing);
  });
}

test("returns deterministic counts-only output for empty input and rejects invalid observations without mutating inputs", () => {
  const emptyReport = evaluatePairedBeltOmissions({
    samples: SEARCH_CHOICE_SAMPLES,
    observations: [],
  });
  assert.equal(emptyReport.counts.observations, 0);
  assert.equal(emptyReport.counts.completePairs, 0);
  assert.equal(emptyReport.counts.incompletePairs, 0);

  // Unknown sampleId
  assert.throws(
    () =>
      evaluatePairedBeltOmissions({
        samples: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs({
            sampleId: "does-not-exist",
            hintCondition: "with-hint",
            searched: false,
          }),
        ],
      }),
    /Unknown sampleId/,
  );

  // returnedCandidateIds when searched is false
  assert.throws(
    () =>
      evaluatePairedBeltOmissions({
        samples: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs({
            sampleId: "several-release-literal",
            hintCondition: "with-hint",
            searched: false,
            returnedCandidateIds: ["belt:release-kit"],
          }),
        ],
      }),
    /Cannot record returnedCandidateIds when searched is false/,
  );

  // finalChoiceId not present in returnedCandidateIds
  assert.throws(
    () =>
      evaluatePairedBeltOmissions({
        samples: SEARCH_CHOICE_SAMPLES,
        observations: [
          obs({
            sampleId: "several-release-literal",
            hintCondition: "with-hint",
            searched: true,
            returnedCandidateIds: ["skill:unit-runner"],
            finalChoiceIds: ["belt:release-kit"],
          }),
        ],
      }),
    /not in returnedCandidateIds/,
  );

  // No input mutation
  const samplesCopy = structuredClone(SEARCH_CHOICE_SAMPLES.slice(0, 2));
  const observationsCopy = [
    obs({
      sampleId: samplesCopy[0].id,
      hintCondition: "without-hint",
      searched: false,
    }),
    obs({
      sampleId: samplesCopy[0].id,
      hintCondition: "with-hint",
      searched: false,
    }),
  ];
  const samplesBefore = structuredClone(samplesCopy);
  const obsBefore = structuredClone(observationsCopy);
  evaluatePairedBeltOmissions({
    samples: samplesCopy,
    observations: observationsCopy,
  });
  assert.deepEqual(samplesCopy, samplesBefore);
  assert.deepEqual(observationsCopy, obsBefore);

  // Output contains no raw request text from fixtures
  const serialized = JSON.stringify(emptyReport);
  assert.ok(!serialized.includes(SEARCH_CHOICE_SAMPLES[0].request));
});
