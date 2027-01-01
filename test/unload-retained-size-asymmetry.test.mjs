import assert from "node:assert/strict";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const TOTAL_CONTEXT = 10_000;

const SKILL_SUMMARY = "Search local notes.";
const SKILL_FULL_INSTRUCTIONS =
  "Search local notes with strict filters.\n".repeat(40);
const TOOL_DEFINITION = '{"name":"docs/search","input":{"q":"string"}}';

const skillSummaryTokens = estimateItemSize(SKILL_SUMMARY);
const skillFullTokens = estimateItemSize(SKILL_FULL_INSTRUCTIONS);
const toolTokens = estimateItemSize(TOOL_DEFINITION);

const skillItem = () => ({
  kind: "skill",
  name: "search",
  shown: SKILL_SUMMARY,
});

const toolItem = () => ({
  kind: "tool",
  server: "docs",
  name: "search",
  shown: TOOL_DEFINITION,
});

const skillRow = () => ({
  name: "search",
  kind: "skill",
  tokens: skillFullTokens,
});

const toolRow = () => ({
  name: "docs/search",
  kind: "tool",
  tokens: toolTokens,
});

function buildBothRetainedState() {
  const skill = skillItem();
  const tool = toolItem();
  return {
    loads: {
      "notes-belt": [skill],
      "docs-belt": [tool],
    },
    inContext: {
      [itemKey(skill)]: {
        kind: "skill",
        name: "search",
        tokens: skillFullTokens,
      },
      [itemKey(tool)]: {
        kind: "tool",
        name: "docs/search",
        tokens: toolTokens,
      },
    },
  };
}

function advanceState(state, plan) {
  return {
    loads: plan.loads,
    inContext: structuredClone(state.inContext),
  };
}

test("measured skill full instructions dwarf both its summary and the similarly named tool", () => {
  assert.ok(
    skillFullTokens > skillSummaryTokens * 10,
    `expected full instructions (${skillFullTokens}) to dwarf summary (${skillSummaryTokens})`,
  );
  assert.ok(
    skillFullTokens > toolTokens * 10,
    `expected full instructions (${skillFullTokens}) to dwarf tool definition (${toolTokens})`,
  );
  assert.equal(itemKey(skillItem()), "skill:search");
  assert.equal(itemKey(toolItem()), "tool:docs/search");
});

test("unloading skill owner first, then tool owner, then all preserves exact identities and measured totals", () => {
  const initial = buildBothRetainedState();
  const snapshot = structuredClone(initial);

  const expectedTotalTokens = skillFullTokens + toolTokens;
  const expectedScore = calculateLoadScore({
    totalContext: TOTAL_CONTEXT,
    items: [
      { kind: "skill", tokens: skillFullTokens, loaded: true, inContext: true },
      {
        kind: "tool",
        tokens: toolTokens,
        loaded: true,
        inContext: true,
        definitionInContext: true,
      },
    ],
  });

  const initialScore = scoreSession(initial, { totalContext: TOTAL_CONTEXT });
  assert.deepEqual(initialScore, expectedScore);
  assert.equal(initialScore.itemCount, 2);
  assert.equal(initialScore.tokensUsed, expectedTotalTokens);

  const first = planUnload(initial, "notes-belt");
  assert.deepEqual(first.removed, [skillItem()]);
  assert.deepEqual(first.sharedKept, []);
  assert.deepEqual(first.stillLoaded, ["docs/search"]);
  assert.deepEqual(first.staysInContext, [skillRow()]);
  assert.deepEqual(first.earlierInContext, []);
  assert.match(first.message, /Unloaded notes-belt\./);
  assert.match(first.message, /Still loaded: docs\/search\./);
  assert.match(
    first.message,
    new RegExp(
      `Stays in the conversation and keeps counting in the load score until a new session: search \\(${skillFullTokens} tokens\\)\\.`,
    ),
  );
  assert.match(first.message, /Start a new session to clear it\./);
  assert.doesNotMatch(first.message, /Earlier items still in the conversation/);
  assert.doesNotMatch(
    first.message,
    new RegExp(`docs/search \\(${skillFullTokens}`),
  );

  const afterFirst = advanceState(initial, first);
  const firstScoreInput = toSessionScoreInput(afterFirst, {
    totalContext: TOTAL_CONTEXT,
  });
  assert.deepEqual(firstScoreInput.items, [
    {
      kind: "tool",
      tokens: toolTokens,
      loaded: true,
      inContext: true,
      definitionInContext: true,
    },
    {
      kind: "skill",
      tokens: skillFullTokens,
      loaded: false,
      inContext: true,
    },
  ]);
  assert.deepEqual(
    scoreSession(afterFirst, { totalContext: TOTAL_CONTEXT }),
    expectedScore,
  );

  const second = planUnload(afterFirst, "docs-belt");
  assert.deepEqual(second.removed, [toolItem()]);
  assert.deepEqual(second.sharedKept, []);
  assert.deepEqual(second.stillLoaded, []);
  assert.deepEqual(second.staysInContext, [toolRow()]);
  assert.deepEqual(second.earlierInContext, [skillRow()]);
  assert.match(second.message, /Unloaded docs-belt\./);
  assert.doesNotMatch(second.message, /Still loaded:/);
  assert.match(
    second.message,
    new RegExp(
      `Stays in the conversation and keeps counting in the load score until a new session: docs/search \\(${toolTokens} tokens\\)\\.`,
    ),
  );
  assert.match(
    second.message,
    new RegExp(
      `Earlier items still in the conversation: search \\(${skillFullTokens} tokens\\)\\.`,
    ),
  );
  assert.match(second.message, /Start a new session to clear it\./);

  const afterSecond = advanceState(afterFirst, second);
  assert.deepEqual(
    scoreSession(afterSecond, { totalContext: TOTAL_CONTEXT }),
    expectedScore,
  );

  const third = planUnload(afterSecond);
  assert.deepEqual(third.loads, {});
  assert.deepEqual(third.removed, []);
  assert.deepEqual(third.sharedKept, []);
  assert.deepEqual(third.stillLoaded, []);
  assert.deepEqual(third.staysInContext, []);
  assert.deepEqual(third.earlierInContext, [skillRow(), toolRow()]);
  assert.match(third.message, /^Nothing was loaded\./);
  assert.match(
    third.message,
    new RegExp(
      `Earlier items still in the conversation: search \\(${skillFullTokens} tokens\\), docs/search \\(${toolTokens} tokens\\)\\.`,
    ),
  );
  assert.match(
    third.message,
    /They keep counting in the load score until a new session\. Start a new session to clear it\./,
  );

  const afterThird = advanceState(afterSecond, third);
  assert.deepEqual(
    scoreSession(afterThird, { totalContext: TOTAL_CONTEXT }),
    expectedScore,
  );
  assert.deepEqual(initial, snapshot);
});

