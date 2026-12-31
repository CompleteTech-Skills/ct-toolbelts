import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureInferenceNameFallbackAccuracy } from "../packages/core/src/inference-name-fallback-accuracy.ts";

function entry(id, name, description) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

const examples = [
  {
    entry: entry("missing-right", "Check Invoice Totals"),
    tasks: [{ verb: "check", object: "Invoice Totals" }],
  },
  {
    entry: entry("missing-wrong", "Build Invoice Totals"),
    tasks: [{ verb: "check", object: "Invoice Totals" }],
  },
  {
    entry: entry(
      "unusable-right",
      "Check Invoice Totals",
      "A helpful utility.",
    ),
    tasks: [{ verb: "check", object: "Invoice Totals" }],
  },
  {
    entry: entry("unusable-empty", "Helpful skill", "A helpful utility."),
    tasks: [{ verb: "check", object: "Invoice Totals" }],
  },
  {
    entry: entry(
      "description-wins",
      "Build Invoice Totals",
      "Checks invoice totals.",
    ),
    tasks: [{ verb: "check", object: "invoice totals" }],
  },
  { entry: entry("missing-unlabelled", "Check Invoice Totals") },
];

test("groups task results by description evidence and isolates name fallback", () => {
  const report = measureInferenceNameFallbackAccuracy(examples);

  assert.equal(report.sampleSize, 6);
  assert.deepEqual(report.groups["missing-description"], {
    listings: 3,
    fullEntry: { correct: 1, incorrect: 1, abstentions: 0, unlabelled: 1 },
    neutralName: { correct: 0, incorrect: 0, abstentions: 2, unlabelled: 1 },
  });
  assert.deepEqual(report.groups["unusable-description"], {
    listings: 2,
    fullEntry: { correct: 1, incorrect: 0, abstentions: 1, unlabelled: 0 },
    neutralName: { correct: 0, incorrect: 0, abstentions: 2, unlabelled: 0 },
  });
  assert.deepEqual(report.groups["description-extracted"], {
    listings: 1,
    fullEntry: { correct: 1, incorrect: 0, abstentions: 0, unlabelled: 0 },
    neutralName: { correct: 1, incorrect: 0, abstentions: 0, unlabelled: 0 },
  });
  assert.deepEqual(report.completeSample, {
    listings: 6,
    fullEntry: { correct: 3, incorrect: 1, abstentions: 1, unlabelled: 1 },
    neutralName: { correct: 1, incorrect: 0, abstentions: 4, unlabelled: 1 },
  });
  assert.deepEqual(report.reconciliation, {
    groupListings: 6,
    fullEntry: report.completeSample.fullEntry,
    neutralName: report.completeSample.neutralName,
  });
  assert.deepEqual(
    report.fallbackDisagreements.map(({ id, labelStatus }) => [
      id,
      labelStatus,
    ]),
    [
      ["missing-right", "correct"],
      ["missing-wrong", "incorrect"],
      ["unusable-right", "correct"],
      ["missing-unlabelled", "unlabelled"],
    ],
  );
  assert.equal(report.validationBasis, "supplied-labelled-entries-only");
});

test("labels and stated tasks never become inference evidence", () => {
  const item = {
    entry: {
      ...entry("stated-label", "Helpful skill"),
      tasks: {
        value: [{ verb: "write", object: "planted answer" }],
        origin: "stated",
      },
    },
    tasks: [{ verb: "check", object: "Invoice Totals" }],
  };
  const before = structuredClone(item);
  const report = measureInferenceNameFallbackAccuracy([item]);

  assert.deepEqual(report.completeSample.fullEntry, {
    correct: 0,
    incorrect: 0,
    abstentions: 1,
    unlabelled: 0,
  });
  assert.deepEqual(report.fallbackDisagreements, []);
  assert.deepEqual(item, before);
  assert.equal(inferFields(item.entry).tasks.origin, "stated");
});

test("disagreement label status uses the same exact task comparison as counts", () => {
  const report = measureInferenceNameFallbackAccuracy([
    {
      entry: entry("case-only-label", "Check Invoice Totals"),
      tasks: [{ verb: "check", object: "invoice totals" }],
    },
  ]);

  assert.deepEqual(report.completeSample.fullEntry, {
    correct: 0,
    incorrect: 1,
    abstentions: 0,
    unlabelled: 0,
  });
  assert.deepEqual(report.fallbackDisagreements, [
    {
      id: "case-only-label",
      fullEntry: [{ verb: "check", object: "Invoice Totals" }],
      neutralName: undefined,
      labelStatus: "incorrect",
    },
  ]);
});

test("rejects entries without a usable listing id", () => {
  assert.throws(
    () =>
      measureInferenceNameFallbackAccuracy([
        { entry: entry("", "Helpful skill") },
      ]),
    /entry\.id must be a non-empty string/,
  );
});
