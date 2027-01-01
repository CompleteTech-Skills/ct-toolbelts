import assert from "node:assert/strict";
import test from "node:test";
import {
  auditComparisonVersusCapability,
  buildComparisonVersusCapabilityExamples,
} from "../packages/core/src/inference-comparison-versus-capability.ts";

test("comparison-versus-capability audit reports synthetic accuracy without claiming real accuracy", () => {
  const report = auditComparisonVersusCapability();

  assert.equal(report.validationBasis, "synthetic-fixtures-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.deepEqual(report.taskAccuracy, {
    correct: 8,
    wrong: 5,
    leftEmpty: 1,
    unlabelled: 0,
  });
  assert.equal(report.inferredOriginAllMarked, true);
  assert.deepEqual(report.statedControls, {
    count: 1,
    ids: ["control-stated-task"],
    allPreserved: true,
  });
});

test("wrong extra tasks, missed tasks and abstentions are reported separately with exact IDs", () => {
  const report = auditComparisonVersusCapability();

  assert.deepEqual(report.wrongExtraTasks.ids, [
    "contrast-while-other-first",
    "contrast-compared-with-leading",
    "contrast-versus-editor",
  ]);
  assert.equal(report.wrongExtraTasks.count, 3);
  assert.deepEqual(report.wrongExtraTasks.entries, [
    {
      id: "contrast-while-other-first",
      tasks: [{ verb: "edit", object: "PDFs" }],
    },
    {
      id: "contrast-compared-with-leading",
      tasks: [{ verb: "compare", object: "with an editor that edits PDFs" }],
    },
    {
      id: "contrast-versus-editor",
      tasks: [{ verb: "summarize", object: "documents versus editing PDFs" }],
    },
  ]);

  assert.deepEqual(report.missedTasks.ids, [
    "contrast-while-other-first",
    "contrast-compared-with-leading",
    "contrast-versus-editor",
    "both-while-also",
    "both-also-second-sentence",
  ]);
  assert.equal(report.missedTasks.count, 5);
  assert.deepEqual(report.missedTasks.entries, [
    {
      id: "contrast-while-other-first",
      tasks: [{ verb: "summarize", object: "documents" }],
    },
    {
      id: "contrast-compared-with-leading",
      tasks: [{ verb: "summarize", object: "documents" }],
    },
    {
      id: "contrast-versus-editor",
      tasks: [{ verb: "summarize", object: "documents" }],
    },
    {
      id: "both-while-also",
      tasks: [{ verb: "edit", object: "PDFs" }],
    },
    {
      id: "both-also-second-sentence",
      tasks: [{ verb: "edit", object: "PDFs" }],
    },
  ]);

  assert.deepEqual(report.abstentions, {
    count: 1,
    ids: ["contrast-ambiguous-unlike"],
  });
});

test("direct capability pairs, both-action comparisons and stated controls are partitioned cleanly", () => {
  const report = auditComparisonVersusCapability();

  assert.deepEqual(report.byKind.direct.ids, [
    "direct-reader-summarize",
    "direct-search-files",
  ]);
  assert.deepEqual(report.byKind.direct.wrongExtraIds, []);
  assert.deepEqual(report.byKind.direct.missedIds, []);
  assert.deepEqual(report.byKind.direct.abstainedIds, []);

  assert.deepEqual(report.byKind["contrast-other-product"].wrongExtraIds, [
    "contrast-while-other-first",
    "contrast-compared-with-leading",
    "contrast-versus-editor",
  ]);
  assert.deepEqual(report.byKind["contrast-other-product"].abstainedIds, [
    "contrast-ambiguous-unlike",
  ]);

  assert.deepEqual(report.byKind["both-actions"].ids, [
    "both-two-sentences-with-contrast",
    "both-unlike-second-sentence",
    "both-while-also",
    "both-also-second-sentence",
  ]);
  assert.deepEqual(report.byKind["both-actions"].missedIds, [
    "both-while-also",
    "both-also-second-sentence",
  ]);
  assert.deepEqual(report.byKind["both-actions"].wrongExtraIds, []);

  const control = report.examples.find(
    (example) => example.id === "control-stated-task",
  );
  assert.ok(control);
  assert.equal(control.statedPreserved, true);
  assert.equal(control.inferredOriginMarked, true);
  assert.deepEqual(control.predictedTasks, [
    { verb: "audit", object: "citations" },
  ]);
  assert.equal(
    report.wrongExtraTasks.ids.includes("control-stated-task"),
    false,
  );
  assert.equal(report.missedTasks.ids.includes("control-stated-task"), false);
  assert.equal(report.abstentions.ids.includes("control-stated-task"), false);
});

test("audit rejects duplicate IDs and mismatched entry IDs without mutating inputs", () => {
  const examples = buildComparisonVersusCapabilityExamples();
  const snapshot = structuredClone(examples);
  const report = auditComparisonVersusCapability(examples);
  assert.deepEqual(examples, snapshot);
  assert.equal(report.examples.length, examples.length);

  assert.throws(
    () => auditComparisonVersusCapability([examples[0], examples[0]]),
    /duplicate example id/u,
  );
  const mismatched = {
    ...examples[0],
    id: "other-id",
  };
  assert.throws(
    () => auditComparisonVersusCapability([mismatched]),
    /entry id mismatch/u,
  );
});
