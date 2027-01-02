import assert from "node:assert/strict";
import test from "node:test";
import {
  EXPLICIT_SUBJECT_EVALUATION_CASES,
  evaluateExplicitSubjectInference,
} from "../packages/core/src/explicit-subject-inference-accuracy.ts";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const makeEntry = (id, name, description, tasks) => ({
  id,
  name,
  description,
  kind: { value: "tool", origin: "stated" },
  ...(tasks ? { tasks } : {}),
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});

const summaryFor = (report, wording) =>
  report.byWording.find((item) => item.wording === wording);

test("measures explicit-subject gap across paired imperative and ordinary sentences", () => {
  const report = evaluateExplicitSubjectInference();

  assert.equal(report.validationBasis, "synthetic-hand-labelled-only");
  assert.equal(report.realAccuracyClaimed, false);

  const imperative = summaryFor(report, "imperative");
  const explicitSubject = summaryFor(report, "explicit-subject");
  assert.ok(imperative);
  assert.ok(explicitSubject);

  assert.deepEqual(imperative.tasks, {
    correct: 6,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(explicitSubject.tasks, {
    correct: 0,
    wrong: 0,
    leftEmpty: 6,
    unlabelled: 0,
  });

  // Every imperative/explicit-subject pair changes from a correct task to empty.
  assert.equal(report.pairs.length, 6);
  assert.equal(report.changedPredictions.length, 6);
  for (const changed of report.changedPredictions) {
    assert.equal(changed.changed, true);
    assert.equal(changed.imperativeOutcome, "correct");
    assert.equal(changed.explicitSubjectOutcome, "left-empty");
    assert.deepEqual(changed.imperativeTasks, changed.expectedTasks);
    assert.equal(changed.explicitSubjectTasks, undefined);
  }
});

test("reports control wordings accurately and matches measureInference totals", () => {
  const report = evaluateExplicitSubjectInference();

  const thirdParty = summaryFor(report, "third-party-subject");
  const negation = summaryFor(report, "explicit-negation");
  const comparison = summaryFor(report, "comparison");
  const stated = summaryFor(report, "stated-task");

  assert.deepEqual(thirdParty?.tasks, {
    correct: 0,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 3,
  });
  assert.deepEqual(negation?.tasks, {
    correct: 0,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 3,
  });
  assert.deepEqual(comparison?.tasks, {
    correct: 3,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(stated?.tasks, {
    correct: 0,
    wrong: 1,
    leftEmpty: 1,
    unlabelled: 0,
  });

  // Third-party and negation controls emit no spurious tasks.
  for (const item of report.cases.filter(
    (entry) =>
      entry.wording === "third-party-subject" ||
      entry.wording === "explicit-negation",
  )) {
    assert.equal(item.predictedTasks, undefined);
  }

  // Overall counts match direct measureInference and sum of per-wording counts.
  const direct = measureInference(
    EXPLICIT_SUBJECT_EVALUATION_CASES.map((item) => ({
      entry: structuredClone(item.entry),
      ...(item.expectedTasks !== undefined
        ? { tasks: item.expectedTasks }
        : {}),
    })),
  ).tasks;
  assert.deepEqual(report.overallTasks, direct);

  const summed = report.byWording.reduce(
    (acc, item) => ({
      correct: acc.correct + item.tasks.correct,
      wrong: acc.wrong + item.tasks.wrong,
      leftEmpty: acc.leftEmpty + item.tasks.leftEmpty,
      unlabelled: acc.unlabelled + item.tasks.unlabelled,
    }),
    { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
  );
  assert.deepEqual(report.overallTasks, summed);
});

test("preserves stated tasks verbatim through inferFields", () => {
  const report = evaluateExplicitSubjectInference();
  assert.equal(report.statedChecked, 2);
  assert.equal(report.statedPreserved, 2);

  for (const item of EXPLICIT_SUBJECT_EVALUATION_CASES.filter(
    (entry) => entry.wording === "stated-task",
  )) {
    const before = structuredClone(item.entry);
    const after = inferFields(item.entry);
    assert.deepEqual(after.tasks, before.tasks);
    assert.deepEqual(item.entry, before);
  }
});

test("accounting with fixed expected labels separates correct, wrong, leftEmpty and unlabelled", () => {
  const customCases = [
    {
      id: "fixed-correct",
      pairId: "fixed-pair",
      wording: "imperative",
      entry: makeEntry("fixed-correct", "file-helper", "Search files."),
      expectedTasks: [{ verb: "search", object: "files" }],
    },
    {
      id: "fixed-wrong",
      pairId: "fixed-wrong-pair",
      wording: "imperative",
      entry: makeEntry("fixed-wrong", "file-helper", "Search files."),
      expectedTasks: [{ verb: "audit", object: "reports" }],
    },
    {
      id: "fixed-empty",
      pairId: "fixed-pair",
      wording: "explicit-subject",
      entry: makeEntry(
        "fixed-empty",
        "file-helper",
        "This tool searches files.",
      ),
      expectedTasks: [{ verb: "search", object: "files" }],
    },
    {
      id: "fixed-unlabelled",
      pairId: "fixed-unlabelled",
      wording: "third-party-subject",
      entry: makeEntry(
        "fixed-unlabelled",
        "file-helper",
        "Users search files.",
      ),
    },
  ];

  const report = evaluateExplicitSubjectInference(customCases);
  assert.deepEqual(report.overallTasks, {
    correct: 1,
    wrong: 1,
    leftEmpty: 1,
    unlabelled: 1,
  });
  assert.equal(report.changedPredictions.length, 1);
  assert.equal(report.changedPredictions[0]?.pairId, "fixed-pair");
  assert.equal(report.changedPredictions[0]?.imperativeOutcome, "correct");
  assert.equal(
    report.changedPredictions[0]?.explicitSubjectOutcome,
    "left-empty",
  );
});

test("rejects duplicate ids, mismatched entry ids and invalid wording values", () => {
  const valid = makeEntry("dup", "file-helper", "Search files.");
  assert.throws(
    () =>
      evaluateExplicitSubjectInference([
        { id: "dup", pairId: "p1", wording: "imperative", entry: valid },
        { id: "dup", pairId: "p2", wording: "imperative", entry: valid },
      ]),
    /duplicate case id/,
  );
  assert.throws(
    () =>
      evaluateExplicitSubjectInference([
        {
          id: "expected",
          pairId: "p1",
          wording: "imperative",
          entry: makeEntry("other", "file-helper", "Search files."),
        },
      ]),
    /entry\.id must match case\.id/,
  );
  assert.throws(
    () =>
      evaluateExplicitSubjectInference([
        {
          id: "bad-wording",
          pairId: "p1",
          wording: "unknown",
          entry: makeEntry("bad-wording", "file-helper", "Search files."),
        },
      ]),
    /unsupported wording/,
  );
});
