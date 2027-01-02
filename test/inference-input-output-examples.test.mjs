import assert from "node:assert/strict";
import test from "node:test";
import {
  createReviewedInputOutputFixtures,
  evaluateInputOutputExamples,
  INPUT_OUTPUT_EXAMPLE_KINDS,
} from "../packages/core/src/inference-input-output-examples.ts";

const makeEntry = (id, description, overrides = {}) => ({
  id,
  name: "Format helper",
  kind: { value: "skill", origin: "stated" },
  description,
  sources: { value: ["synthetic"], origin: "stated" },
  sourceTags: ["formats"],
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const task = (verb, object) => ({ verb, object });

test("evaluates the reviewed input-output fixture set without changing inference rules", () => {
  const fixtures = createReviewedInputOutputFixtures();
  const report = evaluateInputOutputExamples(fixtures);

  assert.equal(report.validationBasis, "reviewed-offline-fixtures-only");
  assert.equal(report.evidenceKind, "synthetic-diagnostic-not-real-accuracy");
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.inferenceRulesChanged, false);
  assert.equal(report.liveListingsFetched, false);
  assert.equal(report.holdPendingIssue, "#183");

  assert.equal(report.totalFixtures, 9);
  for (const kind of INPUT_OUTPUT_EXAMPLE_KINDS) {
    assert.ok(report.byKind[kind].total >= 1, `expected fixture for ${kind}`);
  }

  assert.equal(report.counts.statedPreserved, 1);
  assert.equal(report.counts.statedBroken, 0);
  assert.deepEqual(report.failingFixtureIds.statedBroken, []);
  assert.deepEqual(report.failingFixtureIds.reversed, []);

  assert.deepEqual(report.failingFixtureIds.omitted, [
    "io-input-then-output-plain",
    "io-output-then-input-plain",
  ]);
  assert.deepEqual(report.failingFixtureIds.unrelatedExtra, [
    "input-only-example-with-verb",
    "two-unrelated-examples-with-verbs",
  ]);
  assert.deepEqual(report.failingFixtureIds.all, [
    "io-input-then-output-plain",
    "io-output-then-input-plain",
    "input-only-example-with-verb",
    "two-unrelated-examples-with-verbs",
  ]);

  assert.equal(report.counts.passed, 5);
  assert.equal(report.counts.passedTask, 2);
  assert.equal(report.counts.passedAbstention, 2);
  assert.equal(report.counts.passedStated, 1);
  assert.equal(report.counts.failed, 4);
  assert.equal(report.counts.reversed, 0);
  assert.equal(report.counts.omitted, 2);
  assert.equal(report.counts.unrelatedExtra, 2);
  assert.equal(report.counts.reversedAndExtra, 0);

  const stated = report.fixtureResults.find(
    (item) => item.id === "source-stated-output-before-input",
  );
  assert.equal(stated.outcome, "pass-stated");
  assert.equal(stated.passed, true);
  assert.equal(stated.statedPreserved, true);
  assert.equal(stated.predictedOrigin, "stated");
  assert.deepEqual(stated.predictedTasks, [task("convert", "CSV to JSON")]);

  const ioOmitted = report.failingFixtures.find(
    (item) => item.id === "io-input-then-output-plain",
  );
  assert.equal(ioOmitted.outcome, "omitted");
  assert.equal(ioOmitted.description, "Input: CSV rows. Output: JSON array.");
  assert.deepEqual(ioOmitted.predictedTasks, []);
  assert.deepEqual(ioOmitted.omittedExpectedTasks, [
    task("convert", "CSV to JSON"),
  ]);
  assert.ok(ioOmitted.note && ioOmitted.note.length > 0);

  const unrelated = report.failingFixtures.find(
    (item) => item.id === "two-unrelated-examples-with-verbs",
  );
  assert.equal(unrelated.outcome, "unrelated-extra");
  assert.deepEqual(unrelated.extraTasks, [task("audit", "dependencies")]);
  assert.deepEqual(unrelated.reversedTasksFound, []);
});

test("distinguishes reversed tasks from omitted tasks and unrelated extras", () => {
  const report = evaluateInputOutputExamples([
    {
      id: "reversed-only",
      kind: "output-then-input",
      entry: makeEntry("reversed-only", "Converts JSON to CSV."),
      acceptableTasks: [task("convert", "CSV to JSON")],
      reversedTasks: [task("convert", "JSON to CSV")],
      allowAbstention: false,
    },
    {
      id: "reversed-and-extra",
      kind: "two-unrelated-examples",
      entry: makeEntry(
        "reversed-and-extra",
        "Converts JSON to CSV. Audit dependencies.",
      ),
      acceptableTasks: [task("convert", "CSV to JSON")],
      reversedTasks: [task("convert", "JSON to CSV")],
      allowAbstention: false,
    },
    {
      id: "omitted-no-verb",
      kind: "input-then-output",
      entry: makeEntry("omitted-no-verb", "Input: CSV. Output: JSON."),
      acceptableTasks: [task("convert", "CSV to JSON")],
      reversedTasks: [task("convert", "JSON to CSV")],
      allowAbstention: false,
    },
    {
      id: "extra-when-abstain-expected",
      kind: "input-only",
      entry: makeEntry("extra-when-abstain-expected", "Check schema."),
      allowAbstention: true,
    },
    {
      id: "accepted-abstention",
      kind: "input-only",
      entry: makeEntry("accepted-abstention", "Input: CSV file."),
      allowAbstention: true,
    },
  ]);

  assert.equal(report.counts.passed, 1);
  assert.equal(report.counts.passedAbstention, 1);
  assert.equal(report.counts.failed, 4);
  assert.equal(report.counts.reversed, 1);
  assert.equal(report.counts.reversedAndExtra, 1);
  assert.equal(report.counts.omitted, 1);
  assert.equal(report.counts.unrelatedExtra, 1);

  assert.deepEqual(report.failingFixtureIds.reversed, [
    "reversed-only",
    "reversed-and-extra",
  ]);
  assert.deepEqual(report.failingFixtureIds.omitted, ["omitted-no-verb"]);
  assert.deepEqual(report.failingFixtureIds.unrelatedExtra, [
    "reversed-and-extra",
    "extra-when-abstain-expected",
  ]);
  assert.deepEqual(report.failingFixtureIds.all, [
    "reversed-only",
    "reversed-and-extra",
    "omitted-no-verb",
    "extra-when-abstain-expected",
  ]);

  const rev = report.failingFixtures.find(
    (item) => item.id === "reversed-only",
  );
  assert.equal(rev.outcome, "reversed");
  assert.deepEqual(rev.reversedTasksFound, [task("convert", "JSON to CSV")]);
  assert.deepEqual(rev.extraTasks, []);

  const both = report.failingFixtures.find(
    (item) => item.id === "reversed-and-extra",
  );
  assert.equal(both.outcome, "reversed-and-extra");
  assert.deepEqual(both.reversedTasksFound, [task("convert", "JSON to CSV")]);
  assert.deepEqual(both.extraTasks, [task("audit", "dependencies")]);
});

test("handles CRLF descriptions and does not mutate caller inputs", () => {
  const entry = makeEntry(
    "crlf-case",
    "Input: CSV rows.\r\nOutput: JSON array.\r\nConvert CSV to JSON.",
  );
  const before = structuredClone(entry);
  const report = evaluateInputOutputExamples([
    {
      id: "crlf-case",
      kind: "input-then-output",
      entry,
      acceptableTasks: [task("convert", "CSV to JSON")],
      reversedTasks: [task("convert", "JSON to CSV")],
      allowAbstention: false,
    },
  ]);

  assert.deepEqual(entry, before);
  assert.equal(report.counts.passedTask, 1);
  assert.equal(report.counts.failed, 0);
});

test("rejects malformed fixtures, duplicates, overlaps, and missing expectations", () => {
  const valid = makeEntry("f1", "Converts CSV to JSON.");

  assert.throws(() => evaluateInputOutputExamples([null]), /must be an object/);
  assert.throws(
    () =>
      evaluateInputOutputExamples([
        {
          id: " ",
          kind: "explicit-conversion",
          entry: valid,
          allowAbstention: true,
        },
      ]),
    /non-empty string/,
  );
  assert.throws(
    () =>
      evaluateInputOutputExamples([
        {
          id: "f1",
          kind: "explicit-conversion",
          entry: valid,
          allowAbstention: true,
        },
        {
          id: "f1",
          kind: "explicit-conversion",
          entry: valid,
          allowAbstention: true,
        },
      ]),
    /duplicate fixture id/,
  );
  assert.throws(
    () =>
      evaluateInputOutputExamples([
        {
          id: "f1",
          kind: "unknown-kind",
          entry: valid,
          allowAbstention: true,
        },
      ]),
    /unsupported fixture kind/,
  );
  assert.throws(
    () =>
      evaluateInputOutputExamples([
        {
          id: "other",
          kind: "explicit-conversion",
          entry: valid,
          allowAbstention: true,
        },
      ]),
    /entry id mismatch/,
  );
  assert.throws(
    () =>
      evaluateInputOutputExamples([
        {
          id: "f1",
          kind: "explicit-conversion",
          entry: makeEntry("f1", "Converts CSV to JSON.", { name: " " }),
          allowAbstention: true,
        },
      ]),
    /entry\.name must be a non-empty string/,
  );
  assert.throws(
    () =>
      evaluateInputOutputExamples([
        {
          id: "f1",
          kind: "explicit-conversion",
          entry: valid,
          allowAbstention: "yes",
        },
      ]),
    /allowAbstention must be a boolean/,
  );
  assert.throws(
    () =>
      evaluateInputOutputExamples([
        {
          id: "f1",
          kind: "explicit-conversion",
          entry: valid,
          acceptableTasks: [task("", "CSV to JSON")],
        },
      ]),
    /non-empty verb and object/,
  );
  assert.throws(
    () =>
      evaluateInputOutputExamples([
        {
          id: "f1",
          kind: "explicit-conversion",
          entry: valid,
          acceptableTasks: [task("convert", "CSV to JSON")],
          reversedTasks: [task("convert", "csv to json")],
        },
      ]),
    /overlap/,
  );
  assert.throws(
    () =>
      evaluateInputOutputExamples([
        {
          id: "f1",
          kind: "explicit-conversion",
          entry: valid,
        },
      ]),
    /acceptableTasks or allowAbstention/,
  );
});
