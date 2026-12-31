import assert from "node:assert/strict";
import test from "node:test";
import { measureInference } from "../packages/core/src/infer-fields.ts";
import { measureInferenceIdenticalLabelWeight } from "../packages/core/src/inference-identical-label-weight.ts";

const makeEntry = (overrides = {}) => ({
  id: "skill:synthetic",
  name: "Example helper",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("empty sample returns zero counts and no conflicts", () => {
  const report = measureInferenceIdenticalLabelWeight([]);
  const empty = { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 };

  assert.deepEqual(report, {
    rows: { category: empty, tasks: empty, useCases: empty },
    distinct: { category: empty, tasks: empty, useCases: empty },
    totalRows: 0,
    distinctInputs: 0,
    distinctExamples: 0,
    duplicateRows: 0,
    conflictingInputs: 0,
    conflictingRows: 0,
    conflicts: [],
  });
});

test("duplicated success is counted once in distinct and every time in rows", () => {
  const success = {
    entry: makeEntry({
      id: "skill:dup-success",
      name: "Security scanner",
      description: "Scans code for security vulnerabilities.",
    }),
    category: "security",
    tasks: [{ verb: "scan", object: "code for security vulnerabilities" }],
  };
  const miss = {
    entry: makeEntry({
      id: "skill:single-miss",
      name: "Data helper",
      description: "Organizes CSV datasets for reporting.",
    }),
    category: "documents-and-files",
  };

  const examples = [success, success, success, success, miss];
  const report = measureInferenceIdenticalLabelWeight(examples);

  assert.deepEqual(report.rows, measureInference(examples));
  assert.deepEqual(report.distinct, measureInference([success, miss]));
  assert.equal(report.rows.category.correct, 4);
  assert.equal(report.rows.category.wrong, 1);
  assert.equal(report.distinct.category.correct, 1);
  assert.equal(report.distinct.category.wrong, 1);
  assert.equal(report.totalRows, 5);
  assert.equal(report.distinctInputs, 2);
  assert.equal(report.distinctExamples, 2);
  assert.equal(report.duplicateRows, 3);
  assert.equal(report.conflictingInputs, 0);
  assert.equal(report.conflictingRows, 0);
  assert.deepEqual(report.conflicts, []);
});

test("duplicated miss is counted once in distinct and every time in rows", () => {
  const miss = {
    entry: makeEntry({
      id: "skill:dup-miss",
      name: "Data helper",
      description: "Organizes CSV datasets for reporting.",
    }),
    category: "documents-and-files",
  };
  const success = {
    entry: makeEntry({
      id: "skill:single-success",
      name: "Security scanner",
      description: "Scans code for security vulnerabilities.",
    }),
    category: "security",
  };

  const examples = [miss, miss, miss, miss, success];
  const report = measureInferenceIdenticalLabelWeight(examples);

  assert.deepEqual(report.rows, measureInference(examples));
  assert.deepEqual(report.distinct, measureInference([miss, success]));
  assert.equal(report.rows.category.wrong, 4);
  assert.equal(report.rows.category.correct, 1);
  assert.equal(report.distinct.category.wrong, 1);
  assert.equal(report.distinct.category.correct, 1);
  assert.equal(report.duplicateRows, 3);
  assert.equal(report.conflictingInputs, 0);
});

test("repeated abstentions are preserved in rows and collapsed in distinct", () => {
  const abstention = {
    entry: makeEntry({
      id: "skill:abstain",
      name: "Neutral",
      description: "A plain note with no leading task verb.",
    }),
    tasks: [{ verb: "check", object: "notes" }],
    useCases: ["reviewing notes"],
  };

  const examples = [abstention, abstention, abstention];
  const report = measureInferenceIdenticalLabelWeight(examples);

  assert.deepEqual(report.rows, measureInference(examples));
  assert.equal(report.rows.tasks.leftEmpty, 3);
  assert.equal(report.rows.useCases.leftEmpty, 3);
  assert.equal(report.distinct.tasks.leftEmpty, 1);
  assert.equal(report.distinct.useCases.leftEmpty, 1);
  assert.equal(report.totalRows, 3);
  assert.equal(report.distinctExamples, 1);
  assert.equal(report.duplicateRows, 2);
  assert.equal(report.conflictingInputs, 0);
});

test("object key order does not create duplicate distinct entries or false conflicts", () => {
  const first = {
    entry: {
      id: "skill:key-order",
      name: "Security audit",
      description: "Audits security permissions.",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["synthetic-fixture"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
    category: "security",
    tasks: [{ verb: "audit", object: "security permissions" }],
  };
  const second = {
    entry: {
      mayBeSaved: true,
      private: false,
      sources: { origin: "stated", value: ["synthetic-fixture"] },
      kind: { origin: "stated", value: "skill" },
      description: "Audits security permissions.",
      name: "Security audit",
      id: "skill:key-order",
    },
    tasks: [{ object: "security permissions", verb: "audit" }],
    category: "security",
  };

  const report = measureInferenceIdenticalLabelWeight([first, second]);

  assert.equal(report.totalRows, 2);
  assert.equal(report.distinctInputs, 1);
  assert.equal(report.distinctExamples, 1);
  assert.equal(report.duplicateRows, 1);
  assert.equal(report.conflictingInputs, 0);
  assert.deepEqual(report.conflicts, []);
});

test("conflicting labels for the same input are surfaced separately and excluded from distinct", () => {
  const entry = makeEntry({
    id: "skill:conflict",
    name: "File audit",
    description: "Audits files for security issues.",
  });
  const labelA = { entry, category: "security" };
  const labelB = { entry, category: "documents-and-files" };
  const clean = {
    entry: makeEntry({
      id: "skill:clean",
      name: "Test runner",
      description: "Checks test coverage and validation.",
    }),
    category: "testing-and-quality",
  };

  const examples = [labelA, labelA, labelB, clean];
  const report = measureInferenceIdenticalLabelWeight(examples);

  assert.deepEqual(report.rows, measureInference(examples));
  assert.deepEqual(report.distinct, measureInference([clean]));
  assert.equal(report.totalRows, 4);
  assert.equal(report.distinctInputs, 2);
  assert.equal(report.distinctExamples, 1);
  assert.equal(report.duplicateRows, 0);
  assert.equal(report.conflictingInputs, 1);
  assert.equal(report.conflictingRows, 3);
  assert.equal(report.conflicts.length, 1);
  assert.deepEqual(report.conflicts[0], {
    id: "skill:conflict",
    name: "File audit",
    rowCount: 3,
    distinctLabelCount: 2,
    labels: [
      { expected: { category: "documents-and-files" }, count: 1 },
      { expected: { category: "security" }, count: 2 },
    ],
  });
});

test("genuinely changed versions stay distinct", () => {
  const v1 = {
    entry: makeEntry({
      id: "skill:versioned",
      name: "Security scanner",
      version: "1.0.0",
      description: "Scans code for security vulnerabilities.",
    }),
    category: "security",
  };
  const v2 = {
    entry: makeEntry({
      id: "skill:versioned",
      name: "Security scanner",
      version: "2.0.0",
      description: "Scans code for security vulnerabilities.",
    }),
    category: "security",
  };

  const report = measureInferenceIdenticalLabelWeight([v1, v2]);

  assert.equal(report.totalRows, 2);
  assert.equal(report.distinctInputs, 2);
  assert.equal(report.distinctExamples, 2);
  assert.equal(report.duplicateRows, 0);
  assert.equal(report.conflictingInputs, 0);
  assert.equal(report.distinct.category.correct, 2);
});

test("different skills with the same name stay distinct", () => {
  const first = {
    entry: makeEntry({
      id: "skill:alpha",
      name: "Security scanner",
      description: "Scans code for security vulnerabilities.",
    }),
    category: "security",
  };
  const second = {
    entry: makeEntry({
      id: "skill:beta",
      name: "Security scanner",
      description: "Scans code for security vulnerabilities.",
    }),
    category: "security",
  };

  const report = measureInferenceIdenticalLabelWeight([first, second]);

  assert.equal(report.totalRows, 2);
  assert.equal(report.distinctInputs, 2);
  assert.equal(report.distinctExamples, 2);
  assert.equal(report.duplicateRows, 0);
  assert.equal(report.conflictingInputs, 0);
  assert.equal(report.distinct.category.correct, 2);
});

test("rejects missing or blank entry.id", () => {
  assert.throws(
    () =>
      measureInferenceIdenticalLabelWeight([
        { entry: makeEntry({ id: "   " }), category: "other" },
      ]),
    TypeError,
  );
});
