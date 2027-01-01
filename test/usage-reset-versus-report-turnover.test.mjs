import assert from "node:assert/strict";
import test from "node:test";
import { reconcileUsageRemeasurement } from "../packages/core/src/usage-remeasurement-reconciliation.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";

// All report counts and observations here are synthetic. They do not measure
// or claim the accuracy of any tokenizer.
const skill = (event, text, textMode, part) => ({
  kind: "skill",
  name: "guide",
  event,
  text,
  ...(textMode === undefined ? {} : { textMode }),
  ...(part === undefined ? {} : { part }),
});

const reportSkill = (tokens) => ({
  kind: "skill",
  name: "guide",
  tokens,
  loaded: true,
  resident: false,
});

const reportTool = (serverId, tokens) => ({
  kind: "tool",
  serverId,
  name: "lookup",
  tokens,
  loaded: true,
  resident: false,
});

const sumTokens = (items) => items.reduce((sum, item) => sum + item.tokens, 0);

function assertReportTurnover(events, estimatedTokens) {
  // The old tool disappears while the skill's reported size rises by two.
  const previous = [reportSkill(estimatedTokens), reportTool("server-a", 2)];
  const current = [reportSkill(estimatedTokens + 2)];
  const dropped = reconcileUsageRemeasurement({
    events,
    previous,
    current,
  });
  assert.equal(dropped.status, "available");
  assert.equal(
    sumTokens(previous),
    sumTokens(current),
    "synthetic reported totals stay constant across the drop",
  );
  assert.deepEqual(dropped.noLongerReported, [
    { kind: "tool", serverId: "server-a", name: "lookup" },
  ]);
  assert.deepEqual(dropped.newlyReported, []);
  assert.deepEqual(dropped.sizeChanges[0], {
    identity: { kind: "skill", name: "guide" },
    previousTokens: estimatedTokens,
    currentTokens: estimatedTokens + 2,
    changeTokens: 2,
    estimatedTokens,
    previousDifferenceTokens: 0,
    currentDifferenceTokens: 2,
  });

  // A different server introduces the namesake tool while the skill falls by two.
  const previousIntroduction = [reportSkill(estimatedTokens + 2)];
  const currentIntroduction = [
    reportSkill(estimatedTokens),
    reportTool("server-b", 2),
  ];
  const introduced = reconcileUsageRemeasurement({
    events,
    previous: previousIntroduction,
    current: currentIntroduction,
  });
  assert.equal(introduced.status, "available");
  assert.equal(
    sumTokens(previousIntroduction),
    sumTokens(currentIntroduction),
    "synthetic reported totals stay constant across the introduction",
  );
  assert.deepEqual(introduced.newlyReported, [
    { kind: "tool", serverId: "server-b", name: "lookup" },
  ]);
  assert.deepEqual(introduced.noLongerReported, []);
  assert.deepEqual(introduced.sizeChanges[0], {
    identity: { kind: "skill", name: "guide" },
    previousTokens: estimatedTokens + 2,
    currentTokens: estimatedTokens,
    changeTokens: -2,
    estimatedTokens,
    previousDifferenceTokens: 2,
    currentDifferenceTokens: 0,
  });
}

test("cross-checks full skill replacements against report inventory turnover", () => {
  const history = [
    skill("loaded", "old instructions", "additional", "old/part.md"),
    skill("instructions-read", "replacement text", "current"),
    skill("instructions-read", "", "current"),
    skill("instructions-read", "xy", "additional", "short/part.md"),
  ];

  const prefixes = [
    { end: 2, currentCharacters: [..."replacement text"].length },
    { end: 3, currentCharacters: 0 },
    { end: 4, currentCharacters: [..."xy"].length },
  ];
  for (const { end, currentCharacters } of prefixes) {
    // Independently apply the documented characters-per-four rule once per item.
    const estimate = Math.ceil(currentCharacters / 4);
    assertReportTurnover(history.slice(0, end), estimate);
  }

  const [boundary] = usagePartResetBoundaries(history);
  assert.equal(boundary.beforeReplacementTokens, 4);
  assert.deepEqual(
    boundary.steps.map(({ totalTokens }) => totalTokens),
    [4, 4, 0, 1],
  );
  assert.deepEqual(
    boundary.steps.map(({ deltaTokens }) => deltaTokens),
    [4, 0, -4, 1],
  );
  assert.deepEqual(boundary.lastReset, {
    eventIndex: 2,
    empty: true,
    deltaTokens: -4,
    totalTokens: 0,
  });
  assert.deepEqual(boundary.subsequentParts, { "short/part.md": 1 });

  const missing = reconcileUsageRemeasurement({
    events: history,
    previous: null,
    current: [reportSkill(1)],
  });
  assert.equal(missing.status, "unknown");
  assert.equal(missing.totalSizeChange, null);
  assert.deepEqual(missing.sizeChanges, []);
});
