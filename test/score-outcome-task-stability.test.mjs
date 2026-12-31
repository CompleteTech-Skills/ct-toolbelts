import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeScoreOutcomeTaskStability,
  formatScoreOutcomeTaskStabilityMarkdown,
} from "../experiments/score-outcome-task-stability.ts";

const options = { alternativeMultipliers: [10] };
const load = (residentCount, residentTokens) => ({
  items: [],
  totalContext: 100_000,
  residentCount,
  residentTokens,
});

// Synthetic scores at multipliers 5 and 10 respectively.
// The ordering flips for both displayed scores and warning levels.
const many = load(100, 1_000); // 52.5 and 55
const few = load(10, 14_000); // 40 and 75
const pair = (taskId, agentVersion, success = many, failure = few) => [
  { taskId, agentVersion, load: success, outcome: "success" },
  { taskId, agentVersion, load: failure, outcome: "failure" },
];

test("withholds every trial of an influential task across both agents", () => {
  const records = ["a", "b"].flatMap((agent) => [
    ...pair("influential", agent),
    ...pair("influential", agent),
    ...pair("control", agent, few, many),
  ]);
  const config = { alternativeMultipliers: [10, 2] };
  const report = analyzeScoreOutcomeTaskStability(records, config);
  const [full, second] = report.baseline.comparisons;
  assert.equal(report.baselineMultiplier, 5);
  assert.equal(full.alternativeMultiplier, 10);
  assert.equal(full.contributingAgents, 2);
  assert.equal(full.contributingTasks, 2);
  assert.equal(full.comparablePairs, 10); // Two agents, each with 2×2 + 1 pairs.
  assert.deepEqual(full.score, {
    baselineNet: -6,
    alternativeNet: 6,
    direction: "alternative",
    effect: "reference",
  });
  assert.equal(second.alternativeMultiplier, 2);
  assert.equal(second.score.direction, "tied");

  assert.deepEqual(
    report.leaveOneTaskOut.map((s) => s.excludedTaskId),
    ["control", "influential"],
  );
  const [withoutControl, withoutInfluential] = report.leaveOneTaskOut;
  assert.equal(withoutControl.comparisons[0].score.effect, "unchanged");
  assert.equal(withoutInfluential.totalRecords, 4);
  const [remaining, other] = withoutInfluential.comparisons;
  assert.equal(remaining.contributingAgents, 2);
  assert.equal(remaining.contributingTasks, 1);
  assert.equal(remaining.comparablePairs, 2);
  assert.deepEqual(remaining.score, {
    baselineNet: 2,
    alternativeNet: -2,
    direction: "baseline",
    effect: "reversed",
  });
  assert.deepEqual(remaining.level, remaining.score);
  assert.equal(other.score.effect, "unchanged");
  assert.deepEqual(
    analyzeScoreOutcomeTaskStability([...records].reverse(), config),
    report,
  );
});

test("balanced evidence stays tied and transitions to and from ties are distinct", () => {
  const balanced = [...pair("even", "a"), ...pair("even", "b", few, many)];
  const positive = [...pair("plus", "a"), ...pair("plus", "b")];
  const negative = [
    ...pair("minus", "a", few, many),
    ...pair("minus", "b", few, many),
  ];
  const report = analyzeScoreOutcomeTaskStability(
    [...balanced, ...positive, ...negative],
    options,
  );
  assert.equal(report.baseline.comparisons[0].score.direction, "tied");
  assert.deepEqual(
    report.leaveOneTaskOut.map((s) => s.comparisons[0].score.effect),
    ["unchanged", "untied", "untied"],
  );
  const partial = analyzeScoreOutcomeTaskStability(
    [...balanced, ...positive],
    options,
  );
  assert.equal(
    partial.leaveOneTaskOut[1].comparisons[0].score.effect,
    "became-tied",
  );
});

test("unknown and unpaired trials are omitted by identity but never add contributors", () => {
  const records = [
    ...pair("known", "a"),
    ...pair("known", "b"),
    ...pair("unknown", "a", { items: [] }, { items: [] }),
    pair("single", "b")[0],
  ];
  const report = analyzeScoreOutcomeTaskStability(records, options);
  const [full] = report.baseline.comparisons;
  assert.equal(full.contributingTasks, 1);
  assert.equal(full.comparablePairs, 2);
  assert.equal(full.coverage.unknownContextCount, 2);
  const [empty, single, unknown] = report.leaveOneTaskOut;
  assert.equal(empty.comparisons[0].contributingAgents, 0);
  assert.equal(empty.comparisons[0].contributingTasks, 0);
  assert.equal(empty.comparisons[0].score.effect, "insufficient");
  assert.equal(single.totalRecords, 6);
  assert.equal(unknown.comparisons[0].coverage.unknownContextCount, 0);
  assert.equal(unknown.comparisons[0].score.effect, "unchanged");
});

test("many pairs from one remaining agent cannot establish a reversal", () => {
  const records = [
    ...pair("first", "a"),
    ...pair("first", "a"),
    ...pair("other", "b", few, many),
  ];
  const report = analyzeScoreOutcomeTaskStability(records, options);
  const [remaining] = report.leaveOneTaskOut[1].comparisons;
  assert.equal(remaining.comparablePairs, 4);
  assert.equal(remaining.contributingAgents, 1);
  assert.equal(remaining.coverage.sufficient, false);
  assert.equal(remaining.score.direction, "insufficient");
  assert.equal(remaining.level.effect, "insufficient");
  assert.equal(
    report.leaveOneTaskOut[0].comparisons[0].score.effect,
    "insufficient",
  );
});

