import assert from "node:assert/strict";
import test from "node:test";
import { analyzeParentheticalExamples } from "../packages/core/src/inference-parenthetical-examples.ts";

const stated = (value) => ({ value, origin: "stated" });
const entry = (id, description, fields = {}) => ({
  id,
  name: "synthetic listing",
  description,
  kind: stated("skill"),
  sources: stated(["synthetic fixture"]),
  private: false,
  mayBeSaved: true,
  ...fields,
});
const pair = (id, baseline, withParenthetical) => ({
  id,
  baseline: entry(id, baseline),
  withParenthetical: entry(id, withParenthetical),
});

const fixtures = [
  pair(
    "format-examples",
    "Convert PDF files to text.",
    "Convert PDF files (for example, CSV reports) to text.",
  ),
  pair(
    "second-possible-object",
    "Convert PDF files.",
    "Convert PDF files (and CSV reports).",
  ),
  pair(
    "category-example-distractor",
    "Analyze datasets.",
    "Analyze datasets (for example, draft announcements).",
  ),
  pair(
    "use-case-example",
    "Use when writing release notes.",
    "Use when writing release notes (for example, preparing budgets).",
  ),
  pair(
    "parenthetical-only-evidence",
    "Helpful utility.",
    "Helpful utility (for example, convert PDFs to text).",
  ),
  pair(
    "ambiguous-example",
    "Helpful assistant.",
    "Helpful assistant (for example, work).",
  ),
];

test("records task, category, and use-case changes across synthetic pairs", () => {
  const report = analyzeParentheticalExamples(fixtures);
  assert.equal(report.validationBasis, "synthetic-paired-descriptions-only");
  assert.equal(report.handLabelAccuracyIncluded, false);
  assert.equal(report.inferenceRulesChanged, false);
  assert.equal(report.pairs.length, fixtures.length);

  const byId = Object.fromEntries(
    report.pairs.map((result) => [result.id, result]),
  );
  assert.deepEqual(byId["format-examples"].changedFields, []);
  assert.deepEqual(byId["second-possible-object"].changedFields, []);

  const category = byId["category-example-distractor"].fields;
  assert.deepEqual(category.tasks.baseline.value, [
    { verb: "analyze", object: "datasets" },
  ]);
  assert.deepEqual(
    category.tasks.withParenthetical.value,
    category.tasks.baseline.value,
  );
  assert.equal(category.category.baseline.value, "data-and-analysis");
  assert.equal(category.category.withParenthetical.value, "other");
  assert.deepEqual(byId["category-example-distractor"].changedFields, [
    "category",
  ]);

  const useCase = byId["use-case-example"].fields.useCases;
  assert.deepEqual(useCase.baseline.value, ["writing release notes"]);
  assert.deepEqual(useCase.withParenthetical.value, [
    "writing release notes (for example, preparing budgets)",
  ]);
  assert.deepEqual(byId["use-case-example"].changedFields, ["useCases"]);
});

test("parenthetical-only and ambiguous evidence leave task inference empty", () => {
  const report = analyzeParentheticalExamples(fixtures);
  for (const id of ["parenthetical-only-evidence", "ambiguous-example"]) {
    const task = report.pairs.find((result) => result.id === id).fields.tasks;
    assert.equal(task.baseline, null);
    assert.equal(task.withParenthetical, null);
    assert.equal(task.changed, false);
  }
});

test("stated task, category, and use-case labels keep their values and origins", () => {
  const id = "stated-control";
  const fields = {
    tasks: stated([{ verb: "write", object: "release notes" }]),
    category: stated("writing-and-content"),
    useCases: stated(["writing release notes"]),
  };
  const report = analyzeParentheticalExamples([
    {
      id,
      baseline: entry(id, "Write release notes.", fields),
      withParenthetical: entry(
        id,
        "Write release notes (for example, prepare budgets).",
        fields,
      ),
    },
  ]);
  for (const field of ["tasks", "category", "useCases"]) {
    assert.deepEqual(report.pairs[0].fields[field].baseline, fields[field]);
    assert.deepEqual(
      report.pairs[0].fields[field].withParenthetical,
      fields[field],
    );
    assert.equal(report.pairs[0].fields[field].changed, false);
  }
});

test("rejects duplicate pair ids and mismatched entry ids", () => {
  assert.throws(
    () => analyzeParentheticalExamples([fixtures[0], fixtures[0]]),
    TypeError,
  );
  assert.throws(
    () =>
      analyzeParentheticalExamples([
        {
          id: "mismatch",
          baseline: entry("one", "Convert PDFs."),
          withParenthetical: entry("two", "Convert PDFs (and images)."),
        },
      ]),
    TypeError,
  );
});