test("unloading tool owner first, then skill owner, then all keeps asymmetric counts attached to the right item", () => {
  const initial = buildBothRetainedState();
  const expectedTotalTokens = skillFullTokens + toolTokens;

  const first = planUnload(initial, "docs-belt");
  assert.deepEqual(first.removed, [toolItem()]);
  assert.deepEqual(first.stillLoaded, ["search"]);
  assert.deepEqual(first.staysInContext, [toolRow()]);
  assert.deepEqual(first.earlierInContext, []);
  assert.match(
    first.message,
    new RegExp(
      `Stays in the conversation and keeps counting in the load score until a new session: docs/search \\(${toolTokens} tokens\\)\\.`,
    ),
  );
  assert.match(first.message, /Still loaded: search\./);
  assert.match(first.message, /Start a new session to clear it\./);

  const afterFirst = advanceState(initial, first);
  const scoreAfterFirst = scoreSession(afterFirst, {
    totalContext: TOTAL_CONTEXT,
  });
  assert.equal(scoreAfterFirst.itemCount, 2);
  assert.equal(scoreAfterFirst.tokensUsed, expectedTotalTokens);

  const second = planUnload(afterFirst, "notes-belt");
  assert.deepEqual(second.removed, [skillItem()]);
  assert.deepEqual(second.stillLoaded, []);
  assert.deepEqual(second.staysInContext, [skillRow()]);
  assert.deepEqual(second.earlierInContext, [toolRow()]);
  assert.match(
    second.message,
    new RegExp(
      `Stays in the conversation and keeps counting in the load score until a new session: search \\(${skillFullTokens} tokens\\)\\.`,
    ),
  );
  assert.match(
    second.message,
    new RegExp(
      `Earlier items still in the conversation: docs/search \\(${toolTokens} tokens\\)\\.`,
    ),
  );
  assert.match(second.message, /Start a new session to clear it\./);

  const afterSecond = advanceState(afterFirst, second);
  const scoreAfterSecond = scoreSession(afterSecond, {
    totalContext: TOTAL_CONTEXT,
  });
  assert.equal(scoreAfterSecond.itemCount, 2);
  assert.equal(scoreAfterSecond.tokensUsed, expectedTotalTokens);

  const third = planUnload(afterSecond);
  assert.deepEqual(third.removed, []);
  assert.deepEqual(third.staysInContext, []);
  assert.deepEqual(third.earlierInContext, [skillRow(), toolRow()]);
  assert.match(third.message, /^Nothing was loaded\./);
  assert.match(third.message, /Start a new session to clear it\./);
});

