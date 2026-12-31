import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  buildDocumentationExampleFixtures,
  measureDocumentationExampleEffects,
} from "../packages/core/src/inference-documentation-examples.ts";

test("fixture set reports honest offline metadata and covers all example kinds", () => {
  const fixtures = buildDocumentationExampleFixtures();
  const report = measureDocumentationExampleEffects(fixtures);

  assert.equal(
    report.validationBasis,
    "offline-synthetic-documentation-example-pairs",
  );
  assert.equal(report.liveListingsClaimed, false);
  assert.equal(report.inferenceRulesChanged, false);
  assert.equal(report.summary.totalPairs, fixtures.length);
  assert.equal(report.summary.byKind["fenced-command"], 2);
  assert.equal(report.summary.byKind["inline-code"], 1);
  assert.equal(report.summary.byKind["preformatted-example"], 1);
  assert.equal(report.summary.byKind["technical-term"], 2);
  assert.equal(report.summary.byKind["stated-control"], 1);
  assert.equal(report.summary.byKind.other, 1);
  assert.equal(report.summary.byPolarity.distractor, 4);
  assert.equal(report.summary.byPolarity.positive, 2);
  assert.equal(report.summary.byPolarity.control, 2);
});

test("fenced, inline, and preformatted distractors expose extra tasks, extra categories, and vanished intended tasks", () => {
  const report = measureDocumentationExampleEffects(
    buildDocumentationExampleFixtures(),
  );
  const byId = new Map(report.pairs.map((pair) => [pair.id, pair]));

  const fencedExtra = byId.get("doc-fenced-extra-task-and-category");
  assert.ok(fencedExtra);
  assert.equal(fencedExtra.category.baselineCategory, "writing-and-content");
  assert.equal(fencedExtra.category.withExampleCategory, "infrastructure");
  assert.equal(fencedExtra.category.extraCategory, "infrastructure");
  assert.equal(fencedExtra.category.categoryChanged, true);
  assert.equal(fencedExtra.category.error, true);
  assert.equal(fencedExtra.tasks.intendedTaskVanished, false);
  assert.ok(fencedExtra.tasks.extraTasks.length > 0);
  assert.equal(fencedExtra.tasks.error, true);

  const fencedVanished = byId.get("doc-fenced-intended-task-vanished");
  assert.ok(fencedVanished);
  assert.equal(fencedVanished.tasks.intendedTaskPresentInBaseline, true);
  assert.equal(fencedVanished.tasks.intendedTaskPresentWithExample, false);
  assert.equal(fencedVanished.tasks.intendedTaskVanished, true);
  assert.deepEqual(fencedVanished.tasks.vanishedTasks, [
    { verb: "draft", object: "release notes" },
  ]);
  assert.ok(
    fencedVanished.tasks.extraTasks.some((task) => task.verb === "scan"),
  );
  assert.equal(fencedVanished.tasks.error, true);

  const inlineExtra = byId.get("doc-inline-code-extra-category");
  assert.ok(inlineExtra);
  assert.equal(inlineExtra.category.withExampleCategory, "infrastructure");
  assert.equal(inlineExtra.category.extraCategory, "infrastructure");
  assert.equal(inlineExtra.category.error, true);
  assert.ok(inlineExtra.tasks.extraTasks.some((task) => task.verb === "audit"));
  assert.equal(inlineExtra.tasks.error, true);

  const preformatted = byId.get("doc-preformatted-intended-task-vanished");
  assert.ok(preformatted);
  assert.equal(preformatted.tasks.intendedTaskPresentInBaseline, true);
  assert.equal(preformatted.tasks.intendedTaskPresentWithExample, false);
  assert.equal(preformatted.tasks.intendedTaskVanished, true);
  assert.deepEqual(preformatted.tasks.vanishedTasks, [
    { verb: "summarize", object: "reports" },
  ]);
  assert.deepEqual(preformatted.tasks.extraTasks, [
    { verb: "analyze", object: "csv metrics dataset" },
  ]);
  assert.equal(preformatted.tasks.error, true);
});

test("counts an individually vanished intended task when another reference was absent", () => {
  const fixture = buildDocumentationExampleFixtures().find(
    (pair) => pair.id === "doc-fenced-intended-task-vanished",
  );
  assert.ok(fixture);

  const report = measureDocumentationExampleEffects([
    {
      ...fixture,
      tasks: [
        { verb: "draft", object: "release notes" },
        { verb: "write", object: "announcements" },
      ],
    },
  ]);
  const evaluation = report.pairs[0].tasks;

  assert.equal(evaluation.intendedTaskPresentInBaseline, false);
  assert.equal(evaluation.intendedTaskPresentWithExample, false);
  assert.deepEqual(evaluation.vanishedTasks, [
    { verb: "draft", object: "release notes" },
  ]);
  assert.equal(evaluation.intendedTaskVanished, true);
  assert.equal(report.summary.tasks.intendedTaskVanishedPairs, 1);
});