test("rechecks distinct scores for each alternative after an omission", () => {
  // The crossover loads tie at 16.3 for 7.5 but stay distinct for 10.
  const records = ["a", "b"].flatMap((agent) => [
    ...pair("crossover", agent, load(25, 1000), load(10, 3000)),
    ...pair("extra", agent),
  ]);
  const report = analyzeScoreOutcomeTaskStability(records, {
    alternativeMultipliers: [7.5, 10],
  });
  assert.ok(report.baseline.comparisons.every((c) => c.coverage.sufficient));
  const [collapsed, distinct] = report.leaveOneTaskOut[1].comparisons;
  assert.deepEqual(collapsed.coverage.agentsWithTooFewAlternativeScores, [
    "a",
    "b",
  ]);
  assert.equal(collapsed.score.effect, "insufficient");
  assert.equal(distinct.score.effect, "unchanged");
  assert.match(
    formatScoreOutcomeTaskStabilityMarkdown(report),
    /`"extra"` .*insufficient/,
  );
});

test("requires a sufficient reference even if omitting a task restores coverage", () => {
  const records = ["a", "b"].flatMap((agent) =>
    pair("cross", agent, many, few),
  );
  const report = analyzeScoreOutcomeTaskStability(
    [...records, ...pair("gap", "c", many, { items: [] })],
    options,
  );
  assert.equal(report.baseline.comparisons[0].contributingAgents, 2);
  const [after] = report.leaveOneTaskOut[1].comparisons;
  assert.equal(after.coverage.sufficient, true);
  assert.equal(after.score.effect, "insufficient");

  const strict = analyzeScoreOutcomeTaskStability(records, {
    ...options,
    minDistinctScores: 3,
  });
  assert.equal(strict.baseline.comparisons[0].score.direction, "insufficient");
  assert.equal(strict.leaveOneTaskOut[0].totalRecords, 0);
  assert.equal(
    strict.leaveOneTaskOut[0].comparisons[0].score.effect,
    "insufficient",
  );
});

test("reports score and level changes separately in Markdown", () => {
  // Both loads stay in Good, while their scores cross.
  const records = ["a", "b"].flatMap((agent) => [
    ...pair("switch", agent, load(25, 1000), load(10, 3000)),
    ...pair("same|level\r\nrow", agent, load(1, 1000), load(1, 2000)),
  ]);
  const report = analyzeScoreOutcomeTaskStability(records, options);
  const [withoutSwitch] = report.leaveOneTaskOut[1].comparisons;
  assert.equal(withoutSwitch.score.effect, "became-tied");
  assert.equal(withoutSwitch.level.effect, "unchanged");
  const markdown = formatScoreOutcomeTaskStabilityMarkdown(report);
  assert.match(markdown, /5 vs 10/);
  assert.match(markdown, /Agents \| Tasks \| Pairs/);
  assert.match(markdown, /`"switch"` .*2 \| 1 \| 2 .*became-tied.*unchanged/);
  assert.ok(markdown.includes('`"same\\u007clevel\\r\\nrow"`'));
});

test("distinguishes omissions with opposite results for space and line-feed IDs", () => {
  const records = ["a", "b"].flatMap((agent) => [
    ...pair("build site", agent),
    ...pair("build\nsite", agent, few, many),
  ]);
  const markdown = formatScoreOutcomeTaskStabilityMarkdown(
    analyzeScoreOutcomeTaskStability(records, options),
  );
  assert.match(
    markdown,
    /^\| `"build\\nsite"` \| .* -2 vs 2 \(alternative, untied\)/m,
  );
  assert.match(
    markdown,
    /^\| `"build site"` \| .* 2 vs -2 \(baseline, untied\)/m,
  );
});

test("only the full sample uses None and each task ID round-trips in one Markdown cell", () => {
  const ids = ["None", "build\\nsite", "build  site", 'a"b\\|`c`\r\n\t\u2028d'];
  const records = ids.flatMap((id) => pair(id, "a"));
  const markdown = formatScoreOutcomeTaskStabilityMarkdown(
    analyzeScoreOutcomeTaskStability(records, options),
  );
  const rows = markdown
    .split("\n")
    .filter((line) => line.startsWith("| "))
    .slice(2);
  assert.match(rows[0], /^\| None \|/);
  const labels = rows.slice(1).map((row) => {
    const match = /^\| `([^`|\r\n\u2028\u2029]+)` \|/.exec(row);
    assert.ok(match, row);
    assert.doesNotMatch(match[1], /  /);
    return JSON.parse(match[1]);
  });
  assert.deepEqual(labels, ids.sort());
});

test("handles empty input and delegates validation without mutating records", () => {
  const empty = analyzeScoreOutcomeTaskStability([], options);
  assert.deepEqual(empty.leaveOneTaskOut, []);
  assert.equal(empty.baseline.comparisons[0].score.direction, "insufficient");
  const records = pair("test", "a");
  const snapshot = structuredClone(records);
  assert.throws(
    () =>
      analyzeScoreOutcomeTaskStability(records, { alternativeMultipliers: [] }),
    RangeError,
  );
  assert.throws(
    () => analyzeScoreOutcomeTaskStability(pair("", "a"), options),
    RangeError,
  );
  analyzeScoreOutcomeTaskStability(records, options);
  assert.deepEqual(records, snapshot);
});
