import assert from "node:assert/strict";
import test from "node:test";
import { measureInference } from "../packages/core/src/infer-fields.ts";
import { measureInferenceJointAccuracy } from "../packages/core/src/inference-joint-accuracy.ts";

const entry = (overrides = {}) => ({
  id: "skill:synthetic",
  name: "Example helper",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("reports exact rows, mixed wrong predictions, and abstention only rows", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:wrong-beside-correct",
        name: "Invoice helper",
        description:
          "Audits permissions. Use this skill when reviewing invoices.",
      }),
      tasks: [{ verb: "check", object: "invoice totals" }],
      useCases: ["reviewing invoices"],
    },
    {
      entry: entry({ id: "skill:abstains", name: "Helper" }),
      tasks: [{ verb: "audit", object: "permissions" }],
      useCases: ["reviewing invoices"],
    },
    {
      entry: entry({
        id: "skill:partial",
        name: "Helper",
        description: "Use this skill when reviewing invoices.",
      }),
      useCases: ["reviewing invoices"],
    },
  ];

  const result = measureInferenceJointAccuracy(examples);
  assert.deepEqual(result.rows, [
    {
      id: "skill:wrong-beside-correct",
      eligibleFields: ["tasks", "useCases"],
      eligibleFieldCount: 2,
      outcome: "wrong-prediction",
      wrongFields: ["tasks"],
      abstainedFields: [],
    },
    {
      id: "skill:abstains",
      eligibleFields: ["tasks", "useCases"],
      eligibleFieldCount: 2,
      outcome: "only-abstentions",
      wrongFields: [],
      abstainedFields: ["tasks", "useCases"],
    },
    {
      id: "skill:partial",
      eligibleFields: ["useCases"],
      eligibleFieldCount: 1,
      outcome: "exact",
      wrongFields: [],
      abstainedFields: [],
    },
  ]);
  assert.deepEqual(result.failureCombinations, [
    { fields: ["tasks"], count: 1 },
    { fields: ["tasks", "useCases"], count: 1 },
  ]);
});

test("excludes source-stated and unlabelled fields and reconciles field totals", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:stated-category",
        category: { value: "security", origin: "stated" },
        name: "Invoice helper",
        description: "Checks invoice totals.",
      }),
      category: "security",
      tasks: [{ verb: "check", object: "invoice totals" }],
    },
    {
      entry: entry({ id: "skill:no-eligible", name: "Helper" }),
    },
  ];

  const result = measureInferenceJointAccuracy(examples);
  const eligible = examples.map((example) => ({ ...example }));
  delete eligible[0].category;
  assert.deepEqual(result.fieldMetrics, measureInference(eligible));
  assert.deepEqual(
    result.rows.map(({ eligibleFieldCount, outcome }) => ({
      eligibleFieldCount,
      outcome,
    })),
    [
      { eligibleFieldCount: 1, outcome: "exact" },
      { eligibleFieldCount: 0, outcome: "no-eligible-fields" },
    ],
  );
  assert.deepEqual(result.totals, {
    rows: 2,
    eligibleRows: 1,
    exactRows: 1,
    wrongPredictionRows: 0,
    onlyAbstentionRows: 0,
    zeroEligibleRows: 1,
    eligibleFields: 1,
    correctFields: 1,
    wrongFields: 0,
    abstainedFields: 0,
  });
});

test("empty input has zero totals and no failure combinations", () => {
  assert.deepEqual(measureInferenceJointAccuracy([]), {
    totals: {
      rows: 0,
      eligibleRows: 0,
      exactRows: 0,
      wrongPredictionRows: 0,
      onlyAbstentionRows: 0,
      zeroEligibleRows: 0,
      eligibleFields: 0,
      correctFields: 0,
      wrongFields: 0,
      abstainedFields: 0,
    },
    fieldMetrics: {
      category: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
      tasks: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
      useCases: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
    },
    rows: [],
    failureCombinations: [],
  });
});
