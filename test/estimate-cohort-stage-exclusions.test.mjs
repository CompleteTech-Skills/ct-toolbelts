import test from "node:test";
import assert from "node:assert/strict";
import {
  compareMatchedSourceCohort,
  compareMatchedSourceCohortDetailed,
} from "../packages/core/src/estimate-matched-source-cohort.ts";

const ALPHA = "synthetic:alpha";
const BETA = "synthetic:beta";
const GAMMA = "synthetic:gamma";

const row = (source, id, context, measuredTokens, stage, textKind) => ({
  source,
  id,
  context,
  measuredTokens,
  stage,
  textKind,
});

test("distinguishes excluded skill summary and expanded instructions sharing the same id", () => {
  // Synthetic fixtures demonstrate arithmetic only; no accuracy claim is made.
  const summaryText = "name: synthetic-skill"; // 21 code points -> ceil(21/4) = 6
  const expandedText = "synthetic expanded body 😀!"; // 26 code points -> ceil(26/4) = 7
  const expandedAltText = "synthetic expanded body 😀?"; // 26 code points -> ceil(26/4) = 7 (different text, equal estimate)

  const observations = [
    row(ALPHA, "skill-1", summaryText, 6, "listed", "skill-summary"),
    row(BETA, "skill-1", summaryText, null, "listed", "skill-summary"),
    row(ALPHA, "skill-1", expandedText, 7, "used", "skill-instructions"),
    row(BETA, "skill-1", expandedAltText, 7, "used", "skill-instructions"),
  ];

  const detailed = compareMatchedSourceCohortDetailed(observations, [
    BETA,
    ALPHA,
  ]);
  const compact = compareMatchedSourceCohort(observations, [BETA, ALPHA]);

  assert.deepEqual(compact.sources, detailed.sources);
  assert.deepEqual(compact.excluded, detailed.excluded);
  assert.deepEqual(compact.excluded, [
    { id: "skill-1", reason: "missing-measurement" },
    { id: "skill-1", reason: "changed-text" },
  ]);

  assert.deepEqual(detailed.excludedDetails, [
    {
      id: "skill-1",
      stage: "listed",
      textKind: "skill-summary",
      reason: "missing-measurement",
      absentSources: [],
      unmeasuredSources: [BETA],
      repeatedSources: [],
      textDiffers: false,
    },
    {
      id: "skill-1",
      stage: "used",
      textKind: "skill-instructions",
      reason: "changed-text",
      absentSources: [],
      unmeasuredSources: [],
      repeatedSources: [],
      textDiffers: true,
    },
  ]);

  assert.deepEqual(detailed.sources, [
    {
      source: ALPHA,
      commonCohort: {
        itemCount: 0,
        meanAbsoluteError: null,
        meanSignedError: null,
      },
      allObservations: {
        sampleCount: 2,
        unknownCount: 0,
        meanAbsoluteError: 0,
        meanSignedError: 0,
      },
    },
    {
      source: BETA,
      commonCohort: {
        itemCount: 0,
        meanAbsoluteError: null,
        meanSignedError: null,
      },
      allObservations: {
        sampleCount: 1,
        unknownCount: 1,
        meanAbsoluteError: 0,
        meanSignedError: 0,
      },
    },
  ]);

  const serialized = JSON.stringify(detailed);
  for (const body of [summaryText, expandedText, expandedAltText]) {
    assert.equal(serialized.includes(body), false);
  }
  assert.equal(serialized.includes('"context"'), false);
});

test("reports absent, unmeasured, and repeated sources for partial and full tool definitions", () => {
  // Synthetic partial vs full tool definitions for the same tool id.
  const partialDef = "tool:a"; // 6 code points -> 2
  const fullDef = "tool:a schema {x:1}"; // 19 code points -> 5

  const observations = [
    row(ALPHA, "tool-a", partialDef, 0, "lookup", "partial-tool-definition"),
    row(BETA, "tool-a", partialDef, 2, "lookup", "partial-tool-definition"),
    // GAMMA is absent from partial-tool-definition.
    row(ALPHA, "tool-a", fullDef, 5, "loaded", "full-tool-definition"),
    row(ALPHA, "tool-a", fullDef, 4, "loaded", "full-tool-definition"),
    row(BETA, "tool-a", fullDef, null, "loaded", "full-tool-definition"),
    // GAMMA is absent from full-tool-definition.
  ];

  const detailed = compareMatchedSourceCohortDetailed(observations, [
    GAMMA,
    BETA,
    ALPHA,
  ]);

  assert.deepEqual(detailed.excludedDetails, [
    {
      id: "tool-a",
      stage: "loaded",
      textKind: "full-tool-definition",
      reason: "ambiguous-repeat",
      absentSources: [GAMMA],
      unmeasuredSources: [BETA],
      repeatedSources: [ALPHA],
      textDiffers: false,
    },
    {
      id: "tool-a",
      stage: "lookup",
      textKind: "partial-tool-definition",
      reason: "missing-measurement",
      absentSources: [GAMMA],
      unmeasuredSources: [],
      repeatedSources: [],
      textDiffers: false,
    },
  ]);

  assert.equal(JSON.stringify(detailed).includes(partialDef), false);
  assert.equal(JSON.stringify(detailed).includes(fullDef), false);
  assert.equal(JSON.stringify(detailed).includes('"context"'), false);
});

