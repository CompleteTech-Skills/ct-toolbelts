import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const startWindow = (totalWindow, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const atStart = (totalWindow, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midSession = (
  freeSpace,
  { totalWindow = 100_000, userSetting = null } = {},
) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens) => ({ id, kind: "tool", tokens });

function assertScoreMatches(actual, expected) {
  assert.equal(actual.itemCount, expected.itemCount);
  assert.equal(actual.tokensUsed, expected.tokensUsed);
  assert.equal(actual.contextCapacity, expected.contextCapacity);
  assert.equal(actual.percentUsed, expected.percentUsed);
  assert.equal(actual.rawScore, expected.rawScore);
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
}

test("equivalent before- and after-expansion measurements agree on capacity and score", () => {
  const initial = startContext(startWindow(100_000));
  const loaded = changeContext(
    initial,
    { type: "load", items: [skill("guide", 400)] },
    atStart(100_000),
  );
  const loadedCopy = structuredClone(loaded);

  const freeBefore = 50_000;
  const addedText = 1_600 - 400;
  const freeAfter = freeBefore - addedText;
  const expandedSkill = skill("guide", 1_600);
  const nextTool = tool("search", 900);

  // Path A: measured immediately before the skill expansion.
  const expandedBefore = changeContext(
    loaded,
    { type: "expand", items: [expandedSkill] },
    midSession(freeBefore),
  );
  const projectedBefore = changeContext(
    expandedBefore,
    { type: "load", items: [nextTool] },
    midSession(freeBefore),
    loaded.items,
  );

  // Path B: measured immediately after the skill expansion.
  const expandedAfter = changeContext(
    loaded,
    { type: "expand", items: [expandedSkill] },
    midSession(freeAfter),
    [expandedSkill],
  );
  const projectedAfter = changeContext(
    expandedAfter,
    { type: "load", items: [nextTool] },
    midSession(freeAfter),
  );

  assert.deepEqual(loaded, loadedCopy);

  // Resident snapshots and reported freeSpace differ between the two paths.
  assert.equal(expandedBefore.measurement.freeSpace, freeBefore);
  assert.equal(expandedAfter.measurement.freeSpace, freeAfter);
  assert.deepEqual(expandedBefore.measurement.residentItems, [
    skill("guide", 400),
  ]);
  assert.deepEqual(expandedAfter.measurement.residentItems, [
    skill("guide", 1_600),
  ]);
  assert.notDeepEqual(
    projectedBefore.measurement.residentItems,
    projectedAfter.measurement.residentItems,
  );

  // Capacity and load score agree both at expansion and after the further tool load.
  assert.deepEqual(expandedBefore.available, {
    tokens: 50_400,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(expandedAfter.available, expandedBefore.available);
  assertScoreMatches(
    calculateLoadScore(toLoadScoreInput(expandedBefore)),
    calculateLoadScore(toLoadScoreInput(expandedAfter)),
  );

  assert.deepEqual(projectedBefore.available, {
    tokens: 50_400,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(projectedAfter.available, projectedBefore.available);

  const scoreBefore = calculateLoadScore(toLoadScoreInput(projectedBefore));
  const scoreAfter = calculateLoadScore(toLoadScoreInput(projectedAfter));
  assertScoreMatches(scoreBefore, scoreAfter);
  assert.equal(scoreBefore.contextCapacity, 50_400);
  assert.equal(scoreBefore.tokensUsed, 2_500);
  assert.equal(scoreBefore.itemCount, 2);
});

test("rebase equivalence holds with a retained unloaded skill", () => {
  const initial = startContext(startWindow(100_000));
  const loaded = changeContext(
    initial,
    { type: "load", items: [skill("guide", 400), skill("retained", 600)] },
    atStart(100_000),
  );
  // Unload without removedIds so the retained skill stays in context.
  const withRetained = changeContext(
    loaded,
    { type: "unload", ids: ["retained"] },
    atStart(100_000),
  );
  assert.deepEqual(withRetained.items, [
    skill("guide", 400),
    skill("retained", 600),
  ]);

  const freeBefore = 50_000;
  const addedText = 1_600 - 400;
  const freeAfter = freeBefore - addedText;
  const expandedSkill = skill("guide", 1_600);
  const nextTool = tool("lint", 900);

  const expandedBefore = changeContext(
    withRetained,
    { type: "expand", items: [expandedSkill] },
    midSession(freeBefore),
  );
  const projectedBefore = changeContext(
    expandedBefore,
    { type: "load", items: [nextTool] },
    midSession(freeBefore),
    withRetained.items,
  );

  const expandedAfter = changeContext(
    withRetained,
    { type: "expand", items: [expandedSkill] },
    midSession(freeAfter),
    [expandedSkill, skill("retained", 600)],
  );
  const projectedAfter = changeContext(
    expandedAfter,
    { type: "load", items: [nextTool] },
    midSession(freeAfter),
  );

  assert.deepEqual(projectedBefore.measurement.residentItems, [
    skill("guide", 400),
    skill("retained", 600),
  ]);
  assert.deepEqual(projectedAfter.measurement.residentItems, [
    skill("guide", 1_600),
    skill("retained", 600),
  ]);

  const inputBefore = toLoadScoreInput(projectedBefore);
  const inputAfter = toLoadScoreInput(projectedAfter);
  assert.deepEqual(inputBefore.items[1], {
    kind: "skill",
    tokens: 600,
    loaded: true,
    resident: true,
    residentTokens: 600,
  });
  assert.deepEqual(inputAfter.items[1], inputBefore.items[1]);

  const scoreBefore = calculateLoadScore(inputBefore);
  const scoreAfter = calculateLoadScore(inputAfter);
  assertScoreMatches(scoreBefore, scoreAfter);
  assert.equal(scoreBefore.contextCapacity, 51_000);
  assert.equal(scoreBefore.tokensUsed, 3_100);
  assert.equal(scoreBefore.itemCount, 3);
  assert.deepEqual(projectedBefore.available, projectedAfter.available);
});

test("rebase equivalence holds when unloaded skill text is actually removed", () => {
  const initial = startContext(startWindow(100_000));
  const loaded = changeContext(
    initial,
    { type: "load", items: [skill("guide", 400), skill("removed", 600)] },
    atStart(100_000),
  );

  // Measure while both skills are resident, removing one from the active list.
  const freeWithRemoved = 50_000;
  const removedBeforeRebase = changeContext(
    loaded,
    { type: "unload", ids: ["removed"], removedIds: ["removed"] },
    midSession(freeWithRemoved),
  );
  // Once removed text actually leaves context, free space grows by 600.
  const freeAfterRemoval = freeWithRemoved + 600;
  const addedText = 1_600 - 400;
  const freeAfterExpand = freeAfterRemoval - addedText;
  const expandedSkill = skill("guide", 1_600);
  const nextTool = tool("format", 900);

  const removedAfterMeasure = changeContext(
    loaded,
    { type: "unload", ids: ["removed"], removedIds: ["removed"] },
    midSession(freeAfterRemoval),
    [skill("guide", 400)],
  );

  // The unload step agrees on capacity and score despite the ghost entry in before-removal input.
  assert.deepEqual(removedBeforeRebase.available, {
    tokens: 51_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(
    removedAfterMeasure.available,
    removedBeforeRebase.available,
  );
  assert.deepEqual(
    toLoadScoreInput(removedBeforeRebase).items.filter(
      (item) => item.loaded === false,
    ),
    [
      {
        kind: "skill",
        tokens: 600,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 600,
      },
    ],
  );
  assert.deepEqual(
    toLoadScoreInput(removedAfterMeasure).items.filter(
      (item) => item.loaded === false,
    ),
    [],
  );
  assertScoreMatches(
    calculateLoadScore(toLoadScoreInput(removedBeforeRebase)),
    calculateLoadScore(toLoadScoreInput(removedAfterMeasure)),
  );

  // Now compare pre-expansion and post-expansion measurements after the removal.
  const expandedBefore = changeContext(
    removedAfterMeasure,
    { type: "expand", items: [expandedSkill] },
    midSession(freeAfterRemoval),
  );
  const projectedBefore = changeContext(
    expandedBefore,
    { type: "load", items: [nextTool] },
    midSession(freeAfterRemoval),
    removedAfterMeasure.items,
  );

  const expandedAfter = changeContext(
    removedAfterMeasure,
    { type: "expand", items: [expandedSkill] },
    midSession(freeAfterExpand),
    [expandedSkill],
  );
  const projectedAfter = changeContext(
    expandedAfter,
    { type: "load", items: [nextTool] },
    midSession(freeAfterExpand),
  );

  assert.deepEqual(projectedBefore.measurement.residentItems, [
    skill("guide", 400),
  ]);
  assert.deepEqual(projectedAfter.measurement.residentItems, [
    skill("guide", 1_600),
  ]);
  assert.deepEqual(projectedBefore.available, {
    tokens: 51_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(projectedAfter.available, projectedBefore.available);

  const scoreBefore = calculateLoadScore(toLoadScoreInput(projectedBefore));
  const scoreAfter = calculateLoadScore(toLoadScoreInput(projectedAfter));
  assertScoreMatches(scoreBefore, scoreAfter);
  assert.equal(scoreBefore.contextCapacity, 51_000);
  assert.equal(scoreBefore.tokensUsed, 2_500);
  assert.equal(scoreBefore.itemCount, 2);
});

test("intervening chat consumes space only when a new measurement is applied", () => {
  const initial = startContext(startWindow(100_000));
  const loaded = changeContext(
    initial,
    { type: "load", items: [skill("guide", 400)] },
    atStart(100_000),
  );

  const freeBefore = 50_000;
  const addedText = 1_600 - 400;
  const chatTokens = 5_000;
  const freeAfterNoChat = freeBefore - addedText;
  const freeAfterChat = freeAfterNoChat - chatTokens;
  const expandedSkill = skill("guide", 1_600);
  const nextTool = tool("search", 900);

  const expandedBefore = changeContext(
    loaded,
    { type: "expand", items: [expandedSkill] },
    midSession(freeBefore),
  );
  const baselineScore = calculateLoadScore(toLoadScoreInput(expandedBefore));

  // Re-reading the existing state does not change capacity or score.
  assertScoreMatches(
    calculateLoadScore(toLoadScoreInput(expandedBefore)),
    baselineScore,
  );
  assert.equal(expandedBefore.available.tokens, 50_400);

  // Projecting without a new chat-adjusted measurement keeps the prior capacity.
  const withoutNewReport = changeContext(
    expandedBefore,
    { type: "load", items: [nextTool] },
    midSession(freeAfterNoChat),
  );
  assert.equal(withoutNewReport.available.tokens, 50_400);

  // Once the post-chat measurement is passed to changeContext, it takes effect.
  const afterChatReport = changeContext(
    expandedBefore,
    { type: "load", items: [nextTool] },
    midSession(freeAfterChat),
  );
  assert.equal(afterChatReport.available.tokens, 45_400);
  assert.equal(
    withoutNewReport.available.tokens - afterChatReport.available.tokens,
    chatTokens,
  );

  const scoreNoChat = calculateLoadScore(toLoadScoreInput(withoutNewReport));
  const scoreWithChat = calculateLoadScore(toLoadScoreInput(afterChatReport));
  assert.equal(scoreWithChat.tokensUsed, scoreNoChat.tokensUsed);
  assert.equal(scoreWithChat.itemCount, scoreNoChat.itemCount);
  assert.equal(scoreWithChat.contextCapacity, 45_400);
  assert.ok(scoreWithChat.percentUsed > scoreNoChat.percentUsed);
  assert.ok(scoreWithChat.rawScore > scoreNoChat.rawScore);

  // A subsequent mid-session call with freeSpace: null replaces the measurement with a fallback.
  const fallbackState = changeContext(
    afterChatReport,
    { type: "load", items: [] },
    midSession(null, { totalWindow: 100_000 }),
  );
  assert.equal(fallbackState.measurement, undefined);
  assert.deepEqual(fallbackState.available, {
    tokens: 100_000,
    basis: "total-window",
    estimate: true,
  });
});

test("estimate labels are checked separately from numeric equality", () => {
  const initial = startContext(startWindow(50_400));
  const items = [skill("guide", 1_600), tool("search", 900)];

  const fromStart = changeContext(
    initial,
    { type: "load", items },
    atStart(50_400),
  );
  const fromFreeSpace = changeContext(
    initial,
    { type: "load", items },
    midSession(50_400, { totalWindow: 100_000 }),
  );
  const fromWindowFallback = changeContext(
    initial,
    { type: "load", items },
    midSession(null, { totalWindow: 50_400, userSetting: null }),
  );
  const fromUserSettingFallback = changeContext(
    initial,
    { type: "load", items },
    midSession(null, { totalWindow: null, userSetting: 50_400 }),
  );

  // All four paths yield the exact same numeric capacity and load score.
  const expectedScore = calculateLoadScore(toLoadScoreInput(fromFreeSpace));
  for (const state of [
    fromStart,
    fromWindowFallback,
    fromUserSettingFallback,
  ]) {
    assert.equal(state.available.tokens, 50_400);
    assertScoreMatches(
      calculateLoadScore(toLoadScoreInput(state)),
      expectedScore,
    );
  }

  // Their provenance and estimate labels differ and must be verified independently.
  assert.deepEqual(fromStart.available, {
    tokens: 50_400,
    basis: "total-window",
    estimate: false,
  });
  assert.deepEqual(fromFreeSpace.available, {
    tokens: 50_400,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(fromWindowFallback.available, {
    tokens: 50_400,
    basis: "total-window",
    estimate: true,
  });
  assert.deepEqual(fromUserSettingFallback.available, {
    tokens: 50_400,
    basis: "user-setting",
    estimate: true,
  });
});
