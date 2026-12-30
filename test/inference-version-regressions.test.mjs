import assert from "node:assert/strict";
import test from "node:test";
import { measureInference } from "../packages/core/src/infer-fields.ts";
import { measureInferenceVersionRegressions } from "../packages/core/src/inference-version-regressions.ts";

const makeEntry = (id, overrides = {}) => ({
  id,
  name: "Example helper",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const emptyField = () => ({
  compared: 0,
  correctLost: 0,
  newCorrect: 0,
  before: { correct: 0, wrong: 0, abstained: 0 },
  after: { correct: 0, wrong: 0, abstained: 0 },
  transitions: {
    correctToCorrect: 0,
    correctToWrong: 0,
    correctToAbstained: 0,
    wrongToCorrect: 0,
    wrongToWrong: 0,
    wrongToAbstained: 0,
    abstainedToCorrect: 0,
    abstainedToWrong: 0,
    abstainedToAbstained: 0,
  },
  excluded: {
    missingReference: 0,
    changedReference: 0,
    becameStated: 0,
    noLongerStated: 0,
    stayedStated: 0,
  },
});

function assertFieldInvariants(report, fieldName) {
  const field = report[fieldName];
  const { excluded, transitions, before, after } = field;
  assert.equal(
    report.pairedEntries,
    field.compared +
      excluded.missingReference +
      excluded.changedReference +
      excluded.becameStated +
      excluded.noLongerStated +
      excluded.stayedStated,
    `${fieldName}: pairedEntries accounting`,
  );
  assert.equal(
    field.correctLost,
    transitions.correctToWrong + transitions.correctToAbstained,
    `${fieldName}: correctLost`,
  );
  assert.equal(
    field.newCorrect,
    transitions.wrongToCorrect + transitions.abstainedToCorrect,
    `${fieldName}: newCorrect`,
  );
  assert.equal(
    before.correct,
    transitions.correctToCorrect +
      transitions.correctToWrong +
      transitions.correctToAbstained,
    `${fieldName}: before.correct`,
  );
  assert.equal(
    before.wrong,
    transitions.wrongToCorrect +
      transitions.wrongToWrong +
      transitions.wrongToAbstained,
    `${fieldName}: before.wrong`,
  );
  assert.equal(
    before.abstained,
    transitions.abstainedToCorrect +
      transitions.abstainedToWrong +
      transitions.abstainedToAbstained,
    `${fieldName}: before.abstained`,
  );
  assert.equal(
    after.correct,
    transitions.correctToCorrect +
      transitions.wrongToCorrect +
      transitions.abstainedToCorrect,
    `${fieldName}: after.correct`,
  );
  assert.equal(
    after.wrong,
    transitions.correctToWrong +
      transitions.wrongToWrong +
      transitions.abstainedToWrong,
    `${fieldName}: after.wrong`,
  );
  assert.equal(
    after.abstained,
    transitions.correctToAbstained +
      transitions.wrongToAbstained +
      transitions.abstainedToAbstained,
    `${fieldName}: after.abstained`,
  );
}

test("empty inputs return zeroed counts and no unpaired IDs", () => {
  const report = measureInferenceVersionRegressions([], []);
  assert.deepEqual(report, {
    pairedEntries: 0,
    unpaired: { missingBefore: [], missingAfter: [] },
    category: emptyField(),
    tasks: emptyField(),
    useCases: emptyField(),
  });
});

test("reordered pairs produce identical reports and match existing inference evaluation", () => {
  const before = [
    {
      entry: makeEntry("skill:doc-convert", {
        name: "PDF converter",
        description:
          "Converts a PDF to text. Use this skill when extracting searchable text.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
      useCases: ["extracting searchable text"],
    },
    {
      entry: makeEntry("skill:gain", {
        name: "Helper",
        description: "Helps with everyday work.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
      useCases: ["extracting searchable text"],
    },
  ];
  const after = [
    {
      entry: makeEntry("skill:gain", {
        name: "PDF converter",
        description:
          "Converts a PDF to text. Use this skill when extracting searchable text.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
      useCases: ["extracting searchable text"],
    },
    {
      entry: makeEntry("skill:doc-convert", {
        name: "PDF converter",
        description:
          "Converts a PDF to text. Use this skill when extracting searchable text.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
      useCases: ["extracting searchable text"],
    },
  ];

  const first = measureInferenceVersionRegressions(before, after);
  const reordered = measureInferenceVersionRegressions(
    [...before].reverse(),
    [...after].reverse(),
  );
  assert.deepEqual(reordered, first);

  const expectedBefore = measureInference(before);
  const expectedAfter = measureInference(after);
  for (const field of ["category", "tasks", "useCases"]) {
    assert.equal(first[field].before.correct, expectedBefore[field].correct);
    assert.equal(first[field].before.wrong, expectedBefore[field].wrong);
    assert.equal(
      first[field].before.abstained,
      expectedBefore[field].leftEmpty,
    );
    assert.equal(first[field].after.correct, expectedAfter[field].correct);
    assert.equal(first[field].after.wrong, expectedAfter[field].wrong);
    assert.equal(first[field].after.abstained, expectedAfter[field].leftEmpty);
    assertFieldInvariants(first, field);
  }

  // skill:gain moved from wrong category / abstained tasks & useCases to correct.
  assert.equal(first.category.newCorrect, 1);
  assert.equal(first.category.transitions.wrongToCorrect, 1);
  assert.equal(first.tasks.newCorrect, 1);
  assert.equal(first.tasks.transitions.abstainedToCorrect, 1);
  assert.equal(first.useCases.newCorrect, 1);
  assert.equal(first.useCases.transitions.abstainedToCorrect, 1);
});

test("removed hint counts lost predictions separately for category, tasks and use cases", () => {
  const before = [
    {
      entry: makeEntry("skill:hint-removed", {
        name: "Helper",
        description:
          "Converts PDF documents to text. Use this skill when extracting searchable text.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "PDF documents to text" }],
      useCases: ["extracting searchable text"],
    },
  ];
  const after = [
    {
      entry: makeEntry("skill:hint-removed", {
        name: "Helper",
        description: "Handles text.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "PDF documents to text" }],
      useCases: ["extracting searchable text"],
    },
  ];

  const report = measureInferenceVersionRegressions(before, after);
  assert.equal(report.pairedEntries, 1);

  // Removing document/pdf words drops category score below 2 so rules output "other" (wrong).
  assert.equal(report.category.compared, 1);
  assert.equal(report.category.correctLost, 1);
  assert.equal(report.category.transitions.correctToWrong, 1);
  assert.equal(report.category.after.wrong, 1);

  // Removing leading verb and "use this skill when" causes abstention.
  assert.equal(report.tasks.compared, 1);
  assert.equal(report.tasks.correctLost, 1);
  assert.equal(report.tasks.transitions.correctToAbstained, 1);
  assert.equal(report.tasks.after.abstained, 1);

  assert.equal(report.useCases.compared, 1);
  assert.equal(report.useCases.correctLost, 1);
  assert.equal(report.useCases.transitions.correctToAbstained, 1);
  assert.equal(report.useCases.after.abstained, 1);

  for (const field of ["category", "tasks", "useCases"]) {
    assertFieldInvariants(report, field);
  }
});

test("ambiguous replacement turns a correct category prediction into wrong", () => {
  const before = [
    {
      entry: makeEntry("skill:ambiguous", {
        name: "Helper",
        description: "Audits security vulnerability and threat.",
      }),
      category: "security",
      tasks: [{ verb: "audit", object: "security vulnerability and threat" }],
    },
  ];
  const after = [
    {
      entry: makeEntry("skill:ambiguous", {
        name: "Helper",
        description:
          "Audits security vulnerability and threat. Also test quality coverage.",
      }),
      category: "security",
      tasks: [{ verb: "audit", object: "security vulnerability and threat" }],
    },
  ];

  const report = measureInferenceVersionRegressions(before, after);
  // Tie between security (3) and testing-and-quality (3) makes inferCategory fall back to "other".
  assert.equal(report.category.correctLost, 1);
  assert.equal(report.category.transitions.correctToWrong, 1);
  assert.equal(report.category.after.wrong, 1);
  // Task stays unchanged and correct.
  assert.equal(report.tasks.correctLost, 0);
  assert.equal(report.tasks.transitions.correctToCorrect, 1);
  // No useCases label provided in either revision.
  assert.equal(report.useCases.compared, 0);
  assert.equal(report.useCases.excluded.missingReference, 1);

  for (const field of ["category", "tasks", "useCases"]) {
    assertFieldInvariants(report, field);
  }
});

test("field becoming source-stated is excluded from inferred regression counts", () => {
  const before = [
    {
      entry: makeEntry("skill:becomes-stated", {
        name: "Helper",
        description:
          "Converts PDF documents to text. Use this skill when extracting searchable text.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "PDF documents to text" }],
      useCases: ["extracting searchable text"],
    },
  ];
  const after = [
    {
      entry: makeEntry("skill:becomes-stated", {
        name: "Helper",
        description: "Handles text.",
        category: { value: "documents-and-files", origin: "stated" },
        tasks: {
          value: [{ verb: "convert", object: "PDF documents to text" }],
          origin: "stated",
        },
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "PDF documents to text" }],
      useCases: ["extracting searchable text"],
    },
  ];

  const snapshotBefore = structuredClone(before);
  const snapshotAfter = structuredClone(after);
  const report = measureInferenceVersionRegressions(before, after);

  // Inputs must not be mutated.
  assert.deepEqual(before, snapshotBefore);
  assert.deepEqual(after, snapshotAfter);

  assert.equal(report.category.compared, 0);
  assert.equal(report.category.correctLost, 0);
  assert.equal(report.category.excluded.becameStated, 1);

  assert.equal(report.tasks.compared, 0);
  assert.equal(report.tasks.correctLost, 0);
  assert.equal(report.tasks.excluded.becameStated, 1);

  // useCases stayed worked-out and lost its hint.
  assert.equal(report.useCases.compared, 1);
  assert.equal(report.useCases.correctLost, 1);
  assert.equal(report.useCases.transitions.correctToAbstained, 1);

  for (const field of ["category", "tasks", "useCases"]) {
    assertFieldInvariants(report, field);
  }
});

test("changed and missing reference labels are excluded and accounted explicitly", () => {
  const before = [
    {
      entry: makeEntry("skill:changed-ref", {
        name: "Helper",
        description:
          "Converts PDF documents to text. Use this skill when extracting text.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "PDF documents to text" }],
      useCases: ["extracting text"],
    },
    {
      entry: makeEntry("skill:missing-after-ref", {
        name: "Helper",
        description: "Converts PDF documents to text.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "PDF documents to text" }],
    },
    {
      entry: makeEntry("skill:only-before", {
        name: "Old helper",
        description: "Converts PDF documents to text.",
      }),
      category: "documents-and-files",
    },
    {
      entry: makeEntry("skill:reordered-ref", {
        name: "Helper",
        description:
          "Converts PDFs to text. Checks totals. Use this skill when reviewing files. Use this skill when checking drafts.",
      }),
      tasks: [
        { verb: "convert", object: "PDFs to text" },
        { object: "totals", verb: "check" },
      ],
      useCases: ["reviewing files", "checking drafts"],
    },
  ];
  const after = [
    {
      entry: makeEntry("skill:changed-ref", {
        name: "Helper",
        description: "Handles text.",
      }),
      category: "data-and-analysis",
      tasks: [{ verb: "extract", object: "text" }],
      useCases: ["cleaning notes"],
    },
    {
      entry: makeEntry("skill:missing-after-ref", {
        name: "Helper",
        description: "Converts PDF documents to text.",
      }),
      category: "documents-and-files",
    },
    {
      entry: makeEntry("skill:only-after", {
        name: "New helper",
        description: "Converts PDF documents to text.",
      }),
      category: "documents-and-files",
    },
    {
      entry: makeEntry("skill:reordered-ref", {
        name: "Helper",
        description:
          "Checks totals. Converts PDFs to text. Use this skill when checking drafts. Use this skill when reviewing files.",
      }),
      tasks: [
        { verb: "check", object: "totals" },
        { object: "PDFs to text", verb: "convert" },
      ],
      useCases: ["checking drafts", "reviewing files"],
    },
  ];

  const report = measureInferenceVersionRegressions(before, after);
  assert.equal(report.pairedEntries, 3);
  assert.deepEqual(report.unpaired, {
    missingBefore: ["skill:only-after"],
    missingAfter: ["skill:only-before"],
  });

  // category: changed-ref excluded, missing-after-ref compared (correct->correct), reordered-ref missingReference.
  assert.equal(report.category.compared, 1);
  assert.equal(report.category.transitions.correctToCorrect, 1);
  assert.equal(report.category.excluded.changedReference, 1);
  assert.equal(report.category.excluded.missingReference, 1);

  // tasks: changed-ref excluded, missing-after-ref missingReference, reordered-ref compared (equal regardless of order).
  assert.equal(report.tasks.compared, 1);
  assert.equal(report.tasks.transitions.correctToCorrect, 1);
  assert.equal(report.tasks.excluded.changedReference, 1);
  assert.equal(report.tasks.excluded.missingReference, 1);

  // useCases: changed-ref excluded, missing-after-ref missingReference, reordered-ref compared.
  assert.equal(report.useCases.compared, 1);
  assert.equal(report.useCases.transitions.correctToCorrect, 1);
  assert.equal(report.useCases.excluded.changedReference, 1);
  assert.equal(report.useCases.excluded.missingReference, 1);

  for (const field of ["category", "tasks", "useCases"]) {
    assertFieldInvariants(report, field);
  }
});

test("re-infers stale worked-out fields instead of treating them as stated", () => {
  const before = [
    {
      entry: makeEntry("skill:stale-worked-out", {
        name: "Helper",
        description:
          "Converts PDF documents to text. Use this skill when extracting text.",
        category: { value: "security", origin: "worked-out" },
        tasks: {
          value: [{ verb: "audit", object: "stale task" }],
          origin: "worked-out",
        },
        useCases: { value: ["stale use case"], origin: "worked-out" },
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "PDF documents to text" }],
      useCases: ["extracting text"],
    },
  ];
  const after = [
    {
      entry: makeEntry("skill:stale-worked-out", {
        name: "Helper",
        description:
          "Converts PDF documents to text. Use this skill when extracting text.",
      }),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "PDF documents to text" }],
      useCases: ["extracting text"],
    },
  ];

  const report = measureInferenceVersionRegressions(before, after);
  assert.equal(report.category.transitions.correctToCorrect, 1);
  assert.equal(report.tasks.transitions.correctToCorrect, 1);
  assert.equal(report.useCases.transitions.correctToCorrect, 1);
  assert.equal(report.category.excluded.noLongerStated, 0);
  assert.equal(report.tasks.excluded.noLongerStated, 0);
  assert.equal(report.useCases.excluded.noLongerStated, 0);
});

test("rejects duplicate or blank entry IDs", () => {
  const valid = { entry: makeEntry("skill:dup") };
  assert.throws(
    () => measureInferenceVersionRegressions([valid, valid], []),
    TypeError,
  );
  assert.throws(
    () => measureInferenceVersionRegressions([], [valid, valid]),
    TypeError,
  );
  assert.throws(
    () => measureInferenceVersionRegressions([{ entry: makeEntry("   ") }], []),
    TypeError,
  );
});
