import assert from "node:assert/strict";
import test from "node:test";
import { evaluateQuestionVersusCapability } from "../packages/core/src/inference-question-versus-capability.ts";

const makeEntry = (id, name, description, extra = {}) => ({
  id,
  name,
  ...(description !== undefined ? { description } : {}),
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...extra,
});

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });

const fixturePairs = [
  {
    // inferFields strips trailing '?' so a bare verb-object question produces a task from description alone.
    id: "bare-question-same-verb-object",
    capability: {
      entry: makeEntry(
        "bare-cap",
        "json-helper",
        "Check config.json for errors.",
      ),
      expectedTasks: [task("check", "config.json for errors")],
    },
    question: {
      entry: makeEntry("bare-q", "json-helper", "Check config.json?"),
      expectedTasks: [],
    },
  },
  {
    // A wh-question does not start with a task verb, so inferFields correctly abstains.
    id: "wh-question-abstains",
    capability: {
      entry: makeEntry("wh-cap", "log-helper", "Analyze app.log."),
      expectedTasks: [task("analyze", "app.log")],
    },
    question: {
      entry: makeEntry("wh-q", "log-helper", "Why does analyze app.log fail?"),
      expectedTasks: [],
    },
  },
  {
    // Question followed by an explicit answer that supplies the task.
    id: "question-then-answer",
    capability: {
      entry: makeEntry("qa-cap", "schema-helper", "Validate schema.yaml."),
      expectedTasks: [task("validate", "schema.yaml")],
    },
    question: {
      entry: makeEntry(
        "qa-q",
        "schema-helper",
        "Why is schema.yaml invalid? Check schema.yaml.",
      ),
      expectedTasks: [task("check", "schema.yaml")],
    },
  },
  {
    // Multi-sentence text with punctuation in filenames.
    id: "filename-punctuation-multi-sentence",
    capability: {
      entry: makeEntry(
        "punct-cap",
        "config-helper",
        "Compare app.v2.config.json. Summarize changes.",
      ),
      expectedTasks: [
        task("compare", "app.v2.config.json"),
        task("summarize", "changes"),
      ],
    },
    question: {
      entry: makeEntry(
        "punct-q",
        "config-helper",
        "Does app.v2.config.json fail? Check report-2026.csv?",
      ),
      expectedTasks: [],
    },
  },
  {
    // Name already supplies evidence; should NOT be credited to the question description.
    id: "name-evidence-not-question",
    capability: {
      entry: makeEntry("name-cap", "check invoices", "Invoice helper."),
      expectedTasks: [task("check", "invoices")],
    },
    question: {
      entry: makeEntry(
        "name-q",
        "check invoices",
        "Why do invoices fail to parse?",
      ),
      expectedTasks: [],
    },
  },
  {
    // Tag already supplies evidence; should NOT be credited to the question description.
    id: "tag-evidence-not-question",
    capability: {
      entry: makeEntry("tag-cap", "audit-helper", "Audit reports.csv.", {
        sourceTags: ["audit", "reports.csv"],
      }),
      expectedTasks: [task("audit", "reports.csv")],
    },
    question: {
      entry: makeEntry("tag-q", "audit-helper", "Audit reports.csv?", {
        sourceTags: ["audit", "reports.csv"],
      }),
      expectedTasks: [],
    },
  },
  {
    // Empty labels on both sides where neither description triggers a task.
    id: "empty-labels-both-abstain",
    capability: {
      entry: makeEntry("empty-cap", "notes-helper", "Helpful companion."),
      expectedTasks: [],
    },
    question: {
      entry: makeEntry("empty-q", "notes-helper", "What is this tool for?"),
      expectedTasks: [],
    },
  },
  {
    // Source-stated values must be preserved verbatim and excluded from inference counts.
    id: "stated-values-preserved",
    capability: {
      entry: makeEntry("stated-cap", "check invoices", "Invoice helper.", {
        tasks: stated([task("audit", "ledger entries")]),
        category: stated("business-and-finance"),
        useCases: stated(["monthly close"]),
        provider: stated("Example Org"),
      }),
      expectedTasks: [task("audit", "ledger entries")],
    },
    question: {
      entry: makeEntry("stated-q", "check invoices", "Check invoices?"),
      expectedTasks: [],
    },
  },
];

