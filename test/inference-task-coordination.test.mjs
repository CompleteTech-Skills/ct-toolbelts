import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const task = (verb, object) => ({ verb, object });
const entry = (id, description, fields = {}) => ({
  id: `skill:${id}`,
  name: "Synthetic task coordinator",
  description,
  kind: marked("skill"),
  sources: marked(["hand-labelled-synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...fields,
});

// Hand-labelled examples only; these are not real listings or an accuracy sample.
const fixtures = [
  {
    id: "shared-object-two-actions",
    description: "Summarizes and drafts a weekly report.",
    expected: [
      task("summarize", "a weekly report"),
      task("draft", "a weekly report"),
    ],
    missedPairs: [
      task("summarize", "a weekly report"),
      task("draft", "a weekly report"),
    ],
    inventedCombinations: [task("summarize", "and drafts a weekly report")],
  },
  {
    id: "different-objects-two-actions",
    description: "Summarizes a report and drafts an invoice.",
    expected: [task("summarize", "a report"), task("draft", "an invoice")],
    missedPairs: [task("summarize", "a report"), task("draft", "an invoice")],
    inventedCombinations: [task("summarize", "a report and drafts an invoice")],
  },
  {
    id: "repeated-verb",
    description: "Checks a report and checks an invoice.",
    expected: [task("check", "a report"), task("check", "an invoice")],
    missedPairs: [task("check", "a report"), task("check", "an invoice")],
    inventedCombinations: [task("check", "a report and checks an invoice")],
  },
  {
    id: "conjunction-in-object-name",
    description: "Checks a red and blue report.",
    expected: [task("check", "a red and blue report")],
    recoveredPairs: [task("check", "a red and blue report")],
  },
  {
    id: "unsupported-reading-verb-and-write",
    description: "Reads a report and writes an invoice.",
    expected: [task("read", "a report"), task("write", "an invoice")],
    missedPairs: [task("read", "a report"), task("write", "an invoice")],
    abstained: true,
  },
  {
    id: "ambiguous-description",
    description: "Checks reports and invoices, depending on the request.",
    expected: [],
    inventedCombinations: [task("check", "reports and invoices")],
  },
];

const labelledExamples = fixtures.map(({ id, description, expected }) => ({
  entry: entry(id, description),
  tasks: expected,
}));

test("hand-labelled coordination fixtures distinguish recoveries, misses, combinations, and abstentions", () => {
  const outcomes = Object.fromEntries(
    fixtures.map((fixture) => {
      const inferred = inferFields(entry(fixture.id, fixture.description));
      return [fixture.id, inferred.tasks?.value ?? []];
    }),
  );

  assert.deepEqual(outcomes, {
    "shared-object-two-actions": [
      task("summarize", "and drafts a weekly report"),
    ],
    "different-objects-two-actions": [
      task("summarize", "a report and drafts an invoice"),
    ],
    "repeated-verb": [task("check", "a report and checks an invoice")],
    "conjunction-in-object-name": [task("check", "a red and blue report")],
    "unsupported-reading-verb-and-write": [],
    "ambiguous-description": [task("check", "reports and invoices")],
  });

  const pairReview = fixtures.reduce(
    (review, fixture) => {
      review.recovered.push(...(fixture.recoveredPairs ?? []));
      review.missed.push(...(fixture.missedPairs ?? []));
      review.inventedCombinations.push(...(fixture.inventedCombinations ?? []));
      review.abstentions += Number(fixture.abstained ?? false);
      return review;
    },
    { recovered: [], missed: [], inventedCombinations: [], abstentions: 0 },
  );
  assert.deepEqual(pairReview, {
    recovered: [task("check", "a red and blue report")],
    missed: [
      task("summarize", "a weekly report"),
      task("draft", "a weekly report"),
      task("summarize", "a report"),
      task("draft", "an invoice"),
      task("check", "a report"),
      task("check", "an invoice"),
      task("read", "a report"),
      task("write", "an invoice"),
    ],
    inventedCombinations: [
      task("summarize", "and drafts a weekly report"),
      task("summarize", "a report and drafts an invoice"),
      task("check", "a report and checks an invoice"),
      task("check", "reports and invoices"),
    ],
    abstentions: 1,
  });
});

test("measureInference keeps synthetic task recovery, errors, and abstentions separate", () => {
  const measured = measureInference(labelledExamples);
  assert.deepEqual(measured.tasks, {
    correct: 1,
    wrong: 4,
    leftEmpty: 1,
    unlabelled: 0,
  });
  assert.equal(measured.category.unlabelled, fixtures.length);
  assert.equal(measured.useCases.unlabelled, fixtures.length);
});

test("stated task fields retain their value and stated provenance", () => {
  const stated = [task("read", "a report"), task("write", "an invoice")];
  const source = entry(
    "stated-tasks",
    "Reads a report and writes an invoice.",
    {
      tasks: marked(stated),
      category: marked("business-and-finance"),
      useCases: marked(["a source-stated workflow"]),
    },
  );

  assert.deepEqual(inferFields(source), source);
  assert.deepEqual(source.tasks, marked(stated));
});
