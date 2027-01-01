import assert from "node:assert/strict";
import test from "node:test";
import { measureCategoryPrecisionRecall } from "../packages/core/src/inference-category-precision-recall.ts";

const example = (id, name, expected) => ({
  entry: {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  },
  ...(expected === undefined ? {} : { expected }),
});

test("rejects a misspelled review label with the offending sample", () => {
  const reviewed = [
    example("skill:security-audit", "Security audit", "securty"),
  ];

  assert.throws(
    () => measureCategoryPrecisionRecall(reviewed),
    /Invalid review category "securty" for sample "skill:security-audit"/,
  );

  reviewed[0].expected = "security";
  assert.equal(
    measureCategoryPrecisionRecall(reviewed).categories.security.support,
    1,
  );
});

test("measures corrected labels, missing reviews, other, and zero predictions", () => {
  const reviewed = [
    example("skill:security-audit", "Security audit", "security"),
    example("skill:pdf-converter", "PDF converter", "documents-and-files"),
    example(
      "skill:security-documents",
      "Security audit",
      "documents-and-files",
    ),
    example("skill:generic", "Small helper", "other"),
    example("skill:missing", "Communication helper", undefined),
    example("skill:communication", "Communication helper", "communication"),
  ];

  const result = measureCategoryPrecisionRecall(reviewed);

  assert.deepEqual(result.categories.security, {
    support: 1,
    predicted: 2,
    truePositive: 1,
    precision: 1 / 2,
    recall: 1,
  });
  assert.deepEqual(result.categories["documents-and-files"], {
    support: 2,
    predicted: 1,
    truePositive: 1,
    precision: 1,
    recall: 1 / 2,
  });
  assert.deepEqual(result.categories.communication, {
    support: 1,
    predicted: 0,
    truePositive: 0,
    precision: undefined,
    recall: 0,
  });
  assert.deepEqual(result.categories.other, {
    support: 1,
    predicted: 2,
    truePositive: 1,
    precision: 1 / 2,
    recall: 1,
  });
  assert.equal(result.unlabelled, 1);
  assert.equal(result.incorrect, 2);
  assert.equal(result.abstentions, 0);
  assert.equal(result.macro.precision, (1 / 2 + 1 + 1 / 2) / 3);
  assert.equal(result.macro.precisionDefined, 3);
  assert.equal(result.macro.recall, (1 + 1 / 2 + 0 + 1) / 4);
  assert.equal(result.macro.recallDefined, 4);
});
