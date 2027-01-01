import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { reviewRetiredCapabilities } from "../packages/core/src/inference-retired-capability-review.ts";

const stated = (value) => ({ value, origin: "stated" });
const task = (verb, object) => ({ verb, object });
const entry = (id, name, description, extra = {}) => ({
  id,
  name,
  description,
  kind: stated("skill"),
  sources: stated(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...extra,
});

test("reviews paired active and retired tasks regardless of clause order", () => {
  const examples = [
    {
      entry: entry(
        "active-first",
        "Format Converter",
        "Convert JSON files. Convert CSV files.",
      ),
      activeTasks: [task("convert", "JSON files")],
      retiredTasks: [task("convert", "CSV files")],
    },
    {
      entry: entry(
        "retired-first",
        "Format Converter",
        "Convert CSV files. Convert JSON files.",
      ),
      activeTasks: [task("convert", "JSON files")],
      retiredTasks: [task("convert", "CSV files")],
    },
  ];

  for (const example of examples) {
    const expectedTasks = example.entry.description.startsWith("Convert JSON")
      ? [task("convert", "JSON files"), task("convert", "CSV files")]
      : [task("convert", "CSV files"), task("convert", "JSON files")];
    assert.deepEqual(
      inferFields(structuredClone(example.entry)).tasks?.value,
      expectedTasks,
    );
  }
  const report = reviewRetiredCapabilities(examples);
  assert.equal(report.counts.listings, 2);
  assert.equal(report.counts.activeMatches, 2);
  assert.equal(report.counts.retiredInferred, 2);
  assert.equal(report.counts.otherGuesses, 0);
  assert.equal(report.counts.abstentions, 0);
  assert.deepEqual(
    report.retiredInferred.map(({ entryId, task: inferred }) => [
      entryId,
      inferred,
    ]),
    [
      ["active-first", task("convert", "CSV files")],
      ["retired-first", task("convert", "CSV files")],
    ],
  );
  assert.deepEqual(report.activeMatches[0].task, task("convert", "JSON files"));
});

test("keeps a shared verb with a different object distinct", () => {
  const report = reviewRetiredCapabilities([
    {
      entry: entry(
        "different-object",
        "Format Converter",
        "Convert JSON files.",
      ),
      activeTasks: [task("convert", "JSON files")],
      retiredTasks: [task("convert", "CSV files")],
    },
  ]);

  assert.equal(report.counts.activeMatches, 1);
  assert.equal(report.counts.retiredInferred, 0);
  assert.equal(report.counts.otherGuesses, 0);
  assert.equal(report.counts.abstentions, 0);
});

test("reports abstention when no replacement task is supplied in the description", () => {
  const report = reviewRetiredCapabilities([
    {
      entry: entry(
        "no-replacement",
        "Legacy Converter",
        "This tool no longer converts CSV files.",
      ),
      activeTasks: [task("convert", "JSON files")],
      retiredTasks: [task("convert", "CSV files")],
    },
  ]);

  assert.equal(report.counts.activeMatches, 0);
  assert.equal(report.counts.retiredInferred, 0);
  assert.equal(report.counts.otherGuesses, 0);
  assert.equal(report.counts.abstentions, 1);
  assert.deepEqual(report.abstentions[0], {
    entryId: "no-replacement",
    name: "Legacy Converter",
    description: "This tool no longer converts CSV files.",
    task: task("convert", "JSON files"),
  });
});

test("retains unrelated guesses and separates stated tasks from predictions", () => {
  const statedTask = task("audit", "release notes");
  const source = entry(
    "stated-label",
    "Meeting Notes Summarizer",
    "Summarize meeting notes. Audit release notes.",
    { tasks: stated([statedTask]) },
  );
  const unchanged = structuredClone(source);
  const result = inferFields(source);
  assert.deepEqual(result.tasks, stated([statedTask]));
  assert.deepEqual(source, unchanged);

  const report = reviewRetiredCapabilities([
    {
      entry: source,
      activeTasks: [task("summarize", "meeting notes")],
      retiredTasks: [task("convert", "CSV files")],
    },
    {
      entry: entry(
        "unrelated-guess",
        "Meeting Notes Summarizer",
        "Summarize meeting notes. Audit release notes.",
      ),
      activeTasks: [task("summarize", "meeting notes")],
      retiredTasks: [task("convert", "CSV files")],
    },
  ]);

  assert.equal(report.counts.statedTasks, 1);
  assert.deepEqual(report.statedTasks, [
    { entryId: "stated-label", task: statedTask },
  ]);
  assert.equal(report.counts.activeMatches, 1);
  assert.equal(report.counts.otherGuesses, 1);
  assert.deepEqual(report.otherGuesses[0], {
    entryId: "unrelated-guess",
    name: "Meeting Notes Summarizer",
    description: "Summarize meeting notes. Audit release notes.",
    task: task("audit", "release notes"),
  });
});

test("rejects an empty listing id", () => {
  assert.throws(
    () =>
      reviewRetiredCapabilities([
        {
          entry: entry("  ", "No id", "Convert JSON files."),
          activeTasks: [],
          retiredTasks: [],
        },
      ]),
    TypeError,
  );
});
