import assert from "node:assert/strict";
import test from "node:test";
import { auditInferenceAmbiguity } from "../packages/core/src/inference-ambiguity-audit.ts";

const stated = (value) => ({ value, origin: "stated" });
const entry = (id, name, description, overrides = {}) => ({
  id,
  name,
  ...(description === undefined ? {} : { description }),
  kind: stated("skill"),
  sources: stated(["synthetic-set"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("reports silent rules separately from stated values and wrong answers", () => {
  const examples = [
    {
      entry: entry("vague", "Helpful thing"),
      category: "security",
      tasks: [{ verb: "scan", object: "dependencies" }],
      useCases: ["auditing packages"],
    },
    {
      entry: entry(
        "conflicting",
        "Cloud test dashboard",
        "Tests server deployments.",
      ),
      category: "testing-and-quality",
    },
    {
      entry: entry("metadata", "Vague tool", undefined, {
        category: stated("security"),
      }),
      category: "security",
    },
    {
      entry: entry(
        "clear-task",
        "PDF converter",
        "Converts a PDF to text. Use this skill when extracting searchable text.",
      ),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
      useCases: ["extracting searchable text"],
    },
    {
      entry: entry("no-use-case", "Archive tool", "Organizes archive files."),
      useCases: [],
    },
    { entry: entry("unlabelled", "Helpful tool") },
  ];

  const report = auditInferenceAmbiguity(examples);

  assert.deepEqual(report.category, {
    missingReference: { count: 2, exampleIds: ["no-use-case", "unlabelled"] },
    alreadyStated: { count: 1, exampleIds: ["metadata"] },
    inferredAnswer: {
      count: 3,
      exampleIds: ["vague", "conflicting", "clear-task"],
      correct: { count: 1, exampleIds: ["clear-task"] },
      wrong: { count: 2, exampleIds: ["vague", "conflicting"] },
    },
    abstention: { count: 0, exampleIds: [] },
    labelled: 4,
    inferenceCohort: 3,
    coverage: { returned: 3, labelled: 3 },
  });
  assert.deepEqual(report.tasks.inferredAnswer.correct, {
    count: 1,
    exampleIds: ["clear-task"],
  });
  assert.deepEqual(report.tasks.abstention, {
    count: 1,
    exampleIds: ["vague"],
  });
  assert.deepEqual(report.tasks.coverage, { returned: 1, labelled: 2 });
  assert.deepEqual(report.useCases.abstention, {
    count: 2,
    exampleIds: ["vague", "no-use-case"],
  });
  assert.deepEqual(report.useCases.coverage, { returned: 1, labelled: 3 });
  assert.equal(
    report.category.inferredAnswer.count +
      report.category.abstention.count +
      report.category.alreadyStated.count,
    report.category.labelled,
  );
  assert.equal(
    report.category.coverage.returned,
    report.category.inferredAnswer.correct.count +
      report.category.inferredAnswer.wrong.count,
  );
});

test("empty reports and missing references reconcile without fabricated accuracy", () => {
  const report = auditInferenceAmbiguity([
    { entry: entry("only-unlabelled", "Helpful tool") },
  ]);
  for (const field of [report.category, report.tasks, report.useCases]) {
    assert.equal(field.missingReference.count, 1);
    assert.equal(field.labelled, 0);
    assert.deepEqual(field.coverage, { returned: 0, labelled: 0 });
    assert.equal(
      field.inferredAnswer.count +
        field.abstention.count +
        field.alreadyStated.count,
      field.labelled,
    );
  }
});
