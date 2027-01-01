import assert from "node:assert/strict";
import test from "node:test";
import { auditInferenceAmbiguity } from "../packages/core/src/inference-ambiguity-audit.ts";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const stated = (value) => ({ value, origin: "stated" });

const baseCorpus = [
  {
    entry: {
      id: "skill:pdf-converter",
      name: "PDF text converter",
      description:
        "Converts a PDF to text. Use this skill when extracting searchable text.",
      kind: stated("skill"),
      sources: stated(["synthetic-partial-labels"]),
      private: false,
      mayBeSaved: true,
    },
    category: "documents-and-files",
    tasks: [{ verb: "convert", object: "a PDF to text" }],
    useCases: ["extracting searchable text"],
  },
  {
    entry: {
      id: "skill:invoice-checker",
      name: "Invoice checker",
      description: "Checks invoice totals and flags arithmetic errors.",
      kind: stated("skill"),
      sources: stated(["synthetic-partial-labels"]),
      private: false,
      mayBeSaved: true,
      tasks: stated([{ verb: "check", object: "the supplied invoice" }]),
    },
    category: "business-and-finance",
    tasks: [{ verb: "check", object: "the supplied invoice" }],
    useCases: ["reviewing invoice arithmetic"],
  },
  {
    entry: {
      id: "skill:general-helper",
      name: "General helper",
      description: "Helps with routine work.",
      kind: stated("skill"),
      sources: stated(["synthetic-partial-labels"]),
      private: false,
      mayBeSaved: true,
    },
    category: "other",
    tasks: [],
    useCases: [],
  },
];

function labelled(field) {
  return baseCorpus.map(({ entry, [field]: reference }) => ({
    entry: structuredClone(entry),
    [field]: structuredClone(reference),
  }));
}

test("partial labels use field-specific ambiguity and measureInference cohorts", () => {
  const categoryExamples = labelled("category");
  const taskExamples = labelled("tasks");
  const useCaseExamples = labelled("useCases");

  const categoryAudit = auditInferenceAmbiguity(categoryExamples);
  const taskAudit = auditInferenceAmbiguity(taskExamples);
  const useCaseAudit = auditInferenceAmbiguity(useCaseExamples);

  // Hand count: all three category references are eligible and inference
  // returns a category for each, including `other` for the vague description.
  assert.deepEqual(categoryAudit.category.coverage, {
    returned: 3,
    labelled: 3,
  });
  assert.equal(categoryAudit.category.inferredAnswer.correct.count, 3);
  assert.equal(categoryAudit.category.inferredAnswer.wrong.count, 0);
  assert.equal(categoryAudit.category.abstention.count, 0);
  assert.equal(categoryAudit.category.alreadyStated.count, 0);
  assert.equal(categoryAudit.tasks.missingReference.count, 3);
  assert.equal(categoryAudit.useCases.missingReference.count, 3);

  // The invoice task is stated, so the ambiguity audit excludes it. Of the two
  // eligible references, the PDF task matches and the empty task is returned
  // as a wrong answer. The full measureInference report still includes all 3.
  assert.deepEqual(taskAudit.tasks.coverage, { returned: 1, labelled: 2 });
  assert.deepEqual(taskAudit.tasks.alreadyStated.exampleIds, [
    "skill:invoice-checker",
  ]);
  assert.equal(taskAudit.tasks.inferredAnswer.correct.count, 1);
  assert.equal(taskAudit.tasks.inferredAnswer.wrong.count, 0);
  assert.equal(taskAudit.tasks.abstention.count, 1);
  assert.equal(taskAudit.category.missingReference.count, 3);
  assert.equal(taskAudit.useCases.missingReference.count, 3);

  // The explicit empty use-case list is a reference. Check the audit's cohort
  // after the run, since only stated provenance removes a row from it.
  assert.deepEqual(useCaseAudit.useCases.coverage, {
    returned: 1,
    labelled: 3,
  });
  assert.equal(useCaseAudit.useCases.inferredAnswer.correct.count, 1);
  assert.equal(useCaseAudit.useCases.inferredAnswer.wrong.count, 0);
  assert.equal(useCaseAudit.useCases.abstention.count, 2);
  assert.equal(useCaseAudit.category.missingReference.count, 3);
  assert.equal(useCaseAudit.tasks.missingReference.count, 3);

  // measureInference deliberately strips stated values before inference, so
  // its task denominator includes all three labels, including the stated task.
  assert.deepEqual(measureInference(categoryExamples), {
    category: { correct: 3, wrong: 0, leftEmpty: 0, unlabelled: 0 },
    tasks: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 3 },
    useCases: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 3 },
  });
  assert.deepEqual(measureInference(taskExamples), {
    category: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 3 },
    tasks: { correct: 1, wrong: 1, leftEmpty: 1, unlabelled: 0 },
    useCases: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 3 },
  });
  assert.deepEqual(measureInference(useCaseExamples), {
    category: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 3 },
    tasks: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 3 },
    useCases: { correct: 1, wrong: 0, leftEmpty: 2, unlabelled: 0 },
  });
});

test("inferFields preserves the stated task provenance independently", () => {
  const invoice = baseCorpus.find(
    ({ entry }) => entry.id === "skill:invoice-checker",
  ).entry;
  assert.deepEqual(inferFields(invoice).tasks, {
    value: [{ verb: "check", object: "the supplied invoice" }],
    origin: "stated",
  });
});