test("unload all directly reports both items as newly retained with measured tokens", () => {
  const initial = buildBothRetainedState();
  const plan = planUnload(initial);

  assert.deepEqual(plan.loads, {});
  assert.deepEqual(plan.removed, [skillItem(), toolItem()]);
  assert.deepEqual(plan.stillLoaded, []);
  assert.deepEqual(plan.sharedKept, []);
  assert.deepEqual(plan.staysInContext, [skillRow(), toolRow()]);
  assert.deepEqual(plan.earlierInContext, []);
  assert.match(plan.message, /^Unloaded all loads \(docs\/search, search\)\./);
  assert.match(
    plan.message,
    new RegExp(
      `Stays in the conversation and keeps counting in the load score until a new session: search \\(${skillFullTokens} tokens\\), docs/search \\(${toolTokens} tokens\\)\\.`,
    ),
  );
  assert.match(plan.message, /Start a new session to clear it\./);
  assert.doesNotMatch(plan.message, /Earlier items still in the conversation/);
});

test("only the used skill retained keeps its full instruction tokens across owner removals and unload all", () => {
  const skill = skillItem();
  const tool = toolItem();
  const state = {
    loads: {
      "notes-belt": [skill],
      "docs-belt": [tool],
    },
    inContext: {
      [itemKey(skill)]: {
        kind: "skill",
        name: "search",
        tokens: skillFullTokens,
      },
    },
  };

  const beforeScore = scoreSession(state, { totalContext: TOTAL_CONTEXT });
  assert.equal(beforeScore.itemCount, 2);
  assert.equal(beforeScore.tokensUsed, skillFullTokens + toolTokens);

  const removeTool = planUnload(state, "docs-belt");
  assert.deepEqual(removeTool.removed, [tool]);
  assert.deepEqual(removeTool.staysInContext, []);
  assert.deepEqual(removeTool.earlierInContext, []);
  assert.deepEqual(removeTool.stillLoaded, ["search"]);
  assert.doesNotMatch(removeTool.message, /new session/i);

  const afterTool = advanceState(state, removeTool);
  const afterToolScore = scoreSession(afterTool, {
    totalContext: TOTAL_CONTEXT,
  });
  assert.equal(afterToolScore.itemCount, 1);
  assert.equal(afterToolScore.tokensUsed, skillFullTokens);

  const removeSkill = planUnload(afterTool, "notes-belt");
  assert.deepEqual(removeSkill.removed, [skill]);
  assert.deepEqual(removeSkill.staysInContext, [skillRow()]);
  assert.deepEqual(removeSkill.earlierInContext, []);
  assert.match(
    removeSkill.message,
    new RegExp(`search \\(${skillFullTokens} tokens\\)`),
  );
  assert.match(removeSkill.message, /Start a new session to clear it\./);
  assert.doesNotMatch(removeSkill.message, /docs\/search/);

  const afterSkill = advanceState(afterTool, removeSkill);
  const afterSkillScore = scoreSession(afterSkill, {
    totalContext: TOTAL_CONTEXT,
  });
  assert.equal(afterSkillScore.itemCount, 1);
  assert.equal(afterSkillScore.tokensUsed, skillFullTokens);

  const unloadAll = planUnload(afterSkill);
  assert.deepEqual(unloadAll.removed, []);
  assert.deepEqual(unloadAll.staysInContext, []);
  assert.deepEqual(unloadAll.earlierInContext, [skillRow()]);
  assert.match(unloadAll.message, /^Nothing was loaded\./);
  assert.match(
    unloadAll.message,
    new RegExp(
      `Earlier items still in the conversation: search \\(${skillFullTokens} tokens\\)\\.`,
    ),
  );
  assert.match(unloadAll.message, /Start a new session to clear it\./);
});

