import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

test("scores large ordered groups without changing the initial measurement", () => {
  const resident = {
    kind: "skill",
    tokens: 250,
    loaded: false,
    inContext: true,
    resident: true,
  };
  const retainedSkill = {
    kind: "skill",
    tokens: 80,
    loaded: false,
    inContext: true,
  };
  const hiddenTool = tool(700, { definitionInContext: false });
  const denseGroup = Array.from({ length: 130_000 }, () => tool(1));
  const initialItems = Object.freeze([resident, retainedSkill]);
  Object.freeze(denseGroup);

  const result = calculateLoadScoreSequence({
    initial: Object.freeze({
      items: initialItems,
      freeContext: 1_000,
    }),
    groups: Object.freeze([[hiddenTool], denseGroup, []]),
  });

  assert.equal(result.steps.length, 3);
  assert.equal(result.steps[0].score.itemCount, 2);
  assert.equal(result.steps[0].score.tokensUsed, 330);
  assert.equal(result.steps[1].score.itemCount, 130_002);
  assert.equal(result.steps[1].score.tokensUsed, 130_330);
  assert.deepEqual(
    result.steps[1].score,
    calculateLoadScore({
      items: [resident, retainedSkill, hiddenTool, ...denseGroup],
      freeContext: 1_000,
    }),
  );
  assert.equal(result.steps[2].step, 3);
  assert.deepEqual(result.steps[2].score, result.steps[1].score);
  assert.deepEqual(initialItems, [resident, retainedSkill]);
  assert.equal(denseGroup.length, 130_000);
});

test("rejects missing group slots and missing item entries with indexed errors", () => {
  const groups = [];
  groups.length = 2;

  assert.throws(
    () =>
      calculateLoadScoreSequence({
        initial: { items: [] },
        groups,
      }),
    /groups\[0\].*missing/,
  );

  const groupWithHole = [tool(1)];
  groupWithHole.length = 2;
  assert.throws(
    () =>
      calculateLoadScoreSequence({
        initial: { items: [] },
        groups: [groupWithHole],
      }),
    /groups\[0\]\[1\].*missing/,
  );

  assert.throws(
    () =>
      calculateLoadScoreSequence({
        initial: { items: [] },
        groups: [[tool(1), undefined]],
      }),
    /groups\[0\]\[1\].*missing/,
  );
});

test("records each displayed level at the first step that crosses it", () => {
  const result = calculateLoadScoreSequence({
    initial: { items: [], totalContext: 100_000 },
    groups: [[tool(50_000)], [], [tool(1)]],
  });

  assert.equal(result.steps[0].score.level, "strong-warning");
  assert.deepEqual(result.firstReached, {
    warning: 1,
    slowDown: 1,
    strongWarning: 1,
  });
  assert.equal(result.steps[1].step, 2);
  assert.deepEqual(result.steps[1].score, result.steps[0].score);
});
