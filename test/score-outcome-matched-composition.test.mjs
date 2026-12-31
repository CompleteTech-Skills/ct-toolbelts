import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeScoreOutcomeMatchedComposition,
  formatScoreOutcomeMatchedCompositionMarkdown,
} from "../experiments/score-outcome-matched-composition.ts";

const measurement = (
  taskId,
  agentVersion,
  count,
  tokensEach,
  capacity,
  outcome,
) => ({
  taskId,
  agentVersion,
  load: {
    items: Array.from({ length: count }, () => ({
      kind: "tool",
      tokens: tokensEach,
      loaded: true,
    })),
    totalContext: capacity,
  },
  outcome,
});

test("matches count and percentage independently within each task and agent", () => {
  const report = analyzeScoreOutcomeMatchedComposition([
    measurement("work", "agent-a@1", 2, 100, 10_000, "success"),
    measurement("work", "agent-a@1", 2, 200, 10_000, "failure"),
    measurement("work", "agent-a@1", 4, 100, 20_000, "success"),
    measurement("work", "agent-a@1", 4, 200, 20_000, "failure"),
    measurement("work", "agent-b@1", 2, 100, 10_000, "failure"),
    measurement("work", "agent-b@1", 2, 200, 10_000, "success"),
  ]);

  const agentA = report.tasks.find((task) => task.agentVersion === "agent-a@1");
  assert.equal(
    agentA.pairs.filter((pair) => pair.kind === "equal-count-different-percent")
      .length,
    2,
  );
  assert.equal(
    agentA.pairs.filter((pair) => pair.kind === "equal-percent-different-count")
      .length,
    2,
  );
  assert.equal(
    agentA.pairs.filter(
      (pair) => pair.kind === "count-and-percent-moved-together",
    ).length,
    2,
  );
  assert.equal(report.groupSummaries["equal-count-different-percent"].total, 6);
  assert.equal(report.multiplier, 5);

  const markdown = formatScoreOutcomeMatchedCompositionMarkdown(report);
  assert.match(markdown, /count-and-percent-moved-together/);
  assert.match(markdown, /cannot isolate the multiplier/);
  assert.match(markdown, /does not recommend changing the multiplier/);
});

test("summarizes distinct records when one record appears in multiple pairs", () => {
  const report = analyzeScoreOutcomeMatchedComposition([
    measurement("overlap", "agent-a@1", 2, 100, 10_000, "success"),
    measurement("overlap", "agent-a@1", 2, 200, 10_000, "failure"),
    measurement("overlap", "agent-a@1", 2, 200, 10_000, "success"),
  ]);

  const summary = report.groupSummaries["equal-count-different-percent"];
  assert.deepEqual(summary, {
    total: 3,
    successes: 2,
    failures: 1,
    successRate: 2 / 3,
  });
  const markdown = formatScoreOutcomeMatchedCompositionMarkdown(report);
  assert.match(
    markdown,
    /\| equal-count-different-percent \| 2 \| 3 \| 2 \| 1 \| 66\.7% \|/,
  );
});

test("retains repeated measurements and rounded score ties; separates unknown capacity", () => {
  const report = analyzeScoreOutcomeMatchedComposition([
    measurement("repeat", "agent-a@1", 1, 100, 10_000, "success"),
    measurement("repeat", "agent-a@1", 1, 100, 10_000, "failure"),
    // Same one-decimal score as the first records, but a different composition.
    measurement("repeat", "agent-a@1", 2, 100, 25_000, "success"),
    {
      taskId: "repeat",
      agentVersion: "agent-a@1",
      load: { items: [{ kind: "tool", tokens: 100, loaded: true }] },
      outcome: "failure",
    },
  ]);

  const task = report.tasks[0];
  assert.equal(task.repeatedMeasurements, 4);
  assert.deepEqual(task.unknownCapacity, {
    total: 1,
    successes: 0,
    failures: 1,
    successRate: 0,
  });
  const tied = task.records.filter((record) => record.display === "3");
  assert.equal(tied.length, 3);
  assert.deepEqual(
    tied.map((record) => record.outcome),
    ["success", "failure", "success"],
  );
  assert.ok(
    task.pairs.some(
      (pair) =>
        pair.kind === "count-and-percent-moved-together" &&
        pair.first.display === pair.second.display,
    ),
  );
});

