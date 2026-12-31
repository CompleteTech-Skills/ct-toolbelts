import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens) => ({ id, kind: "tool", tokens });
const manual = (phase, userSetting) => ({
  phase,
  report: { totalWindow: null, freeSpace: null },
  userSetting,
});
const exactFree = (freeSpace, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting,
});

test("transitions from manual estimate to exact free space during mixed unload and back", () => {
  const start = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 100_000,
  });
  assert.deepEqual(start.available, {
    tokens: 100_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal("measurement" in start, false);

  const loaded = changeContext(
    start,
    { type: "load", items: [skill("guide", 1_200), tool("search", 800)] },
    manual("start", 100_000),
  );
  assert.deepEqual(loaded.available, {
    tokens: 100_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.deepEqual(toLoadScoreInput(loaded), {
    totalContext: 100_000,
    items: [
      { kind: "skill", tokens: 1_200, loaded: true },
      { kind: "tool", tokens: 800, loaded: true },
    ],
  });

  // Expand the skill while still on the manually supplied window.
  const expanded = changeContext(
    loaded,
    { type: "expand", items: [skill("guide", 3_000)] },
    manual("mid-session", 100_000),
  );
  assert.deepEqual(expanded.available, {
    tokens: 100_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal("measurement" in expanded, false);
  const expandedInput = toLoadScoreInput(expanded);
  assert.deepEqual(expandedInput, {
    totalContext: 100_000,
    items: [
      { kind: "skill", tokens: 3_000, loaded: true },
      { kind: "tool", tokens: 800, loaded: true },
    ],
  });
  assert.equal("freeContext" in expandedInput, false);
  const expandedScore = calculateLoadScore(expandedInput);
  assert.equal(expandedScore.itemCount, 2);
  assert.equal(expandedScore.tokensUsed, 3_800);
  assert.equal(expandedScore.contextCapacity, 100_000);
  assert.equal(expandedScore.percentUsed, 3.8);
  assert.equal(expandedScore.rawScore, 10.5);
  assert.equal(expandedScore.display, "10.5");
  assert.equal(expandedScore.level, "good");

  // Snapshot before the handoff to verify immutability.
  const expandedSnapshot = structuredClone(expanded);

  // Report free space immediately before unloading both residents:
  // keep the skill text in context and remove the tool completely.
  const handoff = changeContext(
    expanded,
    { type: "unload", ids: ["guide", "search"], removedIds: ["search"] },
    exactFree(46_200, 100_000),
  );
  // Hand calculation: 46,200 free + 3,000 guide + 800 search = 50,000 capacity.
  assert.deepEqual(handoff.available, {
    tokens: 50_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(handoff.items, [skill("guide", 3_000)]);
  assert.deepEqual(handoff.measurement, {
    freeSpace: 46_200,
    residentItems: [
      { id: "guide", kind: "skill", tokens: 3_000 },
      { id: "search", kind: "tool", tokens: 800 },
    ],
  });
  const handoffInput = toLoadScoreInput(handoff);
  assert.deepEqual(handoffInput, {
    freeContext: 46_200,
    items: [
      {
        kind: "skill",
        tokens: 3_000,
        loaded: true,
        resident: true,
        residentTokens: 3_000,
      },
      {
        kind: "tool",
        tokens: 800,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 800,
      },
    ],
  });
  assert.equal("totalContext" in handoffInput, false);
  const handoffScore = calculateLoadScore(handoffInput);
  // Usage is only the kept skill text (3,000 tokens, 1 item).
  assert.equal(handoffScore.itemCount, 1);
  assert.equal(handoffScore.tokensUsed, 3_000);
  assert.equal(handoffScore.contextCapacity, 50_000);
  assert.equal(handoffScore.contextCapacity, handoff.available.tokens);
  assert.equal(handoffScore.percentUsed, 6);
  assert.equal(handoffScore.rawScore, 15.5);
  assert.equal(handoffScore.display, "15.5");
  assert.equal(handoffScore.level, "good");
  assert.deepEqual(expanded, expandedSnapshot);

  // Fresh free-space observation: removed tool text contributes nothing.
  const observed = changeContext(
    handoff,
    { type: "load", items: [] },
    exactFree(45_000, 100_000),
  );
  // Hand calculation: 45,000 free + 3,000 guide = 48,000 capacity (search adds 0).
  assert.deepEqual(observed.available, {
    tokens: 48_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(observed.measurement, {
    freeSpace: 45_000,
    residentItems: [{ id: "guide", kind: "skill", tokens: 3_000 }],
  });
  const observedInput = toLoadScoreInput(observed);
  assert.deepEqual(observedInput, {
    freeContext: 45_000,
    items: [
      {
        kind: "skill",
        tokens: 3_000,
        loaded: true,
        resident: true,
        residentTokens: 3_000,
      },
    ],
  });
  assert.equal("totalContext" in observedInput, false);
  const observedScore = calculateLoadScore(observedInput);
  assert.equal(observedScore.itemCount, 1);
  assert.equal(observedScore.tokensUsed, 3_000);
  assert.equal(observedScore.contextCapacity, 48_000);
  assert.equal(observedScore.contextCapacity, observed.available.tokens);
  assert.equal(observedScore.percentUsed, 6.25);
  assert.equal(observedScore.rawScore, 16.125);
  assert.equal(observedScore.display, "16.1");
  assert.equal(observedScore.level, "good");

  // Reverse transition back to manual capacity restores the estimate label.
  const reverted = changeContext(
    observed,
    { type: "load", items: [tool("notes", 1_000)] },
    manual("mid-session", 120_000),
  );
  assert.deepEqual(reverted.available, {
    tokens: 120_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal("measurement" in reverted, false);
  const revertedInput = toLoadScoreInput(reverted);
  assert.deepEqual(revertedInput, {
    totalContext: 120_000,
    items: [
      { kind: "skill", tokens: 3_000, loaded: true },
      { kind: "tool", tokens: 1_000, loaded: true },
    ],
  });
  assert.equal("freeContext" in revertedInput, false);
  const revertedScore = calculateLoadScore(revertedInput);
  assert.equal(revertedScore.itemCount, 2);
  assert.equal(revertedScore.tokensUsed, 4_000);
  assert.equal(revertedScore.contextCapacity, 120_000);
  assert.equal(revertedScore.contextCapacity, reverted.available.tokens);
  assert.equal(revertedScore.percentUsed, (4_000 / 120_000) * 100);
  assert.equal(revertedScore.rawScore, (2 + 5 * ((4_000 / 120_000) * 100)) / 2);
  assert.equal(revertedScore.display, "9.3");
  assert.equal(revertedScore.level, "good");
});

test("chat-only updates leave measured and estimated scores unchanged", () => {
  const start = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 80_000,
  });
  const loaded = changeContext(
    start,
    { type: "load", items: [skill("guide", 1_500), tool("lookup", 500)] },
    manual("start", 80_000),
  );
  const estimatedScoreBefore = calculateLoadScore(toLoadScoreInput(loaded));
  const estimatedSnapshot = structuredClone(loaded);

  // Without a load, expand, or unload event, chat growth triggers no recalculation.
  assert.deepEqual(
    calculateLoadScore(toLoadScoreInput(loaded)),
    estimatedScoreBefore,
  );
  assert.deepEqual(loaded, estimatedSnapshot);
  assert.equal(loaded.available.estimate, true);

  // Same after handing off to an exact free-space report during a mixed unload.
  const exact = changeContext(
    loaded,
    { type: "unload", ids: ["guide", "lookup"], removedIds: ["lookup"] },
    exactFree(38_000, 80_000),
  );
  const exactSnapshot = structuredClone(exact);
  const exactScoreBefore = calculateLoadScore(toLoadScoreInput(exact));

  // Refused unload leaves the measured state untouched.
  assert.throws(
    () =>
      changeContext(
        exact,
        { type: "unload", ids: ["lookup"] },
        exactFree(30_000, 80_000),
      ),
    /unknown item id: lookup/,
  );

  assert.deepEqual(exact, exactSnapshot);
  assert.deepEqual(
    calculateLoadScore(toLoadScoreInput(exact)),
    exactScoreBefore,
  );
  assert.equal(exact.available.tokens, 40_000);
  assert.equal(exact.available.estimate, false);
});
