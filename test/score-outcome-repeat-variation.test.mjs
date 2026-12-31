import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeScoreOutcomeRepeatVariation,
  formatScoreOutcomeRepeatVariationMarkdown,
} from "../experiments/score-outcome-repeat-variation.ts";

const load = (items, totalContext = 100_000) => ({ items, totalContext });
const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});
const record = (taskId, agentVersion, measured, outcome) => ({
  taskId,
  agentVersion,
  load: measured,
  outcome,
});

test("groups exact equivalent inputs across reordered observations and separates outcome patterns", () => {
  const measured = load([tool(600), tool(300)]);
  const records = [
    record("repeat", "v1", measured, "success"),
    record("repeat", "v1", load([tool(300), tool(600)]), "failure"),
    record("repeat", "v1", measured, "success"),
    record("other", "v1", measured, "failure"),
    record("other", "v1", measured, "failure"),
  ];
  const result = analyzeScoreOutcomeRepeatVariation(records);
  assert.equal(result.totalTrials, 5);
  assert.equal(result.totalGroups, 2);
  assert.deepEqual(result.mixed, {
    groups: 1,
    trials: 3,
    successes: 2,
    failures: 1,
    successRate: 2 / 3,
  });
  assert.deepEqual(result.allFailure, {
    groups: 1,
    trials: 2,
    successes: 0,
    failures: 2,
    successRate: 0,
  });
  assert.equal(result.groups[1].status, "mixed");
});

test("same rounded score from different load inputs remains separate, as do agent versions", () => {
  const measured = load([tool(0)]);
  const sameScoreDifferentLoad = load([tool(0)], 100_001);
  const result = analyzeScoreOutcomeRepeatVariation([
    record("task", "v1", measured, "success"),
    record("task", "v1", sameScoreDifferentLoad, "failure"),
    record("task", "v2", measured, "failure"),
  ]);
  assert.equal(result.totalGroups, 3);
  assert.deepEqual(
    result.groups.map(({ display, status, agentVersion }) => [
      display,
      status,
      agentVersion,
    ]),
    [
      ["0.5", "single", "v1"],
      ["0.5", "single", "v1"],
      ["0.5", "single", "v2"],
    ],
  );
});

test("a heavily repeated identical task is one group with every trial counted", () => {
  const records = Array.from({ length: 40 }, (_, index) =>
    record(
      "heavy",
      "v9",
      load([tool(900)]),
      index < 31 ? "success" : "failure",
    ),
  );
  const result = analyzeScoreOutcomeRepeatVariation(records);
  assert.equal(result.totalTrials, 40);
  assert.equal(result.totalGroups, 1);
  assert.deepEqual(result.mixed, {
    groups: 1,
    trials: 40,
    successes: 31,
    failures: 9,
    successRate: 31 / 40,
  });
});

test("single trials and unavailable context remain visible with trial and group counts", () => {
  const result = analyzeScoreOutcomeRepeatVariation([
    record("known", "v1", load([tool(300)], 100_000), "success"),
    record("unknown", "v1", { items: [tool(300)] }, "failure"),
  ]);
  assert.deepEqual(result.singleTrials, {
    groups: 1,
    trials: 1,
    successes: 1,
    failures: 0,
    successRate: 1,
  });
  assert.deepEqual(result.unavailableContext, {
    groups: 1,
    trials: 1,
    successes: 0,
    failures: 1,
    successRate: 0,
  });
  const markdown = formatScoreOutcomeRepeatVariationMarkdown(result);
  assert.match(markdown, /Trials: 2; equivalent-input groups: 2/);
  assert.match(markdown, /Unavailable context \| 1 \| 1 \| 0 \| 1 \| 0\.0%/);
  assert.match(markdown, /Single trial \| 1 \| 1 \| 1 \| 0 \| 100\.0%/);
});

test("results are invariant to observation order", () => {
  const records = [
    record("b", "v2", load([tool(400)]), "failure"),
    record("a", "v1", load([tool(300), tool(600)]), "success"),
    record("a", "v1", load([tool(600), tool(300)]), "failure"),
  ];
  assert.deepEqual(
    analyzeScoreOutcomeRepeatVariation(records),
    analyzeScoreOutcomeRepeatVariation([...records].reverse()),
  );
});
