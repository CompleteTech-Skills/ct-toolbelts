import assert from "node:assert/strict";
import test from "node:test";
import { measureInference } from "../packages/core/src/infer-fields.ts";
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

test("partial overlap credits matched tasks and separates missed and extra values", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:partial-tasks",
        description:
          "Converts PDFs to text. Generates summary notes. Use this skill when preparing reports. Use this skill when reviewing archives.",
      }),
      tasks: [
        { verb: "convert", object: "PDFs to text" },
        { verb: "archive", object: "old reports" },
      ],
      useCases: ["preparing reports", "sharing drafts"],
    },
  ];

  // Exact-list evaluation marks the whole list wrong when any item differs.
  const exact = measureInference(examples);
  assert.equal(exact.tasks.correct, 0);
  assert.equal(exact.tasks.wrong, 1);
  assert.equal(exact.useCases.correct, 0);
  assert.equal(exact.useCases.wrong, 1);

  assert.deepEqual(measureInferencePartialCredit(examples), {
    tasks: {
      correct: 1,
      missed: 1,
      extra: 1,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
    useCases: {
      correct: 1,
      missed: 1,
      extra: 1,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
  });
});

test("missing one task counts as partial credit rather than only a wrong list", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:one-missing-task",
        description: "Converts PDFs to text.",
      }),
      tasks: [
        { verb: "convert", object: "PDFs to text" },
        { verb: "summarize", object: "the extracted text" },
      ],
    },
  ];

  const exact = measureInference(examples);
  assert.equal(exact.tasks.correct, 0);
  assert.equal(exact.tasks.wrong, 1);

  assert.deepEqual(measureInferencePartialCredit(examples).tasks, {
    correct: 1,
    missed: 1,
    extra: 0,
    unlabelled: 0,
    emptyLabelled: 0,
    leftEmpty: 0,
    stated: 0,
  });
});

test("full agreement agrees with exact measure and ignores list order and property order", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:full-agreement",
        description:
          "Converts PDFs to text. Checks totals. Use this skill when preparing reports. Use this skill when reviewing invoices.",
      }),
      tasks: [
        { object: "totals", verb: "check" },
        { object: "PDFs to text", verb: "convert" },
      ],
      useCases: ["reviewing invoices", "preparing reports"],
    },
  ];

  const exact = measureInference(examples);
  assert.equal(exact.tasks.correct, 1);
  assert.equal(exact.tasks.wrong, 0);
  assert.equal(exact.useCases.correct, 1);
  assert.equal(exact.useCases.wrong, 0);

  assert.deepEqual(measureInferencePartialCredit(examples), {
    tasks: {
      correct: 2,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
    useCases: {
      correct: 2,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
  });
});

test("repeated labels are deduplicated so each distinct value is counted once", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:duplicates",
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

  assert.deepEqual(measureInferencePartialCredit(examples), {
    tasks: {
      correct: 1,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
    useCases: {
      correct: 1,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
  });
});

test("distinguishes unlabelled examples from explicitly empty answers and abstention", () => {
  const examples = [
    {
      // Unlabelled: inferred values must not be scored as extra.
      entry: entry({
        id: "skill:unlabelled",
        description:
          "Converts PDFs to text. Use this skill when extracting text.",
      }),
    },
    {
      // Explicitly empty with abstention: no missed or extra values.
      entry: entry({
        id: "skill:explicit-empty-abstain",
        description: "Never use this skill when approving payments.",
      }),
      tasks: [],
      useCases: [],
    },
    {
      // Explicitly empty while rules infer values: inferred items count as extra.
      entry: entry({
        id: "skill:explicit-empty-extra",
        description:
          "Converts PDFs to text. Use this skill when extracting text.",
      }),
      tasks: [],
      useCases: [],
    },
    {
      // Non-empty expected while rules abstain: items count as missed and leftEmpty increments.
      entry: entry({
        id: "skill:abstain-on-labelled",
        description: "Helps with general work.",
      }),
      tasks: [{ verb: "review", object: "draft documents" }],
      useCases: ["checking drafts"],
    },
  ];

  assert.deepEqual(measureInferencePartialCredit(examples), {
    tasks: {
      correct: 0,
      missed: 1,
      extra: 1,
      unlabelled: 1,
      emptyLabelled: 2,
      leftEmpty: 2,
      stated: 0,
    },
    useCases: {
      correct: 0,
      missed: 1,
      extra: 1,
      unlabelled: 1,
      emptyLabelled: 2,
      leftEmpty: 2,
      stated: 0,
    },
  });
});

test("keeps source-stated answers out of inferred counts without mutating input", () => {
  const inputEntry = entry({
    id: "skill:stated-tasks",
    description:
      "Converts PDFs to text. Use this skill when extracting searchable text.",
    tasks: {
      value: [{ verb: "write", object: "a stated task" }],
      origin: "stated",
    },
  });
  const snapshot = structuredClone(inputEntry);
  const examples = [
    {
      entry: inputEntry,
      tasks: [{ verb: "write", object: "a stated task" }],
      useCases: ["extracting searchable text"],
    },
  ];

  assert.deepEqual(measureInferencePartialCredit(examples), {
    tasks: {
      correct: 0,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 1,
    },
    useCases: {
      correct: 1,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
  });

  assert.deepEqual(inputEntry, snapshot);
});

test("re-infers fields marked worked-out instead of treating them as stated", () => {
  const examples = [
    {
      entry: entry({
        id: "skill:pre-worked-out",
        description:
          "Converts PDFs to text. Use this skill when extracting text.",
        tasks: {
          value: [{ verb: "write", object: "stale worked-out task" }],
          origin: "worked-out",
        },
        useCases: {
          value: ["stale worked-out use case"],
          origin: "worked-out",
        },
      }),
      tasks: [{ verb: "convert", object: "PDFs to text" }],
      useCases: ["extracting text"],
    },
  ];

  assert.deepEqual(measureInferencePartialCredit(examples), {
    tasks: {
      correct: 1,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
    useCases: {
      correct: 1,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
  });
});

test("empty input returns zeroed counts", () => {
  assert.deepEqual(measureInferencePartialCredit([]), {
    tasks: {
      correct: 0,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
    useCases: {
      correct: 0,
      missed: 0,
      extra: 0,
      unlabelled: 0,
      emptyLabelled: 0,
      leftEmpty: 0,
      stated: 0,
    },
  });
});
