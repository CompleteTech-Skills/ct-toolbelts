import assert from "node:assert/strict";
import test from "node:test";
import { measureCategoryPrecisionRecall } from "../packages/core/src/inference-category-precision-recall.ts";

const example = (name, expected, extra = {}) => ({
  entry: {
    id: `skill:${name.toLowerCase().replaceAll(" ", "-")}`,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...extra,
  },
  ...(expected === undefined ? {} : { expected }),
});

// Every example is invented. Expected labels stay outside entry, the inferFields input.
const imbalanced = [
  example("Security audit", "security"),
  example("Credential scanner", "security"),
  example("Malware review", "security"),
  example("Cloud test dashboard", "security"),
  example("PDF converter", "documents-and-files"),
  example("Security audit", "documents-and-files"),
  example("Small helper", "other"),
  example("General helper", "communication"),
  example("Terraform deployment", "data-and-analysis"),
  example("Unlabelled infrastructure tool", undefined),
  example("Stated category", "security", {
    category: { value: "security", origin: "stated" },
  }),
];

test("reports per-category precision and recall with hand-calculated ratios", () => {
  const result = measureCategoryPrecisionRecall(imbalanced);

  assert.deepEqual(result.categories.security, {
    support: 4,
    predicted: 4,
    truePositive: 3,
    precision: 3 / 4,
    recall: 3 / 4,
  });
  assert.deepEqual(result.categories["documents-and-files"], {
    support: 2,
    predicted: 1,
    truePositive: 1,
    precision: 1,
    recall: 1 / 2,
  });
  assert.deepEqual(result.categories.other, {
    support: 1,
    predicted: 3,
    truePositive: 1,
    precision: 1 / 3,
    recall: 1,
  });
  assert.deepEqual(result.categories.communication, {
    support: 1,
    predicted: 0,
    truePositive: 0,
    precision: undefined,
    recall: 0,
  });
  assert.deepEqual(result.categories.infrastructure, {
    support: 0,
    predicted: 1,
    truePositive: 0,
    precision: 0,
    recall: undefined,
  });
  assert.deepEqual(result.categories["data-and-analysis"], {
    support: 1,
    predicted: 0,
    truePositive: 0,
    precision: undefined,
    recall: 0,
  });
  assert.equal(result.stated, 1);
  assert.equal(result.abstentions, 0);
  assert.equal(result.incorrect, 4);
  assert.equal(result.unlabelled, 1);

  const expectedMacroPrecision = (3 / 4 + 1 + 1 / 3 + 0) / 4;
  const expectedMacroRecall = (3 / 4 + 1 / 2 + 1 + 0 + 0) / 5;
  assert.equal(result.macro.precision, expectedMacroPrecision);
  assert.equal(result.macro.precisionDefined, 4);
  assert.equal(result.macro.recall, expectedMacroRecall);
  assert.equal(result.macro.recallDefined, 5);
});

test("results do not depend on example order", () => {
  assert.deepEqual(
    measureCategoryPrecisionRecall(imbalanced),
    measureCategoryPrecisionRecall([...imbalanced].reverse()),
  );
});

test("an all-stated set is separated and has no defined inference metrics", () => {
  const result = measureCategoryPrecisionRecall([
    example("Stated security", "security", {
      category: { value: "security", origin: "stated" },
    }),
    example("Stated documents", "documents-and-files", {
      category: { value: "documents-and-files", origin: "stated" },
    }),
  ]);

  assert.equal(result.stated, 2);
  assert.equal(result.incorrect, 0);
  assert.equal(result.abstentions, 0);
  assert.equal(result.macro.precision, undefined);
  assert.equal(result.macro.precisionDefined, 0);
  assert.equal(result.macro.recall, undefined);
  assert.equal(result.macro.recallDefined, 0);
  for (const metric of Object.values(result.categories)) {
    assert.equal(metric.support, 0);
    assert.equal(metric.predicted, 0);
    assert.equal(metric.precision, undefined);
    assert.equal(metric.recall, undefined);
  }
});
