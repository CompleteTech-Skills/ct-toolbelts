import assert from "node:assert/strict";
import test from "node:test";
import { reviewInferenceTagConflicts } from "../packages/core/src/inference-tag-conflict-review.ts";

const entry = (id, name, description, sourceTags, extra = {}) => ({
  id,
  name,
  ...(description === undefined ? {} : { description }),
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic"], origin: "stated" },
  ...(sourceTags === undefined ? {} : { sourceTags }),
  private: false,
  mayBeSaved: true,
  ...extra,
});

test("partitions conflicting, complementary, redundant, and absent tags", () => {
  const result = reviewInferenceTagConflicts([
    {
      entry: entry("synthetic-conflict", "Helper", "Cloud servers.", [
        "security",
      ]),
      label: "security",
    },
    {
      entry: entry("synthetic-complement", "Helper", "Build a web app.", [
        "programming",
      ]),
      label: "software-development",
    },
    {
      entry: entry("synthetic-redundant", "Cloud server", "Cloud hosting.", [
        "cloud server",
        "cloud server",
      ]),
      label: "infrastructure",
    },
    {
      entry: entry(
        "synthetic-absent",
        "Web app builder",
        "Builds web apps.",
        undefined,
      ),
      label: "software-development",
    },
    {
      entry: entry("synthetic-unlabelled", "Plain helper", undefined, [
        "plain",
      ]),
    },
  ]);

  assert.deepEqual(result, {
    partitions: {
      "same-category": {
        correct: 2,
        mistakes: 0,
        abstentions: 0,
        unlabelled: 0,
        mistakeListingIds: [],
      },
      "different-categories": {
        correct: 0,
        mistakes: 0,
        abstentions: 1,
        unlabelled: 0,
        mistakeListingIds: [],
      },
      "no-answer": {
        correct: 1,
        mistakes: 0,
        abstentions: 0,
        unlabelled: 1,
        mistakeListingIds: [],
      },
    },
    validationBasis: "caller-supplied-labels-only",
  });
});

test("preserves a stated category and never returns listing descriptions", () => {
  const item = entry(
    "synthetic-stated",
    "Cloud server",
    "Private fixture text.",
    ["security"],
    {
      category: { value: "writing-and-content", origin: "stated" },
    },
  );
  const result = reviewInferenceTagConflicts([
    { entry: item, label: "writing-and-content" },
  ]);

  assert.equal(result.partitions["different-categories"].correct, 1);
  assert.deepEqual(
    result.partitions["different-categories"].mistakeListingIds,
    [],
  );
  assert.equal(JSON.stringify(result).includes("Private fixture text."), false);
});

test("counts an other prediction as an abstention, including an other label", () => {
  const result = reviewInferenceTagConflicts([
    {
      entry: entry("synthetic-no-signal", "Plain helper", "Does things."),
      label: "security",
    },
    {
      entry: entry("synthetic-labelled-other", "Plain helper", "Does things."),
      label: "other",
    },
  ]);

  assert.deepEqual(result.partitions["no-answer"], {
    correct: 0,
    mistakes: 0,
    abstentions: 2,
    unlabelled: 0,
    mistakeListingIds: [],
  });
});
