import assert from "node:assert/strict";
import test from "node:test";
import {
  createSyntheticExampleCodePairs,
  evaluateExampleCodeBlocks,
  EXAMPLE_CODE_SCENARIOS,
} from "../packages/core/src/inference-example-code-blocks.ts";

const makeEntry = (id, description, overrides = {}) => ({
  id,
  name: "Document helper",
  kind: { value: "skill", origin: "stated" },
  description,
  sources: { value: ["synthetic"], origin: "stated" },
  sourceTags: ["documents"],
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const task = (verb, object) => ({ verb, object });

test("evaluates synthetic paired diagnostics across all required scenarios", () => {
  const pairs = createSyntheticExampleCodePairs();
  const report = evaluateExampleCodeBlocks(pairs);

  assert.equal(report.validationBasis, "synthetic-paired-diagnostic");
  assert.equal(report.evidenceKind, "synthetic-diagnostic-not-real-accuracy");
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.inferenceRulesChanged, false);
  assert.equal(report.liveListingsFetched, false);

  assert.equal(report.totalPairs, 5);
  assert.equal(report.labelledPairs, 4);
  assert.equal(report.unlabelledPairs, 0);
  assert.equal(report.statedPairs, 1);
  assert.equal(report.statedTasksPreserved, 1);
  assert.deepEqual(report.statedTasksBroken, []);
  assert.equal(report.sourceTagsPreserved, 5);
  assert.deepEqual(report.sourceTagsBroken, []);

  for (const scenario of EXAMPLE_CODE_SCENARIOS) {
    assert.equal(report.byScenario[scenario].total, 1);
  }

  assert.equal(report.outcomes.plain.correct, 4);
  assert.equal(report.outcomes.plain.wrong, 0);
  assert.equal(report.outcomes.plain.abstained, 0);
  assert.equal(report.outcomes.plain.statedExcluded, 1);

  assert.equal(report.outcomes.withExample.correct, 0);
  assert.equal(report.outcomes.withExample.wrong, 4);
  assert.equal(report.outcomes.withExample.abstained, 0);
  assert.equal(report.outcomes.withExample.statedExcluded, 1);

  assert.deepEqual(report.measureInference.plain.tasks, {
    correct: 4,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(report.measureInference.withExample.tasks, {
    correct: 0,
    wrong: 4,
    leftEmpty: 0,
    unlabelled: 0,
  });

  assert.deepEqual(report.transitions.newlyIntroducedWrong, [
    "fenced-after-distractor",
    "fenced-before-distractor",
    "inline-real-object",
    "example-only-description",
  ]);
  assert.deepEqual(report.transitions.lostCorrect, [
    "fenced-after-distractor",
    "fenced-before-distractor",
    "inline-real-object",
    "example-only-description",
  ]);
  assert.deepEqual(report.transitions.lostCorrectToWrong, [
    "fenced-after-distractor",
    "fenced-before-distractor",
    "inline-real-object",
    "example-only-description",
  ]);
  assert.deepEqual(report.transitions.lostCorrectToAbstention, []);

  const after = report.pairDetails.find(
    (item) => item.id === "fenced-after-distractor",
  );
  assert.deepEqual(after.newlyWrongTasks, [task("audit", "dependencies")]);
  assert.deepEqual(after.lostExpectedTasks, []);

  const before = report.pairDetails.find(
    (item) => item.id === "fenced-before-distractor",
  );
  assert.deepEqual(before.newlyWrongTasks, [task("audit", "dependencies")]);
  assert.deepEqual(before.lostExpectedTasks, [
    task("convert", "a PDF to text"),
  ]);

  const inline = report.pairDetails.find(
    (item) => item.id === "inline-real-object",
  );
  assert.deepEqual(inline.withExampleTasks, [
    task("convert", "`config.json` to YAML"),
  ]);
  assert.deepEqual(inline.lostExpectedTasks, [
    task("convert", "config.json to YAML"),
  ]);

  const stated = report.pairDetails.find(
    (item) => item.id === "source-stated-tasks-survive",
  );
  assert.equal(stated.status, "excluded-stated");
  assert.equal(stated.statedPreserved, true);
  assert.equal(stated.plainOrigin, "stated");
  assert.equal(stated.withExampleOrigin, "stated");
  assert.deepEqual(stated.withExampleTasks, [task("convert", "a PDF to text")]);
});

test("reports abstentions, new abstentions, and unlabelled pairs separately", () => {
  const report = evaluateExampleCodeBlocks([
    {
      id: "becomes-abstention",
      scenario: "example-only",
      plain: makeEntry("becomes-abstention", "Converts a PDF to text."),
      withExample: makeEntry(
        "becomes-abstention",
        "```sh\naudit packages\n```",
      ),
      expectedTasks: [task("convert", "a PDF to text")],
    },
    {
      id: "stays-abstained",
      scenario: "example-only",
      plain: makeEntry("stays-abstained", "A helpful document tool."),
      withExample: makeEntry("stays-abstained", "```sh\nfoo\n```"),
      expectedTasks: [task("convert", "a PDF to text")],
    },
    {
      id: "abstained-to-wrong",
      scenario: "fenced-after",
      plain: makeEntry("abstained-to-wrong", "A helpful document tool."),
      withExample: makeEntry(
        "abstained-to-wrong",
        "A helpful document tool.\n\n```sh\n# example.\nAudit dependencies.\n```",
      ),
      expectedTasks: [task("convert", "a PDF to text")],
    },
    {
      id: "unlabelled-pair",
      scenario: "fenced-after",
      plain: makeEntry("unlabelled-pair", "Converts a PDF to text."),
      withExample: makeEntry(
        "unlabelled-pair",
        "Converts a PDF to text.\n\n```sh\n# example.\nAudit dependencies.\n```",
      ),
    },
  ]);

  assert.equal(report.labelledPairs, 3);
  assert.equal(report.unlabelledPairs, 1);
  assert.equal(report.outcomes.plain.unlabelled, 1);
  assert.equal(report.outcomes.withExample.unlabelled, 1);
  assert.deepEqual(report.transitions.plainAbstentions, [
    "stays-abstained",
    "abstained-to-wrong",
  ]);
  assert.deepEqual(report.transitions.withExampleAbstentions, [
    "becomes-abstention",
    "stays-abstained",
  ]);
  assert.deepEqual(report.transitions.newAbstentions, ["becomes-abstention"]);
  assert.deepEqual(report.transitions.lostCorrectToAbstention, [
    "becomes-abstention",
  ]);
  assert.deepEqual(report.transitions.unchangedAbstained, ["stays-abstained"]);
  assert.deepEqual(report.transitions.newlyIntroducedWrong, [
    "abstained-to-wrong",
  ]);
});

test("handles CRLF fenced examples and leaves caller inputs unchanged", () => {
  const plain = makeEntry("crlf", "Converts a PDF to text.");
  const withExample = makeEntry(
    "crlf",
    "Converts a PDF to text.\r\n\r\n```sh\r\n# example.\r\nAudit dependencies.\r\n```",
  );
  const expectedTasks = [task("convert", "a PDF to text")];
  const plainBefore = structuredClone(plain);
  const withExampleBefore = structuredClone(withExample);

  const report = evaluateExampleCodeBlocks([
    { id: "crlf", scenario: "fenced-after", plain, withExample, expectedTasks },
  ]);

  assert.deepEqual(plain, plainBefore);
  assert.deepEqual(withExample, withExampleBefore);
  assert.deepEqual(report.transitions.newlyIntroducedWrong, ["crlf"]);
  assert.deepEqual(report.pairDetails[0].newlyWrongTasks, [
    task("audit", "dependencies"),
  ]);
});

test("rejects malformed pairs, duplicate ids, and invalid expected labels", () => {
  const valid = makeEntry("dup", "Converts a PDF to text.");

  assert.throws(
    () => evaluateExampleCodeBlocks([null]),
    /pair must be an object/,
  );
  assert.throws(
    () =>
      evaluateExampleCodeBlocks([
        { id: " ", scenario: "fenced-after", plain: valid, withExample: valid },
      ]),
    /non-empty string/,
  );
  assert.throws(
    () =>
      evaluateExampleCodeBlocks([
        {
          id: "dup",
          scenario: "fenced-after",
          plain: valid,
          withExample: valid,
        },
        {
          id: "dup",
          scenario: "fenced-after",
          plain: valid,
          withExample: valid,
        },
      ]),
    /duplicate pair id/,
  );
  assert.throws(
    () =>
      evaluateExampleCodeBlocks([
        {
          id: "dup",
          scenario: "unknown-scenario",
          plain: valid,
          withExample: valid,
        },
      ]),
    /unsupported scenario/,
  );
  assert.throws(
    () =>
      evaluateExampleCodeBlocks([
        {
          id: "mismatch",
          scenario: "fenced-after",
          plain: valid,
          withExample: makeEntry("other", "Converts a PDF to text."),
        },
      ]),
    /id mismatch/,
  );
  assert.throws(
    () =>
      evaluateExampleCodeBlocks([
        {
          id: "dup",
          scenario: "fenced-after",
          plain: valid,
          withExample: valid,
          expectedTasks: [{ verb: "", object: "a PDF" }],
        },
      ]),
    /non-empty verb and object/,
  );
});