test("reports opposite synthetic-agent outcomes and missing comparison groups", () => {
  const synthetic = [
    measurement(
      "synthetic-task",
      "synthetic-agent-good@1",
      3,
      100,
      10_000,
      "success",
    ),
    measurement(
      "synthetic-task",
      "synthetic-agent-good@1",
      3,
      200,
      10_000,
      "success",
    ),
    measurement(
      "synthetic-task",
      "synthetic-agent-bad@1",
      3,
      100,
      10_000,
      "failure",
    ),
    measurement(
      "synthetic-task",
      "synthetic-agent-bad@1",
      3,
      200,
      10_000,
      "failure",
    ),
  ];
  const report = analyzeScoreOutcomeMatchedComposition(synthetic);

  for (const task of report.tasks) {
    assert.deepEqual(task.missingComparisons, [
      "equal-percent-different-count",
      "count-and-percent-moved-together",
    ]);
  }
  assert.deepEqual(
    report.tasks.map((task) => task.pairs[0].first.outcome),
    ["failure", "success"],
  );
  const markdown = formatScoreOutcomeMatchedCompositionMarkdown(report);
  assert.match(markdown, /synthetic-agent-bad@1/);
  assert.match(markdown, /missing comparison/);
});

test("shows the composition beside each paired outcome", () => {
  const lowSuccess = measurement(
    "ordered",
    "agent-a@1",
    2,
    50,
    10_000,
    "success",
  );
  const highFailure = measurement(
    "ordered",
    "agent-a@1",
    2,
    100,
    10_000,
    "failure",
  );
  const first = formatScoreOutcomeMatchedCompositionMarkdown(
    analyzeScoreOutcomeMatchedComposition([lowSuccess, highFailure]),
  );
  const reversed = formatScoreOutcomeMatchedCompositionMarkdown(
    analyzeScoreOutcomeMatchedComposition([
      measurement("ordered", "agent-a@1", 2, 100, 10_000, "success"),
      measurement("ordered", "agent-a@1", 2, 50, 10_000, "failure"),
    ]),
  );

  assert.match(
    first,
    /success \(2 items, 1\.0%\) \/ failure \(2 items, 2\.0%\)/,
  );
  assert.match(
    reversed,
    /success \(2 items, 2\.0%\) \/ failure \(2 items, 1\.0%\)/,
  );
  assert.notEqual(first, reversed);
});

test("appends a large set of generated pairs without argument spreading", () => {
  const records = Array.from({ length: 600 }, (_, index) =>
    measurement(
      "large",
      "agent-a@1",
      1,
      index + 1,
      100_000,
      index % 2 ? "failure" : "success",
    ),
  );
  const report = analyzeScoreOutcomeMatchedComposition(records);

  assert.equal(report.pairs.length, (600 * 599) / 2);
  assert.equal(
    report.groupSummaries["equal-count-different-percent"].total,
    600,
  );
});

test("does not compare across tasks or agent versions and handles empty input", () => {
  const report = analyzeScoreOutcomeMatchedComposition([
    measurement("one", "agent-a@1", 1, 100, 10_000, "success"),
    measurement("two", "agent-a@1", 1, 200, 10_000, "failure"),
    measurement("one", "agent-b@1", 1, 200, 10_000, "failure"),
  ]);
  assert.equal(report.pairs.length, 0);
  assert.ok(report.tasks.every((task) => task.missingComparisons.length === 3));
  assert.equal(analyzeScoreOutcomeMatchedComposition([]).tasks.length, 0);
});
