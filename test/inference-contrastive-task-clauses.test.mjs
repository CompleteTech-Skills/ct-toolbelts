import assert from "node:assert/strict";
import test from "node:test";
import { measureInferenceContrastiveTaskClauses } from "../packages/core/src/inference-contrastive-task-clauses.ts";

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });
const entry = (id, description, tasks) => ({
  id,
  name: "Synthetic listing",
  description,
  kind: stated("skill"),
  sources: stated(["synthetic-fixture"]),
  ...(tasks === undefined ? {} : { tasks }),
  private: false,
  mayBeSaved: true,
});
const pair = (id, firstText, secondText, supported, rejected) => ({
  id,
  supported,
  rejected,
  first: entry(id, firstText),
  second: entry(id, secondText),
});

test("measures both clause orders, shared objects, shared verbs, and a neutral control", () => {
  const pairs = [
    pair(
      "order-a",
      "This tool can check invoices, whereas this tool cannot summarize receipts.",
      "This tool cannot summarize receipts, whereas this tool can check invoices.",
      task("check", "invoices"),
      task("summarize", "receipts"),
    ),
    pair(
      "shared-object",
      "This tool can check invoices, whereas this tool cannot summarize invoices.",
      "This tool cannot summarize invoices, whereas this tool can check invoices.",
      task("check", "invoices"),
      task("summarize", "invoices"),
    ),
    pair(
      "shared-verb",
      "This tool can check invoices, whereas this tool cannot check receipts.",
      "This tool cannot check receipts, whereas this tool can check invoices.",
      task("check", "invoices"),
      task("check", "receipts"),
    ),
    {
      ...pair(
        "neutral-control",
        "Check invoices. Summarize receipts.",
        "Check invoices. Summarize receipts.",
        task("check", "invoices"),
        task("summarize", "receipts"),
      ),
      neutral: true,
    },
    pair(
      "cross-clause",
      "This tool can check receipts, whereas this tool cannot summarize invoices.",
      "This tool cannot summarize invoices, whereas this tool can check receipts.",
      task("check", "invoices"),
      task("summarize", "receipts"),
    ),
    pair(
      "rejected-alternative",
      "This tool can summarize receipts, whereas this tool cannot check invoices.",
      "This tool cannot check invoices, whereas this tool can summarize receipts.",
      task("check", "invoices"),
      task("summarize", "receipts"),
    ),
    pair(
      "abstention",
      "A general helper for everyday work.",
      "A general helper for everyday work.",
      task("check", "invoices"),
      task("summarize", "receipts"),
    ),
  ];

  const report = measureInferenceContrastiveTaskClauses(pairs);
  assert.equal(report.basis, "caller-supplied-labels-and-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.outcomes.length, 14);
  assert.deepEqual(
    report.outcomes.map(({ id, side }) => [id, side]),
    pairs.flatMap(({ id }) => [
      [id, "first"],
      [id, "second"],
    ]),
  );
  assert.equal(
    report.outcomes.find(({ id }) => id === "neutral-control")?.status,
    "correct-supported-pair",
  );
  assert.equal(report.totals.crossClauseCombinations, 2);
  assert.equal(report.totals.rejectedAlternativesInferred, 2);
  assert.equal(report.totals.correctSupportedPairs, 8);
  assert.equal(report.totals.abstentions, 2);
});

test("separates source-stated tasks and preserves their value and provenance", () => {
  const sourceTasks = stated([task("check", "invoices")]);
  const first = entry(
    "stated-pair",
    "This tool can check invoices, but this tool cannot summarize receipts.",
    sourceTasks,
  );
  const snapshot = structuredClone(first);
  const report = measureInferenceContrastiveTaskClauses([
    {
      id: "stated-pair",
      supported: task("check", "invoices"),
      rejected: task("summarize", "receipts"),
      first,
      second: entry(
        "stated-pair",
        "This tool cannot summarize receipts, but this tool can check invoices.",
      ),
    },
  ]);

  assert.deepEqual(first, snapshot);
  assert.equal(report.outcomes[0].status, "source-stated");
  assert.deepEqual(report.outcomes[0].predicted, sourceTasks.value);
  assert.equal(report.outcomes[0].statedPreserved, true);
  assert.equal(report.totals.sourceStated, 1);
  assert.equal(report.totals.statedPreserved, 1);
});

test("reports incomplete caller labels, including an unlabelled neutral control", () => {
  const report = measureInferenceContrastiveTaskClauses([
    {
      id: "partial-label",
      supported: task("check", "invoices"),
      first: entry("partial-label", "This tool can check invoices."),
      second: entry("partial-label", "This tool cannot check invoices."),
    },
  ]);
  assert.equal(report.totals.incompleteLabels, 2);
  assert.deepEqual(
    report.outcomes.map(({ status }) => status),
    ["incomplete-label", "incomplete-label"],
  );
});

test("rejects duplicate ids and entries that do not belong to their pair", () => {
  const valid = pair(
    "valid",
    "This tool can check invoices.",
    "This tool cannot check invoices.",
    task("check", "invoices"),
    task("summarize", "receipts"),
  );
  assert.throws(
    () => measureInferenceContrastiveTaskClauses([valid, valid]),
    /duplicate/u,
  );
  const mismatched = structuredClone(valid);
  mismatched.second.id = "elsewhere";
  assert.throws(
    () => measureInferenceContrastiveTaskClauses([mismatched]),
    /entry id mismatch/u,
  );
});
