import assert from "node:assert/strict";
import test from "node:test";
import { buildClaudeRetainedSkillView } from "../packages/adapters/claude-code/src/retained-skill-view.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { toSessionScoreInput } from "../packages/server/src/session-score-input.ts";

const support = { supported: true };
const skill = (name, shown = `skill ${name}`) => ({
  kind: "skill",
  name,
  shown,
});
const tool = (server, name, shown = `tool ${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});

function snapshot(loads) {
  return {
    loads,
    inContext: {
      "skill:guide": { kind: "skill", name: "guide", tokens: 120 },
      "tool:docs/guide": { kind: "tool", name: "docs/guide", tokens: 80 },
      "skill:unused": { kind: "skill", name: "unused", tokens: 45 },
      "skill:still-loaded": {
        kind: "skill",
        name: "still-loaded",
        tokens: 60,
      },
      "tool:ops/hidden": { kind: "tool", name: "ops/hidden", tokens: 35 },
    },
    contextParts: {
      "skill:guide": { instructions: 120 },
      "skill:unused": { shown: 45 },
      "skill:still-loaded": { instructions: 60 },
    },
    contextPartsUnit: "characters",
  };
}

function assertRetainedAccounting(state, context, absentKeys = []) {
  const view = buildClaudeRetainedSkillView(state, support, absentKeys);
  const scoreInput = toSessionScoreInput(state, context);
  const score = calculateLoadScore(scoreInput);
  const absent = new Set(absentKeys);
  const loadedKeys = new Set(
    Object.values(state.loads)
      .flat()
      .map((item) =>
        item.kind === "tool"
          ? `tool:${item.server}/${item.name}`
          : `skill:${item.name}`,
      ),
  );

  // Remove the active contribution before comparing the remaining context.
  const active = scoreInput.items.filter((item) => item.loaded);
  const activeCount = active.filter(
    (item) =>
      item.inContext !== false &&
      !(item.kind === "tool" && item.definitionInContext === false),
  ).length;
  const activeTokens = active.reduce(
    (sum, item) =>
      sum +
      (item.inContext !== false &&
      !(item.kind === "tool" && item.definitionInContext === false)
        ? item.tokens
        : 0),
    0,
  );
  const retainedScoreCount = score.itemCount - activeCount;
  const retainedScoreTokens = score.tokensUsed - activeTokens;

  // A tool row can remain visible in Claude's view after its definition has
  // left context. Such a row is not part of the score's retained context.
  const scoreEligibleViewItems = view.items.filter(
    (item) => !absent.has(item.id),
  );
  assert.equal(
    scoreEligibleViewItems.every((item) => !loadedKeys.has(item.id)),
    true,
  );
  assert.equal(retainedScoreCount, scoreEligibleViewItems.length);
  assert.equal(
    retainedScoreTokens,
    scoreEligibleViewItems.reduce((sum, item) => sum + item.tokens, 0),
  );
  return { view, score, retainedScoreCount, retainedScoreTokens };
}

test("Claude retained rows and shared score account for the same post-unload context", () => {
  const absentKeys = ["tool:ops/hidden"];
  const afterUnload = snapshot({
    remaining: [skill("still-loaded"), skill("unused")],
  });
  const result = assertRetainedAccounting(
    afterUnload,
    { totalContext: 10_000, definitionAbsentKeys: absentKeys },
    absentKeys,
  );

  assert.deepEqual(
    result.view.items.map(({ id }) => id),
    ["skill:guide", "tool:docs/guide"],
  );
  assert.equal(result.retainedScoreCount, 2);
  assert.equal(result.retainedScoreTokens, 200);
  assert.equal(result.score.itemCount, 4);
  assert.equal(result.score.tokensUsed, 305);
});

test("fresh sessions have no retained contribution", () => {
  const result = assertRetainedAccounting(
    { loads: {}, inContext: {} },
    { totalContext: 10_000 },
  );
  assert.deepEqual(result.view.items, []);
  assert.equal(result.retainedScoreCount, 0);
  assert.equal(result.retainedScoreTokens, 0);
});

test("a changed measured window changes capacity, not evidence of removal", () => {
  const absentKeys = ["tool:ops/hidden"];
  const afterUnload = snapshot({
    remaining: [skill("still-loaded"), skill("unused")],
  });
  const first = assertRetainedAccounting(
    afterUnload,
    {
      freeContext: 4_000,
      residentTokens: {
        "skill:guide": 120,
        "tool:docs/guide": 80,
        "skill:unused": 45,
        "skill:still-loaded": 60,
        "tool:ops/hidden": 35,
      },
      definitionAbsentKeys: absentKeys,
    },
    absentKeys,
  );
  const remeasured = assertRetainedAccounting(
    afterUnload,
    {
      freeContext: 3_200,
      residentTokens: {
        "skill:guide": 120,
        "tool:docs/guide": 80,
        "skill:unused": 45,
        "skill:still-loaded": 60,
        "tool:ops/hidden": 35,
      },
      definitionAbsentKeys: absentKeys,
    },
    absentKeys,
  );

  assert.deepEqual(remeasured.view.items, first.view.items);
  assert.equal(remeasured.retainedScoreCount, first.retainedScoreCount);
  assert.equal(remeasured.retainedScoreTokens, first.retainedScoreTokens);
  assert.notEqual(
    remeasured.score.contextCapacity,
    first.score.contextCapacity,
  );
  assert.equal(remeasured.score.itemCount, first.score.itemCount);
  assert.equal(remeasured.score.tokensUsed, first.score.tokensUsed);
});
