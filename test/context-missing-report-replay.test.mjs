import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

function memoryFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
    },
  };
}

function reported(items) {
  return { basis: "reported", items };
}

function skillItem(name, tokens, options = {}) {
  return {
    kind: "skill",
    name,
    tokens,
    loaded: options.loaded ?? true,
    ...(options.inContext === undefined
      ? {}
      : { inContext: options.inContext }),
    resident: options.resident ?? false,
    ...(options.residentTokens === undefined
      ? {}
      : { residentTokens: options.residentTokens }),
  };
}

async function savedSetting(tokens) {
  const store = openContextSizes(memoryFile());
  const key = { agent: "synthetic-agent", model: "synthetic-model" };
  await store.set(key, tokens);
  const entry = await store.get(key);
  assert.equal(entry.state, "set");
  assert.equal(entry.tokens, tokens);
  return entry.tokens;
}

const totalStart = (totalWindow, userSetting) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midSession = (totalWindow, freeSpace, userSetting) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

test("replays compound expand and retained unload across a missing free-space report and matches control", async () => {
  const userSetting = await savedSetting(80_000);
  const alphaId = usageItemId({ kind: "skill", name: "alpha" });
  const betaId = usageItemId({ kind: "skill", name: "beta" });

  // Stage 1: start with reported window and load two measured resident skills.
  const start = startUsageContext(totalStart(100_000, userSetting));
  assert.equal(start.contextBasis, "total-window");
  assert.equal(start.contextEstimate, false);
  assert.equal(start.usageEstimate, false);
  assert.equal(start.estimate, false);

  const initialResidents = reported([
    skillItem("alpha", 1_000, { loaded: true, resident: true }),
    skillItem("beta", 2_000, { loaded: true, resident: true }),
  ]);
  const measured = applyUsageContext(
    start,
    initialResidents,
    midSession(100_000, 97_000, userSetting),
  );

  assert.equal(measured.contextBasis, "free-space");
  assert.equal(measured.contextEstimate, false);
  assert.equal(measured.usageBasis, "reported");
  assert.equal(measured.usageEstimate, false);
  assert.equal(measured.estimate, false);
  assert.equal(measured.context.available.tokens, 100_000);
  assert.equal(measured.context.measurement.freeSpace, 97_000);
  assert.deepEqual(measured.context.measurement.residentItems, [
    { id: alphaId, kind: "skill", tokens: 1_000 },
    { id: betaId, kind: "skill", tokens: 2_000 },
  ]);
  const measuredScore = calculateLoadScore(measured.scoreInput);
  assert.equal(measuredScore.itemCount, 2);
  assert.equal(measuredScore.tokensUsed, 3_000);
  assert.equal(measuredScore.contextCapacity, 100_000);

  // Idle conversation before the compound change must not alter the score.
  const idleAfterMeasure = applyUsageContext(
    measured,
    initialResidents,
    midSession(100_000, 75_000, userSetting),
  );
  assert.equal(idleAfterMeasure, measured);
  assert.deepEqual(
    calculateLoadScore(idleAfterMeasure.scoreInput),
    measuredScore,
  );

  // Stage 2: expand alpha and unload beta while beta's text remains, with a
  // partial report (totalWindow present, freeSpace missing).
  const compoundUsage = reported([
    skillItem("alpha", 5_000, {
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: 1_000,
    }),
    skillItem("beta", 2_000, {
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 2_000,
    }),
  ]);
  const beforeReplay = structuredClone(measured);
  assert.throws(
    () => applyUsageContext(measured, compoundUsage),
    /fresh measurement/,
  );
  assert.deepEqual(measured, beforeReplay);

  const partial = applyUsageContext(
    measured,
    compoundUsage,
    midSession(100_000, null, userSetting),
  );

  assert.equal(partial.contextBasis, "total-window");
  assert.equal(partial.contextEstimate, true);
  assert.equal(partial.usageBasis, "reported");
  assert.equal(partial.usageEstimate, false);
  assert.equal(partial.estimate, true);
  assert.equal(partial.context.measurement, undefined);
  assert.equal(partial.context.available.tokens, 100_000);
  assert.deepEqual(
    partial.context.items.map(({ id, tokens }) => ({ id, tokens })),
    [
      { id: alphaId, tokens: 5_000 },
      { id: betaId, tokens: 2_000 },
    ],
  );
  const partialScore = calculateLoadScore(partial.scoreInput);
  assert.equal(partialScore.itemCount, 2);
  assert.equal(partialScore.tokensUsed, 7_000);
  assert.equal(partialScore.contextCapacity, 100_000);

  // Idle conversation during the partial report must not drift the score.
  const idleDuringPartial = applyUsageContext(
    partial,
    compoundUsage,
    midSession(100_000, 60_000, userSetting),
  );
  assert.equal(idleDuringPartial, partial);
  assert.deepEqual(
    calculateLoadScore(idleDuringPartial.scoreInput),
    partialScore,
  );

  // Stage 3: beta's retained text clears and a fresh complete measurement arrives.
  const finalUsage = reported([
    skillItem("alpha", 5_000, {
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: 5_000,
    }),
    skillItem("beta", 0, {
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 2_000,
    }),
  ]);
  const finalMeasure = midSession(100_000, 73_000, userSetting);
  const replayed = applyUsageContext(partial, finalUsage, finalMeasure);

  assert.equal(replayed.contextBasis, "free-space");
  assert.equal(replayed.contextEstimate, false);
  assert.equal(replayed.usageBasis, "reported");
  assert.equal(replayed.usageEstimate, false);
  assert.equal(replayed.estimate, false);
  assert.equal(replayed.context.available.tokens, 80_000);
  assert.equal(replayed.context.measurement.freeSpace, 73_000);
  assert.deepEqual(replayed.context.measurement.residentItems, [
    { id: alphaId, kind: "skill", tokens: 5_000 },
    { id: betaId, kind: "skill", tokens: 2_000 },
  ]);
  assert.deepEqual(
    replayed.context.items.map(({ id, tokens }) => ({ id, tokens })),
    [{ id: alphaId, tokens: 5_000 }],
  );

  const replayedScore = calculateLoadScore(replayed.scoreInput);
  assert.equal(replayedScore.itemCount, 1);
  assert.equal(replayedScore.tokensUsed, 5_000);
  assert.equal(replayedScore.contextCapacity, 80_000);

  // Control history receives the same final evidence directly from start.
  const controlStart = startUsageContext(totalStart(100_000, userSetting));
  const control = applyUsageContext(controlStart, finalUsage, finalMeasure);
  const controlScore = calculateLoadScore(control.scoreInput);

  assert.deepEqual(replayed.context, control.context);
  assert.deepEqual(getScoreInput(replayed), getScoreInput(control));
  assert.deepEqual(replayedScore, controlScore);

  // Idle conversation after the fresh measurement must not drift the score.
  const idleAfterFinal = applyUsageContext(
    replayed,
    finalUsage,
    midSession(100_000, 40_000, userSetting),
  );
  assert.equal(idleAfterFinal, replayed);
  assert.deepEqual(
    calculateLoadScore(idleAfterFinal.scoreInput),
    replayedScore,
  );
});