test("reports unsupported tasks, correct abstentions, and missed positives separately", () => {
  const snapshot = structuredClone(fixturePairs);
  const report = evaluateQuestionVersusCapability(fixturePairs);

  // Never mutates caller input.
  assert.deepEqual(fixturePairs, snapshot);

  // Explicit synthetic disclosure.
  assert.equal(report.validationBasis, "synthetic-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);

  assert.equal(report.counts.pairs, 8);
  assert.equal(report.counts.evaluatedPairs, 7);
  assert.equal(report.counts.statedExcludedPairs, 1);
  assert.equal(report.counts.statedSides, 1);
  assert.equal(report.counts.statedPreservedSides, 1);

  const byId = new Map(report.pairs.map((pair) => [pair.id, pair]));

  // Bare question produces a description-only unsupported task.
  const bare = byId.get("bare-question-same-verb-object");
  assert.equal(bare.outcome, "question-description-task");
  assert.deepEqual(bare.capability.matchedTasks, [
    task("check", "config.json for errors"),
  ]);
  assert.deepEqual(bare.question.descriptionOnlyUnsupportedTasks, [
    task("check", "config.json"),
  ]);
  assert.equal(bare.question.attributedTasks[0].evidence, "description");

  // Wh-question correctly abstains.
  const wh = byId.get("wh-question-abstains");
  assert.equal(wh.outcome, "clean-separation");
  assert.equal(wh.question.correctAbstention, true);
  assert.deepEqual(wh.capability.matchedTasks, [task("analyze", "app.log")]);

  // Question followed by explicit answer matches the answer task.
  const qa = byId.get("question-then-answer");
  assert.deepEqual(qa.question.matchedTasks, [task("check", "schema.yaml")]);
  assert.deepEqual(qa.capability.missedPositiveTasks, [
    task("validate", "schema.yaml"),
  ]);

  // Punctuation in filenames preserved across multi-sentence descriptions.
  const punct = byId.get("filename-punctuation-multi-sentence");
  assert.deepEqual(punct.capability.matchedTasks, [
    task("compare", "app.v2.config.json"),
    task("summarize", "changes"),
  ]);
  assert.deepEqual(punct.question.descriptionOnlyUnsupportedTasks, [
    task("check", "report-2026.csv"),
  ]);

  // Name evidence is attributed to name, not credited to the question.
  const nameEv = byId.get("name-evidence-not-question");
  assert.equal(nameEv.outcome, "question-name-or-tag-evidence");
  assert.deepEqual(nameEv.question.descriptionOnlyUnsupportedTasks, []);
  assert.deepEqual(nameEv.question.nameOrTagEvidencedTasks, [
    task("check", "invoices"),
  ]);
  assert.equal(nameEv.question.attributedTasks[0].evidence, "name");

  // Tag evidence is attributed to tag, not credited to the question.
  const tagEv = byId.get("tag-evidence-not-question");
  assert.equal(tagEv.outcome, "question-name-or-tag-evidence");
  assert.deepEqual(tagEv.question.descriptionOnlyUnsupportedTasks, []);
  assert.deepEqual(tagEv.question.nameOrTagEvidencedTasks, [
    task("audit", "reports.csv"),
  ]);
  assert.equal(tagEv.question.attributedTasks[0].evidence, "tag");

  // Empty labels both abstain.
  const empty = byId.get("empty-labels-both-abstain");
  assert.equal(empty.outcome, "clean-separation");
  assert.equal(empty.capability.correctAbstention, true);
  assert.equal(empty.question.correctAbstention, true);

  // Source-stated values preserved and excluded from inference counts.
  const statedPair = byId.get("stated-values-preserved");
  assert.equal(statedPair.outcome, "excluded-stated");
  assert.equal(statedPair.statedPreserved, true);
  assert.deepEqual(statedPair.capability.inferredTasks, [
    task("audit", "ledger entries"),
  ]);

  // Review IDs are separated and accurate.
  assert.deepEqual(report.reviewIds.questionDescriptionOnlyTasks, [
    "bare-question-same-verb-object",
    "filename-punctuation-multi-sentence",
  ]);
  assert.deepEqual(report.reviewIds.nameOrTagEvidence, [
    "name-evidence-not-question",
    "tag-evidence-not-question",
  ]);
  assert.deepEqual(report.reviewIds.correctAbstentions, [
    "empty-labels-both-abstain",
    "wh-question-abstains",
  ]);
  assert.deepEqual(report.reviewIds.missedPositiveTasks, [
    "question-then-answer",
  ]);
  assert.deepEqual(report.reviewIds.statedExcluded, [
    "stated-values-preserved",
  ]);
  assert.deepEqual(report.reviewIds.statedNotPreserved, []);
});

test("shuffled pairs produce an identical report", () => {
  const ordered = evaluateQuestionVersusCapability(fixturePairs);
  const reversed = evaluateQuestionVersusCapability(
    [...fixturePairs].reverse(),
  );
  const shuffled = evaluateQuestionVersusCapability([
    fixturePairs[5],
    fixturePairs[2],
    fixturePairs[7],
    fixturePairs[0],
    fixturePairs[6],
    fixturePairs[3],
    fixturePairs[1],
    fixturePairs[4],
  ]);

  assert.deepEqual(reversed, ordered);
  assert.deepEqual(shuffled, ordered);
});

test("reports name-and-tag evidence together when both are present", () => {
  const report = evaluateQuestionVersusCapability([
    {
      id: "both-name-and-tag",
      capability: {
        entry: makeEntry("both-cap", "check invoices", "Check invoices.", {
          sourceTags: ["check invoices"],
        }),
        expectedTasks: [task("check", "invoices")],
      },
      question: {
        entry: makeEntry("both-q", "check invoices", "Check invoices?", {
          sourceTags: ["check invoices"],
        }),
        expectedTasks: [],
      },
    },
  ]);

  assert.equal(report.counts.questionDescriptionOnlyTasks, 0);
  assert.equal(
    report.pairs[0].question.attributedTasks[0].evidence,
    "name-and-tag",
  );
  assert.deepEqual(report.reviewIds.questionDescriptionOnlyTasks, []);
  assert.deepEqual(report.reviewIds.nameOrTagEvidence, ["both-name-and-tag"]);
});

test("handles empty input list", () => {
  const report = evaluateQuestionVersusCapability([]);
  assert.equal(report.counts.pairs, 0);
  assert.equal(report.counts.evaluatedPairs, 0);
  assert.deepEqual(report.pairs, []);
});

test("rejects invalid inputs and duplicate pair IDs", () => {
  assert.throws(() => evaluateQuestionVersusCapability(null), /array/u);
  assert.throws(
    () => evaluateQuestionVersusCapability([fixturePairs[0], fixturePairs[0]]),
    /duplicate pair id/u,
  );
  const emptyId = structuredClone(fixturePairs[0]);
  emptyId.id = "   ";
  assert.throws(
    () => evaluateQuestionVersusCapability([emptyId]),
    /non-empty string/u,
  );
  const badTask = structuredClone(fixturePairs[0]);
  badTask.question.expectedTasks = [{ verb: "", object: "files" }];
  assert.throws(
    () => evaluateQuestionVersusCapability([badTask]),
    /non-empty verb and object/u,
  );
  const badEntryName = structuredClone(fixturePairs[0]);
  badEntryName.capability.entry.name = "";
  assert.throws(
    () => evaluateQuestionVersusCapability([badEntryName]),
    /entry\.name/u,
  );
});
