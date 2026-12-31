import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const entry = (id, description, overrides = {}) => ({
  id: `skill:${id}`,
  name: "Synthetic quantity helper",
  description,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const examples = [
  {
    entry: entry("ten-thousand", "Checks 10,000 rows."),
    tasks: [{ verb: "check", object: "10,000 rows" }],
  },
  {
    entry: entry("multiple-groups", "Checks 1,234,567 records."),
    tasks: [{ verb: "check", object: "1,234,567 records" }],
  },
  {
    entry: entry("condition", "Checks 10,000 rows, when requested."),
    tasks: [{ verb: "check", object: "10,000 rows" }],
  },
  {
    entry: entry("ordinary-clause", "Checks rows, preserving their order."),
    tasks: [{ verb: "check", object: "rows" }],
  },
  {
    entry: entry("inconsistent-grouping", "Checks 10,00 rows."),
    tasks: [{ verb: "check", object: "10" }],
  },
  {
    entry: entry(
      "near-limit",
      "Checks 10,000 archived customer billing records after import.",
    ),
    tasks: [
      {
        verb: "check",
        object: "10,000 archived customer billing records after import",
      },
    ],
  },
];

test("keeps clearly grouped quantities in short inferred task objects", () => {
  for (const example of examples) {
    const inferred = inferFields(structuredClone(example.entry));
    assert.deepEqual(inferred.tasks, {
      value: example.tasks,
      origin: "worked-out",
    });
  }
});

test("does not replace a task stated by the source", () => {
  const stated = {
    value: [{ verb: "review", object: "the supplied rows" }],
    origin: "stated",
  };
  const source = entry("stated-task", "Checks 10,000 rows.", {
    tasks: stated,
  });
  const inferred = inferFields(source);
  assert.deepEqual(inferred.tasks, stated);
  assert.deepEqual(source.tasks, stated);
});

test("measureInference compares the hand-labelled task objects", () => {
  const report = measureInference(examples);
  assert.deepEqual(report.tasks, {
    correct: examples.length,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
});
