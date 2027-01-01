import assert from "node:assert/strict";
import test from "node:test";
import {
  createClippedCodeExampleFixtures,
  measureClippedCodeExamples,
} from "../packages/core/src/inference-clipped-code-examples.ts";

test("covers cuts around fenced examples and keeps order variants paired", () => {
  const report = measureClippedCodeExamples(createClippedCodeExampleFixtures());
  assert.equal(report.realAccuracyClaimed, false);
  assert.ok(report.cuts.beforeFence.pairs > 0);
  assert.ok(report.cuts.insideExample.pairs > 0);
  assert.ok(report.cuts.afterClosingFence.pairs > 0);
  assert.ok(report.cuts.afterCapability.pairs > 0);
  assert.ok(report.scenarios.inline.labelled > 0);
  assert.ok(report.scenarios.fenced.labelled > 0);
  assert.ok(report.scenarios.exampleOnly.labelled > 0);
  assert.ok(report.scenarios.reversedOrder.labelled > 0);
});

test("separates new wrong tasks, lost correct tasks, abstentions, and unlabelled observations", () => {
  const report = measureClippedCodeExamples(createClippedCodeExampleFixtures());
  const inside = report.cuts.insideExample;
  assert.equal(
    inside.accuracy.labelled,
    inside.accuracy.correct + inside.accuracy.wrong + inside.accuracy.abstained,
  );
  assert.equal(inside.accuracy.unlabelled, report.scenarios.unlabelled);
  assert.ok(Array.isArray(inside.newlyIncorrectTasks));
  assert.ok(Array.isArray(inside.lostCorrectTasks));
  assert.ok(Array.isArray(inside.abstentions));
  assert.ok(inside.abstentions.length > 0);
});

test("keeps explicitly stated tasks intact at every cut", () => {
  const report = measureClippedCodeExamples(createClippedCodeExampleFixtures());
  assert.ok(report.stated.pairs > 0);
  assert.equal(report.stated.broken.length, 0);
  for (const cut of Object.values(report.cuts)) {
    assert.equal(cut.statedPreserved, cut.statedPairs);
  }
});

test("excludes unlabelled observations from accuracy totals", () => {
  const report = measureClippedCodeExamples(createClippedCodeExampleFixtures());
  for (const cut of Object.values(report.cuts)) {
    assert.equal(
      cut.accuracy.labelled,
      cut.accuracy.correct + cut.accuracy.wrong + cut.accuracy.abstained,
    );
    assert.equal(cut.accuracy.unlabelled, report.scenarios.unlabelled);
  }
});
