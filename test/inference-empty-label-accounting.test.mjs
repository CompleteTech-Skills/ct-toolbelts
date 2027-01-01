import assert from "node:assert/strict";
import test from "node:test";
import { accountInferenceEmptyLabels } from "../packages/core/src/inference-empty-label-accounting.ts";
import { measureInferencePartialCredit } from "../packages/core/src/inference-partial-credit.ts";

const entry = (overrides = {}) => ({
  id: "skill:synthetic",
  name: "Example helper",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

function assertReconciles(examples) {
  const partial = measureInferencePartialCredit(examples);
  const accounting = accountInferenceEmptyLabels(examples);

  for (const field of ["tasks", "useCases"]) {
    const p = partial[field];
    const a = accounting[field];

    assert.equal(a.correct, p.correct, `${field}.correct`);
    assert.equal(a.missed, p.missed, `${field}.missed`);
    assert.equal(a.extra, p.extra, `${field}.extra`);
    assert.equal(a.unlabelled, p.unlabelled, `${field}.unlabelled`);
    assert.equal(a.emptyLabelled, p.emptyLabelled, `${field}.emptyLabelled`);
    assert.equal(a.leftEmpty, p.leftEmpty, `${field}.leftEmpty`);
    assert.equal(a.stated, p.stated, `${field}.stated`);

    assert.equal(
      a.emptyLabelled,
      a.correctAbstentions + a.emptyLabelWithGuesses,
      `${field}.emptyLabelled partition`,
    );
    assert.equal(
      a.leftEmpty,
      a.correctAbstentions + a.nonemptyWithNoGuesses,
      `${field}.leftEmpty partition`,
    );
    assert.equal(
      a.evaluated,
      a.correctAbstentions +
        a.emptyLabelWithGuesses +
        a.nonemptyWithNoGuesses +
        a.nonemptyWithGuesses,
      `${field}.evaluated partition`,
    );
    assert.equal(
      a.total,
      a.unlabelled + a.stated + a.evaluated,
      `${field}.total partition`,
    );
    assert.equal(a.correctAbstentionIds.length, a.correctAbstentions);
    assert.equal(a.emptyLabelWithGuessesIds.length, a.emptyLabelWithGuesses);
    assert.equal(a.nonemptyWithNoGuessesIds.length, a.nonemptyWithNoGuesses);
  }

  return accounting;
}

test("separates correct abstentions, empty labels with guesses, and nonempty labels with no guesses", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:correct-abstention",
        description: "Never use this skill when approving payments.",
      }),
      tasks: [],
      useCases: [],
    },
    {
      entry: entry({
        id: "skill:empty-with-guesses",
        description:
          "Converts PDFs to text. Use this skill when extracting text.",
      }),
      tasks: [],
      useCases: [],
    },
    {
      entry: entry({
        id: "skill:nonempty-no-guesses",
        description: "Helps with general work.",
      }),
      tasks: [{ verb: "review", object: "draft documents" }],
      useCases: ["checking drafts"],
    },
    {
      entry: entry({
        id: "skill:nonempty-with-guesses",
        description:
          "Converts PDFs to text. Use this skill when extracting text.",
      }),
      tasks: [{ verb: "convert", object: "PDFs to text" }],
      useCases: ["extracting text"],
    },
    {
      entry: entry({
        id: "skill:unlabelled",
        description:
          "Converts PDFs to text. Use this skill when extracting text.",
      }),
    },
  ];

  const accounting = assertReconciles(examples);

  assert.deepEqual(accounting.tasks, {
    total: 5,
    unlabelled: 1,
    stated: 0,
    evaluated: 4,
    emptyLabelled: 2,
    leftEmpty: 2,
    correctAbstentions: 1,
    emptyLabelWithGuesses: 1,
    nonemptyWithNoGuesses: 1,
    nonemptyWithGuesses: 1,
    correct: 1,
    missed: 1,
    extra: 1,
    correctAbstentionIds: ["skill:correct-abstention"],
    emptyLabelWithGuessesIds: ["skill:empty-with-guesses"],
    nonemptyWithNoGuessesIds: ["skill:nonempty-no-guesses"],
  });

  assert.deepEqual(accounting.useCases, {
    total: 5,
    unlabelled: 1,
    stated: 0,
    evaluated: 4,
    emptyLabelled: 2,
    leftEmpty: 2,
    correctAbstentions: 1,
    emptyLabelWithGuesses: 1,
    nonemptyWithNoGuesses: 1,
    nonemptyWithGuesses: 1,
    correct: 1,
    missed: 1,
    extra: 1,
    correctAbstentionIds: ["skill:correct-abstention"],
    emptyLabelWithGuessesIds: ["skill:empty-with-guesses"],
    nonemptyWithNoGuessesIds: ["skill:nonempty-no-guesses"],
  });
});

