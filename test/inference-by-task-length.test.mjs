import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureInferenceByTaskLength } from "../packages/core/src/inference-by-task-length.ts";

const entry = (overrides = {}) => ({
  id: "skill:synthetic",
  name: "Example helper",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

function assertArithmeticInvariants(report) {
  let expected = 0;
  let exact = 0;
  let shorterPrefix = 0;
  let missing = 0;
  for (let i = 0; i < report.byLength.length; i++) {
    const bucket = report.byLength[i];
    assert.equal(
      bucket.expected,
      bucket.exact + bucket.shorterPrefix + bucket.missing,
    );
    if (i > 0) {
      assert.ok(bucket.objectWords > report.byLength[i - 1].objectWords);
    }
    expected += bucket.expected;
    exact += bucket.exact;
    shorterPrefix += bucket.shorterPrefix;
    missing += bucket.missing;
  }
  assert.deepEqual(report.total, { expected, exact, shorterPrefix, missing });
}

test("empty input returns zeroed report", () => {
  const report = measureInferenceByTaskLength([]);
  assert.deepEqual(report, {
    byLength: [],
    total: { expected: 0, exact: 0, shorterPrefix: 0, missing: 0 },
    unmatchedPredictions: 0,
    unlabelled: 0,
    stated: 0,
    emptyPredicted: 0,
  });
  assertArithmeticInvariants(report);
});

test("reports exact matches, shorter prefixes, and missing predictions by expected object word count", () => {
  const examples = [
    {
      // 1-word exact match
      entry: entry({
        id: "skill:exact-1",
        description: "Checks links.",
      }),
      tasks: [{ verb: "check", object: "links" }],
    },
    {
      // 4-word exact match
      entry: entry({
        id: "skill:exact-4",
        description: "Converts PDF files to text.",
      }),
      tasks: [{ verb: "convert", object: "PDF files to text" }],
    },
    {
      // 5-word expected object where inferFields stops before "when" -> 2-word shorter prefix
      entry: entry({
        id: "skill:prefix-when",
        description: "Builds release notes when publishing new versions.",
      }),
      tasks: [
        {
          verb: "build",
          object: "release notes when publishing new versions",
        },
      ],
    },
    {
      // 5-word expected object where inferFields stops before comma -> 2-word shorter prefix
      entry: entry({
        id: "skill:prefix-comma",
        description: "Converts PDF files, preserving inline tables.",
      }),
      tasks: [
        { verb: "convert", object: "PDF files preserving inline tables" },
      ],
    },
    {
      // 9-word object exceeds inferFields 8-word cap -> empty prediction -> missing
      entry: entry({
        id: "skill:too-long",
        description:
          "Summarizes long quarterly engineering status reports across all regional teams.",
      }),
      tasks: [
        {
          verb: "summarize",
          object:
            "long quarterly engineering status reports across all regional teams",
        },
      ],
    },
  ];

  // Confirm synthetic assumptions match current inferFields output without modifying rules.
  assert.deepEqual(
    inferFields(structuredClone(examples[2].entry)).tasks?.value,
    [{ verb: "build", object: "release notes" }],
  );
  assert.deepEqual(
    inferFields(structuredClone(examples[3].entry)).tasks?.value,
    [{ verb: "convert", object: "PDF files" }],
  );
  assert.equal(
    inferFields(structuredClone(examples[4].entry)).tasks,
    undefined,
  );

  const report = measureInferenceByTaskLength(examples);
  assertArithmeticInvariants(report);
  assert.deepEqual(report, {
    byLength: [
      { objectWords: 1, expected: 1, exact: 1, shorterPrefix: 0, missing: 0 },
      { objectWords: 4, expected: 1, exact: 1, shorterPrefix: 0, missing: 0 },
      { objectWords: 5, expected: 1, exact: 0, shorterPrefix: 1, missing: 0 },
      { objectWords: 6, expected: 1, exact: 0, shorterPrefix: 1, missing: 0 },
      { objectWords: 9, expected: 1, exact: 0, shorterPrefix: 0, missing: 1 },
    ],
    total: { expected: 5, exact: 2, shorterPrefix: 2, missing: 1 },
    unmatchedPredictions: 0,
    unlabelled: 0,
    stated: 0,
    emptyPredicted: 1,
  });
});

test("never credits the same prediction twice when exact and shorter-prefix targets share a verb", () => {
  const examples = [
    {
      // inferFields produces only one task: { verb: "convert", object: "PDF files" }
      entry: entry({
        id: "skill:no-double-credit",
        description: "Converts PDF files.",
      }),
      // Put the longer expected task first to verify exact matching runs before prefix matching.
      tasks: [
        { verb: "convert", object: "PDF files to text" },
        { verb: "convert", object: "PDF files" },
      ],
    },
  ];

  const report = measureInferenceByTaskLength(examples);
  assertArithmeticInvariants(report);
  assert.deepEqual(report, {
    byLength: [
      { objectWords: 2, expected: 1, exact: 1, shorterPrefix: 0, missing: 0 },
      { objectWords: 4, expected: 1, exact: 0, shorterPrefix: 0, missing: 1 },
    ],
    total: { expected: 2, exact: 1, shorterPrefix: 0, missing: 1 },
    unmatchedPredictions: 0,
    unlabelled: 0,
    stated: 0,
    emptyPredicted: 0,
  });
});

test("handles repeated verbs with overlapping prefixes without double counting predictions", () => {
  const examples = [
    {
      // Two expected tasks share the same verb and prefix; only one prediction exists.
      entry: entry({
        id: "skill:one-prefix-two-targets",
        description: "Checks links.",
      }),
      tasks: [
        { verb: "check", object: "links in markdown" },
        { verb: "check", object: "links in html" },
      ],
    },
    {
      // Two predictions share the same verb; exact matches shorter target, longest prefix matches longer target.
      entry: entry({
        id: "skill:repeated-verb-two-predictions",
        description: "Checks links. Checks links in docs.",
      }),
      tasks: [
        { verb: "check", object: "links in docs and code" },
        { verb: "check", object: "links in docs" },
      ],
    },
  ];

  const report = measureInferenceByTaskLength(examples);
  assertArithmeticInvariants(report);
  assert.deepEqual(report, {
    byLength: [
      { objectWords: 3, expected: 3, exact: 1, shorterPrefix: 1, missing: 1 },
      { objectWords: 5, expected: 1, exact: 0, shorterPrefix: 1, missing: 0 },
    ],
    total: { expected: 4, exact: 1, shorterPrefix: 2, missing: 1 },
    unmatchedPredictions: 0,
    unlabelled: 0,
    stated: 0,
    emptyPredicted: 0,
  });
});

test("treats unrelated objects and wrong verbs as missing rather than shorter prefixes", () => {
  const examples = [
    {
      // Same verb, unrelated object.
      entry: entry({
        id: "skill:unrelated-object",
        description: "Converts audio files.",
      }),
      tasks: [{ verb: "convert", object: "PDF files to text" }],
    },
    {
      // Different verb, matching object prefix.
      entry: entry({
        id: "skill:wrong-verb",
        description: "Extracts PDF files.",
      }),
      tasks: [{ verb: "convert", object: "PDF files to text" }],
    },
    {
      // Predicted object is longer than expected (not a shorter prefix).
      entry: entry({
        id: "skill:longer-predicted",
        description: "Converts PDF files to plain text.",
      }),
      tasks: [{ verb: "convert", object: "PDF files" }],
    },
  ];

  const report = measureInferenceByTaskLength(examples);
  assertArithmeticInvariants(report);
  assert.deepEqual(report, {
    byLength: [
      { objectWords: 2, expected: 1, exact: 0, shorterPrefix: 0, missing: 1 },
      { objectWords: 4, expected: 2, exact: 0, shorterPrefix: 0, missing: 2 },
    ],
    total: { expected: 3, exact: 0, shorterPrefix: 0, missing: 3 },
    unmatchedPredictions: 3,
    unlabelled: 0,
    stated: 0,
    emptyPredicted: 0,
  });
});

test("excludes source-stated tasks from inferred accuracy and does not mutate input entries", () => {
  const statedWithLabels = entry({
    id: "skill:stated-labelled",
    description: "Converts PDF files.",
    tasks: {
      value: [{ verb: "convert", object: "PDF files to text" }],
      origin: "stated",
    },
  });
  const statedWithoutLabels = entry({
    id: "skill:stated-unlabelled",
    tasks: {
      value: [{ verb: "check", object: "links" }],
      origin: "stated",
    },
  });
  const workedOutInput = entry({
    id: "skill:worked-out-recomputed",
    description: "Checks links.",
    tasks: {
      value: [{ verb: "audit", object: "stale cached guess" }],
      origin: "worked-out",
    },
  });
  const snapshot = structuredClone({
    statedWithLabels,
    statedWithoutLabels,
    workedOutInput,
  });

  const report = measureInferenceByTaskLength([
    {
      entry: statedWithLabels,
      tasks: [{ verb: "convert", object: "PDF files to text" }],
    },
    {
      entry: statedWithoutLabels,
    },
    {
      entry: workedOutInput,
      tasks: [{ verb: "check", object: "links" }],
    },
  ]);

  assertArithmeticInvariants(report);
  assert.deepEqual(report, {
    byLength: [
      { objectWords: 1, expected: 1, exact: 1, shorterPrefix: 0, missing: 0 },
    ],
    total: { expected: 1, exact: 1, shorterPrefix: 0, missing: 0 },
    unmatchedPredictions: 0,
    unlabelled: 0,
    stated: 2,
    emptyPredicted: 0,
  });
  assert.deepEqual(
    { statedWithLabels, statedWithoutLabels, workedOutInput },
    snapshot,
  );
});

test("counts unlabelled entries, empty predictions, and explicitly empty expected lists", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:unlabelled",
        description: "Checks links.",
      }),
    },
    {
      entry: entry({
        id: "skill:empty-both",
        description: "No imperative task sentence here.",
      }),
      tasks: [],
    },
    {
      entry: entry({
        id: "skill:empty-expected-extra-predicted",
        description: "Checks links.",
      }),
      tasks: [],
    },
    {
      entry: entry({
        id: "skill:empty-predicted-nonzero-expected",
        description: "No imperative task sentence here.",
      }),
      tasks: [{ verb: "check", object: "links" }],
    },
  ];

  const report = measureInferenceByTaskLength(examples);
  assertArithmeticInvariants(report);
  assert.deepEqual(report, {
    byLength: [
      { objectWords: 1, expected: 1, exact: 0, shorterPrefix: 0, missing: 1 },
    ],
    total: { expected: 1, exact: 0, shorterPrefix: 0, missing: 1 },
    unmatchedPredictions: 1,
    unlabelled: 1,
    stated: 0,
    emptyPredicted: 2,
  });
});

test("normalizes case, punctuation, and extra whitespace when matching tasks", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:normalized-exact",
        description: "Converts PDF files to text.",
      }),
      tasks: [{ verb: "  CONVERT ", object: "pdf   files, to   TEXT!" }],
    },
  ];

  const report = measureInferenceByTaskLength(examples);
  assertArithmeticInvariants(report);
  assert.deepEqual(report, {
    byLength: [
      { objectWords: 4, expected: 1, exact: 1, shorterPrefix: 0, missing: 0 },
    ],
    total: { expected: 1, exact: 1, shorterPrefix: 0, missing: 0 },
    unmatchedPredictions: 0,
    unlabelled: 0,
    stated: 0,
    emptyPredicted: 0,
  });
});
