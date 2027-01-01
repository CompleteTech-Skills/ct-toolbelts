import assert from "node:assert/strict";
import test from "node:test";
import { measureInference } from "../packages/core/src/infer-fields.ts";
import { measureInferenceJointAccuracy } from "../packages/core/src/inference-joint-accuracy.ts";

const stated = (value) => ({ value, origin: "stated" });
const entry = (id, overrides = {}) => ({
  id,
  name: "Helper",
  kind: stated("skill"),
  sources: stated(["synthetic"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("field counts match a direct run on eligible labels and reconcile with each row", () => {
  const check = { verb: "check", object: "totals" };
  const compare = { verb: "compare", object: "amounts" };
  const description =
    "Checks totals. Compares amounts. Use when reviewing totals.";
  const reversed = {
    entry: entry("reversed", {
      description,
      category: stated("communication"),
      tasks: { value: [check], origin: "worked-out" },
    }),
    tasks: [compare, check],
    useCases: ["reviewing totals"],
  };
  const excluded = {
    entry: entry("excluded", {
      description,
      tasks: stated([compare]),
      useCases: stated(["sending reminders"]),
    }),
  };
  const others = [
    {
      entry: entry("ordered", { description }),
      category: "other",
      tasks: [check, compare],
    },
    {
      entry: entry("task", { description: "Checks totals." }),
      tasks: [],
      useCases: [],
    },
    {
      entry: entry("use", { description: "Use when reviewing totals." }),
      tasks: [],
      useCases: [],
    },
    { entry: entry("abstain"), tasks: [] },
    { entry: entry("wrong"), category: "security" },
    { entry: entry("mixed"), category: "security", tasks: [check] },
  ];
  const reference = measureInference([reversed, excluded, ...others]);
  // Supply conflicting labels only to the joint report. The source already states these fields.
  const examples = [
    { ...reversed, category: "security" },
    { ...excluded, tasks: [check], useCases: ["reviewing totals"] },
    ...others,
  ];
  const before = structuredClone(examples);
  const { rows, fieldMetrics, totals, failureCombinations } =
    measureInferenceJointAccuracy(examples);
  assert.deepEqual(examples, before);
  assert.deepEqual(fieldMetrics, reference);
  for (const field of ["category", "tasks", "useCases"]) {
    const eligible = rows.filter((row) =>
      row.eligibleFields.includes(field),
    ).length;
    const wrong = rows.filter((row) => row.wrongFields.includes(field)).length;
    const leftEmpty = rows.filter((row) =>
      row.abstainedFields.includes(field),
    ).length;
    assert.deepEqual(
      fieldMetrics[field],
      {
        correct: eligible - wrong - leftEmpty,
        wrong,
        leftEmpty,
        unlabelled: rows.length - eligible,
      },
      field,
    );
  }

  assert.deepEqual(
    rows.map((row) => [
      row.id,
      row.eligibleFieldCount,
      row.outcome,
      row.wrongFields,
      row.abstainedFields,
    ]),
    [
      ["reversed", 2, "exact", [], []],
      ["excluded", 0, "no-eligible-fields", [], []],
      ["ordered", 2, "exact", [], []],
      ["task", 2, "wrong-prediction", ["tasks"], ["useCases"]],
      ["use", 2, "wrong-prediction", ["useCases"], ["tasks"]],
      ["abstain", 1, "only-abstentions", [], ["tasks"]],
      ["wrong", 1, "wrong-prediction", ["category"], []],
      ["mixed", 2, "wrong-prediction", ["category"], ["tasks"]],
    ],
  );
  assert.deepEqual(totals, {
    rows: 8,
    eligibleRows: 7,
    exactRows: 2,
    wrongPredictionRows: 4,
    onlyAbstentionRows: 1,
    zeroEligibleRows: 1,
    eligibleFields: 12,
    correctFields: 4,
    wrongFields: 4,
    abstainedFields: 4,
  });
  assert.deepEqual(failureCombinations, [
    { fields: ["tasks", "useCases"], count: 2 },
    { fields: ["category"], count: 1 },
    { fields: ["tasks"], count: 1 },
    { fields: ["category", "tasks"], count: 1 },
  ]);
  const reordered = measureInferenceJointAccuracy(examples.toReversed());
  assert.deepEqual(reordered.failureCombinations, failureCombinations);
  assert.deepEqual(reordered.rows, rows.toReversed());
});

test("a large batch visits each listing and compares its expected task once", () => {
  const visits = Array(512).fill(0);
  const comparisons = Array(512).fill(0);
  const examples = visits.map((_, i) => ({
    entry: {
      ...entry(`listing-${i}`),
      get description() {
        visits[i]++;
        return "Checks totals.";
      },
    },
    tasks: [
      {
        verb: "check",
        get object() {
          comparisons[i]++;
          return "totals";
        },
      },
    ],
  }));

  const report = measureInferenceJointAccuracy(examples);
  assert.equal(report.totals.exactRows, examples.length);
  assert.equal(report.fieldMetrics.tasks.correct, examples.length);
  for (let i = 0; i < examples.length; i++) {
    assert.equal(visits[i], 1, `listing ${i}`);
    assert.equal(comparisons[i], 1, `task ${i}`);
  }
});
