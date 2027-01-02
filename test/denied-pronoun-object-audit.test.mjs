import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureInferenceNegationPairs } from "../packages/core/src/inference-negation-pairs.ts";
import { measureInferencePronounTaskObjects } from "../packages/core/src/inference-pronoun-task-objects.ts";

const task = (verb, object) => ({ verb, object });
const entry = (id, description, tasks) => ({
  id,
  name: "summarize report.docx",
  description,
  kind: { value: "skill", origin: "stated" },
  ...(tasks ? { tasks } : {}),
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});
const stated = (value) => ({ value, origin: "stated" });

const summarizeReport = task("summarize", "report.docx");
const calculateTotals = task("calculate", "tax totals");

// Each target is hand-labelled. The descriptions are synthetic and paired by
// id/name; unrelated positive work is present to reveal collateral loss.
const examples = [
  {
    id: "explicit-target-denial",
    expected: summarizeReport,
    neutralDescription: "Summarizes report.docx. Calculates tax totals.",
    denialDescription: "Does not summarize report.docx. Calculates tax totals.",
  },
  {
    id: "pronoun-target-denial-after-antecedent",
    expected: summarizeReport,
    neutralDescription: "Summarizes report.docx. Calculates tax totals.",
    denialDescription:
      "The report.docx is ready. Does not summarize it, but calculates tax totals.",
  },
  {
    id: "missing-baseline-guess",
    expected: summarizeReport,
    neutralDescription: "Organizes folders. Calculates tax totals.",
    denialDescription:
      "The report.docx is ready. Does not summarize it. Calculates tax totals.",
  },
];

const pairs = examples.map(
  ({ id, neutralDescription, denialDescription, expected }) => ({
    id,
    neutral: entry(id, neutralDescription),
    denying: entry(id, denialDescription),
    deniedTask: expected,
  }),
);

function inferredTasks(value) {
  return value.tasks?.origin === "worked-out" ? value.tasks.value : [];
}

function startsWithUnresolvedPronoun(object) {
  return /^(?:it|them|this|these|those|its|their)\b/u.test(object.trim());
}

test("audits paired explicit and pronoun denials beside independently inspected guesses", () => {
  const direct = new Map(
    pairs.map(({ id, neutral, denying }) => [
      id,
      {
        neutral: inferFields(structuredClone(neutral)),
        denying: inferFields(structuredClone(denying)),
      },
    ]),
  );
  const negation = measureInferenceNegationPairs(pairs);
  const pronouns = measureInferencePronounTaskObjects({
    synthetic: examples.map(({ id, denialDescription, expected }) => ({
      id,
      entry: entry(id, denialDescription),
      expected,
    })),
    genuine: [],
    statedControls: [
      {
        id: "stated-task-control",
        entry: entry(
          "stated-task-control",
          "The report.docx is ready. Does not summarize it. Calculates tax totals.",
          stated([summarizeReport, calculateTotals]),
        ),
      },
    ],
  });

  assert.equal(negation.validationBasis, "synthetic-pairs-only");
  assert.equal(negation.realAccuracyClaimed, false);
  assert.equal(pronouns.genuine.listings, 0);
  assert.deepEqual(pronouns.genuine.results, []);

  assert.deepEqual(
    examples.map(({ id }) => {
      const detail = negation.pairs.find((pair) => pair.id === id);
      const actual = inferredTasks(direct.get(id).denying);
      return {
        id,
        expected: examples.find((example) => example.id === id).expected,
        initialTargetPresent: detail.initialTargetPresent,
        denialTargetPresent: detail.denialTargetPresent,
        outcome: detail.outcome,
        unresolvedPronounGuess: actual.some((guess) =>
          startsWithUnresolvedPronoun(guess.object),
        ),
        actual,
        unrelatedTasks: detail.denialUnrelatedTasks,
      };
    }),
    [
      {
        id: "explicit-target-denial",
        expected: summarizeReport,
        initialTargetPresent: true,
        denialTargetPresent: false,
        outcome: "measured",
        unresolvedPronounGuess: false,
        actual: [calculateTotals],
        unrelatedTasks: [calculateTotals],
      },
      {
        id: "pronoun-target-denial-after-antecedent",
        expected: summarizeReport,
        initialTargetPresent: true,
        denialTargetPresent: true,
        outcome: "measured",
        unresolvedPronounGuess: false,
        actual: [summarizeReport],
        unrelatedTasks: [],
      },
      {
        id: "missing-baseline-guess",
        expected: summarizeReport,
        initialTargetPresent: false,
        denialTargetPresent: false,
        outcome: "no-initial-guess",
        unresolvedPronounGuess: false,
        actual: [calculateTotals],
        unrelatedTasks: [calculateTotals],
      },
    ],
  );

  assert.deepEqual(negation.counts, {
    pairs: 3,
    eligiblePairs: 3,
    correctAbstentions: 1,
    remainingIncorrectGuesses: 1,
    unrelatedTaskLosses: 2,
    noInitialGuess: 1,
    statedExcluded: 0,
    statedPreserved: 0,
  });
  assert.deepEqual(pronouns.statedControls, {
    listings: 1,
    preserved: 1,
    replaced: 0,
    results: [
      {
        id: "stated-task-control",
        preserved: true,
        tasks: [summarizeReport, calculateTotals],
      },
    ],
  });
});