test("positive technical-term cases preserve category and intended task", () => {
  const report = measureDocumentationExampleEffects(
    buildDocumentationExampleFixtures(),
  );
  const byId = new Map(report.pairs.map((pair) => [pair.id, pair]));

  const inlinePositive = byId.get("doc-positive-inline-technical-term");
  assert.ok(inlinePositive);
  assert.equal(inlinePositive.polarity, "positive");
  assert.equal(
    inlinePositive.category.withExampleCategory,
    "data-and-analysis",
  );
  assert.equal(inlinePositive.category.error, false);
  assert.equal(inlinePositive.tasks.intendedTaskVanished, false);
  assert.equal(inlinePositive.tasks.error, false);

  const fencedPositive = byId.get("doc-positive-fenced-technical-term");
  assert.ok(fencedPositive);
  assert.equal(fencedPositive.polarity, "positive");
  assert.equal(
    fencedPositive.category.withExampleCategory,
    "testing-and-quality",
  );
  assert.equal(fencedPositive.category.error, false);
  assert.equal(fencedPositive.tasks.intendedTaskVanished, false);
  assert.equal(fencedPositive.tasks.error, false);
});

test("stated controls keep stated fields intact and abstentions are recorded", () => {
  const report = measureDocumentationExampleEffects(
    buildDocumentationExampleFixtures(),
  );
  const byId = new Map(report.pairs.map((pair) => [pair.id, pair]));

  const control = byId.get("doc-control-stated-fields");
  assert.ok(control);
  assert.equal(control.tasks.status, "excluded-stated");
  assert.equal(control.tasks.baselineStatedPreserved, true);
  assert.equal(control.tasks.withExampleStatedPreserved, true);
  assert.equal(control.tasks.error, false);
  assert.equal(control.category.status, "excluded-stated");
  assert.equal(control.category.baselineStatedPreserved, true);
  assert.equal(control.category.withExampleStatedPreserved, true);
  assert.equal(control.category.error, false);
  assert.equal(report.summary.tasks.statedExcluded, 1);
  assert.equal(report.summary.tasks.statedPreservedPairs, 1);
  assert.equal(report.summary.category.statedExcluded, 1);
  assert.equal(report.summary.category.statedPreservedPairs, 1);

  const abstention = byId.get("doc-abstention-no-rule-match");
  assert.ok(abstention);
  assert.equal(abstention.tasks.baselineAbstained, true);
  assert.equal(abstention.tasks.withExampleAbstained, true);
  assert.equal(abstention.tasks.error, true);
  assert.equal(abstention.category.status, "excluded-missing-reference");
  assert.equal(abstention.category.baselineAbstained, true);
  assert.equal(abstention.category.withExampleAbstained, true);
  assert.equal(report.summary.tasks.baselineAbstentions, 1);
  assert.equal(report.summary.tasks.withExampleAbstentions, 1);
});

test("pair outputs match direct inferFields calls without mutating inputs", () => {
  const fixtures = buildDocumentationExampleFixtures();
  const snapshot = structuredClone(fixtures);
  const report = measureDocumentationExampleEffects(fixtures);

  assert.deepEqual(fixtures, snapshot);
  for (const [index, pair] of fixtures.entries()) {
    const pairReport = report.pairs[index];
    const directBaseline = inferFields(structuredClone(pair.baseline));
    const directWithExample = inferFields(structuredClone(pair.withExample));

    assert.equal(
      pairReport.category.baselineCategory,
      directBaseline.category?.value,
    );
    assert.equal(
      pairReport.category.withExampleCategory,
      directWithExample.category?.value,
    );
    assert.deepEqual(
      pairReport.tasks.baselineTasks,
      directBaseline.tasks?.value ?? [],
    );
    assert.deepEqual(
      pairReport.tasks.withExampleTasks,
      directWithExample.tasks?.value ?? [],
    );
  }
});

test("CRLF line endings in fenced and preformatted examples produce identical results", () => {
  const lf = buildDocumentationExampleFixtures();
  const crlf = lf.map((pair) => ({
    ...pair,
    baseline: {
      ...pair.baseline,
      description: pair.baseline.description?.replaceAll("\n", "\r\n"),
    },
    withExample: {
      ...pair.withExample,
      description: pair.withExample.description?.replaceAll("\n", "\r\n"),
    },
  }));

  assert.deepEqual(
    measureDocumentationExampleEffects(crlf),
    measureDocumentationExampleEffects(lf),
  );
});

test("reordering pairs preserves aggregate summary counts and handles empty input", () => {
  const empty = measureDocumentationExampleEffects([]);
  assert.equal(empty.summary.totalPairs, 0);
  assert.deepEqual(empty.pairs, []);
  assert.equal(empty.summary.tasks.errorPairs, 0);
  assert.equal(empty.summary.category.errorPairs, 0);

  const forward = measureDocumentationExampleEffects(
    buildDocumentationExampleFixtures(),
  );
  const reversed = measureDocumentationExampleEffects(
    buildDocumentationExampleFixtures().reverse(),
  );
  assert.deepEqual(reversed.summary, forward.summary);
});

test("rejects invalid pair ids, duplicate ids, and unknown kinds", () => {
  const [valid] = buildDocumentationExampleFixtures();

  assert.throws(
    () => measureDocumentationExampleEffects([{ ...valid, id: "   " }]),
    TypeError,
  );
  assert.throws(
    () => measureDocumentationExampleEffects([valid, valid]),
    TypeError,
  );
  assert.throws(
    () =>
      measureDocumentationExampleEffects([
        { ...valid, id: "bad-kind", exampleKind: "unknown-kind" },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      measureDocumentationExampleEffects([
        { ...valid, id: "bad-polarity", polarity: "unknown-polarity" },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      measureDocumentationExampleEffects([
        { ...valid, id: "missing-baseline", baseline: null },
      ]),
    TypeError,
  );
});
