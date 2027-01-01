import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const measurement = (freeSpace, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting,
});

const independentlyMeasuredCapacity = (freeSpace, occupants) =>
  freeSpace + occupants.reduce((total, item) => total + item.tokens, 0);

const scoreInput = (state) => toLoadScoreInput(state);

test("batched and stepped occupant changes preserve measured capacity until a fresh reading", () => {
  const skill = { id: "skill", kind: "skill", tokens: 400 };
  const departingTool = { id: "departing-tool", kind: "tool", tokens: 500 };
  const hiddenTool = {
    id: "hidden-tool",
    kind: "tool",
    tokens: 700,
    definitionInContext: false,
  };
  const initial = {
    available: { tokens: 40_900, basis: "free-space", estimate: false },
    items: [skill, departingTool, hiddenTool],
  };
  const occupantsAtMeasurement = [skill, departingTool];
  const initialFree = 40_000;
  const expectedCapacity = independentlyMeasuredCapacity(
    initialFree,
    occupantsAtMeasurement,
  );
  assert.equal(expectedCapacity, 40_900);

  const expandedSkill = { ...skill, tokens: 1_000 };
  const revealedTool = { ...hiddenTool, definitionInContext: true };

  // Group the compatible expansion and definition reveal into one change call.
  let batched = changeContext(
    initial,
    { type: "expand", items: [expandedSkill, revealedTool] },
    measurement(initialFree),
    occupantsAtMeasurement,
  );
  let stepped = changeContext(
    initial,
    { type: "expand", items: [expandedSkill] },
    measurement(initialFree),
    occupantsAtMeasurement,
  );
  assert.equal(
    calculateLoadScore(scoreInput(stepped)).contextCapacity,
    expectedCapacity,
  );
  stepped = changeContext(
    stepped,
    { type: "expand", items: [revealedTool] },
    measurement(initialFree),
    occupantsAtMeasurement,
  );
  assert.deepEqual(scoreInput(batched), scoreInput(stepped));
  assert.equal(
    calculateLoadScore(scoreInput(batched)).contextCapacity,
    expectedCapacity,
  );

  batched = changeContext(
    batched,
    { type: "unload", ids: [departingTool.id] },
    measurement(initialFree),
    occupantsAtMeasurement,
  );
  stepped = changeContext(
    stepped,
    { type: "unload", ids: [departingTool.id] },
    measurement(initialFree),
    occupantsAtMeasurement,
  );
  assert.deepEqual(scoreInput(batched), scoreInput(stepped));
  assert.equal(
    calculateLoadScore(scoreInput(stepped)).contextCapacity,
    expectedCapacity,
  );

  // The retained text still occupies context while no new free-space reading
  // has arrived.
  const beforeFreshScore = calculateLoadScore(scoreInput(batched));
  assert.equal(beforeFreshScore.contextCapacity, expectedCapacity);

  // At the next reading all three occupants are resident, and free space is
  // lower by exactly the additions since the original measurement.
  const currentOccupants = [expandedSkill, departingTool, revealedTool];
  const freshFree =
    expectedCapacity -
    currentOccupants.reduce((total, item) => total + item.tokens, 0);
  const fresh = changeContext(
    batched,
    { type: "load", items: [] },
    measurement(freshFree),
    currentOccupants,
  );
  const afterFreshInput = scoreInput(fresh);
  const afterFreshScore = calculateLoadScore(afterFreshInput);
  assert.equal(
    independentlyMeasuredCapacity(freshFree, currentOccupants),
    expectedCapacity,
  );
  assert.equal(afterFreshScore.contextCapacity, expectedCapacity);
  assert.equal(afterFreshScore.tokensUsed, beforeFreshScore.tokensUsed);
  assert.equal(afterFreshScore.display, beforeFreshScore.display);

  const withoutRetainedText = changeContext(
    fresh,
    {
      type: "unload",
      ids: [departingTool.id],
      removedIds: [departingTool.id],
    },
    measurement(freshFree),
    currentOccupants,
  );
  assert.equal(
    calculateLoadScore(scoreInput(withoutRetainedText)).tokensUsed,
    afterFreshScore.tokensUsed - departingTool.tokens,
  );

  const estimated = changeContext(
    withoutRetainedText,
    { type: "load", items: [] },
    measurement(null, 80_000),
  );
  assert.deepEqual(estimated.available, {
    tokens: 80_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(scoreInput(estimated).totalContext, 80_000);
  assert.equal(scoreInput(estimated).freeContext, undefined);
});