test("falls back to in-memory user setting during missing report and recovers on fresh measurement", async () => {
  const userSetting = await savedSetting(64_000);
  const alphaId = usageItemId({ kind: "skill", name: "alpha" });
  const betaId = usageItemId({ kind: "skill", name: "beta" });

  const start = startUsageContext(totalStart(null, userSetting));
  assert.equal(start.contextBasis, "user-setting");
  assert.equal(start.contextEstimate, true);
  assert.equal(start.estimate, true);

  const measured = applyUsageContext(
    start,
    reported([
      skillItem("alpha", 1_000, { loaded: true, resident: true }),
      skillItem("beta", 2_000, { loaded: true, resident: true }),
    ]),
    midSession(null, 61_000, userSetting),
  );
  assert.equal(measured.contextBasis, "free-space");
  assert.equal(measured.contextEstimate, false);
  assert.equal(measured.estimate, false);
  assert.equal(measured.context.available.tokens, 64_000);

  // Compound change with neither totalWindow nor freeSpace falls back to user setting.
  const compoundUsage = reported([
    skillItem("alpha", 4_000, {
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: 1_000,
    }),
    skillItem("beta", 2_000, {
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 2_000,
    }),
  ]);
  const fallback = applyUsageContext(
    measured,
    compoundUsage,
    midSession(null, null, userSetting),
  );

  assert.equal(fallback.contextBasis, "user-setting");
  assert.equal(fallback.contextEstimate, true);
  assert.equal(fallback.usageBasis, "reported");
  assert.equal(fallback.usageEstimate, false);
  assert.equal(fallback.estimate, true);
  assert.equal(fallback.context.available.tokens, 64_000);
  const fallbackScore = calculateLoadScore(fallback.scoreInput);
  assert.equal(fallbackScore.itemCount, 2);
  assert.equal(fallbackScore.tokensUsed, 6_000);
  assert.equal(fallbackScore.contextCapacity, 64_000);

  // Fresh complete measurement after retained text clears.
  const finalUsage = reported([
    skillItem("alpha", 4_000, {
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: 4_000,
    }),
    skillItem("beta", 0, {
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 2_000,
    }),
  ]);
  const finalMeasure = midSession(null, 54_000, userSetting);
  const replayed = applyUsageContext(fallback, finalUsage, finalMeasure);
  const control = applyUsageContext(
    startUsageContext(totalStart(null, userSetting)),
    finalUsage,
    finalMeasure,
  );

  assert.equal(replayed.contextBasis, "free-space");
  assert.equal(replayed.contextEstimate, false);
  assert.equal(replayed.estimate, false);
  assert.equal(replayed.context.available.tokens, 60_000);
  assert.deepEqual(replayed.context.measurement.residentItems, [
    { id: alphaId, kind: "skill", tokens: 4_000 },
    { id: betaId, kind: "skill", tokens: 2_000 },
  ]);
  assert.deepEqual(replayed.context, control.context);
  assert.deepEqual(getScoreInput(replayed), getScoreInput(control));
  assert.deepEqual(
    calculateLoadScore(replayed.scoreInput),
    calculateLoadScore(control.scoreInput),
  );
  assert.equal(calculateLoadScore(replayed.scoreInput).tokensUsed, 4_000);
  assert.equal(calculateLoadScore(replayed.scoreInput).contextCapacity, 60_000);
});

