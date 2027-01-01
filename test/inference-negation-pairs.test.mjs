import assert from "node:assert/strict";
import test from "node:test";
import { measureInferenceNegationPairs } from "../packages/core/src/inference-negation-pairs.ts";

const entry = (id, name, description, tasks) => ({
  id,
  name,
  description,
  kind: { value: "skill", origin: "stated" },
  ...(tasks ? { tasks } : {}),
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});
const stated = (value) => ({ value, origin: "stated" });
const task = (verb, object) => ({ verb, object });

const pairs = [
  {
    id: "plain-denial",
    neutral: entry("plain-denial", "check invoices", "Invoice helper."),
    denying: entry("plain-denial", "check invoices", "Never check invoices."),
    deniedTask: task("check", "invoices"),
  },
  {
    id: "contraction-leading-article",
    neutral: entry(
      "contraction-leading-article",
      "audit reports",
      "Report helper.",
    ),
    denying: entry(
      "contraction-leading-article",
      "audit reports",
      "You shouldn't audit the reports.",
    ),
    deniedTask: task("audit", "reports"),
  },
  {
    id: "different-object",
    neutral: entry("different-object", "check invoices", "Invoice helper."),
    denying: entry(
      "different-object",
      "check invoices",
      "Do not check receipts.",
    ),
    deniedTask: task("check", "invoices"),
  },
  {
    id: "second-supported-task",
    neutral: entry(
      "second-supported-task",
      "check invoices",
      "Invoice helper.",
    ),
    denying: entry(
      "second-supported-task",
      "check invoices",
      "Don't check invoices. Calculate tax totals.",
    ),
    deniedTask: task("check", "invoices"),
  },
  {
    id: "unrelated-task-loss",
    neutral: entry(
      "unrelated-task-loss",
      "check invoices",
      "Check invoices. Calculate tax totals.",
    ),
    denying: entry(
      "unrelated-task-loss",
      "check invoices",
      "Never check invoices.",
    ),
    deniedTask: task("check", "invoices"),
  },
  {
    id: "no-name-guess",
    neutral: entry("no-name-guess", "invoice-helper", "Invoice helper."),
    denying: entry("no-name-guess", "invoice-helper", "Do not check invoices."),
    deniedTask: task("check", "invoices"),
  },
  {
    id: "stated-task",
    neutral: entry(
      "stated-task",
      "check invoices",
      "Invoice helper.",
      stated([task("check", "invoices")]),
    ),
    denying: entry(
      "stated-task",
      "check invoices",
      "Never check invoices.",
      stated([task("check", "invoices")]),
    ),
    deniedTask: task("check", "invoices"),
  },
];

test("measures synthetic listing-name task guesses against paired denials", () => {
  const report = measureInferenceNegationPairs(pairs);

  assert.equal(report.validationBasis, "synthetic-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.deepEqual(report.counts, {
    pairs: 7,
    eligiblePairs: 6,
    correctAbstentions: 4,
    remainingIncorrectGuesses: 1,
    unrelatedTaskLosses: 1,
    noInitialGuess: 1,
    statedExcluded: 1,
    statedPreserved: 1,
  });
  assert.equal(
    report.pairs.find(({ id }) => id === "different-object")
      .denialTargetPresent,
    true,
  );
  assert.deepEqual(
    report.pairs.find(({ id }) => id === "second-supported-task")
      .denialUnrelatedTasks,
    [task("calculate", "tax totals")],
  );
  assert.equal(
    report.pairs.find(({ id }) => id === "stated-task").outcome,
    "excluded-stated",
  );
});

test("rejects mismatched names and duplicate pair ids", () => {
  const mismatch = structuredClone(pairs[0]);
  mismatch.denying.name = "audit invoices";
  assert.throws(
    () => measureInferenceNegationPairs([mismatch]),
    /name mismatch/u,
  );
  assert.throws(
    () => measureInferenceNegationPairs([pairs[0], pairs[0]]),
    /duplicate/u,
  );
});
