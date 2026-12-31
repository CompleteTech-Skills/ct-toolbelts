import assert from "node:assert/strict";
import test from "node:test";
import { measureInference } from "../packages/core/src/infer-fields.ts";
import { measureInferencePartialCredit } from "../packages/core/src/inference-partial-credit.ts";
import { measureInferenceTaskPairErrors } from "../packages/core/src/inference-task-pair-errors.ts";

// All fixtures in this file are synthetic examples, not hand-sorted listings.
const syntheticEntry = (overrides = {}) => ({
  id: "skill:synthetic",
  name: "Synthetic helper",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

function assertReconcilesWithPartialCredit(examples, breakdown) {
  const partial = measureInferencePartialCredit(examples).tasks;
  assert.equal(breakdown.exact, partial.correct);
  assert.equal(
    breakdown.wrongObject +
      breakdown.wrongVerb +
      breakdown.ambiguousExpected +
      breakdown.unmatchedMissed,
    partial.missed,
  );
  assert.equal(
    breakdown.wrongObject +
      breakdown.wrongVerb +
      breakdown.ambiguousActual +
      breakdown.unmatchedExtra,
    partial.extra,
  );
  assert.equal(breakdown.unlabelled, partial.unlabelled);
  assert.equal(breakdown.emptyLabelled, partial.emptyLabelled);
  assert.equal(breakdown.leftEmpty, partial.leftEmpty);
  assert.equal(breakdown.stated, partial.stated);
}

test("distinguishes unambiguous wrong object from unambiguous wrong verb without awarding extra credit", () => {
  const examples = [
    {
      entry: syntheticEntry({
        id: "skill:synthetic-wrong-object",
        description: "Converts PDFs to HTML.",
      }),
      tasks: [{ verb: "convert", object: "PDFs to text" }],
    },
    {
      entry: syntheticEntry({
        id: "skill:synthetic-wrong-verb",
        description: "Summarizes weekly reports.",
      }),
      tasks: [{ verb: "write", object: "weekly reports" }],
    },
  ];

  const exact = measureInference(examples).tasks;
  assert.equal(exact.correct, 0);
  assert.equal(exact.wrong, 2);

  const breakdown = measureInferenceTaskPairErrors(examples);
  assertReconcilesWithPartialCredit(examples, breakdown);
  assert.equal(breakdown.exact, 0);
  assert.equal(breakdown.wrongObject, 1);
  assert.equal(breakdown.wrongVerb, 1);
  assert.equal(breakdown.ambiguousExpected, 0);
  assert.equal(breakdown.ambiguousActual, 0);
  assert.equal(breakdown.unmatchedMissed, 0);
  assert.equal(breakdown.unmatchedExtra, 0);
  assert.deepEqual(breakdown.unambiguousMismatches, [
    {
      entryId: "skill:synthetic-wrong-object",
      expected: { verb: "convert", object: "PDFs to text" },
      actual: { verb: "convert", object: "PDFs to HTML" },
      shared: "verb",
    },
    {
      entryId: "skill:synthetic-wrong-verb",
      expected: { verb: "write", object: "weekly reports" },
      actual: { verb: "summarize", object: "weekly reports" },
      shared: "object",
    },
  ]);
  assert.deepEqual(breakdown.competingPairings, []);
});

test("removes exact pairs before matching remaining shared verbs or objects", () => {
  const examples = [
    {
      entry: syntheticEntry({
        id: "skill:synthetic-exact-first",
        description: "Converts PDFs to text. Converts CSVs to JSON.",
      }),
      tasks: [
        { verb: "convert", object: "PDFs to text" },
        { verb: "convert", object: "CSVs to YAML" },
      ],
    },
  ];

  const breakdown = measureInferenceTaskPairErrors(examples);
  assertReconcilesWithPartialCredit(examples, breakdown);
  assert.equal(breakdown.exact, 1);
  assert.equal(breakdown.wrongObject, 1);
  assert.equal(breakdown.wrongVerb, 0);
  assert.equal(breakdown.ambiguousExpected, 0);
  assert.equal(breakdown.ambiguousActual, 0);
  assert.deepEqual(breakdown.unambiguousMismatches, [
    {
      entryId: "skill:synthetic-exact-first",
      expected: { verb: "convert", object: "CSVs to YAML" },
      actual: { verb: "convert", object: "CSVs to JSON" },
      shared: "verb",
    },
  ]);
  assert.deepEqual(breakdown.competingPairings, []);
});

test("reports exchanged objects as competing pairings without guessing", () => {
  const examples = [
    {
      entry: syntheticEntry({
        id: "skill:synthetic-exchanged-objects",
        description: "Converts invoices. Checks PDFs.",
      }),
      tasks: [
        { verb: "convert", object: "PDFs" },
        { verb: "check", object: "invoices" },
      ],
    },
  ];

  const breakdown = measureInferenceTaskPairErrors(examples);
  assertReconcilesWithPartialCredit(examples, breakdown);
  assert.equal(breakdown.exact, 0);
  assert.equal(breakdown.wrongVerb, 0);
  assert.equal(breakdown.wrongObject, 0);
  assert.equal(breakdown.ambiguousExpected, 2);
  assert.equal(breakdown.ambiguousActual, 2);
  assert.equal(breakdown.unmatchedMissed, 0);
  assert.equal(breakdown.unmatchedExtra, 0);
  assert.deepEqual(breakdown.unambiguousMismatches, []);
  assert.deepEqual(breakdown.competingPairings, [
    {
      entryId: "skill:synthetic-exchanged-objects",
      expected: [
        { verb: "check", object: "invoices" },
        { verb: "convert", object: "PDFs" },
      ],
      actual: [
        { verb: "check", object: "PDFs" },
        { verb: "convert", object: "invoices" },
      ],
    },
  ]);
});

test("reports repeated verbs competing for different objects without guessing", () => {
  const examples = [
    {
      entry: syntheticEntry({
        id: "skill:synthetic-repeated-verb",
        description: "Converts CSVs. Converts JSON.",
      }),
      tasks: [{ verb: "convert", object: "PDFs" }],
    },
  ];

  const breakdown = measureInferenceTaskPairErrors(examples);
  assertReconcilesWithPartialCredit(examples, breakdown);
  assert.equal(breakdown.exact, 0);
  assert.equal(breakdown.wrongVerb, 0);
  assert.equal(breakdown.wrongObject, 0);
  assert.equal(breakdown.ambiguousExpected, 1);
  assert.equal(breakdown.ambiguousActual, 2);
  assert.equal(breakdown.unmatchedMissed, 0);
  assert.equal(breakdown.unmatchedExtra, 0);
  assert.deepEqual(breakdown.unambiguousMismatches, []);
  assert.deepEqual(breakdown.competingPairings, [
    {
      entryId: "skill:synthetic-repeated-verb",
      expected: [{ verb: "convert", object: "PDFs" }],
      actual: [
        { verb: "convert", object: "CSVs" },
        { verb: "convert", object: "JSON" },
      ],
    },
  ]);
});

test("handles abstentions, explicitly empty labels, absent labels, and stated fields separately", () => {
  const statedEntry = syntheticEntry({
    id: "skill:synthetic-stated",
    description: "Converts PDFs to text.",
    tasks: {
      value: [{ verb: "write", object: "stated tasks" }],
      origin: "stated",
    },
  });
  const statedSnapshot = structuredClone(statedEntry);

  const examples = [
    {
      // Absent human label: must not count inferred tasks as extra or wrong.
      entry: syntheticEntry({
        id: "skill:synthetic-unlabelled",
        description: "Converts PDFs to text.",
      }),
    },
    {
      // Source-stated tasks: kept separate and never mutated.
      entry: statedEntry,
      tasks: [{ verb: "write", object: "stated tasks" }],
    },
    {
      // Explicitly empty label with abstention.
      entry: syntheticEntry({
        id: "skill:synthetic-empty-abstain",
        description: "Helps with general work.",
      }),
      tasks: [],
    },
    {
      // Explicitly empty label while rules infer a task -> unmatched extra.
      entry: syntheticEntry({
        id: "skill:synthetic-empty-extra",
        description: "Converts PDFs to text.",
      }),
      tasks: [],
    },
    {
      // Labelled task while rules abstain -> unmatched missed and leftEmpty.
      entry: syntheticEntry({
        id: "skill:synthetic-abstain-missed",
        description: "Helps with general work.",
      }),
      tasks: [{ verb: "review", object: "draft notes" }],
    },
  ];

  const breakdown = measureInferenceTaskPairErrors(examples);
  assertReconcilesWithPartialCredit(examples, breakdown);
  assert.equal(breakdown.exact, 0);
  assert.equal(breakdown.wrongVerb, 0);
  assert.equal(breakdown.wrongObject, 0);
  assert.equal(breakdown.ambiguousExpected, 0);
  assert.equal(breakdown.ambiguousActual, 0);
  assert.equal(breakdown.unmatchedMissed, 1);
  assert.equal(breakdown.unmatchedExtra, 1);
  assert.equal(breakdown.unlabelled, 1);
  assert.equal(breakdown.emptyLabelled, 2);
  assert.equal(breakdown.leftEmpty, 2);
  assert.equal(breakdown.stated, 1);
  assert.deepEqual(statedEntry, statedSnapshot);
});

test("is invariant to reordered labels, reordered task properties, and duplicate labels", () => {
  const first = measureInferenceTaskPairErrors([
    {
      entry: syntheticEntry({
        id: "skill:synthetic-order",
        description:
          "Converts PDFs to HTML. Summarizes invoices. Checks totals.",
      }),
      tasks: [
        { verb: "check", object: "totals" },
        { verb: "convert", object: "PDFs to text" },
        { verb: "write", object: "invoices" },
        { object: "totals", verb: "check" },
      ],
    },
  ]);

  const reordered = measureInferenceTaskPairErrors([
    {
      entry: syntheticEntry({
        id: "skill:synthetic-order",
        description:
          "Converts PDFs to HTML. Summarizes invoices. Checks totals.",
      }),
      tasks: [
        { object: "invoices", verb: "write" },
        { object: "PDFs to text", verb: "convert" },
        { verb: "convert", object: "PDFs to text" },
        { object: "totals", verb: "check" },
      ],
    },
  ]);

  assert.deepEqual(reordered, first);
  assert.equal(first.exact, 1);
  assert.equal(first.wrongObject, 1);
  assert.equal(first.wrongVerb, 1);
  assert.equal(first.ambiguousExpected, 0);
  assert.equal(first.ambiguousActual, 0);
});

test("empty input returns zeroed breakdown and empty lists", () => {
  assert.deepEqual(measureInferenceTaskPairErrors([]), {
    exact: 0,
    wrongVerb: 0,
    wrongObject: 0,
    ambiguousExpected: 0,
    ambiguousActual: 0,
    unmatchedMissed: 0,
    unmatchedExtra: 0,
    unlabelled: 0,
    emptyLabelled: 0,
    leftEmpty: 0,
    stated: 0,
    unambiguousMismatches: [],
    competingPairings: [],
  });
});