test("unknown capacity during missing report recovers to exact parity with control", () => {
  const start = startUsageContext(totalStart(100_000, null));
  const measured = applyUsageContext(
    start,
    reported([
      skillItem("alpha", 1_000, { loaded: true, resident: true }),
      skillItem("beta", 2_000, { loaded: true, resident: true }),
    ]),
    midSession(100_000, 97_000, null),
  );

  const missingAll = applyUsageContext(
    measured,
    reported([
      skillItem("alpha", 5_000, {
        loaded: true,
        inContext: true,
        resident: true,
        residentTokens: 1_000,
      }),
      skillItem("beta", 2_000, {
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 2_000,
      }),
    ]),
    midSession(null, null, null),
  );
  assert.equal(missingAll.contextBasis, "unknown");
  assert.equal(missingAll.contextEstimate, true);
  assert.equal(missingAll.estimate, true);
  const unknownScore = calculateLoadScore(missingAll.scoreInput);
  assert.equal(unknownScore.contextCapacity, null);
  assert.equal(unknownScore.display, "unknown");
  assert.equal(unknownScore.level, null);

  const finalUsage = reported([
    skillItem("alpha", 5_000, {
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: 5_000,
    }),
    skillItem("beta", 0, {
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 2_000,
    }),
  ]);
  const finalMeasure = midSession(100_000, 83_000, null);
  const replayed = applyUsageContext(missingAll, finalUsage, finalMeasure);
  const control = applyUsageContext(
    startUsageContext(totalStart(100_000, null)),
    finalUsage,
    finalMeasure,
  );

  assert.equal(replayed.contextBasis, "free-space");
  assert.equal(replayed.contextEstimate, false);
  assert.equal(replayed.estimate, false);
  assert.deepEqual(replayed.context, control.context);
  assert.deepEqual(getScoreInput(replayed), getScoreInput(control));
  assert.equal(calculateLoadScore(replayed.scoreInput).contextCapacity, 90_000);
});

