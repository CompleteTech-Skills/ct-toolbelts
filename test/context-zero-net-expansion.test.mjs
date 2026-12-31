import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const skill = (id, tokens) => ({ id, kind: "skill", tokens });

const startMeasurement = {
  phase: "start",
  report: { totalWindow: 10_000, freeSpace: null },
  userSetting: null,
};

const midMeasurement = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: 10_000, freeSpace },
  userSetting: null,
});

function loadedContext() {
  let state = startContext({
    report: startMeasurement.report,
    userSetting: null,
  });
  state = changeContext(
    state,
    {
      type: "load",
      items: [
        skill("guide", 400),
        skill("removed-a", 400),
        skill("removed-b", 600),
        skill("retained", 300),
      ],
    },
    startMeasurement,
  );
  // The mid-session observation establishes a measured resident snapshot.
  state = changeContext(
    state,
    { type: "expand", items: [skill("guide", 400)] },
    midMeasurement(8_300),
  );
  return state;
}

test("zero-net expansion after removing several items preserves percent and changes the score count", () => {
  const measured = loadedContext();
  const before = calculateLoadScore(toLoadScoreInput(measured));
  assert.equal(before.contextCapacity, 10_000);
  assert.equal(before.itemCount, 4);
  assert.equal(before.tokensUsed, 1_700);

  const removed = changeContext(
    measured,
    {
      type: "unload",
      ids: ["removed-a", "removed-b"],
      removedIds: ["removed-a", "removed-b"],
    },
    midMeasurement(9_300),
    [skill("guide", 400), skill("retained", 300)],
  );
  const expanded = changeContext(
    removed,
    { type: "expand", items: [skill("guide", 1_400)] },
    midMeasurement(8_300),
    [skill("guide", 1_400), skill("retained", 300)],
  );
  const scoreInput = toLoadScoreInput(expanded);
  const after = calculateLoadScore(scoreInput);

  assert.deepEqual(scoreInput, {
    items: [
      {
        kind: "skill",
        tokens: 1_400,
        loaded: true,
        resident: true,
        residentTokens: 1_400,
      },
      {
        kind: "skill",
        tokens: 300,
        loaded: true,
        resident: true,
        residentTokens: 300,
      },
    ],
    freeContext: 8_300,
  });
  assert.equal(after.contextCapacity, before.contextCapacity);
  assert.equal(after.tokensUsed, before.tokensUsed);
  assert.equal(after.percentUsed, before.percentUsed);
  assert.equal(after.itemCount, 2);
  assert.notEqual(after.display, before.display);
  assert.deepEqual(expanded.available, {
    tokens: 10_000,
    basis: "free-space",
    estimate: false,
  });
});

test("freed text stays resident until a later observation, then capacity follows that observation", () => {
  const measured = loadedContext();
  const unloaded = changeContext(
    measured,
    { type: "unload", ids: ["removed-a", "removed-b"] },
    midMeasurement(8_300),
  );
  assert.equal(calculateLoadScore(toLoadScoreInput(unloaded)).itemCount, 4);

  // Chat and the skill expansion use the 1,000 tokens released by the later removal.
  const expandedBeforeRemoval = changeContext(
    unloaded,
    { type: "expand", items: [skill("guide", 1_400)] },
    midMeasurement(7_300),
    [
      skill("guide", 1_400),
      skill("removed-a", 400),
      skill("removed-b", 600),
      skill("retained", 300),
    ],
  );
  const beforeRemovalScore = calculateLoadScore(
    toLoadScoreInput(expandedBeforeRemoval),
  );
  assert.equal(expandedBeforeRemoval.available.tokens, 10_000);
  assert.equal(beforeRemovalScore.itemCount, 4);
  assert.equal(beforeRemovalScore.tokensUsed, 2_700);

  const afterRemoval = changeContext(
    expandedBeforeRemoval,
    {
      type: "unload",
      ids: ["removed-a", "removed-b"],
      removedIds: ["removed-a", "removed-b"],
    },
    midMeasurement(8_300),
    [skill("guide", 1_400), skill("retained", 300)],
  );
  const afterRemovalScore = calculateLoadScore(toLoadScoreInput(afterRemoval));
  assert.equal(afterRemoval.available.tokens, 10_000);
  assert.equal(afterRemovalScore.contextCapacity, 10_000);
  assert.equal(afterRemovalScore.itemCount, 2);
  assert.equal(afterRemovalScore.tokensUsed, 1_700);
});

test("user estimates keep their attribution and ordinary chat alone does not rescore", () => {
  const initial = loadedContext();
  const estimated = changeContext(
    initial,
    {
      type: "unload",
      ids: ["removed-a", "removed-b"],
      removedIds: ["removed-a", "removed-b"],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: 10_000,
    },
  );
  const expandedEstimate = changeContext(
    estimated,
    { type: "expand", items: [skill("guide", 1_400)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: 10_000,
    },
  );
  assert.deepEqual(expandedEstimate.available, {
    tokens: 10_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(expandedEstimate.measurement, undefined);
  assert.equal(
    calculateLoadScore(toLoadScoreInput(expandedEstimate)).display,
    "43.5",
  );

  const freeSpaceState = changeContext(
    expandedEstimate,
    { type: "load", items: [] },
    midMeasurement(8_000),
    [skill("guide", 1_400), skill("retained", 300)],
  );
  assert.deepEqual(freeSpaceState.available, {
    tokens: 9_700,
    basis: "free-space",
    estimate: false,
  });
  const scoreAtObservation = calculateLoadScore(
    toLoadScoreInput(freeSpaceState),
  );

  // No context observation means chat by itself cannot alter the projected score.
  const scoreWithoutObservation = calculateLoadScore(
    toLoadScoreInput(freeSpaceState),
  );
  assert.deepEqual(scoreWithoutObservation, scoreAtObservation);
});