test("keeps equal estimates for different texts excluded and handles measured zero with code point rounding", () => {
  // Equal estimate (ceil(5/4) = 2) for distinct 5-code-point texts including surrogate pairs.
  const textOne = "a\u{10437}bcd"; // 5 code points -> 2
  const textTwo = "e\u{10437}fgh"; // 5 code points -> 2
  const sharedText = "😀😀😀😀😀"; // 5 code points -> 2

  const observations = [
    row(ALPHA, "eq-est", textOne, 2, "used", "skill-instructions"),
    row(BETA, "eq-est", textTwo, 2, "used", "skill-instructions"),
    row(ALPHA, "zero-ok", sharedText, 0, "loaded", "full-tool-definition"),
    row(BETA, "zero-ok", sharedText, 1, "loaded", "full-tool-definition"),
    row(ALPHA, "zero-miss", sharedText, 0, "listed", "skill-summary"),
    row(BETA, "zero-miss", sharedText, undefined, "listed", "skill-summary"),
  ];

  const forward = compareMatchedSourceCohortDetailed(observations, [
    ALPHA,
    BETA,
  ]);
  const reversed = compareMatchedSourceCohortDetailed(
    [...observations].reverse(),
    [BETA, ALPHA],
  );

  assert.deepEqual(forward, reversed);
  assert.deepEqual(forward.excludedDetails, [
    {
      id: "eq-est",
      stage: "used",
      textKind: "skill-instructions",
      reason: "changed-text",
      absentSources: [],
      unmeasuredSources: [],
      repeatedSources: [],
      textDiffers: true,
    },
    {
      id: "zero-miss",
      stage: "listed",
      textKind: "skill-summary",
      reason: "missing-measurement",
      absentSources: [],
      unmeasuredSources: [BETA],
      repeatedSources: [],
      textDiffers: false,
    },
  ]);

  // Common cohort has only "zero-ok" (estimate 2):
  //   ALPHA: signed = 2 - 0 = 2, abs = 2
  //   BETA:  signed = 2 - 1 = 1, abs = 1
  assert.deepEqual(
    forward.sources.map(({ source, commonCohort, allObservations }) => ({
      source,
      commonCohort,
      allObservations,
    })),
    [
      {
        source: ALPHA,
        commonCohort: {
          itemCount: 1,
          meanAbsoluteError: 2,
          meanSignedError: 2,
        },
        allObservations: {
          sampleCount: 3,
          unknownCount: 0,
          meanAbsoluteError: 4 / 3,
          meanSignedError: 4 / 3,
        },
      },
      {
        source: BETA,
        commonCohort: {
          itemCount: 1,
          meanAbsoluteError: 1,
          meanSignedError: 1,
        },
        allObservations: {
          sampleCount: 2,
          unknownCount: 1,
          meanAbsoluteError: 0.5,
          meanSignedError: 0.5,
        },
      },
    ],
  );

  const serialized = JSON.stringify(forward);
  for (const body of [textOne, textTwo, sharedText]) {
    assert.equal(serialized.includes(body), false);
  }
  assert.equal(serialized.includes('"context"'), false);
});

test("reordering observations preserves detailed output and rejects invalid sources", () => {
  const observations = [
    row(ALPHA, "same", "abcd", 1, "b", "skill-summary"),
    row(BETA, "same", "abcd", null, "b", "skill-summary"),
    row(ALPHA, "same", "abcd", 1, "a", "skill-summary"),
    row(BETA, "same", "abcd", 1, "a", "skill-summary"),
    row(ALPHA, "same", "abcd", 1, "a", "full-tool-definition"),
    row(ALPHA, "same", "abcd", 1, "a", "full-tool-definition"),
    row(BETA, "same", "abcd", 1, "a", "full-tool-definition"),
  ];

  const first = compareMatchedSourceCohortDetailed(observations, [ALPHA, BETA]);
  const second = compareMatchedSourceCohortDetailed(
    [...observations].reverse(),
    [BETA, ALPHA],
  );
  assert.deepEqual(first, second);
  assert.throws(
    () => compareMatchedSourceCohortDetailed(observations, [ALPHA]),
    TypeError,
  );
  assert.throws(
    () => compareMatchedSourceCohortDetailed(observations, [ALPHA, ALPHA]),
    TypeError,
  );
  assert.throws(
    () =>
      compareMatchedSourceCohortDetailed(
        [row(GAMMA, "x", "abcd", 1, "a", "skill-summary")],
        [ALPHA, BETA],
      ),
    TypeError,
  );
});