test("preserves usage estimate label across replay when events supply sizes", async () => {
  const userSetting = await savedSetting(50_000);
  const start = startUsageContext(totalStart(100_000, userSetting));
  const initialEvents = {
    events: [
      {
        kind: "skill",
        name: "alpha",
        event: "loaded",
        text: "a".repeat(400),
        resident: true,
      },
      {
        kind: "skill",
        name: "beta",
        event: "loaded",
        text: "b".repeat(800),
        resident: true,
      },
    ],
  };
  const measured = applyUsageContext(
    start,
    initialEvents,
    midSession(100_000, 99_700, userSetting),
  );
  assert.equal(measured.contextBasis, "free-space");
  assert.equal(measured.contextEstimate, false);
  assert.equal(measured.usageBasis, "estimated");
  assert.equal(measured.usageEstimate, true);
  assert.equal(measured.estimate, true);
  assert.equal(calculateLoadScore(measured.scoreInput).tokensUsed, 300);
  assert.equal(
    calculateLoadScore(measured.scoreInput).contextCapacity,
    100_000,
  );

  const compoundEvents = {
    events: [
      {
        kind: "skill",
        name: "alpha",
        event: "loaded",
        text: "a".repeat(400),
        resident: true,
      },
      {
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        text: "x".repeat(1_200),
      },
      {
        kind: "skill",
        name: "beta",
        event: "loaded",
        text: "b".repeat(800),
        resident: true,
      },
      {
        kind: "skill",
        name: "beta",
        event: "unloaded",
      },
    ],
  };
  const partial = applyUsageContext(
    measured,
    compoundEvents,
    midSession(null, null, userSetting),
  );
  assert.equal(partial.contextBasis, "user-setting");
  assert.equal(partial.contextEstimate, true);
  assert.equal(partial.usageBasis, "estimated");
  assert.equal(partial.usageEstimate, true);
  assert.equal(partial.estimate, true);
  assert.equal(calculateLoadScore(partial.scoreInput).itemCount, 2);
  assert.equal(calculateLoadScore(partial.scoreInput).tokensUsed, 600);
  assert.equal(calculateLoadScore(partial.scoreInput).contextCapacity, 50_000);

  const idle = applyUsageContext(
    partial,
    compoundEvents,
    midSession(null, 20_000, userSetting),
  );
  assert.equal(idle, partial);

  const finalEvents = {
    events: [
      {
        kind: "skill",
        name: "alpha",
        event: "loaded",
        text: "a".repeat(400),
        resident: true,
      },
      {
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        text: "x".repeat(1_200),
      },
      {
        kind: "skill",
        name: "beta",
        event: "loaded",
        text: "b".repeat(800),
        resident: true,
      },
      {
        kind: "skill",
        name: "beta",
        event: "unloaded",
        text: "",
        textMode: "current",
      },
    ],
  };
  const finalMeasure = midSession(100_000, 89_400, userSetting);
  const replayed = applyUsageContext(partial, finalEvents, finalMeasure);

  assert.equal(replayed.contextBasis, "free-space");
  assert.equal(replayed.contextEstimate, false);
  assert.equal(replayed.usageBasis, "estimated");
  assert.equal(replayed.usageEstimate, true);
  assert.equal(replayed.estimate, true);
  assert.equal(calculateLoadScore(replayed.scoreInput).itemCount, 1);
  assert.equal(calculateLoadScore(replayed.scoreInput).tokensUsed, 400);
  // Pre-observation residents were alpha (400) and beta (200).
  assert.equal(calculateLoadScore(replayed.scoreInput).contextCapacity, 90_000);
});
