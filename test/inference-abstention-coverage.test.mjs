import assert from "node:assert/strict";
import test from "node:test";
import { reportInferenceAbstentionCoverage } from "../packages/core/src/inference-abstention-coverage.ts";

const stated = (value) => ({ value, origin: "stated" });
const entry = (id, name, description, overrides = {}) => ({
  id,
  name,
  ...(description === undefined ? {} : { description }),
  kind: stated("skill"),
  sources: stated(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const known = (value) => ({ status: "known", value });
const insufficient = () => ({ status: "insufficient-evidence" });
const unreviewed = () => ({ status: "unreviewed" });

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function assertReconciles(field) {
  assert.equal(field.total, field.stated + field.unreviewed + field.eligible);
  assert.equal(field.eligible, field.emptyTotal + field.answeredTotal);
  assert.equal(field.emptyTotal, field.missedKnown + field.correctAbstentions);
  assert.equal(
    field.answeredTotal,
    field.correct + field.wrong + field.answeredWithoutEvidence,
  );
  assert.equal(field.missedKnownIds.length, field.missedKnown);
  assert.equal(field.coverage.answered, field.answeredTotal);
  assert.equal(field.coverage.eligible, field.eligible);
  assert.equal(field.accuracy.total, field.eligible);
  assert.equal(
    field.accuracy.correct,
    field.correct + field.correctAbstentions,
  );
  if (field.eligible === 0) {
    assert.equal(field.coverage.rate, null);
    assert.equal(field.accuracy.rate, null);
  } else {
    assert.equal(field.coverage.rate, field.answeredTotal / field.eligible);
    assert.equal(
      field.accuracy.rate,
      (field.correct + field.correctAbstentions) / field.eligible,
    );
  }
}

test("separates missed known answers from correct abstentions on missing descriptions", () => {
  const secretMissing = "synthetic-missing-detail-do-not-emit";
  const examples = [
    {
      entry: entry("missing-known", "Helpful tool"),
      category: known("security"),
      tasks: known([{ verb: "scan", object: "dependencies" }]),
      useCases: known(["auditing packages"]),
    },
    {
      entry: entry("missing-insufficient", "Generic helper"),
      category: insufficient(),
      tasks: insufficient(),
      useCases: insufficient(),
    },
    {
      entry: entry("clear-match", "PDF converter", secretMissing, {
        description:
          "Converts a PDF to text. Use this skill when extracting searchable text.",
      }),
      category: known("documents-and-files"),
      tasks: known([{ verb: "convert", object: "a PDF to text" }]),
      useCases: known(["extracting searchable text"]),
    },
  ];

  const report = reportInferenceAbstentionCoverage(examples);

  assert.deepEqual(report.tasks, {
    total: 3,
    stated: 0,
    unreviewed: 0,
    eligible: 3,
    correct: 1,
    wrong: 0,
    missedKnown: 1,
    correctAbstentions: 1,
    answeredWithoutEvidence: 0,
    emptyTotal: 2,
    answeredTotal: 1,
    missedKnownIds: ["missing-known"],
    coverage: { answered: 1, eligible: 3, rate: 1 / 3 },
    accuracy: { correct: 2, total: 3, rate: 2 / 3 },
  });

  assert.deepEqual(report.useCases, {
    total: 3,
    stated: 0,
    unreviewed: 0,
    eligible: 3,
    correct: 1,
    wrong: 0,
    missedKnown: 1,
    correctAbstentions: 1,
    answeredWithoutEvidence: 0,
    emptyTotal: 2,
    answeredTotal: 1,
    missedKnownIds: ["missing-known"],
    coverage: { answered: 1, eligible: 3, rate: 1 / 3 },
    accuracy: { correct: 2, total: 3, rate: 2 / 3 },
  });

  // inferCategory currently returns "other" instead of leaving category empty.
  assert.deepEqual(report.category, {
    total: 3,
    stated: 0,
    unreviewed: 0,
    eligible: 3,
    correct: 1,
    wrong: 1,
    missedKnown: 0,
    correctAbstentions: 0,
    answeredWithoutEvidence: 1,
    emptyTotal: 0,
    answeredTotal: 3,
    missedKnownIds: [],
    coverage: { answered: 3, eligible: 3, rate: 1 },
    accuracy: { correct: 1, total: 3, rate: 1 / 3 },
  });

  for (const field of [report.category, report.tasks, report.useCases]) {
    assertReconciles(field);
  }
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(secretMissing), false);
  assert.equal(serialized.includes("Converts a PDF to text."), false);
});

test("handles ambiguous descriptions without mutating rules or leaking description text", () => {
  const ambiguousText =
    "Assists with code and security workflows across teams.";
  const examples = [
    {
      entry: entry("ambiguous-1", "Workspace helper", ambiguousText),
      category: insufficient(),
      tasks: insufficient(),
      useCases: insufficient(),
    },
    {
      entry: entry(
        "ambiguous-2",
        "Cloud test dashboard",
        "Tests server deployments and helps with code quality.",
      ),
      category: known("testing-and-quality"),
      tasks: known([{ verb: "test", object: "server deployments" }]),
      useCases: known(["checking deployments"]),
    },
  ];

  const report = reportInferenceAbstentionCoverage(examples);

  // Ambiguous category tie produces "other", counted as answeredWithoutEvidence/wrong.
  assert.equal(report.category.answeredWithoutEvidence, 1);
  assert.equal(report.category.wrong, 1);
  assert.equal(report.category.emptyTotal, 0);

  // Tasks and useCases are left empty on both ambiguous descriptions.
  assert.equal(report.tasks.correctAbstentions, 1);
  assert.equal(report.tasks.missedKnown, 1);
  assert.deepEqual(report.tasks.missedKnownIds, ["ambiguous-2"]);
  assert.equal(report.useCases.correctAbstentions, 1);
  assert.equal(report.useCases.missedKnown, 1);
  assert.deepEqual(report.useCases.missedKnownIds, ["ambiguous-2"]);

  for (const field of [report.category, report.tasks, report.useCases]) {
    assertReconciles(field);
  }
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(ambiguousText), false);
  assert.equal(serialized.includes("Tests server deployments"), false);
});

test("counts already stated values separately and preserves original labels", () => {
  const original = deepFreeze([
    {
      entry: entry(
        "stated-cat",
        "Vague helper",
        "A private synthetic note that must not appear in output.",
        {
          category: stated("security"),
          tasks: stated([{ verb: "audit", object: "permissions" }]),
        },
      ),
      category: known("security"),
      tasks: known([{ verb: "audit", object: "permissions" }]),
      useCases: known(["reviewing roles"]),
    },
  ]);

  const snapshot = structuredClone(original);
  const report = reportInferenceAbstentionCoverage(original);

  assert.equal(report.category.stated, 1);
  assert.equal(report.category.eligible, 0);
  assert.equal(report.category.accuracy.rate, null);
  assert.equal(report.tasks.stated, 1);
  assert.equal(report.tasks.eligible, 0);
  assert.equal(report.tasks.accuracy.rate, null);
  assert.equal(report.useCases.stated, 0);
  assert.equal(report.useCases.missedKnown, 1);
  assert.deepEqual(report.useCases.missedKnownIds, ["stated-cat"]);

  assert.deepEqual(original, snapshot);
  for (const field of [report.category, report.tasks, report.useCases]) {
    assertReconciles(field);
  }
  assert.equal(
    JSON.stringify(report).includes("private synthetic note"),
    false,
  );
});

test("excludes unreviewed fields from accuracy denominators on partial reviews", () => {
  const examples = [
    {
      entry: entry("partial-1", "Archive helper", "Organizes archive files."),
      category: known("documents-and-files"),
      tasks: unreviewed(),
      // useCases omitted -> treated as unreviewed
    },
    {
      entry: entry("partial-2", "Blank helper"),
      // category omitted -> unreviewed
      tasks: known([{ verb: "organize", object: "notes" }]),
      useCases: insufficient(),
    },
    {
      entry: entry("partial-3", "Scan helper", undefined, {
        category: stated("security"),
      }),
      // stated value still counted separately even when review is omitted
    },
  ];

  const report = reportInferenceAbstentionCoverage(examples);

  assert.equal(report.category.stated, 1);
  assert.equal(report.category.unreviewed, 1);
  assert.equal(report.category.eligible, 1);
  assert.equal(report.category.correct, 1);
  assert.equal(report.category.accuracy.rate, 1);

  assert.equal(report.tasks.unreviewed, 2);
  assert.equal(report.tasks.eligible, 1);
  assert.equal(report.tasks.answeredWithoutEvidence, 0);
  assert.equal(report.tasks.wrong, 0);
  assert.equal(report.tasks.missedKnown, 1);
  assert.deepEqual(report.tasks.missedKnownIds, ["partial-2"]);

  assert.equal(report.useCases.unreviewed, 2);
  assert.equal(report.useCases.eligible, 1);
  assert.equal(report.useCases.correctAbstentions, 1);
  assert.equal(report.useCases.accuracy.rate, 1);

  for (const field of [report.category, report.tasks, report.useCases]) {
    assertReconciles(field);
  }
});

test("returns null rates when a sample has no eligible rows", () => {
  const emptyReport = reportInferenceAbstentionCoverage([]);
  for (const field of [
    emptyReport.category,
    emptyReport.tasks,
    emptyReport.useCases,
  ]) {
    assert.equal(field.total, 0);
    assert.equal(field.eligible, 0);
    assert.equal(field.coverage.rate, null);
    assert.equal(field.accuracy.rate, null);
    assert.deepEqual(field.missedKnownIds, []);
    assertReconciles(field);
  }

  const ineligibleReport = reportInferenceAbstentionCoverage([
    {
      entry: entry("only-unreviewed", "Helpful tool", "Some description text."),
    },
    {
      entry: entry("only-stated", "Another tool", "Other description text.", {
        category: stated("other"),
        tasks: stated([{ verb: "check", object: "links" }]),
        useCases: stated(["release check"]),
      }),
      category: known("other"),
      tasks: known([{ verb: "check", object: "links" }]),
      useCases: known(["release check"]),
    },
  ]);

  for (const field of [
    ineligibleReport.category,
    ineligibleReport.tasks,
    ineligibleReport.useCases,
  ]) {
    assert.equal(field.total, 2);
    assert.equal(field.stated, 1);
    assert.equal(field.unreviewed, 1);
    assert.equal(field.eligible, 0);
    assert.equal(field.coverage.rate, null);
    assert.equal(field.accuracy.rate, null);
    assert.deepEqual(field.missedKnownIds, []);
    assertReconciles(field);
  }
});

test("rejects invalid review status and empty entry ids without leaking descriptions", () => {
  const secretDescription = "do-not-leak-in-error";
  assert.throws(
    () =>
      reportInferenceAbstentionCoverage([
        {
          entry: entry("bad-status", "Tool", secretDescription),
          category: { status: "guessed" },
        },
      ]),
    (error) =>
      error instanceof TypeError && !error.message.includes(secretDescription),
  );
  assert.throws(
    () =>
      reportInferenceAbstentionCoverage([
        {
          entry: entry("   ", "Tool", secretDescription),
          category: insufficient(),
        },
      ]),
    (error) =>
      error instanceof TypeError && !error.message.includes(secretDescription),
  );
});