test("handles mixed labels on a single entry independently per field", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:mixed-abstention-and-miss",
        description: "Helps with general work.",
      }),
      tasks: [],
      useCases: ["planning sprints"],
    },
    {
      entry: entry({
        id: "skill:mixed-guess-and-unlabelled",
        description:
          "Converts PDFs to text. Use this skill when extracting text.",
      }),
      tasks: [],
    },
    {
      entry: entry({
        id: "skill:mixed-stated-and-empty-guess",
        description:
          "Converts PDFs to text. Use this skill when extracting text.",
        tasks: {
          value: [{ verb: "convert", object: "PDFs to text" }],
          origin: "stated",
        },
      }),
      tasks: [{ verb: "convert", object: "PDFs to text" }],
      useCases: [],
    },
  ];

  const accounting = assertReconciles(examples);

  assert.deepEqual(accounting.tasks.correctAbstentionIds, [
    "skill:mixed-abstention-and-miss",
  ]);
  assert.deepEqual(accounting.tasks.emptyLabelWithGuessesIds, [
    "skill:mixed-guess-and-unlabelled",
  ]);
  assert.deepEqual(accounting.tasks.nonemptyWithNoGuessesIds, []);
  assert.equal(accounting.tasks.stated, 1);
  assert.equal(accounting.tasks.unlabelled, 0);

  assert.deepEqual(accounting.useCases.correctAbstentionIds, []);
  assert.deepEqual(accounting.useCases.emptyLabelWithGuessesIds, [
    "skill:mixed-stated-and-empty-guess",
  ]);
  assert.deepEqual(accounting.useCases.nonemptyWithNoGuessesIds, [
    "skill:mixed-abstention-and-miss",
  ]);
  assert.equal(accounting.useCases.stated, 0);
  assert.equal(accounting.useCases.unlabelled, 1);
});

test("deduplicates repeated predictions and repeated labels on empty and nonempty entries", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:repeated-on-empty",
        description:
          "Converts PDFs to text. Converts PDFs to text. Use this skill when checking files. Use this skill when checking files.",
      }),
      tasks: [],
      useCases: [],
    },
    {
      entry: entry({
        id: "skill:repeated-on-nonempty",
        description:
          "Converts PDFs to text. Converts PDFs to text. Use this skill when checking files. Use this skill when checking files.",
      }),
      tasks: [
        { verb: "convert", object: "PDFs to text" },
        { object: "PDFs to text", verb: "convert" },
      ],
      useCases: ["checking files", "checking files"],
    },
  ];

  const accounting = assertReconciles(examples);

  assert.equal(accounting.tasks.emptyLabelWithGuesses, 1);
  assert.equal(accounting.tasks.extra, 1);
  assert.equal(accounting.tasks.correct, 1);
  assert.deepEqual(accounting.tasks.emptyLabelWithGuessesIds, [
    "skill:repeated-on-empty",
  ]);

  assert.equal(accounting.useCases.emptyLabelWithGuesses, 1);
  assert.equal(accounting.useCases.extra, 1);
  assert.equal(accounting.useCases.correct, 1);
  assert.deepEqual(accounting.useCases.emptyLabelWithGuessesIds, [
    "skill:repeated-on-empty",
  ]);
});

test("re-infers worked-out fields, checks unlabelled before stated, and does not mutate inputs", () => {
  const preWorked = entry({
    id: "skill:worked-out-not-stated",
    description: "Helps with general work.",
    tasks: {
      value: [{ verb: "convert", object: "stale task" }],
      origin: "worked-out",
    },
    useCases: {
      value: ["stale use case"],
      origin: "worked-out",
    },
  });
  const unlabelledStated = entry({
    id: "skill:unlabelled-with-stated",
    description: "Converts PDFs to text.",
    tasks: {
      value: [{ verb: "convert", object: "PDFs to text" }],
      origin: "stated",
    },
  });
  const snapshot = structuredClone([preWorked, unlabelledStated]);

  const examples = [
    {
      entry: preWorked,
      tasks: [],
      useCases: ["expected use case"],
    },
    {
      entry: unlabelledStated,
    },
  ];

  const accounting = assertReconciles(examples);

  assert.deepEqual(accounting.tasks.correctAbstentionIds, [
    "skill:worked-out-not-stated",
  ]);
  assert.equal(accounting.tasks.unlabelled, 1);
  assert.equal(accounting.tasks.stated, 0);
  assert.deepEqual(accounting.useCases.nonemptyWithNoGuessesIds, [
    "skill:worked-out-not-stated",
  ]);
  assert.deepEqual([preWorked, unlabelledStated], snapshot);
});

test("returns zeroed accounting for empty input and rejects blank listing ids", () => {
  const empty = assertReconciles([]);
  assert.deepEqual(empty.tasks, {
    total: 0,
    unlabelled: 0,
    stated: 0,
    evaluated: 0,
    emptyLabelled: 0,
    leftEmpty: 0,
    correctAbstentions: 0,
    emptyLabelWithGuesses: 0,
    nonemptyWithNoGuesses: 0,
    nonemptyWithGuesses: 0,
    correct: 0,
    missed: 0,
    extra: 0,
    correctAbstentionIds: [],
    emptyLabelWithGuessesIds: [],
    nonemptyWithNoGuessesIds: [],
  });
  assert.deepEqual(empty.useCases, empty.tasks);

  assert.throws(
    () =>
      accountInferenceEmptyLabels([{ entry: entry({ id: "   " }), tasks: [] }]),
    TypeError,
  );
});