test("only the visible tool retained keeps its definition tokens across owner removals and unload all", () => {
  const skill = skillItem();
  const tool = toolItem();
  const state = {
    loads: {
      "notes-belt": [skill],
      "docs-belt": [tool],
    },
    inContext: {
      [itemKey(tool)]: {
        kind: "tool",
        name: "docs/search",
        tokens: toolTokens,
      },
    },
  };

  const beforeScore = scoreSession(state, { totalContext: TOTAL_CONTEXT });
  assert.equal(beforeScore.itemCount, 2);
  assert.equal(beforeScore.tokensUsed, skillSummaryTokens + toolTokens);

  const removeSkill = planUnload(state, "notes-belt");
  assert.deepEqual(removeSkill.removed, [skill]);
  assert.deepEqual(removeSkill.staysInContext, []);
  assert.deepEqual(removeSkill.earlierInContext, []);
  assert.deepEqual(removeSkill.stillLoaded, ["docs/search"]);
  assert.doesNotMatch(removeSkill.message, /new session/i);

  const afterSkill = advanceState(state, removeSkill);
  const afterSkillScore = scoreSession(afterSkill, {
    totalContext: TOTAL_CONTEXT,
  });
  assert.equal(afterSkillScore.itemCount, 1);
  assert.equal(afterSkillScore.tokensUsed, toolTokens);

  const removeTool = planUnload(afterSkill, "docs-belt");
  assert.deepEqual(removeTool.removed, [tool]);
  assert.deepEqual(removeTool.staysInContext, [toolRow()]);
  assert.deepEqual(removeTool.earlierInContext, []);
  assert.match(
    removeTool.message,
    new RegExp(`docs/search \\(${toolTokens} tokens\\)`),
  );
  assert.match(removeTool.message, /Start a new session to clear it\./);

  const afterTool = advanceState(afterSkill, removeTool);
  const afterToolScore = scoreSession(afterTool, {
    totalContext: TOTAL_CONTEXT,
  });
  assert.equal(afterToolScore.itemCount, 1);
  assert.equal(afterToolScore.tokensUsed, toolTokens);

  const unloadAll = planUnload(afterTool);
  assert.deepEqual(unloadAll.removed, []);
  assert.deepEqual(unloadAll.staysInContext, []);
  assert.deepEqual(unloadAll.earlierInContext, [toolRow()]);
  assert.match(unloadAll.message, /^Nothing was loaded\./);
  assert.match(
    unloadAll.message,
    new RegExp(
      `Earlier items still in the conversation: docs/search \\(${toolTokens} tokens\\)\\.`,
    ),
  );
  assert.match(unloadAll.message, /Start a new session to clear it\./);
});

test("ambiguous plain name throws without side effects while exact keys disambiguate retained rows", () => {
  const state = buildBothRetainedState();
  const snapshot = structuredClone(state);

  assert.throws(
    () => planUnload(state, "search"),
    (error) => {
      assert.match(error.message, /skill:search/);
      assert.match(error.message, /tool:docs\/search/);
      return true;
    },
  );
  assert.deepEqual(state, snapshot);

  const skillOnly = planUnload(state, "skill:search");
  assert.deepEqual(skillOnly.removed, [skillItem()]);
  assert.deepEqual(skillOnly.staysInContext, [skillRow()]);
  assert.deepEqual(skillOnly.stillLoaded, ["docs/search"]);

  const toolOnly = planUnload(state, "tool:docs/search");
  assert.deepEqual(toolOnly.removed, [toolItem()]);
  assert.deepEqual(toolOnly.staysInContext, [toolRow()]);
  assert.deepEqual(toolOnly.stillLoaded, ["search"]);

  assert.deepEqual(state, snapshot);
});

test("freeContext scoring restores measured resident tokens without replacing skill instructions with summary", () => {
  const state = buildBothRetainedState();
  const residentTokens = {
    [itemKey(skillItem())]: skillFullTokens,
    [itemKey(toolItem())]: toolTokens,
  };
  const freeContext = TOTAL_CONTEXT - (skillFullTokens + toolTokens);

  const scoreBefore = scoreSession(state, { freeContext, residentTokens });
  const afterOwners = advanceState(
    advanceState(state, planUnload(state, "notes-belt")),
    planUnload(
      advanceState(state, planUnload(state, "notes-belt")),
      "docs-belt",
    ),
  );
  const scoreAfter = scoreSession(afterOwners, { freeContext, residentTokens });

  assert.deepEqual(scoreBefore, scoreAfter);
  assert.equal(scoreAfter.contextCapacity, TOTAL_CONTEXT);
  assert.equal(scoreAfter.tokensUsed, skillFullTokens + toolTokens);
  assert.equal(scoreAfter.itemCount, 2);
});

test("fresh empty session has neither leftover and scores at zero", () => {
  const empty = { loads: {}, inContext: {} };
  const plan = planUnload(empty);

  assert.deepEqual(plan.loads, {});
  assert.deepEqual(plan.removed, []);
  assert.deepEqual(plan.stillLoaded, []);
  assert.deepEqual(plan.sharedKept, []);
  assert.deepEqual(plan.staysInContext, []);
  assert.deepEqual(plan.earlierInContext, []);
  assert.equal(plan.message, "Nothing was loaded.");
  assert.doesNotMatch(plan.message, /new session/i);
  assert.doesNotMatch(plan.message, /search/);

  const score = scoreSession(empty, { totalContext: TOTAL_CONTEXT });
  assert.equal(score.itemCount, 0);
  assert.equal(score.tokensUsed, 0);
  assert.equal(score.percentUsed, 0);
  assert.equal(score.rawScore, 0);
  assert.equal(score.display, "0");
  assert.equal(score.level, "good");
});
