import assert from "node:assert/strict";
import test from "node:test";
import { measureInference } from "../packages/core/src/infer-fields.ts";
import { measureInferenceJointAccuracy } from "../packages/core/src/inference-joint-accuracy.ts";

const entry = (id, overrides = {}) => ({
  id,
  name: "General helper",
  description: "A compact utility for everyday work.",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const base = ["alpha", "beta", "gamma"].map((id) => ({
  entry: entry(`skill:${id}`),
  category: "security",
  tasks: [{ verb: "audit", object: "permissions" }],
}));

function independentlyEligible(examples) {
  return examples.map((example) =>
    ["category", "tasks", "useCases"].filter(
      (field) =>
        example[field] !== undefined &&
        example.entry[field]?.origin !== "stated",
    ),
  );
}

function assertReconciles(examples, report) {
  const eligibleByRow = independentlyEligible(examples);
  assert.deepEqual(
    report.rows.map((row) => row.eligibleFields),
    eligibleByRow,
  );

  const fields = ["category", "tasks", "useCases"];
  for (const field of fields) {
    const eligible = eligibleByRow.filter((row) => row.includes(field)).length;
    const metrics = report.fieldMetrics[field];
    assert.equal(
      metrics.correct + metrics.wrong + metrics.leftEmpty,
      eligible,
      `${field} field metrics should cover only independently eligible labels`,
    );
    assert.equal(metrics.unlabelled, examples.length - eligible);
    assert.equal(
      report.rows.reduce(
        (count, row) => count + Number(row.wrongFields.includes(field)),
        0,
      ),
      metrics.wrong,
    );
    assert.equal(
      report.rows.reduce(
        (count, row) => count + Number(row.abstainedFields.includes(field)),
        0,
      ),
      metrics.leftEmpty,
    );
  }

  assert.equal(
    report.totals.eligibleFields,
    eligibleByRow.reduce((count, row) => count + row.length, 0),
  );
  assert.equal(
    report.totals.correctFields +
      report.totals.wrongFields +
      report.totals.abstainedFields,
    report.totals.eligibleFields,
  );
}

function rowOutcomesById(report) {
  return Object.fromEntries(
    report.rows.map((row) => [
      row.id,
      { ...row, eligibleFields: [...row.eligibleFields] },
    ]),
  );
}

test("joint accuracy follows label eligibility corrections and input order", () => {
  const original = measureInferenceJointAccuracy(base);
  assert.deepEqual(original.failureCombinations, [
    { fields: ["category", "tasks"], count: 3 },
  ]);
  assert.deepEqual(original.fieldMetrics.category, {
    correct: 0,
    wrong: 3,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(original.fieldMetrics.tasks, {
    correct: 0,
    wrong: 0,
    leftEmpty: 3,
    unlabelled: 0,
  });
  assertReconciles(base, original);

  const corrected = base.map((example, index) => {
    if (index === 0) {
      return {
        ...example,
        entry: {
          ...example.entry,
          category: { value: "security", origin: "stated" },
        },
      };
    }
    if (index === 1) {
      const { tasks: _removed, ...withoutTaskLabel } = example;
      return withoutTaskLabel;
    }
    return example;
  });

  const after = measureInferenceJointAccuracy(corrected);
  assert.deepEqual(after.failureCombinations, [
    { fields: ["category"], count: 1 },
    { fields: ["tasks"], count: 1 },
    { fields: ["category", "tasks"], count: 1 },
  ]);
  assert.deepEqual(
    after.rows.map((row) => row.outcome),
    ["only-abstentions", "wrong-prediction", "wrong-prediction"],
  );
  assert.equal(after.rows[0].wrongFields.includes("category"), false);
  assert.equal(after.rows[0].abstainedFields.includes("tasks"), true);
  assert.equal(after.rows[1].wrongFields.includes("category"), true);
  assert.equal(after.rows[1].eligibleFields.includes("tasks"), false);
  assert.deepEqual(after.fieldMetrics.category, {
    correct: 0,
    wrong: 2,
    leftEmpty: 0,
    unlabelled: 1,
  });
  assert.deepEqual(after.fieldMetrics.tasks, {
    correct: 0,
    wrong: 0,
    leftEmpty: 2,
    unlabelled: 1,
  });
  assertReconciles(corrected, after);

  const reordered = [...corrected].reverse();
  const reorderedReport = measureInferenceJointAccuracy(reordered);
  assert.deepEqual(rowOutcomesById(reorderedReport), rowOutcomesById(after));
  assert.deepEqual(
    reorderedReport.failureCombinations,
    after.failureCombinations,
  );
  const independentlyEligibleExamples = reordered.map((example) => {
    const eligible = { ...example };
    if (example.entry.category?.origin === "stated") delete eligible.category;
    return eligible;
  });
  assert.deepEqual(
    reorderedReport.fieldMetrics,
    measureInference(independentlyEligibleExamples),
  );
  assertReconciles(reordered, reorderedReport);

  const reversedCorrection = measureInferenceJointAccuracy(base);
  assert.deepEqual(
    rowOutcomesById(reversedCorrection),
    rowOutcomesById(original),
  );
  assert.deepEqual(reversedCorrection.failureCombinations, [
    { fields: ["category", "tasks"], count: 3 },
  ]);
  assertReconciles(base, reversedCorrection);
});
