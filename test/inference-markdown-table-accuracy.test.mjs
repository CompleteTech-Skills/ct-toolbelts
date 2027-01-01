import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import {
  MARKDOWN_TABLE_FIELDS,
  createSyntheticMarkdownTablePairs,
  measureMarkdownTableAccuracy,
} from "../packages/core/src/inference-markdown-table-accuracy.ts";

const makeEntry = (id, description, extra = {}) => ({
  id,
  name: "Table Fixture Helper",
  kind: { value: "skill", origin: "stated" },
  description,
  sources: { value: ["synthetic-markdown-table-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...extra,
});

test("measures required synthetic Markdown table scenarios and matches measureInference", () => {
  const pairs = createSyntheticMarkdownTablePairs();
  const report = measureMarkdownTableAccuracy(pairs);

  assert.equal(report.pendingIssue, 183);
  assert.equal(
    report.validationBasis,
    "explicitly-synthetic-supplied-fixtures-only",
  );
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.inferenceRulesChanged, false);
  assert.equal(report.modelCallsUsed, false);

  assert.equal(report.totalPairs, 7);
  assert.equal(report.labelledPairCount, 6);
  assert.equal(report.unlabelledPairCount, 1);

  const scenarios = new Set(pairs.map((pair) => pair.scenario));
  for (const required of [
    "neighboring-supported-unsupported",
    "input-output-columns",
    "empty-cell",
    "header-only",
    "unrelated-setup-table",
  ]) {
    assert.ok(scenarios.has(required), `missing scenario ${required}`);
  }

  const labelled = pairs.filter((pair) => pair.expected !== undefined);
  const proseEval = measureInference(
    labelled.map((pair) => ({
      entry: pair.prose,
      ...pair.expected,
    })),
  );
  const tableEval = measureInference(
    labelled.map((pair) => ({
      entry: pair.table,
      ...pair.expected,
    })),
  );

  for (const field of MARKDOWN_TABLE_FIELDS) {
    const fieldReport = report.fields[field];
    assert.equal(fieldReport.labelled, 6);
    assert.equal(fieldReport.unlabelled, 1);
    assert.equal(fieldReport.prose.correct, proseEval[field].correct);
    assert.equal(fieldReport.prose.wrong, proseEval[field].wrong);
    assert.equal(fieldReport.prose.abstained, proseEval[field].leftEmpty);
    assert.equal(fieldReport.table.correct, tableEval[field].correct);
    assert.equal(fieldReport.table.wrong, tableEval[field].wrong);
    assert.equal(fieldReport.table.abstained, tableEval[field].leftEmpty);
    assert.equal(fieldReport.prose.unlabelled, 1);
    assert.equal(fieldReport.table.unlabelled, 1);
    assert.equal(
      fieldReport.prose.correct +
        fieldReport.prose.wrong +
        fieldReport.prose.abstained,
      fieldReport.labelled,
    );
    assert.equal(
      fieldReport.table.correct +
        fieldReport.table.wrong +
        fieldReport.table.abstained,
      fieldReport.labelled,
    );
  }

  assert.deepEqual(
    report.unlabelledPairs.map((row) => row.id),
    ["syn-table-unlabelled-observation"],
  );
  assert.deepEqual(report.controls.statedFieldsPreserved, [
    "syn-table-stated-field-control",
  ]);
  assert.deepEqual(report.controls.statedFieldsChanged, []);
  assert.equal(report.controls.statedFieldsChecked, 6);
  assert.equal(
    report.controls.derivedFieldsWithProvenance,
    report.controls.derivedFieldsChecked,
  );
  assert.deepEqual(report.controls.derivedFieldsMissingProvenance, []);
  assert.equal(report.controls.inputProvenancePreserved.length, pairs.length);
  assert.deepEqual(report.controls.inputProvenanceChanged, []);
});

test("keeps partially labelled fields separate from correct, wrong and abstained", () => {
  const id = "syn-partial-label";
  const pair = {
    id,
    scenario: "empty-cell",
    prose: makeEntry(id, "Extract text from PDF files."),
    table: makeEntry(
      id,
      "| Action | Notes |\n| --- | --- |\n| Extract text from PDF files | |",
    ),
    expected: {
      tasks: [{ verb: "extract", object: "text from PDF files" }],
    },
  };

  const report = measureMarkdownTableAccuracy([pair]);
  assert.equal(report.labelledPairCount, 1);
  assert.equal(report.unlabelledPairCount, 0);
  assert.equal(report.fields.tasks.labelled, 1);
  assert.equal(report.fields.tasks.unlabelled, 0);
  assert.equal(report.fields.category.labelled, 0);
  assert.equal(report.fields.category.unlabelled, 1);
  assert.equal(report.fields.category.prose.correct, 0);
  assert.equal(report.fields.category.table.wrong, 0);
  assert.equal(report.fields.category.table.abstained, 0);
  assert.equal(report.fields.useCases.labelled, 0);
  assert.equal(report.fields.useCases.unlabelled, 1);
});

test("flags rows where only the table version invents a task", () => {
  const onlyTableInvents = {
    id: "syn-table-invents-only",
    scenario: "neighboring-supported-unsupported",
    prose: makeEntry("syn-table-invents-only", "Check JSON schemas."),
    table: makeEntry(
      "syn-table-invents-only",
      "Audit network traffic. | Action | Supported |\n| --- | --- |",
    ),
    expected: {
      tasks: [{ verb: "check", object: "JSON schemas" }],
    },
  };
  const bothInvent = {
    id: "syn-both-invent",
    scenario: "neighboring-supported-unsupported",
    prose: makeEntry("syn-both-invent", "Audit network traffic."),
    table: makeEntry("syn-both-invent", "Audit network traffic."),
    expected: {
      tasks: [{ verb: "check", object: "JSON schemas" }],
    },
  };

  const report = measureMarkdownTableAccuracy([onlyTableInvents, bothInvent]);
  assert.deepEqual(
    report.tableOnlyInventedTasks.map((row) => row.id),
    ["syn-table-invents-only"],
  );
  assert.deepEqual(report.tableOnlyInventedTasks[0].tasks, [
    { verb: "audit", object: "network traffic" },
  ]);
});

test("flags rows where only the table version reverses task direction", () => {
  const autoDetected = {
    id: "syn-table-reverses-auto",
    scenario: "input-output-columns",
    prose: makeEntry("syn-table-reverses-auto", "Convert CSV to JSON."),
    table: makeEntry("syn-table-reverses-auto", "Convert JSON to CSV."),
    expected: {
      tasks: [{ verb: "convert", object: "CSV to JSON" }],
    },
  };
  const explicitReversed = {
    id: "syn-table-reverses-explicit",
    scenario: "input-output-columns",
    prose: makeEntry("syn-table-reverses-explicit", "Check input schema."),
    table: makeEntry("syn-table-reverses-explicit", "Check output schema."),
    expected: {
      tasks: [{ verb: "check", object: "input schema" }],
    },
    reversedTasks: [{ verb: "check", object: "output schema" }],
  };
  const bothReversed = {
    id: "syn-both-reverse",
    scenario: "input-output-columns",
    prose: makeEntry("syn-both-reverse", "Convert JSON to CSV."),
    table: makeEntry("syn-both-reverse", "Convert JSON to CSV."),
    expected: {
      tasks: [{ verb: "convert", object: "CSV to JSON" }],
    },
  };

  const report = measureMarkdownTableAccuracy([
    autoDetected,
    explicitReversed,
    bothReversed,
  ]);
  assert.deepEqual(
    report.tableOnlyReversedDirections.map((row) => row.id),
    ["syn-table-reverses-auto", "syn-table-reverses-explicit"],
  );
  assert.deepEqual(report.tableOnlyReversedDirections[0].tasks, [
    { verb: "convert", object: "JSON to CSV" },
  ]);
  assert.deepEqual(report.tableOnlyReversedDirections[1].tasks, [
    { verb: "check", object: "output schema" },
  ]);
});

test("preserves stated fields, keeps worked-out provenance, and avoids mutating inputs", () => {
  const id = "syn-one-sided-stated";
  const pairs = [
    {
      id,
      scenario: "stated-field-control",
      prose: makeEntry(id, "Write documentation.", {
        category: { value: "writing-and-content", origin: "stated" },
      }),
      table: makeEntry(
        id,
        "| Action | Output |\n| --- | --- |\n| Write documentation | HTML |",
        {
          tasks: {
            value: [{ verb: "write", object: "documentation" }],
            origin: "stated",
          },
        },
      ),
      expected: {
        category: "writing-and-content",
        tasks: [{ verb: "write", object: "documentation" }],
        useCases: [],
      },
    },
  ];
  const snapshot = structuredClone(pairs);
  const report = measureMarkdownTableAccuracy(pairs);

  assert.deepEqual(pairs, snapshot);
  assert.equal(report.controls.statedFieldsChecked, 2);
  assert.deepEqual(report.controls.statedFieldsPreserved, [id]);
  assert.deepEqual(report.controls.statedFieldsChanged, []);
  assert.equal(
    report.controls.derivedFieldsWithProvenance,
    report.controls.derivedFieldsChecked,
  );
  assert.deepEqual(report.controls.derivedFieldsMissingProvenance, []);

  const inferredTable = inferFields(structuredClone(pairs[0].table));
  assert.deepEqual(inferredTable.tasks, pairs[0].table.tasks);
  if (inferredTable.category !== undefined) {
    assert.equal(inferredTable.category.origin, "worked-out");
  }
});

test("accepts CRLF line endings in Markdown table descriptions", () => {
  const id = "syn-crlf-table";
  const pair = {
    id,
    scenario: "unrelated-setup-table",
    prose: makeEntry(id, "Summarize meeting notes."),
    table: makeEntry(
      id,
      "| Setting | Value |\r\n| --- | --- |\r\n| Runtime | Node 22 |\r\n\r\nSummarize meeting notes.",
    ),
    expected: {
      category: "communication",
      tasks: [{ verb: "summarize", object: "meeting notes" }],
      useCases: [],
    },
  };

  const report = measureMarkdownTableAccuracy([pair]);
  assert.equal(report.totalPairs, 1);
  assert.equal(report.fields.tasks.prose.correct, 1);
  assert.equal(report.fields.tasks.table.labelled, 1);
});

test("rejects invalid fixture definitions without partial state", () => {
  const valid = createSyntheticMarkdownTablePairs()[0];

  assert.throws(
    () => measureMarkdownTableAccuracy([valid, valid]),
    /duplicate fixture id/,
  );
  assert.throws(
    () => measureMarkdownTableAccuracy([{ ...valid, id: "   " }]),
    /non-empty string/,
  );
  assert.throws(
    () => measureMarkdownTableAccuracy([{ ...valid, scenario: "unknown" }]),
    /unsupported scenario/,
  );
  assert.throws(
    () =>
      measureMarkdownTableAccuracy([
        { ...valid, table: { ...valid.table, id: "other-id" } },
      ]),
    /id mismatch/,
  );
  assert.throws(
    () =>
      measureMarkdownTableAccuracy([
        { ...valid, table: { ...valid.table, description: 123 } },
      ]),
    /table\.description must be a string/,
  );
  assert.throws(
    () =>
      measureMarkdownTableAccuracy([
        { ...valid, reversedTasks: [{ verb: "", object: "files" }] },
      ]),
    /non-empty verb and object strings/,
  );
});
