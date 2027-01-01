import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureInferencePronounTaskObjects } from "../packages/core/src/inference-pronoun-task-objects.ts";

const entry = (id, description, tasks) => ({
  id,
  name: "Document helper",
  ...(description === undefined ? {} : { description }),
  ...(tasks === undefined ? {} : { tasks }),
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});

const task = (verb, object) => ({ verb, object });
const labeled = (id, description, expected) => ({
  id,
  entry: entry(id, description),
  expected,
});

const synthetic = [
  labeled(
    "repeat-file",
    "Converts report.docx to PDF. Summarizes report.docx.",
    task("summarize", "report.docx"),
  ),
  labeled(
    "pronoun-it",
    "Converts report.docx to PDF. Summarizes it.",
    task("summarize", "report.docx"),
  ),
  labeled(
    "pronoun-them",
    "Checks invoices and receipts. Summarizes them.",
    task("summarize", "invoices and receipts"),
  ),
  labeled(
    "pronoun-it-context",
    "Converts report.docx to PDF. Summarizes it for readers.",
    task("summarize", "report.docx"),
  ),
  labeled(
    "pronoun-them-context",
    "Checks invoices and receipts. Summarizes them into one page.",
    task("summarize", "invoices and receipts"),
  ),
  labeled(
    "pronoun-it-language",
    "Converts report.docx to PDF. Summarizes it in French.",
    task("summarize", "report.docx"),
  ),
  labeled(
    "distractor",
    "Archives archive.zip. Converts report.docx to PDF. Summarizes it.",
    task("summarize", "report.docx"),
  ),
  labeled(
    "two-antecedents",
    "Checks invoices. Converts report.docx to PDF. Summarizes it.",
    task("summarize", "report.docx"),
  ),
  labeled("missing-description", undefined, task("summarize", "report.docx")),
  labeled(
    "wrong-object",
    "Checks invoices. Converts report.docx to PDF. Summarizes invoices.",
    task("summarize", "report.docx"),
  ),
  {
    id: "unlabelled",
    entry: entry("unlabelled", "Converts report.docx to PDF. Summarizes it."),
  },
];

test("classifies each synthetic second-action case and reconciles totals", () => {
  const report = measureInferencePronounTaskObjects({ synthetic, genuine: [] });

  assert.equal(report.synthetic.listings, 11);
  assert.deepEqual(report.synthetic.counts, {
    exact: 1,
    unresolvedPronoun: 7,
    wrongObjectGuess: 1,
    otherMismatch: 0,
    abstention: 1,
    unlabelled: 1,
  });
  assert.deepEqual(
    report.synthetic.results.map(({ id, outcome }) => [id, outcome]),
    [
      ["repeat-file", "exact"],
      ["pronoun-it", "unresolved-pronoun"],
      ["pronoun-them", "unresolved-pronoun"],
      ["pronoun-it-context", "unresolved-pronoun"],
      ["pronoun-them-context", "unresolved-pronoun"],
      ["pronoun-it-language", "unresolved-pronoun"],
      ["distractor", "unresolved-pronoun"],
      ["two-antecedents", "unresolved-pronoun"],
      ["missing-description", "abstention"],
      ["wrong-object", "wrong-object-guess"],
      ["unlabelled", "unlabelled"],
    ],
  );
  assert.equal(report.synthetic.reconciliation.labelled, 10);
  assert.equal(report.synthetic.reconciliation.outcomes, 10);
  assert.equal(report.genuine.listings, 0);
  assert.equal(report.genuine.reconciliation.labelled, 0);
});

test("recognizes demonstrative and possessive references by first word only", () => {
  const references = [
    "this in French",
    "these files",
    "those records",
    "its contents",
  ];
  const report = measureInferencePronounTaskObjects({
    synthetic: references.map((object, index) => ({
      id: `reference-${index}`,
      entry: entry(`reference-${index}`, `Summarizes ${object}.`),
      expected: task("summarize", "report.docx"),
    })),
    genuine: [],
  });

  assert.deepEqual(
    report.synthetic.results.map(({ outcome }) => outcome),
    Array(4).fill("unresolved-pronoun"),
  );

  const initialism = measureInferencePronounTaskObjects({
    synthetic: [
      {
        id: "initialism",
        entry: entry("initialism", "Summarizes IT for readers."),
        expected: task("summarize", "report.docx"),
      },
    ],
    genuine: [],
  });
  assert.equal(initialism.synthetic.results[0].outcome, "wrong-object-guess");
});

test("recognizes references followed by punctuation or plural possessive text", () => {
  const references = [
    "it: one page",
    "it:",
    "it—briefly",
    "it–briefly",
    "them: totals only",
    "their totals",
  ];
  const report = measureInferencePronounTaskObjects({
    synthetic: references.map((object, index) => ({
      id: `punctuated-reference-${index}`,
      entry: entry(`punctuated-reference-${index}`, `Summarizes ${object}.`),
      expected: task("summarize", "report.docx"),
    })),
    genuine: [],
  });

  assert.deepEqual(
    report.synthetic.results.map(({ outcome }) => outcome),
    Array(references.length).fill("unresolved-pronoun"),
  );
});

test("keeps source-stated task lists in a separate control group", () => {
  const stated = task("write", "stated task list");
  const control = {
    id: "stated-control",
    entry: entry(
      "stated-control",
      "Converts report.docx to PDF. Summarizes it.",
      {
        value: [stated],
        origin: "stated",
      },
    ),
    expected: task("summarize", "report.docx"),
  };
  const before = structuredClone(control.entry);
  const report = measureInferencePronounTaskObjects({
    synthetic: [],
    genuine: [],
    statedControls: [control],
  });

  assert.deepEqual(report.statedControls, {
    listings: 1,
    preserved: 1,
    replaced: 0,
    results: [{ id: "stated-control", preserved: true, tasks: [stated] }],
  });
  assert.deepEqual(control.entry, before);
  assert.deepEqual(inferFields(control.entry).tasks.value, [stated]);
});

test("keeps the empty genuine hand-sorted set separate from synthetic illustrations", () => {
  const report = measureInferencePronounTaskObjects({
    synthetic: [synthetic[0]],
    genuine: [],
  });

  assert.equal(report.synthetic.counts.exact, 1);
  assert.equal(report.genuine.listings, 0);
  assert.deepEqual(report.genuine.results, []);
});
